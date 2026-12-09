import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseCsvText } from './csv.ts';
import {
  bulkImportCatalog,
  db,
  slugifyCategory,
  type BulkImportSummary,
} from './db.ts';

export type ImportEntityType =
  | 'auto'
  | 'batches'
  | 'subjects'
  | 'chapters'
  | 'contents'
  | 'live'
  | 'categories'
  | 'notifications'
  | 'flat';

function pick(row: Record<string, string>, keys: string[]): string {
  for (const k of keys) {
    if (row[k] !== undefined && row[k] !== '') return row[k];
  }
  return '';
}

function stableId(prefix: string, ...parts: string[]): string {
  const hash = crypto.createHash('sha1').update(parts.join('::')).digest('hex').slice(0, 16);
  return `${prefix}_${hash}`;
}

export function detectCsvType(headers: string[], fileName = ''): Exclude<ImportEntityType, 'auto'> {
  const set = new Set(headers);
  const base = path.basename(fileName).toLowerCase();

  if (set.has('chapter_name') || set.has('subject_name') || (set.has('batch_title') && (set.has('destination_url') || set.has('lecture_title')))) {
    return 'flat';
  }
  if (set.has('chapter_id') && (set.has('content_type') || set.has('destination_url') || set.has('video_url') || set.has('pdf_url'))) {
    return 'contents';
  }
  if (set.has('subject_id') && (set.has('chapter') || set.has('chapter_id') || base.includes('chapter'))) {
    return 'chapters';
  }
  if (set.has('batch_id') && (set.has('subject') || set.has('lecture_count') || base.includes('subject'))) {
    return 'subjects';
  }
  if (set.has('batch_id') && (set.has('schedule_date') || set.has('status') || base.includes('live'))) {
    return 'live';
  }
  if ((set.has('label') && !set.has('title')) || base.includes('categor')) {
    return 'categories';
  }
  if (set.has('message') && (set.has('platform') || set.has('action_button_link') || base.includes('notif'))) {
    return 'notifications';
  }
  return 'batches';
}

