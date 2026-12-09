import fs from 'node:fs';
import path from 'node:path';
import { clearCatalogData, db } from '../src/server/db.ts';
import {
  importCatalogFile,
  syncImportsDirectory,
  type ImportEntityType,
} from '../src/server/importer.ts';

function printHelp() {
  console.log(`
Muftuk Mall Bulk JSON & CSV Importer
------------------------------------
Usage:
  npm run import                           Sync all .json / .csv files in data/imports/
  npm run import -- <file-or-directory>    Import a specific .json/.csv file or folder
  npm run import -- --stats                Show current SQLite catalog counts

Options:
  --type=<auto|batches|subjects|chapters|contents|live|categories|notifications|flat>
  --replace                                Clear existing catalog data before importing
  --force                                  Re-import unchanged files in directory sync
  --stats                                  Print current database statistics
  --help                                   Show this help message

Supported JSON formats:
  1. Source API response: { "success": true, "data": [ { "_id": "...", "title": "...", "exam": [...], "image": "...", ... } ] }
  2. Batches array:       [ { "id": "...", "title": "...", ... } ]
  3. Full catalog export: { "categories": [...], "batches": [...], "subjects": [...], "chapters": [...], "contents": [...], "liveSchedules": [...], "notifications": [...] }

Supported CSV formats (RFC-4180):
  - batches.csv:   id,title,description,category,exam,image,startDate,endDate,price,discountPrice,action,sortOrder
  - subjects.csv:  id,batchId,name,description,image,lectureCount,icon,sortOrder
  - chapters.csv:  id,batchId,subjectId,name,description,videoCount,notescount,dppcount,sortOrder
  - contents.csv:  id,batchId,subjectId,chapterId,contentType,name,description,image,duration,date,destinationUrl,sortOrder
  - live.csv:      id,batchId,name,image,duration,date,status,destinationUrl,sortOrder
  - flat CSV:      batchId,batchTitle,batchCategory,batchImage,subjectName,chapterName,contentType,contentTitle,destinationUrl,thumbnail,duration,date
`);
}

function getStats() {
  const count = (sql: string) => (db.prepare(sql).get() as { cnt: number }).cnt;
  return {
    totalBatches: count('SELECT COUNT(*) AS cnt FROM batches'),
    totalCategories: count('SELECT COUNT(*) AS cnt FROM categories'),
    totalSubjects: count('SELECT COUNT(*) AS cnt FROM subjects'),
    totalChapters: count('SELECT COUNT(*) AS cnt FROM chapters'),
    totalVideos: count("SELECT COUNT(*) AS cnt FROM contents WHERE content_type = 'Lectures'"),
    totalNotes: count("SELECT COUNT(*) AS cnt FROM contents WHERE content_type = 'Notes'"),
    totalDpps: count("SELECT COUNT(*) AS cnt FROM contents WHERE content_type = 'Dpps'"),
    totalLiveSchedules: count('SELECT COUNT(*) AS cnt FROM live_schedules'),
    totalNotifications: count('SELECT COUNT(*) AS cnt FROM notifications'),
  };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    printHelp();
    return;
  }

  if (args.includes('--stats')) {
    console.log(JSON.stringify({ success: true, stats: getStats() }, null, 2));
    return;
  }

  const force = args.includes('--force');
  const replace = args.includes('--replace');
  const typeArg = args.find((a) => a.startsWith('--type='));
  const entityType = (typeArg ? typeArg.split('=')[1] : 'auto') as ImportEntityType;
  const target = args.find((a) => !a.startsWith('-'));

  if (replace) {
    clearCatalogData();
  }

  const startedAt = Date.now();

  if (!target) {
    const dirResult = syncImportsDirectory(path.resolve(process.cwd(), 'data/imports'), force);
    console.log(
      JSON.stringify(
        {
          success: true,
          mode: 'directory-sync',
          directory: 'data/imports',
          elapsedMs: Date.now() - startedAt,
          ...dirResult,
          stats: getStats(),
        },
        null,
        2
      )
    );
    return;
  }

  const resolved = path.resolve(process.cwd(), target);
  if (!fs.existsSync(resolved)) {
    console.error(`Import path not found: ${resolved}`);
    process.exit(1);
  }

  const stat = fs.statSync(resolved);
  if (stat.isDirectory()) {
    const dirResult = syncImportsDirectory(resolved, force);
    console.log(
      JSON.stringify(
        {
          success: true,
          mode: 'directory-sync',
          directory: resolved,
          elapsedMs: Date.now() - startedAt,
          ...dirResult,
          stats: getStats(),
        },
        null,
        2
      )
    );
    return;
  }

  const { summary } = importCatalogFile(resolved, { type: entityType, syncCounts: true });
  console.log(
    JSON.stringify(
      {
        success: true,
        mode: 'single-file',
        file: resolved,
        elapsedMs: Date.now() - startedAt,
        summary,
        stats: getStats(),
      },
      null,
      2
    )
  );
}

main().catch((err) => {
  console.error('Bulk import failed:', err?.message || err);
  process.exit(1);
});
