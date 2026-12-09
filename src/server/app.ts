import fs from 'node:fs';
import path from 'node:path';
import express, { type Express, type Request, type Response } from 'express';
import { getSyncRevision } from './autoSync.ts';
import { db, isValidNotesUrl, replacePwMarcoBannerUrl, slugifyCategory } from './db.ts';
import { syncImportsDirectory } from './importer.ts';
import {
  ensureInitialNextToppersBatchesLoaded,
  ensureNextToppersBatchExists,
  ensureNextToppersBatchLiveLoaded,
  ensureNextToppersChapterContentsLoaded,
  ensureNextToppersChaptersLoaded,
  ensureNextToppersSubjectAllContentsLoaded,
  ensureNextToppersSubjectsLoaded,
  NT_PROVIDER,
  resolveNextToppersPlayInfo,
  seedNextToppersFromSnapshotIfEmpty,
  toIstDayString,
} from './nextToppersLoader.ts';

function parseBoundedInt(raw: unknown, fallback: number, min: number, max: number): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(num)));
}

function parseJsonStringArray(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === 'string' && x.trim()) : [];
  } catch {
    return [];
  }
}

function mapBatchRow(row: any) {
  let exam: string[] = [];
  try {
    const parsed = JSON.parse(row.exam_json || '[]');
    if (Array.isArray(parsed)) exam = parsed;
  } catch {
    exam = [];
  }
  return {
    id: row.id,
    _id: row.id,
    batchId: row.id,
    title: row.title,
    name: row.title,
    description: row.description || '',
    category: row.category || 'all',
    exam,
    image: replacePwMarcoBannerUrl(row.image || '/noimage.png') || '/noimage.png',
    startDate: row.start_date || '',
    endDate: row.end_date || '',
    price: row.price || 'FREE',
    discountPrice: row.discount_price || 'FREE',
    action: row.action_label || 'Explore Batch',
    timetableImages: parseJsonStringArray(row.timetable_json),
    sortOrder: row.sort_order ?? 0,
  };
}

interface BatchCursor {
  s: number;
  c: number;
  t: string;
  i: string;
}

function encodeBatchCursor(row: any): string {
  const payload: BatchCursor = {
    s: Number(row.sort_order ?? 0),
    c: Number(row.created_at ?? 0),
    t: String(row.title ?? ''),
    i: String(row.id ?? ''),
  };
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

function decodeBatchCursor(raw: unknown): BatchCursor | null {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 1024) return null;
  try {
    const parsed = JSON.parse(Buffer.from(raw.trim(), 'base64url').toString('utf8'));
    if (
      parsed &&
      typeof parsed === 'object' &&
      Number.isFinite(Number(parsed.s)) &&
      Number.isFinite(Number(parsed.c)) &&
      typeof parsed.t === 'string' &&
      typeof parsed.i === 'string' &&
      parsed.i.length > 0
    ) {
      return {
        s: Number(parsed.s),
        c: Number(parsed.c),
        t: parsed.t,
        i: parsed.i,
      };
    }
  } catch {
    return null;
  }
  return null;
}