export function convertCsvToCatalogPayload(
  csvText: string,
  explicitType: ImportEntityType = 'auto',
  fileName = ''
): Record<string, unknown> {
  const { headers, rows } = parseCsvText(csvText);
  if (rows.length === 0) {
    return { batches: [] };
  }

  const resolvedType = explicitType === 'auto' ? detectCsvType(headers, fileName) : explicitType;

  if (resolvedType === 'categories') {
    return {
      categories: rows.map((r, idx) => {
        const label = pick(r, ['label', 'name', 'category', 'title']);
        return {
          id: pick(r, ['id', 'category_id']) || label,
          label,
          icon: pick(r, ['icon']) || 'folder',
          sortOrder: Number(pick(r, ['sort_order', 'sortorder', 'order'])) || idx,
        };
      }),
    };
  }

  if (resolvedType === 'subjects') {
    return {
      subjects: rows.map((r, idx) => ({
        id: pick(r, ['id', 'subject_id']),
        batchId: pick(r, ['batch_id', 'batchid']),
        name: pick(r, ['name', 'subject', 'title']),
        description: pick(r, ['description', 'desc']),
        image: pick(r, ['image', 'thumbnail', 'icon_url']),
        lectureCount: Number(pick(r, ['lecture_count', 'lecturecount', 'lectures'])) || 0,
        tagCount: Number(pick(r, ['tag_count', 'tagcount'])) || 0,
        icon: pick(r, ['icon']) || 'menu_book',
        sortOrder: Number(pick(r, ['sort_order', 'sortorder', 'displayorder', 'display_order', 'order'])) || idx,
      })),
    };
  }

  if (resolvedType === 'chapters') {
    return {
      chapters: rows.map((r, idx) => ({
        id: pick(r, ['id', 'chapter_id']),
        batchId: pick(r, ['batch_id', 'batchid']),
        subjectId: pick(r, ['subject_id', 'subjectid']),
        name: pick(r, ['name', 'chapter', 'title']),
        description: pick(r, ['description', 'desc']),
        videoCount: Number(pick(r, ['video_count', 'videocount', 'videos'])) || 0,
        notescount: Number(pick(r, ['notes_count', 'notescount', 'notes'])) || 0,
        dppcount: Number(pick(r, ['dpp_count', 'dppcount', 'exercises', 'dpps'])) || 0,
        sortOrder: Number(pick(r, ['sort_order', 'sortorder', 'displayorder', 'display_order', 'order'])) || idx,
      })),
    };
  }

  if (resolvedType === 'contents') {
    return {
      contents: rows.map((r, idx) => ({
        id: pick(r, ['id', 'content_id', 'lecture_id', 'note_id', 'dpp_id']),
        batchId: pick(r, ['batch_id', 'batchid']),
        batchTitle: pick(r, ['batch_title', 'batch_name']),
        subjectId: pick(r, ['subject_id', 'subjectid']),
        subjectName: pick(r, ['subject_name', 'subject']),
        chapterId: pick(r, ['chapter_id', 'chapterid']),
        chapterName: pick(r, ['chapter_name', 'chapter']),
        contentType: pick(r, ['content_type', 'contenttype', 'type']) || 'Lectures',
        teacherName: pick(r, ['teacher_name', 'teacher', 'faculty_name', 'faculty', 'instructor']),
        name: pick(r, ['name', 'title', 'lecture_title', 'topic']),
        description: pick(r, ['description', 'desc']),
        image: pick(r, ['image', 'thumbnail']),
        duration: pick(r, ['duration']),
        date: pick(r, ['date', 'content_date', 'start_time']),
        destinationUrl: pick(r, ['destination_url', 'video_url', 'pdf_url', 'url', 'link']),
        notesUrl: pick(r, ['notes_url', 'notesurl']),
        sortOrder: Number(pick(r, ['sort_order', 'sortorder', 'displayorder', 'display_order', 'order'])) || idx,
      })),
    };
  }

  if (resolvedType === 'live') {
    return {
      liveSchedules: rows.map((r, idx) => ({
        id: pick(r, ['id', 'live_id']),
        batchId: pick(r, ['batch_id', 'batchid']),
        name: pick(r, ['name', 'title', 'topic']),
        image: pick(r, ['image', 'thumbnail']),
        duration: pick(r, ['duration']),
        date: pick(r, ['date', 'schedule_date', 'start_time']),
        status: pick(r, ['status']) || 'COMPLETED',
        destinationUrl: pick(r, ['destination_url', 'video_url', 'url', 'link']),
        sortOrder: Number(pick(r, ['sort_order', 'sortorder', 'order'])) || idx,
      })),
    };
  }

  if (resolvedType === 'notifications') {
    return {
      notifications: rows.map((r) => ({
        id: pick(r, ['id']),
        title: pick(r, ['title', 'name']),
        message: pick(r, ['message', 'body', 'description']),
        platform: pick(r, ['platform']) || 'pw.muftukmall.in',
        image: pick(r, ['image', 'thumbnail']),
        actionButtonName: pick(r, ['action_button_name', 'action_label', 'button_text']),
        actionButtonLink: pick(r, ['action_button_link', 'action_url', 'url', 'link']),
        createdAt: pick(r, ['created_at', 'date']),
      })),
    };
  }

  if (resolvedType === 'flat') {
    const batchMap = new Map<string, any>();
    const subjectMap = new Map<string, any>();
    const chapterMap = new Map<string, any>();
    const contents: any[] = [];

    const findExistingBatch = db.prepare('SELECT id FROM batches WHERE id = ? OR LOWER(TRIM(title)) = LOWER(TRIM(?)) LIMIT 1');
    const findExistingSubject = db.prepare('SELECT id FROM subjects WHERE batch_id = ? AND (id = ? OR LOWER(TRIM(name)) = LOWER(TRIM(?))) LIMIT 1');
    const findExistingChapter = db.prepare('SELECT id FROM chapters WHERE batch_id = ? AND subject_id = ? AND (id = ? OR LOWER(TRIM(name)) = LOWER(TRIM(?))) LIMIT 1');

    rows.forEach((r, idx) => {
      const batchTitle = pick(r, ['batch_title', 'batch_name', 'title']);
      const rawBatchId = pick(r, ['batch_id', 'batchid']);
      const matchedBatch = findExistingBatch.get(rawBatchId || '', batchTitle || '') as { id: string } | undefined;
      const batchId = matchedBatch?.id || rawBatchId || (batchTitle ? stableId('batch', batchTitle) : '');
      if (!batchId) return;

      if (!matchedBatch && !batchMap.has(batchId)) {
        const examStr = pick(r, ['exam', 'exams', 'batch_category', 'category']);
        const exams = examStr
          ? examStr
              .split(/[|,]/)
              .map((s) => s.trim())
              .filter(Boolean)
          : [];
        batchMap.set(batchId, {
          id: batchId,
          title: batchTitle || batchId,
          description: pick(r, ['batch_description', 'description']),
          category: pick(r, ['batch_category', 'category']) || (exams[0] ? slugifyCategory(exams[0]) : 'all'),
          exam: exams,
          image: pick(r, ['batch_image', 'batch_thumbnail', 'image', 'thumbnail']),
          startDate: pick(r, ['start_date', 'starts', 'start']),
          endDate: pick(r, ['end_date', 'ends', 'end']),
          price: pick(r, ['price']) || 'FREE',
          discountPrice: pick(r, ['discount_price', 'price']) || 'FREE',
          action: pick(r, ['action', 'action_label']) || 'Enroll Free',
          sortOrder: Number(pick(r, ['batch_order', 'sort_order', 'order'])) || batchMap.size,
        });
      }

      const subjectName = pick(r, ['subject_name', 'subject']);
      const rawSubjectId = pick(r, ['subject_id', 'subjectid']);
      const matchedSubject = findExistingSubject.get(batchId, rawSubjectId || '', subjectName || '') as { id: string } | undefined;
      const subjectId = matchedSubject?.id || rawSubjectId || (subjectName ? stableId('sub', batchId, subjectName) : '');
      if (subjectId && !matchedSubject && !subjectMap.has(subjectId)) {
        subjectMap.set(subjectId, {
          id: subjectId,
          batchId,
          name: subjectName || subjectId,
          image: pick(r, ['subject_image']),
          sortOrder: Number(pick(r, ['subject_order'])) || subjectMap.size,
        });
      }

      const chapterName = pick(r, ['chapter_name', 'chapter']) || (subjectId ? 'All Lectures' : '');
      const rawChapterId = pick(r, ['chapter_id', 'chapterid']);
      const matchedChapter = subjectId
        ? (findExistingChapter.get(batchId, subjectId, rawChapterId || '', chapterName || '') as { id: string } | undefined)
        : undefined;
      const chapterId =
        matchedChapter?.id ||
        rawChapterId ||
        (subjectId ? (chapterName === 'All Lectures' ? `${subjectId}_general` : stableId('ch', batchId, subjectId, chapterName)) : '');
      if (subjectId && chapterId && !matchedChapter && !chapterMap.has(chapterId)) {
        chapterMap.set(chapterId, {
          id: chapterId,
          batchId,
          subjectId,
          name: chapterName || chapterId,
          sortOrder: Number(pick(r, ['chapter_order'])) || chapterMap.size,
        });
      }

      const contentTitle = pick(r, ['content_title', 'content_name', 'lecture_title', 'name', 'topic']);
      const teacherName = pick(r, ['teacher_name', 'teacher', 'faculty_name', 'faculty', 'instructor']);
      const destinationUrl = pick(r, ['destination_url', 'video_url', 'pdf_url', 'url', 'link']);
      if (subjectId && chapterId && (contentTitle || destinationUrl)) {
        const contentType = pick(r, ['content_type', 'type']) || 'Lectures';
        const contentId =
          pick(r, ['content_id', 'id']) ||
          stableId('cnt', batchId, subjectId, chapterId, teacherName.toLowerCase(), contentType, contentTitle, String(idx));
        contents.push({
          id: contentId,
          batchId,
          subjectId,
          chapterId,
          contentType,
          teacherName,
          name: contentTitle || `Item ${idx + 1}`,
          description: pick(r, ['content_description', 'description']),
          image: pick(r, ['content_image', 'thumbnail', 'image']),
          duration: pick(r, ['duration']),
          date: pick(r, ['date', 'content_date']),
          destinationUrl,
          notesUrl: pick(r, ['notes_url', 'notesurl']),
          sortOrder: Number(pick(r, ['content_order', 'sort_order', 'order'])) || idx,
        });
      }
    });

    return {
      batches: Array.from(batchMap.values()),
      subjects: Array.from(subjectMap.values()),
      chapters: Array.from(chapterMap.values()),
      contents,
    };
  }

  // Default: batches CSV
  return {
    batches: rows.map((r, idx) => {
      const title = pick(r, ['title', 'name', 'batch_title', 'batch_name']);
      const examRaw = pick(r, ['exam', 'exams', 'tags']);
      const exam = examRaw
        ? examRaw
            .split(/[|,]/)
            .map((s) => s.trim())
            .filter(Boolean)
        : [];
      const cat = pick(r, ['category']) || (exam[0] ? slugifyCategory(exam[0]) : 'all');
      return {
        id: pick(r, ['id', 'batch_id', 'batchid', '_id']) || (title ? stableId('batch', title, String(idx)) : undefined),
        title,
        description: pick(r, ['description', 'desc']),
        category: cat,
        exam,
        image: pick(r, ['image', 'thumbnail', 'preview_image', 'banner']),
        startDate: pick(r, ['start_date', 'startdate', 'starts', 'start']),
        endDate: pick(r, ['end_date', 'enddate', 'ends', 'end']),
        price: pick(r, ['price']) || 'FREE',
        discountPrice: pick(r, ['discount_price', 'discountprice', 'price']) || 'FREE',
        action: pick(r, ['action', 'action_label']) || 'Enroll Free',
        sortOrder: Number(pick(r, ['sort_order', 'sortorder', 'order'])) || idx,
      };
    }),
  };
}

