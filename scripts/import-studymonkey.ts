import { clearCatalogData, db } from '../src/server/db.ts';
import { syncAllDerivedCounts } from '../src/server/importer.ts';
import {
  fetchBatchSubjectsFromSource,
  fetchBatchesPageFromMarco,
  fetchChapterContentsFromSource,
  fetchSubjectChaptersFromSource,
  parseTeacherMapJson,
  saveBatchSubjects,
  saveChapterContents,
  saveSubjectChapters,
  SOURCE_PORTAL_URL,
  SOURCE_PROVIDER,
  upsertMarcoBatchesToDb,
} from '../src/server/studymonkeyLoader.ts';

async function main() {
  const args = process.argv.slice(2);
  const deepArg = args.find((a) => a.startsWith('--deep='));
  const deepBatchCount = deepArg ? Math.max(0, Number(deepArg.split('=')[1])) : 5;
  const pagesArg = args.find((a) => a.startsWith('--pages='));
  const maxCatalogPages = pagesArg ? Math.max(1, Number(pagesArg.split('=')[1])) : 25;
  const batchIdsArg = args.find((a) => a.startsWith('--batches='));
  const explicitBatchIds = batchIdsArg
    ? batchIdsArg
        .split('=')[1]
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : [];
  const deepOnly = args.includes('--deep-only');
  const shouldReset = args.includes('--reset');

  let deepTargets: Array<{ id: string; title?: string }> = [];

  if (!deepOnly) {
    console.log(`Syncing batch catalog from PW-MARCO (${SOURCE_PORTAL_URL}) up to ${maxCatalogPages} pages...`);
    if (shouldReset) {
      console.log('Resetting local catalog per --reset flag...');
      clearCatalogData();
    }

    let fetchedCount = 0;
    let totalInserted = 0;
    let totalUpdated = 0;
    const discoveredBatches: Array<{ id: string; title: string }> = [];

    for (let page = 1; page <= maxCatalogPages; page++) {
      const res = await fetchBatchesPageFromMarco(page);
      if (res.rateLimited) {
        console.log(`Rate limited at page ${page}; stopping catalog scan cleanly.`);
        break;
      }
      if (!res.ok || res.batches.length === 0) break;

      const up = upsertMarcoBatchesToDb(res.batches);
      fetchedCount += res.batches.length;
      totalInserted += up.inserted;
      totalUpdated += up.updated;

      for (const b of res.batches) {
        const id = String(b?.batchId || b?._id || '').trim();
        const title = String(b?.batchName || b?.name || id).trim();
        if (id) discoveredBatches.push({ id, title });
      }

      if (res.totalPages > 0 && page >= res.totalPages) break;
    }

    console.log(
      `PW-MARCO catalog sync finished: scanned=${fetchedCount}, inserted=${totalInserted}, updated=${totalUpdated}.`
    );

    if (explicitBatchIds.length > 0) {
      deepTargets = explicitBatchIds.map((id) => ({
        id,
        title: discoveredBatches.find((b) => b.id === id)?.title || id,
      }));
    } else {
      deepTargets = discoveredBatches.slice(0, deepBatchCount);
    }
  } else if (explicitBatchIds.length > 0) {
    deepTargets = explicitBatchIds.map((id) => {
      const row = db.prepare('SELECT title FROM batches WHERE id = ?').get(id) as { title?: string } | undefined;
      return { id, title: row?.title || id };
    });
  } else {
    deepTargets = db
      .prepare('SELECT id, title FROM batches ORDER BY sort_order ASC LIMIT ?')
      .all(deepBatchCount) as Array<{ id: string; title: string }>;
  }

  let totalSubjects = 0;
  let totalChapters = 0;
  let totalContents = 0;

  console.log(`Deep-importing subjects, teachers, chapters, and contents for ${deepTargets.length} batches from PW-MARCO...`);

  for (let bIdx = 0; bIdx < deepTargets.length; bIdx++) {
    const batch = deepTargets[bIdx];
    const subjects = await fetchBatchSubjectsFromSource(batch.id);
    if (!subjects || subjects.length === 0) {
      console.log(`Deep sync warning: 0 subjects fetched for ${batch.title || batch.id}`);
      continue;
    }
    saveBatchSubjects(batch.id, subjects);
    totalSubjects += subjects.length;

    for (const sub of subjects) {
      const chapters = await fetchSubjectChaptersFromSource(batch.id, sub.id, sub.slug, sub.batchSubjectId);
      if (!chapters || chapters.length === 0) continue;
      saveSubjectChapters(batch.id, sub.id, chapters);
      totalChapters += chapters.length;

      const chaptersWithContent = chapters.filter(
        (c) => c.videoCount > 0 || c.notescount > 0 || c.dppcount > 0
      );
      const teacherMap = parseTeacherMapJson(sub.teachersJson);
      const subjectTeacher =
        teacherMap.size === 1 ? Array.from(teacherMap.values())[0] : sub.teacherName;

      for (const ch of chaptersWithContent) {
        const synced = db
          .prepare('SELECT 1 FROM chapter_content_sync WHERE chapter_id = ? AND source_provider = ?')
          .get(ch.id, SOURCE_PROVIDER);
        if (synced) continue;
        const items = await fetchChapterContentsFromSource(
          batch.id,
          sub.id,
          ch.id,
          sub.slug,
          ch.topicId,
          subjectTeacher,
          teacherMap,
          sub.batchSubjectId,
          {
            videoCount: ch.videoCount,
            notescount: ch.notescount,
            dppcount: ch.dppcount,
          }
        );
        if (items) {
          saveChapterContents(batch.id, sub.id, ch.id, items);
          totalContents += items.length;
        }
      }
    }

    console.log(
      `Deep sync progress: ${bIdx + 1}/${deepTargets.length} (${batch.title || batch.id}) | subjects=${totalSubjects} chapters=${totalChapters} contents=${totalContents}`
    );
  }

  syncAllDerivedCounts();

  const stats = {
    batches: (db.prepare('SELECT COUNT(*) AS cnt FROM batches').get() as { cnt: number }).cnt,
    subjects: (db.prepare('SELECT COUNT(*) AS cnt FROM subjects').get() as { cnt: number }).cnt,
    chapters: (db.prepare('SELECT COUNT(*) AS cnt FROM chapters').get() as { cnt: number }).cnt,
    videos: (db.prepare("SELECT COUNT(*) AS cnt FROM contents WHERE content_type = 'Lectures'").get() as { cnt: number }).cnt,
    notes: (db.prepare("SELECT COUNT(*) AS cnt FROM contents WHERE content_type = 'Notes'").get() as { cnt: number }).cnt,
    dpps: (db.prepare("SELECT COUNT(*) AS cnt FROM contents WHERE content_type = 'Dpps'").get() as { cnt: number }).cnt,
    categories: (db.prepare('SELECT COUNT(*) AS cnt FROM categories').get() as { cnt: number }).cnt,
  };
  console.log('PW-MARCO sync complete:', JSON.stringify(stats, null, 2));
  db.close();
}

main().catch((err) => {
  console.error('PW-MARCO sync failed:', err);
  process.exit(1);
});