function queryBatches(category: string, q: string, pageNum: number, limitNum: number, cursorRaw?: unknown) {
  const page = parseBoundedInt(pageNum, 1, 1, 100_000);
  const limit = parseBoundedInt(limitNum, 20, 1, 100);
  const cursor = decodeBatchCursor(cursorRaw);
  const offset = cursor ? 0 : (page - 1) * limit;

  const baseConditions: string[] = ['source_provider = ?'];
  const baseParams: Array<string | number> = [NT_PROVIDER];

  const cat = category.trim();
  if (cat && cat.toLowerCase() !== 'all') {
    const slug = slugifyCategory(cat);
    baseConditions.push(
      `(LOWER(category) = LOWER(?) OR LOWER(category) = LOWER(?) OR EXISTS (SELECT 1 FROM json_each(exam_json) WHERE LOWER(value) = LOWER(?) OR LOWER(value) = LOWER(?)))`
    );
    baseParams.push(cat, slug, cat, slug);
  }

  const search = q.trim();
  if (search) {
    const like = `%${search.toLowerCase()}%`;
    baseConditions.push(
      '(LOWER(id) = LOWER(?) OR LOWER(title) LIKE ? OR LOWER(description) LIKE ? OR LOWER(category) LIKE ? OR LOWER(exam_json) LIKE ?)'
    );
    baseParams.push(search, like, like, like, like);
  }

  const baseWhereClause = `WHERE ${baseConditions.join(' AND ')}`;
  const totalRow = db
    .prepare(`SELECT COUNT(*) AS cnt FROM batches ${baseWhereClause}`)
    .get(...baseParams) as { cnt: number };
  const total = totalRow?.cnt ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / limit));

  const queryConditions = [...baseConditions];
  const queryParams = [...baseParams];
  if (cursor) {
    queryConditions.push(
      `(sort_order > ? OR (sort_order = ? AND (created_at < ? OR (created_at = ? AND (title > ? OR (title = ? AND id > ?))))))`
    );
    queryParams.push(cursor.s, cursor.s, cursor.c, cursor.c, cursor.t, cursor.t, cursor.i);
  }

  const queryWhereClause = `WHERE ${queryConditions.join(' AND ')}`;
  const rawRows = db
    .prepare(
      `SELECT * FROM batches ${queryWhereClause}
       ORDER BY sort_order ASC, created_at DESC, title ASC, id ASC
       LIMIT ? OFFSET ?`
    )
    .all(...queryParams, limit + 1, offset) as any[];

  const hasMore = rawRows.length > limit;
  const pageRows = hasMore ? rawRows.slice(0, limit) : rawRows;
  const nextCursor = hasMore && pageRows.length > 0 ? encodeBatchCursor(pageRows[pageRows.length - 1]) : null;

  return {
    success: true,
    data: pageRows.map(mapBatchRow),
    page,
    limit,
    total,
    totalPages,
    hasMore,
    nextCursor,
  };
}

async function queryNextToppersBatches(
  category: string,
  q: string,
  pageNum: number,
  limitNum: number,
  cursorRaw?: unknown
) {
  const trimmed = q.trim();
  const isFirstPage = pageNum === 1 && !cursorRaw;

  if (isFirstPage) {
    await ensureInitialNextToppersBatchesLoaded().catch(() => {});
    seedNextToppersFromSnapshotIfEmpty();
  }

  if (trimmed && /^\d{1,10}$/.test(trimmed)) {
    await ensureNextToppersBatchExists(trimmed).catch(() => false);
  }

  return queryBatches(category, q, pageNum, limitNum, cursorRaw);
}

let cachedApp: Express | null = null;
let importsSynced = false;

function runOptionalDirectoryImports(): void {
  if (importsSynced) return;
  importsSynced = true;
  try {
    const importsDir = path.resolve(process.cwd(), 'data/imports');
    if (!fs.existsSync(importsDir)) {
      fs.mkdirSync(importsDir, { recursive: true });
    }
    const syncResult = syncImportsDirectory(importsDir);
    if (syncResult.filesProcessed > 0) {
      console.log(
        `Imported ${syncResult.totals.batchesImported} batches from ${syncResult.filesProcessed} file(s) in data/imports`
      );
    }
  } catch {
    // Ignore read-only filesystem errors on serverless deployments (e.g., Vercel)
  }
}