export function syncAllDerivedCounts(): void {
  db.exec(`
    UPDATE chapters SET
      video_count = COALESCE((SELECT SUM(CASE WHEN content_type = 'Lectures' THEN 1 ELSE 0 END) FROM contents WHERE contents.chapter_id = chapters.id), video_count),
      notes_count = COALESCE((SELECT SUM(CASE WHEN content_type = 'Notes' THEN 1 ELSE 0 END) FROM contents WHERE contents.chapter_id = chapters.id), notes_count),
      dpp_count = COALESCE((SELECT SUM(CASE WHEN content_type = 'Dpps' THEN 1 ELSE 0 END) FROM contents WHERE contents.chapter_id = chapters.id), dpp_count)
    WHERE EXISTS (SELECT 1 FROM contents WHERE contents.chapter_id = chapters.id);

    UPDATE subjects SET
      lecture_count = COALESCE((SELECT COUNT(*) FROM contents WHERE contents.subject_id = subjects.id AND contents.content_type = 'Lectures'), lecture_count)
    WHERE EXISTS (SELECT 1 FROM contents WHERE contents.subject_id = subjects.id AND contents.content_type = 'Lectures');
  `);
}

export function importCatalogFile(
  filePath: string,
  options: { type?: ImportEntityType; syncCounts?: boolean } = {}
): { summary: BulkImportSummary; sha256: string } {
  const absPath = path.resolve(filePath);
  const ext = path.extname(absPath).toLowerCase();
  const content = fs.readFileSync(absPath, 'utf8');
  const sha256 = crypto.createHash('sha256').update(content).digest('hex');

  let payload: unknown;
  if (ext === '.json') {
    payload = JSON.parse(content);
  } else if (ext === '.csv') {
    payload = convertCsvToCatalogPayload(content, options.type || 'auto', absPath);
  } else {
    throw new Error(`Unsupported file extension "${ext}". Only .json and .csv files are supported.`);
  }

  const summary = bulkImportCatalog(payload);
  if (options.syncCounts !== false) {
    syncAllDerivedCounts();
  }

  return { summary, sha256 };
}

const IMPORT_ORDER_PREFIXES = [
  'categories',
  'batches',
  'subjects',
  'chapters',
  'contents',
  'live',
  'notifications',
  'catalog',
];

function sortImportFilenames(files: string[]): string[] {
  return [...files].sort((a, b) => {
    const la = a.toLowerCase();
    const lb = b.toLowerCase();
    const ia = IMPORT_ORDER_PREFIXES.findIndex((p) => la.includes(p));
    const ib = IMPORT_ORDER_PREFIXES.findIndex((p) => lb.includes(p));
    const rankA = ia === -1 ? 99 : ia;
    const rankB = ib === -1 ? 99 : ib;
    if (rankA !== rankB) return rankA - rankB;
    return la.localeCompare(lb);
  });
}

export interface DirectorySyncResult {
  filesProcessed: number;
  filesSkipped: number;
  totals: BulkImportSummary;
}

export function syncImportsDirectory(
  dirPath = path.resolve(process.cwd(), 'data/imports'),
  force = false
): DirectorySyncResult {
  const totals: BulkImportSummary = {
    batchesImported: 0,
    subjectsImported: 0,
    chaptersImported: 0,
    contentsImported: 0,
    categoriesImported: 0,
    liveSchedulesImported: 0,
    notificationsImported: 0,
  };

  if (!fs.existsSync(dirPath)) {
    return { filesProcessed: 0, filesSkipped: 0, totals };
  }

  const candidates = sortImportFilenames(
    fs
      .readdirSync(dirPath, { withFileTypes: true })
      .filter((d) => d.isFile() && /\.(json|csv)$/i.test(d.name))
      .map((d) => d.name)
  );

  let filesProcessed = 0;
  let filesSkipped = 0;

  const getHistory = db.prepare('SELECT sha256 FROM import_history WHERE file_name = ?');
  const saveHistory = db.prepare(`
    INSERT INTO import_history (file_name, sha256, imported_at, summary_json)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(file_name) DO UPDATE SET
      sha256 = excluded.sha256,
      imported_at = excluded.imported_at,
      summary_json = excluded.summary_json
  `);

  for (const fileName of candidates) {
    const fullPath = path.join(dirPath, fileName);
    const content = fs.readFileSync(fullPath, 'utf8');
    const sha256 = crypto.createHash('sha256').update(content).digest('hex');
    const prev = getHistory.get(fileName) as { sha256: string } | undefined;

    if (!force && prev?.sha256 === sha256) {
      filesSkipped += 1;
      continue;
    }

    const { summary } = importCatalogFile(fullPath, { syncCounts: false });
    saveHistory.run(fileName, sha256, Date.now(), JSON.stringify(summary));

    totals.batchesImported += summary.batchesImported;
    totals.subjectsImported += summary.subjectsImported;
    totals.chaptersImported += summary.chaptersImported;
    totals.contentsImported += summary.contentsImported;
    totals.categoriesImported += summary.categoriesImported;
    totals.liveSchedulesImported += summary.liveSchedulesImported;
    totals.notificationsImported += summary.notificationsImported;
    filesProcessed += 1;
  }

  if (filesProcessed > 0) {
    syncAllDerivedCounts();
  }

  return { filesProcessed, filesSkipped, totals };
}