export function createApiApp(): Express {
  runOptionalDirectoryImports();

  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));

  // --- Public Catalog APIs (Next Toppers source) ---

  app.get('/api/stats', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    seedNextToppersFromSnapshotIfEmpty();
    const batches = (
      db.prepare('SELECT COUNT(*) AS cnt FROM batches WHERE source_provider = ?').get(NT_PROVIDER) as {
        cnt: number;
      }
    ).cnt;
    const subjects = (
      db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM subjects s
           INNER JOIN batches b ON b.id = s.batch_id
           WHERE b.source_provider = ?`
        )
        .get(NT_PROVIDER) as { cnt: number }
    ).cnt;
    const chapters = (
      db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM chapters ch
           INNER JOIN batches b ON b.id = ch.batch_id
           WHERE b.source_provider = ?`
        )
        .get(NT_PROVIDER) as { cnt: number }
    ).cnt;
    const videos = (
      db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM contents c
           INNER JOIN batches b ON b.id = c.batch_id
           WHERE b.source_provider = ? AND c.content_type = 'Lectures'`
        )
        .get(NT_PROVIDER) as { cnt: number }
    ).cnt;
    const notes = (
      db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM contents c
           INNER JOIN batches b ON b.id = c.batch_id
           WHERE b.source_provider = ? AND c.content_type = 'Notes'`
        )
        .get(NT_PROVIDER) as { cnt: number }
    ).cnt;
    const dpps = (
      db
        .prepare(
          `SELECT COUNT(*) AS cnt FROM contents c
           INNER JOIN batches b ON b.id = c.batch_id
           WHERE b.source_provider = ? AND c.content_type = 'Dpps'`
        )
        .get(NT_PROVIDER) as { cnt: number }
    ).cnt;
    const categories = (
      db.prepare('SELECT COUNT(*) AS cnt FROM categories WHERE source_provider = ?').get(NT_PROVIDER) as {
        cnt: number;
      }
    ).cnt;

    res.json({
      success: true,
      data: {
        totalBatches: batches,
        totalSubjects: subjects,
        totalChapters: chapters,
        totalVideos: videos,
        totalNotes: notes,
        totalDpps: dpps,
        totalCategories: categories,
      },
    });
  });

  app.get('/api/categories', async (_req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      await ensureInitialNextToppersBatchesLoaded().catch(() => {});
      seedNextToppersFromSnapshotIfEmpty();
      const rows = db
        .prepare(
          'SELECT id, label, icon, sort_order FROM categories WHERE source_provider = ? ORDER BY sort_order ASC, label ASC'
        )
        .all(NT_PROVIDER) as Array<{ id: string; label: string; icon: string; sort_order: number }>;
      res.json({
        success: true,
        data: rows.map((r) => ({
          id: r.id,
          label: r.label,
          icon: r.icon || 'folder',
          sortOrder: r.sort_order,
        })),
      });
    } catch {
      res.status(500).json({ success: false, message: 'Failed to load categories.' });
    }
  });

  app.get('/api/batches', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      const category = String(req.query.category || 'all');
      const q = String(req.query.q || '');
      const page = parseBoundedInt(req.query.page, 1, 1, 100_000);
      const limit = parseBoundedInt(req.query.limit, 20, 1, 100);
      const payload = await queryNextToppersBatches(category, q, page, limit, req.query.cursor);
      if (category.trim().toLowerCase() === 'all' && !q.trim() && payload.total === 0) {
        res.status(503).json({ success: false, message: 'Batch catalog temporarily unavailable. Please retry.' });
        return;
      }
      res.json(payload);
    } catch {
      res.status(500).json({ success: false, message: 'Failed to load batches.' });
    }
  });

  app.get('/api/batches/search', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      const category = String(req.query.category || 'all');
      const q = String(req.query.q || '');
      const page = parseBoundedInt(req.query.page, 1, 1, 100_000);
      const limit = parseBoundedInt(req.query.limit, 20, 1, 100);
      res.json(await queryNextToppersBatches(category, q, page, limit, req.query.cursor));
    } catch {
      res.status(500).json({ success: false, message: 'Failed to search batches.' });
    }
  });

  app.get('/api/batches/category/:category', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      const category = String(req.params.category || 'all');
      const q = String(req.query.q || '');
      const page = parseBoundedInt(req.query.page, 1, 1, 100_000);
      const limit = parseBoundedInt(req.query.limit, 20, 1, 100);
      res.json(await queryNextToppersBatches(category, q, page, limit, req.query.cursor));
    } catch {
      res.status(500).json({ success: false, message: 'Failed to load category batches.' });
    }
  });

  app.get('/api/batches/:batchId', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    seedNextToppersFromSnapshotIfEmpty();
    const batchId = String(req.params.batchId || '').trim();
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(batchId)) {
      res.status(400).json({ success: false, message: 'Invalid batch ID.' });
      return;
    }
    let row = db
      .prepare('SELECT * FROM batches WHERE id = ? AND source_provider = ?')
      .get(batchId, NT_PROVIDER);
    if (!row) {
      await ensureNextToppersBatchExists(batchId);
      row = db
        .prepare('SELECT * FROM batches WHERE id = ? AND source_provider = ?')
        .get(batchId, NT_PROVIDER);
    }
    if (!row) {
      res.status(404).json({ success: false, message: 'Batch not found.' });
      return;
    }
    res.json({ success: true, data: mapBatchRow(row) });
  });

  app.get('/api/batches/:batchId/subjects', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      seedNextToppersFromSnapshotIfEmpty();
      const batchId = String(req.params.batchId || '').trim();
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(batchId)) {
        res.status(400).json({ success: false, message: 'Invalid batch ID.' });
        return;
      }
      let batch = db
        .prepare('SELECT * FROM batches WHERE id = ? AND source_provider = ?')
        .get(batchId, NT_PROVIDER);
      if (!batch) {
        await ensureNextToppersBatchExists(batchId);
        batch = db
          .prepare('SELECT * FROM batches WHERE id = ? AND source_provider = ?')
          .get(batchId, NT_PROVIDER);
      }
      if (!batch) {
        res.status(404).json({ success: false, message: 'Batch not found.' });
        return;
      }
      await ensureNextToppersSubjectsLoaded(batchId, { backgroundIfCached: true });
      batch =
        db.prepare('SELECT * FROM batches WHERE id = ? AND source_provider = ?').get(batchId, NT_PROVIDER) ||
        batch;

      const rows = db
        .prepare('SELECT * FROM subjects WHERE batch_id = ? ORDER BY sort_order ASC, name ASC')
        .all(batchId) as any[];

      res.json({
        success: true,
        batch: mapBatchRow(batch),
        data: rows.map((r) => ({
          id: r.id,
          _id: r.id,
          subjectId: r.id,
          batchId: r.batch_id,
          name: r.name,
          subject: r.name,
          description: r.description || '',
          image: replacePwMarcoBannerUrl(r.image || ''),
          lectureCount: r.lecture_count ?? 0,
          tagCount: r.tag_count ?? 0,
          icon: r.icon || 'menu_book',
          sourceUrl: r.source_url || '',
          sortOrder: r.sort_order ?? 0,
        })),
      });
    } catch {
      res.status(500).json({ success: false, message: 'Failed to load subjects.' });
    }
  });

  app.get('/api/batches/:batchId/weekly-schedules', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      seedNextToppersFromSnapshotIfEmpty();
      const batchId = String(req.params.batchId || '').trim();
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(batchId)) {
        res.status(400).json({ success: false, message: 'Invalid batch ID.' });
        return;
      }
      let batch = db
        .prepare('SELECT id, title FROM batches WHERE id = ? AND source_provider = ?')
        .get(batchId, NT_PROVIDER) as { id: string; title: string } | undefined;
      if (!batch) {
        await ensureNextToppersBatchExists(batchId);
        batch = db
          .prepare('SELECT id, title FROM batches WHERE id = ? AND source_provider = ?')
          .get(batchId, NT_PROVIDER) as { id: string; title: string } | undefined;
      }
      if (!batch) {
        res.status(404).json({ success: false, message: 'Batch not found.' });
        return;
      }

      const startDate = String(req.query.start_date || '').trim().slice(0, 10);
      const endDate = String(req.query.end_date || '').trim().slice(0, 10);
      const isTodayReq = String(req.query.is_today || '').trim() === '1';
      const forceRefresh = String(req.query.refresh || '').trim() === '1';

      const liveSyncResult = await ensureNextToppersBatchLiveLoaded(batchId, { forceRefresh });
      const todayIst = toIstDayString(Date.now());

      const params: string[] = [batchId, NT_PROVIDER];
      let sql = 'SELECT * FROM live_schedules WHERE batch_id = ? AND source_provider = ?';

      if (isTodayReq || !startDate) {
        sql += ' AND schedule_day = ?';
        params.push(todayIst);
      } else if (startDate && endDate) {
        sql += ' AND schedule_day >= ? AND schedule_day <= ?';
        params.push(startDate, endDate);
      } else {
        sql += ' AND schedule_day = ?';
        params.push(startDate);
      }
      sql +=
        " ORDER BY CASE UPPER(status) WHEN 'LIVE' THEN 0 WHEN 'UPCOMING' THEN 1 WHEN 'COMPLETED' THEN 2 WHEN 'ENDED' THEN 2 ELSE 3 END ASC, schedule_date ASC, sort_order ASC";

      const rows = db.prepare(sql).all(...params) as any[];
      const batchName = batch.title || '';

      res.json({
        success: true,
        batchName,
        todayIst,
        timetableImages: liveSyncResult.timetableImages || [],
        liveUnavailable: !liveSyncResult.ok && rows.length === 0 && (liveSyncResult.timetableImages?.length || 0) === 0,
        rateLimited: liveSyncResult.rateLimited,
        data: rows.map((r) => ({
          id: r.id,
          _id: r.id,
          batchId: r.batch_id,
          batchName,
          name: r.name,
          subjectName: r.subject_name || '',
          teacherName: r.teacher_name || '',
          image: replacePwMarcoBannerUrl(r.image || '/noimage.png') || '/noimage.png',
          duration: r.duration || '',
          date: r.schedule_date,
          status: r.status || 'ENDED',
          destinationUrl: r.destination_url || '',
          videoUrl: r.destination_url || '',
        })),
      });
    } catch {
      res.status(500).json({ success: false, message: 'Failed to load live schedule.' });
    }
  });

  app.get('/api/batches/:batchId/subjects/:subjectId/chapters', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      seedNextToppersFromSnapshotIfEmpty();
      const batchId = String(req.params.batchId || '').trim();
      const subjectId = String(req.params.subjectId || '').trim();
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(batchId) || !/^[a-zA-Z0-9_-]{1,128}$/.test(subjectId)) {
        res.status(400).json({ success: false, message: 'Invalid batch or subject ID.' });
        return;
      }

      const page = parseBoundedInt(req.query.page, 1, 1, 10_000);
      const limit = parseBoundedInt(req.query.limit, 50, 1, 500);
      const offset = (page - 1) * limit;

      if (page === 1) {
        await ensureNextToppersBatchExists(batchId).catch(() => false);
        await ensureNextToppersSubjectsLoaded(batchId, { backgroundIfCached: true });
        await ensureNextToppersChaptersLoaded(batchId, subjectId, { backgroundIfCached: true });
      }

      const subjectRow = db
        .prepare('SELECT * FROM subjects WHERE id = ? AND batch_id = ?')
        .get(subjectId, batchId) as any;

      const totalRow = db
        .prepare('SELECT COUNT(*) AS cnt FROM chapters WHERE batch_id = ? AND subject_id = ?')
        .get(batchId, subjectId) as { cnt: number };

      const totalCount = totalRow?.cnt ?? 0;

      const teacherRows = db
        .prepare(
          `SELECT DISTINCT teacher_name FROM contents
           WHERE batch_id = ? AND subject_id = ? AND content_type = 'Lectures' AND teacher_name != ''
           ORDER BY teacher_name ASC`
        )
        .all(batchId, subjectId) as Array<{ teacher_name: string }>;

      const rows = db
        .prepare(
          `SELECT * FROM chapters
           WHERE batch_id = ? AND subject_id = ?
           ORDER BY sort_order ASC, name ASC
           LIMIT ? OFFSET ?`
        )
        .all(batchId, subjectId, limit, offset) as any[];

      res.json({
        success: true,
        subject: subjectRow
          ? {
              id: subjectRow.id,
              name: subjectRow.name,
              description: subjectRow.description || '',
              sourceUrl: subjectRow.source_url || '',
            }
          : null,
        teachers: teacherRows.map((t) => t.teacher_name),
        data: rows.map((r) => ({
          id: r.id,
          _id: r.id,
          batchId: r.batch_id,
          subjectId: r.subject_id,
          name: r.name,
          chapter: r.name,
          description: r.description || '',
          videoCount: r.video_count ?? 0,
          notescount: r.notes_count ?? 0,
          dppcount: r.dpp_count ?? 0,
          sourceUrl: r.source_url || '',
          sortOrder: r.sort_order ?? 0,
        })),
        paginate: {
          totalCount,
          page,
          limit,
          totalPages: Math.max(1, Math.ceil(totalCount / limit)),
        },
      });
    } catch {
      res.status(500).json({ success: false, message: 'Failed to load chapters.' });
    }
  });

  app.get('/api/batches/:batchId/subjects/:subjectId/lectures', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      seedNextToppersFromSnapshotIfEmpty();
      const batchId = String(req.params.batchId || '').trim();
      const subjectId = String(req.params.subjectId || '').trim();
      if (!/^[a-zA-Z0-9_-]{1,64}$/.test(batchId) || !/^[a-zA-Z0-9_-]{1,128}$/.test(subjectId)) {
        res.status(400).json({ success: false, message: 'Invalid batch or subject ID.' });
        return;
      }

      const skip = parseBoundedInt(req.query.skip, 0, 0, 1_000_000);
      const limit = parseBoundedInt(req.query.limit, 500, 1, 1000);
      const teacherFilter = String(req.query.teacher || '').trim();

      if (skip === 0) {
        await ensureNextToppersBatchExists(batchId).catch(() => false);
        await ensureNextToppersSubjectsLoaded(batchId, { backgroundIfCached: true });
        await ensureNextToppersSubjectAllContentsLoaded(batchId, subjectId, { backgroundIfCached: true });
      }

      const subjectRow = db
        .prepare('SELECT * FROM subjects WHERE id = ? AND batch_id = ?')
        .get(subjectId, batchId) as any;

      const teacherRows = db
        .prepare(
          `SELECT DISTINCT teacher_name FROM contents
           WHERE batch_id = ? AND subject_id = ? AND content_type = 'Lectures' AND teacher_name != ''
           ORDER BY teacher_name ASC`
        )
        .all(batchId, subjectId) as Array<{ teacher_name: string }>;

      const whereSql = teacherFilter
        ? `contents.batch_id = ? AND contents.subject_id = ? AND contents.content_type = 'Lectures' AND contents.teacher_name = ?`
        : `contents.batch_id = ? AND contents.subject_id = ? AND contents.content_type = 'Lectures'`;
      const params = teacherFilter ? [batchId, subjectId, teacherFilter] : [batchId, subjectId];

      const totalRow = db.prepare(`SELECT COUNT(*) AS cnt FROM contents WHERE ${whereSql}`).get(...params) as {
        cnt: number;
      };

      const rows = db
        .prepare(
          `SELECT contents.* FROM contents
           LEFT JOIN chapters ch ON ch.id = contents.chapter_id
           WHERE ${whereSql}
           ORDER BY COALESCE(ch.sort_order, 0) ASC, contents.sort_order ASC, contents.name ASC
           LIMIT ? OFFSET ?`
        )
        .all(...params, limit, skip) as any[];

      res.json({
        success: true,
        subject: subjectRow
          ? {
              id: subjectRow.id,
              name: subjectRow.name,
              description: subjectRow.description || '',
              sourceUrl: subjectRow.source_url || '',
            }
          : null,
        teachers: teacherRows.map((t) => t.teacher_name),
        total: totalRow?.cnt ?? 0,
        data: rows.map((r) => {
          const cleanNotesUrl = isValidNotesUrl(r.notes_url);
          return {
            id: r.id,
            _id: r.id,
            batchId: r.batch_id,
            subjectId: r.subject_id,
            chapterId: r.chapter_id,
            contentType: r.content_type,
            teacherName: r.teacher_name || '',
            name: r.name,
            title: r.name,
            description: r.description || '',
            image: replacePwMarcoBannerUrl(r.image || '/noimage.png') || '/noimage.png',
            duration: r.duration || '',
            date: r.content_date || '',
            destinationUrl: r.destination_url || '',
            videoUrl: r.destination_url || '',
            programId: r.program_id || '',
            sourceSubjectId: r.source_subject_id || '',
            topicId: r.topic_id || '',
            videoId: r.video_id || '',
            typeId: r.type_id || '',
            notes_url: cleanNotesUrl,
            notesUrl: cleanNotesUrl,
            sortOrder: r.sort_order ?? 0,
          };
        }),
      });
    } catch {
      res.status(500).json({ success: false, message: 'Failed to load lectures.' });
    }
  });

  app.get('/api/batches/:batchId/subjects/:subjectId/chapters/:chapterId/contents', async (req, res) => {
    try {
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      seedNextToppersFromSnapshotIfEmpty();
      const batchId = String(req.params.batchId || '').trim();
      const subjectId = String(req.params.subjectId || '').trim();
      const chapterId = String(req.params.chapterId || '').trim();
      if (
        !/^[a-zA-Z0-9_-]{1,64}$/.test(batchId) ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(subjectId) ||
        !/^[a-zA-Z0-9_-]{1,128}$/.test(chapterId)
      ) {
        res.status(400).json({ success: false, message: 'Invalid batch, subject, or chapter ID.' });
        return;
      }

      const skip = parseBoundedInt(req.query.skip, 0, 0, 1_000_000);
      const limit = parseBoundedInt(req.query.limit, 100, 1, 500);
      const contentType = String(req.query.contentType || 'Lectures');
      const teacherFilter = String(req.query.teacher || '').trim();
      const normalizedType = contentType.toLowerCase().includes('note')
        ? 'Notes'
        : contentType.toLowerCase().includes('dpp')
        ? 'Dpps'
        : 'Lectures';

      if (skip === 0) {
        await ensureNextToppersBatchExists(batchId).catch(() => false);
        await ensureNextToppersSubjectsLoaded(batchId, { backgroundIfCached: true });
        await ensureNextToppersChaptersLoaded(batchId, subjectId, { backgroundIfCached: true });
        await ensureNextToppersChapterContentsLoaded(batchId, subjectId, chapterId, {
          backgroundIfCached: true,
        });
      }

      const chapterRow = db
        .prepare('SELECT * FROM chapters WHERE id = ? AND subject_id = ? AND batch_id = ?')
        .get(chapterId, subjectId, batchId) as any;

      const teacherRows = db
        .prepare(
          `SELECT DISTINCT teacher_name FROM contents
           WHERE batch_id = ? AND subject_id = ? AND chapter_id = ? AND content_type = ? AND teacher_name != ''
           ORDER BY teacher_name ASC`
        )
        .all(batchId, subjectId, chapterId, normalizedType) as Array<{
        teacher_name: string;
      }>;
      const teachers = teacherRows.map((t) => t.teacher_name);

      const whereSql = teacherFilter
        ? 'batch_id = ? AND subject_id = ? AND chapter_id = ? AND content_type = ? AND teacher_name = ?'
        : 'batch_id = ? AND subject_id = ? AND chapter_id = ? AND content_type = ?';
      const baseParams = teacherFilter
        ? [batchId, subjectId, chapterId, normalizedType, teacherFilter]
        : [batchId, subjectId, chapterId, normalizedType];

      const totalRow = db.prepare(`SELECT COUNT(*) AS cnt FROM contents WHERE ${whereSql}`).get(...baseParams) as {
        cnt: number;
      };

      const rows = db
        .prepare(
          `SELECT * FROM contents
           WHERE ${whereSql}
           ORDER BY sort_order ASC, name ASC
           LIMIT ? OFFSET ?`
        )
        .all(...baseParams, limit, skip) as any[];

      res.json({
        success: true,
        chapter: chapterRow
          ? {
              id: chapterRow.id,
              name: chapterRow.name,
              description: chapterRow.description || '',
              sourceUrl: chapterRow.source_url || '',
              videoCount: chapterRow.video_count ?? 0,
              notescount: chapterRow.notes_count ?? 0,
              dppcount: chapterRow.dpp_count ?? 0,
            }
          : null,
        teachers,
        total: totalRow?.cnt ?? 0,
        data: rows.map((r) => {
          const isLecture = r.content_type === 'Lectures';
          const isNote = r.content_type === 'Notes';
          const cleanDocUrl = isLecture ? '' : isValidNotesUrl(r.notes_url || r.destination_url);
          const cleanLectureNotesUrl = isLecture ? isValidNotesUrl(r.notes_url) : isNote ? cleanDocUrl : '';
          const cleanDestination = isLecture ? r.destination_url || '' : cleanDocUrl;

          return {
            id: r.id,
            _id: r.id,
            batchId: r.batch_id,
            subjectId: r.subject_id,
            chapterId: r.chapter_id,
            contentType: r.content_type,
            teacherName: r.teacher_name || '',
            name: r.name,
            title: r.name,
            description: r.description || '',
            image: replacePwMarcoBannerUrl(r.image || '/noimage.png') || '/noimage.png',
            duration: r.duration || '',
            date: r.content_date || '',
            destinationUrl: cleanDestination,
            videoUrl: isLecture ? r.destination_url || '' : '',
            pdfUrl: !isLecture ? cleanDocUrl : '',
            programId: isLecture ? r.program_id || '' : '',
            sourceSubjectId: isLecture ? r.source_subject_id || '' : '',
            topicId: isLecture ? r.topic_id || '' : '',
            videoId: isLecture ? r.video_id || '' : '',
            typeId: isLecture ? r.type_id || '' : '',
            notes_url: cleanLectureNotesUrl,
            notesUrl: cleanLectureNotesUrl,
            sortOrder: r.sort_order ?? 0,
          };
        }),
      });
    } catch {
      res.status(500).json({ success: false, message: 'Failed to load chapter contents.' });
    }
  });

  const handleNotifications = (_req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const rows = db.prepare('SELECT * FROM notifications ORDER BY created_at DESC').all() as any[];
    res.json({
      success: true,
      data: rows.map((r) => ({
        id: r.id,
        _id: r.id,
        title: r.title,
        message: r.message || '',
        platform: r.platform || 'FREEKY STUDY',
        image: r.image || '',
        action_button_name: r.action_button_name || '',
        action_button_link: r.action_button_link || '',
        popup: Boolean(r.is_popup),
        createdAt: r.created_at,
      })),
    });
  };
  app.get('/api/notifications', handleNotifications);
  app.get('/api/notificaions', handleNotifications);

  // --- Next Toppers Playback & Document Resolution Endpoints ---

  const extractPlayContext = (req: Request) => ({
    batchId: String(req.query.batchId || '').trim().slice(0, 64),
    subjectId: String(req.query.subjectId || '').trim().slice(0, 128),
    chapterId: String(req.query.chapterId || '').trim().slice(0, 128),
    videoId: String(req.query.videoId || '').trim().slice(0, 128),
  });

  app.get('/api/lectures/:contentId/play-info', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const contentId = String(req.params.contentId || '').trim();
    if (!contentId || contentId.length > 128) {
      res.status(400).json({ success: false, message: 'Invalid lecture ID.' });
      return;
    }

    try {
      const info = await resolveNextToppersPlayInfo(contentId, extractPlayContext(req));
      res.json({
        success: info.available,
        data: info,
      });
    } catch {
      res.status(500).json({
        success: false,
        data: {
          available: false,
          type: 'unavailable',
          title: 'Lecture',
          teacherName: '',
          duration: '',
          thumbnail: '/noimage.png',
          streamUrl: '',
          qualities: [],
          reason: 'Unable to fetch playback details right now.',
        },
      });
    }
  });

  app.get('/api/lectures/:contentId/open', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const contentId = String(req.params.contentId || '').trim();
    if (!contentId || contentId.length > 128) {
      res.status(400).send('Invalid lecture ID.');
      return;
    }

    try {
      const info = await resolveNextToppersPlayInfo(contentId, extractPlayContext(req));
      if (info.available && info.streamUrl) {
        const parsed = new URL(info.streamUrl);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          res.redirect(302, parsed.toString());
          return;
        }
      }
      res.status(404).send(info.reason || 'Lecture playback URL is not available yet.');
    } catch {
      res.status(404).send('Lecture playback URL is not available yet.');
    }
  });

  app.get('/api/contents/:contentId/resolve', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    const contentId = String(req.params.contentId || '').trim();
    if (!contentId || contentId.length > 128) {
      res.status(400).json({ success: false, message: 'Invalid content ID.' });
      return;
    }

    try {
      const info = await resolveNextToppersPlayInfo(contentId, extractPlayContext(req));
      let safeUrl = '';
      if (info.available && info.streamUrl) {
        const parsed = new URL(info.streamUrl);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          safeUrl = parsed.toString();
        }
      }
      res.json({
        success: Boolean(safeUrl),
        url: safeUrl,
        reason: safeUrl ? '' : info.reason || 'Document is currently locked or unavailable from Next Toppers.',
      });
    } catch {
      res.json({
        success: false,
        url: '',
        reason: 'Unable to resolve document URL right now.',
      });
    }
  });

  // --- Silent Background Sync Revision Endpoint ---
  app.get('/api/sync/revision', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.json({
      success: true,
      revision: getSyncRevision(),
    });
  });

  app.use((err: unknown, _req: Request, res: Response, next: (err?: unknown) => void) => {
    if (err instanceof SyntaxError) {
      res.status(400).json({ success: false, message: 'Invalid JSON payload.' });
      return;
    }
    next(err);
  });

  return app;
}

export function getApiApp(): Express {
  if (!cachedApp) {
    cachedApp = createApiApp();
  }
  return cachedApp;
}
