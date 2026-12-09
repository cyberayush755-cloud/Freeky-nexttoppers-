import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

function canWriteDirectory(dirPath: string): boolean {
  try {
    fs.mkdirSync(dirPath, { recursive: true });
    fs.accessSync(dirPath, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function resolveDatabasePath(): string {
  const localDataDir = path.resolve(process.cwd(), 'data');
  const localDbPath = path.join(localDataDir, 'muftukmall.db');
  const isServerless = Boolean(process.env.VERCEL || process.env.VERCEL_ENV || process.env.AWS_LAMBDA_FUNCTION_NAME);

  if (!isServerless && canWriteDirectory(localDataDir)) {
    return localDbPath;
  }

  const tmpDataDir = path.join(os.tmpdir(), 'freeky-data');
  fs.mkdirSync(tmpDataDir, { recursive: true });
  const tmpDbPath = path.join(tmpDataDir, 'muftukmall.db');

  let needsCopy = !fs.existsSync(tmpDbPath);
  if (!needsCopy) {
    try {
      needsCopy = fs.statSync(tmpDbPath).size < 100_000;
    } catch {
      needsCopy = true;
    }
  }

  if (needsCopy) {
    const candidateSources = [
      localDbPath,
      path.resolve('/var/task/data/muftukmall.db'),
      path.resolve(import.meta.dirname, '../../data/muftukmall.db'),
      path.resolve(import.meta.dirname, '../data/muftukmall.db'),
    ];
    for (const src of candidateSources) {
      if (fs.existsSync(src)) {
        const stagingPath = `${tmpDbPath}.${process.pid}.${Date.now()}.tmp`;
        try {
          fs.copyFileSync(src, stagingPath);
          fs.renameSync(stagingPath, tmpDbPath);
          break;
        } catch {
          try {
            if (fs.existsSync(stagingPath)) fs.unlinkSync(stagingPath);
          } catch {
            // Ignore cleanup failure
          }
        }
      }
    }
  }

  return tmpDbPath;
}

const IS_SERVERLESS = Boolean(process.env.VERCEL || process.env.VERCEL_ENV || process.env.AWS_LAMBDA_FUNCTION_NAME);
const DB_PATH = resolveDatabasePath();
export const db = new DatabaseSync(DB_PATH);

db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA journal_mode = DELETE;');
db.exec('PRAGMA foreign_keys = ON;');
db.exec(IS_SERVERLESS ? 'PRAGMA synchronous = NORMAL;' : 'PRAGMA synchronous = FULL;');

export const FREEKY_STUDY_BANNER_PATH =
  '/assets/aistudio/file_00000000957481faad4563203b4d3e86_bc7bb6b0.png';

export function isOldPwMarcoBannerUrl(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  const lower = raw.trim().toLowerCase();
  if (!lower) return false;
  return (
    lower.includes('8d1c8211a64b48d531d3d091') ||
    lower.includes('yt0v1fcc') ||
    lower.includes('pw-marco') ||
    lower.includes('pwmarco') ||
    lower.includes('official_marco')
  );
}

export function replacePwMarcoBannerUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  return isOldPwMarcoBannerUrl(trimmed) ? FREEKY_STUDY_BANNER_PATH : trimmed;
}

db.exec(`
  CREATE TABLE IF NOT EXISTS categories (
    id TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT 'folder',
    sort_order INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS batches (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    category TEXT NOT NULL DEFAULT 'all',
    exam_json TEXT NOT NULL DEFAULT '[]',
    image TEXT NOT NULL DEFAULT '/noimage.png',
    start_date TEXT NOT NULL DEFAULT '',
    end_date TEXT NOT NULL DEFAULT '',
    price TEXT NOT NULL DEFAULT 'FREE',
    discount_price TEXT NOT NULL DEFAULT 'FREE',
    action_label TEXT NOT NULL DEFAULT 'Enroll Free',
    sort_order INTEGER NOT NULL DEFAULT 0,
    marco_synced INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT 0
  );

  CREATE INDEX IF NOT EXISTS idx_batches_sort ON batches(sort_order ASC, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_batches_category ON batches(category);
  CREATE INDEX IF NOT EXISTS idx_batches_title ON batches(title);

  CREATE TABLE IF NOT EXISTS subjects (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL,
    batch_subject_id TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    image TEXT NOT NULL DEFAULT '',
    lecture_count INTEGER NOT NULL DEFAULT 0,
    tag_count INTEGER NOT NULL DEFAULT 0,
    icon TEXT NOT NULL DEFAULT 'menu_book',
    source_url TEXT NOT NULL DEFAULT '',
    teachers_json TEXT NOT NULL DEFAULT '[]',
    sort_order INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_subjects_batch ON subjects(batch_id, sort_order ASC);

  CREATE TABLE IF NOT EXISTS batch_subject_sync (
    batch_id TEXT PRIMARY KEY,
    subject_count INTEGER NOT NULL DEFAULT 0,
    source_provider TEXT NOT NULL DEFAULT '',
    checked_at INTEGER NOT NULL,
    FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS chapters (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    video_count INTEGER NOT NULL DEFAULT 0,
    notes_count INTEGER NOT NULL DEFAULT 0,
    dpp_count INTEGER NOT NULL DEFAULT 0,
    source_url TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE CASCADE,
    FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_chapters_subject ON chapters(batch_id, subject_id, sort_order ASC);

  CREATE TABLE IF NOT EXISTS subject_chapter_sync (
    subject_id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL,
    chapter_count INTEGER NOT NULL DEFAULT 0,
    source_provider TEXT NOT NULL DEFAULT '',
    checked_at INTEGER NOT NULL,
    FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE CASCADE,
    FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS contents (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    chapter_id TEXT NOT NULL,
    content_type TEXT NOT NULL,
    teacher_name TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    image TEXT NOT NULL DEFAULT '/noimage.png',
    duration TEXT NOT NULL DEFAULT '',
    content_date TEXT NOT NULL DEFAULT '',
    destination_url TEXT NOT NULL DEFAULT '',
    notes_url TEXT NOT NULL DEFAULT '',
    program_id TEXT NOT NULL DEFAULT '',
    source_subject_id TEXT NOT NULL DEFAULT '',
    topic_id TEXT NOT NULL DEFAULT '',
    video_id TEXT NOT NULL DEFAULT '',
    type_id TEXT NOT NULL DEFAULT '',
    video_url TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE CASCADE,
    FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE,
    FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_contents_lookup ON contents(batch_id, subject_id, chapter_id, content_type, sort_order ASC);

  CREATE TABLE IF NOT EXISTS chapter_content_sync (
    chapter_id TEXT PRIMARY KEY,
    subject_id TEXT NOT NULL,
    batch_id TEXT NOT NULL,
    item_count INTEGER NOT NULL DEFAULT 0,
    source_provider TEXT NOT NULL DEFAULT '',
    checked_at INTEGER NOT NULL,
    FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE CASCADE,
    FOREIGN KEY (subject_id) REFERENCES subjects(id) ON DELETE CASCADE,
    FOREIGN KEY (chapter_id) REFERENCES chapters(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS vidcloud_token_cache (
    id TEXT PRIMARY KEY,
    access_token TEXT NOT NULL,
    fetched_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS live_schedules (
    id TEXT PRIMARY KEY,
    batch_id TEXT NOT NULL,
    name TEXT NOT NULL,
    subject_name TEXT NOT NULL DEFAULT '',
    teacher_name TEXT NOT NULL DEFAULT '',
    image TEXT NOT NULL DEFAULT '/noimage.png',
    duration TEXT NOT NULL DEFAULT '',
    schedule_date TEXT NOT NULL,
    schedule_day TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'COMPLETED',
    destination_url TEXT NOT NULL DEFAULT '',
    source_provider TEXT NOT NULL DEFAULT '',
    sort_order INTEGER NOT NULL DEFAULT 0,
    FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_live_batch_date ON live_schedules(batch_id, schedule_date);

  CREATE TABLE IF NOT EXISTS batch_live_sync (
    batch_id TEXT PRIMARY KEY,
    item_count INTEGER NOT NULL DEFAULT 0,
    source_day TEXT NOT NULL DEFAULT '',
    source_provider TEXT NOT NULL DEFAULT '',
    checked_at INTEGER NOT NULL,
    FOREIGN KEY (batch_id) REFERENCES batches(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    message TEXT NOT NULL DEFAULT '',
    platform TEXT NOT NULL DEFAULT 'pw.muftukmall.in',
    image TEXT NOT NULL DEFAULT '',
    action_button_name TEXT NOT NULL DEFAULT '',
    action_button_link TEXT NOT NULL DEFAULT '',
    is_popup INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS import_history (
    file_name TEXT PRIMARY KEY,
    sha256 TEXT NOT NULL,
    imported_at INTEGER NOT NULL,
    summary_json TEXT NOT NULL DEFAULT '{}'
  );

  CREATE TABLE IF NOT EXISTS sync_state (
    id TEXT PRIMARY KEY,
    last_attempt_at INTEGER NOT NULL DEFAULT 0,
    last_success_at INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'idle',
    last_error TEXT NOT NULL DEFAULT '',
    source_available INTEGER NOT NULL DEFAULT 1,
    revision INTEGER NOT NULL DEFAULT 0,
    total_runs INTEGER NOT NULL DEFAULT 0,
    new_batches_count INTEGER NOT NULL DEFAULT 0,
    new_subjects_count INTEGER NOT NULL DEFAULT 0,
    new_chapters_count INTEGER NOT NULL DEFAULT 0,
    new_contents_count INTEGER NOT NULL DEFAULT 0
  );

  INSERT OR IGNORE INTO sync_state (id, last_attempt_at, last_success_at, status, source_available, revision)
  VALUES ('auto_sync', 0, 0, 'idle', 1, 0);

  DROP TABLE IF EXISTS admin_config;
`);

{
  const cols = db.prepare(`PRAGMA table_info(subjects)`).all() as Array<{ name: string }>;
  if (!cols.some((c) => c.name === 'batch_subject_id')) {
    db.exec(`ALTER TABLE subjects ADD COLUMN batch_subject_id TEXT NOT NULL DEFAULT '';`);
  }
  if (!cols.some((c) => c.name === 'source_url')) {
    db.exec(`ALTER TABLE subjects ADD COLUMN source_url TEXT NOT NULL DEFAULT '';`);
  }
  if (!cols.some((c) => c.name === 'teachers_json')) {
    db.exec(`ALTER TABLE subjects ADD COLUMN teachers_json TEXT NOT NULL DEFAULT '[]';`);
  }
  const chCols = db.prepare(`PRAGMA table_info(chapters)`).all() as Array<{ name: string }>;
  if (!chCols.some((c) => c.name === 'source_url')) {
    db.exec(`ALTER TABLE chapters ADD COLUMN source_url TEXT NOT NULL DEFAULT '';`);
  }
  const cntCols = db.prepare(`PRAGMA table_info(contents)`).all() as Array<{ name: string }>;
  if (!cntCols.some((c) => c.name === 'teacher_name')) {
    db.exec(`ALTER TABLE contents ADD COLUMN teacher_name TEXT NOT NULL DEFAULT '';`);
  }
  const addedNotesUrlCol = !cntCols.some((c) => c.name === 'notes_url');
  if (addedNotesUrlCol) {
    db.exec(`ALTER TABLE contents ADD COLUMN notes_url TEXT NOT NULL DEFAULT '';`);
    // Mark previously synced chapters for one-time re-evaluation so publicly accessible Notes URLs can be recovered
    db.exec(`UPDATE chapter_content_sync SET checked_at = 0;`);
  }
  for (const metaCol of ['program_id', 'source_subject_id', 'topic_id', 'video_id', 'type_id', 'video_url']) {
    if (!cntCols.some((c) => c.name === metaCol)) {
      db.exec(`ALTER TABLE contents ADD COLUMN ${metaCol} TEXT NOT NULL DEFAULT '';`);
    }
  }
  const bssCols = db.prepare(`PRAGMA table_info(batch_subject_sync)`).all() as Array<{ name: string }>;
  if (!bssCols.some((c) => c.name === 'source_provider')) {
    db.exec(`ALTER TABLE batch_subject_sync ADD COLUMN source_provider TEXT NOT NULL DEFAULT '';`);
  }
  const scsCols = db.prepare(`PRAGMA table_info(subject_chapter_sync)`).all() as Array<{ name: string }>;
  if (!scsCols.some((c) => c.name === 'source_provider')) {
    db.exec(`ALTER TABLE subject_chapter_sync ADD COLUMN source_provider TEXT NOT NULL DEFAULT '';`);
  }
  const ccsCols = db.prepare(`PRAGMA table_info(chapter_content_sync)`).all() as Array<{ name: string }>;
  if (!ccsCols.some((c) => c.name === 'source_provider')) {
    db.exec(`ALTER TABLE chapter_content_sync ADD COLUMN source_provider TEXT NOT NULL DEFAULT '';`);
  }
  const syncCols = db.prepare(`PRAGMA table_info(sync_state)`).all() as Array<{ name: string }>;
  if (!syncCols.some((c) => c.name === 'catalog_page')) {
    db.exec(`ALTER TABLE sync_state ADD COLUMN catalog_page INTEGER NOT NULL DEFAULT 1;`);
  }
  const batchCols = db.prepare(`PRAGMA table_info(batches)`).all() as Array<{ name: string }>;
  if (!batchCols.some((c) => c.name === 'marco_synced')) {
    db.exec(`ALTER TABLE batches ADD COLUMN marco_synced INTEGER NOT NULL DEFAULT 0;`);
    db.exec(`UPDATE sync_state SET catalog_page = 1 WHERE id = 'auto_sync';`);
  }
  if (!batchCols.some((c) => c.name === 'source_provider')) {
    db.exec(`ALTER TABLE batches ADD COLUMN source_provider TEXT NOT NULL DEFAULT 'pwmarco';`);
  }
  if (!batchCols.some((c) => c.name === 'timetable_json')) {
    db.exec(`ALTER TABLE batches ADD COLUMN timetable_json TEXT NOT NULL DEFAULT '[]';`);
  }
  const catCols = db.prepare(`PRAGMA table_info(categories)`).all() as Array<{ name: string }>;
  if (!catCols.some((c) => c.name === 'source_provider')) {
    db.exec(`ALTER TABLE categories ADD COLUMN source_provider TEXT NOT NULL DEFAULT 'pwmarco';`);
  }
  db.exec(`UPDATE batches SET sort_order = sort_order + 1000000 WHERE marco_synced = 0 AND sort_order < 1000000;`);
  const liveCols = db.prepare(`PRAGMA table_info(live_schedules)`).all() as Array<{ name: string }>;
  if (!liveCols.some((c) => c.name === 'subject_name')) {
    db.exec(`ALTER TABLE live_schedules ADD COLUMN subject_name TEXT NOT NULL DEFAULT '';`);
  }
  if (!liveCols.some((c) => c.name === 'teacher_name')) {
    db.exec(`ALTER TABLE live_schedules ADD COLUMN teacher_name TEXT NOT NULL DEFAULT '';`);
  }
  if (!liveCols.some((c) => c.name === 'schedule_day')) {
    db.exec(`ALTER TABLE live_schedules ADD COLUMN schedule_day TEXT NOT NULL DEFAULT '';`);
  }
  if (!liveCols.some((c) => c.name === 'source_provider')) {
    db.exec(`ALTER TABLE live_schedules ADD COLUMN source_provider TEXT NOT NULL DEFAULT '';`);
  }

  db.exec(`CREATE INDEX IF NOT EXISTS idx_contents_teacher ON contents(batch_id, subject_id, chapter_id, teacher_name);`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_batches_order_full ON batches(sort_order ASC, created_at DESC, title ASC, id ASC);`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_batches_provider ON batches(source_provider, sort_order ASC, created_at DESC, title ASC, id ASC);`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_contents_subject_type ON contents(batch_id, subject_id, content_type, teacher_name, sort_order ASC);`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_contents_chapter_type ON contents(chapter_id, content_type);`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_live_batch_day ON live_schedules(batch_id, schedule_day, sort_order ASC);`);

  const verRow = db.prepare('PRAGMA user_version').get() as { user_version?: number } | undefined;
  if ((verRow?.user_version ?? 0) < 1) {
    // Clean up legacy civicswallah / studymonkeyx rows and placeholder chapter URLs on Notes/Dpps
    db.exec(`
      DELETE FROM notifications WHERE id = 'notif_live_import' OR LOWER(action_button_link) LIKE '%civicswallah%' OR LOWER(message) LIKE '%civicswallah%';
      UPDATE notifications SET action_button_link = 'https://t.me/Pwbypassstudy' WHERE LOWER(action_button_link) LIKE '%t.me/muftuk_mall%';
      UPDATE subjects SET source_url = '' WHERE LOWER(source_url) LIKE '%civicswallah%';
      UPDATE chapters SET source_url = '' WHERE LOWER(source_url) LIKE '%civicswallah%';
      UPDATE contents
      SET destination_url = '', notes_url = ''
      WHERE content_type IN ('Notes', 'Dpps')
        AND (
          LOWER(destination_url) LIKE '%/#contents/%'
          OR LOWER(destination_url) LIKE '%/#batches%'
          OR LOWER(destination_url) LIKE '%/#subject/%'
          OR LOWER(destination_url) LIKE '%/#topic/%'
          OR LOWER(destination_url) LIKE '%/play.php%'
        );
      UPDATE contents
      SET notes_url = ''
      WHERE LOWER(notes_url) LIKE '%/#contents/%'
        OR LOWER(notes_url) LIKE '%/#batches%'
        OR LOWER(notes_url) LIKE '%/#subject/%'
        OR LOWER(notes_url) LIKE '%/#topic/%'
        OR LOWER(notes_url) LIKE '%/play.php%';
      UPDATE contents
      SET notes_url = destination_url
      WHERE content_type = 'Notes'
        AND destination_url != ''
        AND notes_url = '';
    `);

    const hasLegacyStudyMonkey = Boolean(
      db.prepare(`SELECT 1 FROM contents WHERE LOWER(destination_url) LIKE '%studymonkeyx%' LIMIT 1`).get() ||
        db.prepare(`SELECT 1 FROM subjects WHERE LOWER(source_url) LIKE '%studymonkeyx%' LIMIT 1`).get() ||
        db.prepare(`SELECT 1 FROM chapters WHERE LOWER(source_url) LIKE '%studymonkeyx%' LIMIT 1`).get()
    );
    if (hasLegacyStudyMonkey) {
      db.exec(`
        DELETE FROM chapter_content_sync;
        DELETE FROM subject_chapter_sync;
        DELETE FROM batch_subject_sync;
        DELETE FROM contents WHERE LOWER(destination_url) LIKE '%studymonkeyx%';
        DELETE FROM chapters WHERE LOWER(source_url) LIKE '%studymonkeyx%';
        DELETE FROM subjects WHERE LOWER(source_url) LIKE '%studymonkeyx%';
      `);
    }

    const staleLectureChapters = db
      .prepare(
        `SELECT DISTINCT chapter_id FROM contents
         WHERE content_type = 'Lectures'
           AND LOWER(destination_url) LIKE '%vidcloud.eu.org%'
           AND LOWER(destination_url) NOT LIKE '%vidcloud.eu.org/play.php?%'`
      )
      .all() as Array<{ chapter_id: string }>;
    if (staleLectureChapters.length > 0) {
      const delSync = db.prepare(`DELETE FROM chapter_content_sync WHERE chapter_id = ?`);
      const delBad = db.prepare(
        `DELETE FROM contents WHERE chapter_id = ? AND content_type = 'Lectures'
           AND LOWER(destination_url) LIKE '%vidcloud.eu.org%'
           AND LOWER(destination_url) NOT LIKE '%vidcloud.eu.org/play.php?%'`
      );
      for (const row of staleLectureChapters) {
        delSync.run(row.chapter_id);
        delBad.run(row.chapter_id);
      }
    }

    // Remove stale Study Koala live schedule rows so live tabs never serve legacy Study Koala destinations
    db.exec(`
      DELETE FROM live_schedules
      WHERE source_provider = 'studykoala'
         OR LOWER(destination_url) LIKE '%pw-studykoala.ai.studio%';
      DELETE FROM batch_live_sync
      WHERE source_provider = 'studykoala';
      UPDATE subjects SET source_url = '' WHERE LOWER(source_url) LIKE '%pw-studykoala.ai.studio%';
      UPDATE chapters SET source_url = '' WHERE LOWER(source_url) LIKE '%pw-studykoala.ai.studio%';
    `);

    // Replace old PW-MARCO promotional banner URLs with the FREEKY STUDY banner
    const updateBannerSql = (table: string) =>
      db
        .prepare(
          `UPDATE ${table}
           SET image = ?
           WHERE LOWER(image) LIKE '%8d1c8211a64b48d531d3d091%'
              OR LOWER(image) LIKE '%yt0v1fcc%'
              OR LOWER(image) LIKE '%pw-marco%'
              OR LOWER(image) LIKE '%pwmarco%'
              OR LOWER(image) LIKE '%official_marco%'`
        )
        .run(FREEKY_STUDY_BANNER_PATH);

    updateBannerSql('batches');
    updateBannerSql('subjects');
    updateBannerSql('contents');
    updateBannerSql('live_schedules');
    updateBannerSql('notifications');

    db.exec('PRAGMA user_version = 1;');
  }
}

export function clearCatalogData(): void {
  db.exec(`
    DELETE FROM chapter_content_sync;
    DELETE FROM subject_chapter_sync;
    DELETE FROM batch_subject_sync;
    DELETE FROM contents;
    DELETE FROM chapters;
    DELETE FROM subjects;
    DELETE FROM live_schedules;
    DELETE FROM batches;
    DELETE FROM categories;
    DELETE FROM notifications;
    DELETE FROM import_history;
  `);
}

export function sanitizeUrl(raw: unknown, allowRelative = true): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (allowRelative && isOldPwMarcoBannerUrl(trimmed)) {
    return FREEKY_STUDY_BANNER_PATH;
  }
  if (allowRelative && trimmed.startsWith('/') && !trimmed.startsWith('//')) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return '';
  } catch {
    return '';
  }
}

export function isValidNotesUrl(raw: unknown): string {
  const safe = sanitizeUrl(raw, false);
  if (!safe) return '';
  try {
    const parsed = new URL(safe);
    const host = parsed.hostname.toLowerCase();
    const pathLower = parsed.pathname.toLowerCase();
    const hashLower = parsed.hash.toLowerCase();

    // Never confuse video playback or video stream URLs with Notes URLs
    if (
      pathLower === '/play.php' ||
      pathLower === '/portal/play.php' ||
      pathLower === '/portal/video.php' ||
      pathLower === '/portal/player.html' ||
      pathLower === '/player.html' ||
      pathLower === '/watch' ||
      pathLower === '/live' ||
      pathLower.endsWith('.mpd') ||
      pathLower.endsWith('.m3u8') ||
      pathLower.endsWith('.mp4') ||
      pathLower.endsWith('.webm') ||
      pathLower.endsWith('.mkv')
    ) {
      return '';
    }

    // For PW-MARCO, allow authorized /api/media/* document links and direct file URLs,
    // while rejecting portal navigation and JSON/stream API endpoints
    if (host === 'web.pwmarco.xyz' || host.endsWith('.pwmarco.xyz')) {
      if (pathLower.startsWith('/api/media/')) {
        return parsed.toString();
      }
      if (
        pathLower.startsWith('/study') ||
        pathLower.startsWith('/watch') ||
        pathLower.startsWith('/live') ||
        pathLower.startsWith('/login') ||
        pathLower.startsWith('/api/')
      ) {
        return '';
      }
    }

    // Never accept Study Koala portal/subject/topic/content routes
    if (host === 'pw-studykoala.ai.studio' || host.endsWith('.pw-studykoala.ai.studio')) {
      return '';
    }

    // Never accept generic VidCloud portal/chapter/subject/batch routes
    if (host === 'vidcloud.eu.org' || host.endsWith('.vidcloud.eu.org')) {
      if (
        hashLower.startsWith('#contents/') ||
        hashLower.startsWith('#subject/') ||
        hashLower.startsWith('#topic/') ||
        hashLower === '#batches' ||
        ((pathLower === '/' || pathLower === '') && !parsed.search)
      ) {
        return '';
      }
    }

    // Reject bare root URLs (e.g. https://static.pw.live/ when attachment key is empty)
    if ((pathLower === '/' || pathLower === '') && !parsed.search && !parsed.hash) {
      return '';
    }

    return parsed.toString();
  } catch {
    return '';
  }
}

export function extractLectureNumberKey(title: string): string {
  const clean = title.replace(/\.pdf$/i, '').trim();
  const explicitMatch = clean.match(/\b(?:lec(?:ture)?|l)\s*[-:.#]?\s*0*(\d{1,3})\b/i);
  if (explicitMatch?.[1]) return explicitMatch[1];
  const beforeClassNotes = clean.match(/0*(\d{1,3})\s*(?:__|\|\||:|-|\s)+class\s*notes/i);
  if (beforeClassNotes?.[1]) return beforeClassNotes[1];
  const leadingSectionNum = clean.match(/^[^:|\n]{2,60}?\s+0*(\d{1,3})(?:\s*[:|\-_]|$)/);
  if (leadingSectionNum?.[1]) return leadingSectionNum[1];
  return '';
}

export function normalizeNoteMatchTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/\.pdf$/gi, '')
    .replace(/\bclass\s*notes\b/gi, '')
    .replace(/\blecture\s*notes\b/gi, '')
    .replace(/\bhandwritten\s*notes\b/gi, '')
    .replace(/\bnotes\b/gi, '')
    .replace(/\|\|.*$/, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function syncLectureNotesUrlsForChapter(chapterId: string): number {
  const notesRows = db
    .prepare(
      `SELECT id, name, teacher_name, content_date, notes_url, destination_url
       FROM contents
       WHERE chapter_id = ? AND content_type = 'Notes'`
    )
    .all(chapterId) as Array<{
    id: string;
    name: string;
    teacher_name: string;
    content_date: string;
    notes_url: string;
    destination_url: string;
  }>;

  const validNotes = notesRows
    .map((n) => ({
      ...n,
      url: isValidNotesUrl(n.notes_url || n.destination_url),
      numKey: extractLectureNumberKey(n.name),
      normTitle: normalizeNoteMatchTitle(n.name),
      dateDay: (n.content_date || '').slice(0, 10),
      teacherNorm: (n.teacher_name || '').trim().toLowerCase(),
    }))
    .filter((n) => n.url !== '');

  if (validNotes.length === 0) return 0;

  const lectures = db
    .prepare(
      `SELECT id, name, teacher_name, content_date, notes_url
       FROM contents
       WHERE chapter_id = ? AND content_type = 'Lectures'`
    )
    .all(chapterId) as Array<{
    id: string;
    name: string;
    teacher_name: string;
    content_date: string;
    notes_url: string;
  }>;

  if (lectures.length === 0) return 0;

  const updateStmt = db.prepare(`UPDATE contents SET notes_url = ? WHERE id = ?`);
  let updated = 0;

  for (const lec of lectures) {
    if (isValidNotesUrl(lec.notes_url)) continue;

    const lecNum = extractLectureNumberKey(lec.name);
    const lecNorm = normalizeNoteMatchTitle(lec.name);
    const lecDate = (lec.content_date || '').slice(0, 10);
    const lecTeacher = (lec.teacher_name || '').trim().toLowerCase();

    let matchedUrl = '';

    // 1. Match by lecture number (+ compatible teacher & date when available)
    if (lecNum) {
      const candidates = validNotes.filter((n) => {
        if (n.numKey !== lecNum) return false;
        if (lecTeacher && n.teacherNorm && lecTeacher !== n.teacherNorm) return false;
        return true;
      });
      if (candidates.length === 1) {
        matchedUrl = candidates[0].url;
      } else if (candidates.length > 1 && lecDate) {
        const sameDay = candidates.filter((n) => n.dateDay === lecDate);
        if (sameDay.length === 1) matchedUrl = sameDay[0].url;
      }
    }

    // 2. Match by normalized title prefix + same date
    if (!matchedUrl && lecNorm) {
      const candidates = validNotes.filter((n) => {
        if (lecTeacher && n.teacherNorm && lecTeacher !== n.teacherNorm) return false;
        if (n.normTitle && (n.normTitle === lecNorm || lecNorm.startsWith(n.normTitle) || n.normTitle.startsWith(lecNorm))) {
          return !lecDate || !n.dateDay || lecDate === n.dateDay;
        }
        return false;
      });
      if (candidates.length === 1) {
        matchedUrl = candidates[0].url;
      }
    }

    if (matchedUrl) {
      const res = updateStmt.run(matchedUrl, lec.id);
      if (Number(res.changes) > 0) updated += 1;
    }
  }

  return updated;
}

export function slugifyCategory(val: string): string {
  return val
    .trim()
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-_]/g, '');
}

export function makeId(prefix = 'id'): string {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

// --- Count Synchronizers ---

export function syncChapterCounts(chapterId: string): void {
  const counts = db
    .prepare(
      `SELECT
        COUNT(*) AS total,
        SUM(CASE WHEN content_type = 'Lectures' THEN 1 ELSE 0 END) AS videos,
        SUM(CASE WHEN content_type = 'Notes' THEN 1 ELSE 0 END) AS notes,
        SUM(CASE WHEN content_type = 'Dpps' THEN 1 ELSE 0 END) AS dpps
      FROM contents WHERE chapter_id = ?`
    )
    .get(chapterId) as { total: number; videos: number | null; notes: number | null; dpps: number | null } | undefined;

  if (counts && counts.total > 0) {
    db.prepare(
      `UPDATE chapters SET video_count = ?, notes_count = ?, dpp_count = ? WHERE id = ?`
    ).run(counts.videos ?? 0, counts.notes ?? 0, counts.dpps ?? 0, chapterId);
  }
}

export function syncSubjectLectureCount(subjectId: string): void {
  const row = db
    .prepare(`SELECT COUNT(*) AS cnt FROM contents WHERE subject_id = ? AND content_type = 'Lectures'`)
    .get(subjectId) as { cnt: number } | undefined;
  if (row && row.cnt > 0) {
    db.prepare(`UPDATE subjects SET lecture_count = ? WHERE id = ?`).run(row.cnt, subjectId);
  }
}

// --- Bulk Import Engine (4,000+ records in single SQLite transaction) ---

export interface BulkImportSummary {
  batchesImported: number;
  subjectsImported: number;
  chaptersImported: number;
  contentsImported: number;
  categoriesImported: number;
  liveSchedulesImported: number;
  notificationsImported: number;
}

function asString(v: unknown, fallback = ''): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number') return String(v);
  return fallback;
}

function asNumber(v: unknown, fallback = 0): number {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

export function runInTransaction<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    db.exec('ROLLBACK;');
    throw err;
  }
}

export function bulkImportCatalog(payload: unknown): BulkImportSummary {
  const summary: BulkImportSummary = {
    batchesImported: 0,
    subjectsImported: 0,
    chaptersImported: 0,
    contentsImported: 0,
    categoriesImported: 0,
    liveSchedulesImported: 0,
    notificationsImported: 0,
  };

  let rawCategories: any[] = [];
  let rawBatches: any[] = [];
  let rawSubjects: any[] = [];
  let rawChapters: any[] = [];
  let rawContents: any[] = [];
  let rawLive: any[] = [];
  let rawNotifications: any[] = [];

  if (Array.isArray(payload)) {
    rawBatches = payload;
  } else if (payload && typeof payload === 'object') {
    const obj = payload as Record<string, unknown>;
    if (Array.isArray(obj.data)) {
      rawBatches = obj.data;
    } else if (Array.isArray(obj.batches)) {
      rawBatches = obj.batches;
    }
    if (Array.isArray(obj.categories)) rawCategories = obj.categories;
    if (Array.isArray(obj.subjects)) rawSubjects = obj.subjects;
    if (Array.isArray(obj.chapters)) rawChapters = obj.chapters;
    if (Array.isArray(obj.contents)) rawContents = obj.contents;
    if (Array.isArray(obj.lectures)) rawContents = [...rawContents, ...obj.lectures];
    if (Array.isArray(obj.liveSchedules)) rawLive = obj.liveSchedules;
    if (Array.isArray(obj.notifications)) rawNotifications = obj.notifications;
  } else {
    throw new Error('Invalid catalog structure: expected an array of batches or a catalog object.');
  }

  const findBatchById = db.prepare('SELECT id FROM batches WHERE id = ? LIMIT 1');
  const findBatchByTitle = db.prepare('SELECT id FROM batches WHERE LOWER(TRIM(title)) = LOWER(TRIM(?)) LIMIT 1');
  const findSubjectExact = db.prepare('SELECT id FROM subjects WHERE batch_id = ? AND (id = ? OR id = ?) LIMIT 1');
  const findSubjectSuffix = db.prepare(`SELECT id FROM subjects WHERE batch_id = ? AND id LIKE ? ESCAPE '\\' LIMIT 1`);
  const findSubjectByName = db.prepare('SELECT id FROM subjects WHERE batch_id = ? AND LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1');
  const findChapterExact = db.prepare('SELECT id FROM chapters WHERE batch_id = ? AND subject_id = ? AND (id = ? OR id = ?) LIMIT 1');
  const findChapterSuffix = db.prepare(`SELECT id FROM chapters WHERE batch_id = ? AND subject_id = ? AND id LIKE ? ESCAPE '\\' LIMIT 1`);
  const findChapterByName = db.prepare('SELECT id FROM chapters WHERE batch_id = ? AND subject_id = ? AND LOWER(TRIM(name)) = LOWER(TRIM(?)) LIMIT 1');

  const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

  const resolveExistingBatchId = (rawId: string, rawTitle: string): string => {
    if (rawId) {
      const hit = findBatchById.get(rawId) as { id: string } | undefined;
      if (hit) return hit.id;
    }
    if (rawTitle) {
      const hit = findBatchByTitle.get(rawTitle) as { id: string } | undefined;
      if (hit) return hit.id;
    }
    return rawId;
  };

  const resolveExistingSubjectId = (batchId: string, rawId: string, rawName: string): string => {
    if (batchId && rawId) {
      const hit = findSubjectExact.get(batchId, rawId, `${batchId}_${rawId}`) as { id: string } | undefined;
      if (hit) return hit.id;
      const suf = findSubjectSuffix.get(batchId, `%\\_${escapeLike(rawId)}`) as { id: string } | undefined;
      if (suf) return suf.id;
    }
    if (batchId && rawName) {
      const hit = findSubjectByName.get(batchId, rawName) as { id: string } | undefined;
      if (hit) return hit.id;
    }
    return rawId;
  };

  const resolveExistingChapterId = (batchId: string, subjectId: string, rawId: string, rawName: string): string => {
    if (batchId && subjectId && rawId) {
      const hit = findChapterExact.get(batchId, subjectId, rawId, `${subjectId}_${rawId}`) as { id: string } | undefined;
      if (hit) return hit.id;
      const suf = findChapterSuffix.get(batchId, subjectId, `%\\_${escapeLike(rawId)}`) as { id: string } | undefined;
      if (suf) return suf.id;
    }
    if (batchId && subjectId && rawName) {
      const hit = findChapterByName.get(batchId, subjectId, rawName) as { id: string } | undefined;
      if (hit) return hit.id;
    }
    return rawId;
  };

  const scopeContentId = (rawId: string, batchId: string, subjectId: string, chapterId: string, teacherName: string, title: string, idx: number) => {
    const base = rawId || `${title}_${idx}`;
    const hash = crypto
      .createHash('sha1')
      .update(`${batchId}::${subjectId}::${chapterId}::${teacherName.toLowerCase()}::${base}`)
      .digest('hex')
      .slice(0, 16);
    return `cnt_${hash}`;
  };

  const upsertCategory = db.prepare(`
    INSERT INTO categories (id, label, icon, sort_order)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      label = excluded.label,
      icon = excluded.icon,
      sort_order = excluded.sort_order
  `);

  const upsertBatch = db.prepare(`
    INSERT INTO batches (
      id, title, description, category, exam_json, image,
      start_date, end_date, price, discount_price, action_label,
      sort_order, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      description = excluded.description,
      category = excluded.category,
      exam_json = excluded.exam_json,
      image = excluded.image,
      start_date = excluded.start_date,
      end_date = excluded.end_date,
      price = excluded.price,
      discount_price = excluded.discount_price,
      action_label = excluded.action_label,
      sort_order = excluded.sort_order,
      updated_at = excluded.updated_at
  `);

  const upsertSubject = db.prepare(`
    INSERT INTO subjects (id, batch_id, batch_subject_id, name, description, image, lecture_count, tag_count, icon, source_url, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      batch_id = excluded.batch_id,
      batch_subject_id = CASE WHEN excluded.batch_subject_id != '' THEN excluded.batch_subject_id ELSE subjects.batch_subject_id END,
      name = excluded.name,
      description = excluded.description,
      image = excluded.image,
      lecture_count = excluded.lecture_count,
      tag_count = excluded.tag_count,
      icon = excluded.icon,
      source_url = CASE WHEN excluded.source_url != '' THEN excluded.source_url ELSE subjects.source_url END,
      sort_order = excluded.sort_order
  `);

  const upsertChapter = db.prepare(`
    INSERT INTO chapters (id, batch_id, subject_id, name, description, video_count, notes_count, dpp_count, source_url, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      batch_id = excluded.batch_id,
      subject_id = excluded.subject_id,
      name = excluded.name,
      description = excluded.description,
      video_count = excluded.video_count,
      notes_count = excluded.notes_count,
      dpp_count = excluded.dpp_count,
      source_url = CASE WHEN excluded.source_url != '' THEN excluded.source_url ELSE chapters.source_url END,
      sort_order = excluded.sort_order
  `);

  const upsertContent = db.prepare(`
    INSERT INTO contents (
      id, batch_id, subject_id, chapter_id, content_type, teacher_name, name, description,
      image, duration, content_date, destination_url, notes_url,
      program_id, source_subject_id, topic_id, video_id, type_id, video_url, sort_order
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      batch_id = excluded.batch_id,
      subject_id = excluded.subject_id,
      chapter_id = excluded.chapter_id,
      content_type = excluded.content_type,
      teacher_name = excluded.teacher_name,
      name = excluded.name,
      description = excluded.description,
      image = excluded.image,
      duration = excluded.duration,
      content_date = excluded.content_date,
      destination_url = excluded.destination_url,
      notes_url = CASE WHEN excluded.notes_url != '' THEN excluded.notes_url ELSE contents.notes_url END,
      program_id = excluded.program_id,
      source_subject_id = CASE WHEN excluded.source_subject_id != '' THEN excluded.source_subject_id ELSE contents.source_subject_id END,
      topic_id = CASE WHEN excluded.topic_id != '' THEN excluded.topic_id ELSE contents.topic_id END,
      video_id = CASE WHEN excluded.video_id != '' THEN excluded.video_id ELSE contents.video_id END,
      type_id = CASE WHEN excluded.type_id != '' THEN excluded.type_id ELSE contents.type_id END,
      video_url = CASE WHEN excluded.video_url != '' THEN excluded.video_url ELSE contents.video_url END,
      sort_order = excluded.sort_order
  `);

  const upsertLive = db.prepare(`
    INSERT INTO live_schedules (id, batch_id, name, image, duration, schedule_date, status, destination_url, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      batch_id = excluded.batch_id,
      name = excluded.name,
      image = excluded.image,
      duration = excluded.duration,
      schedule_date = excluded.schedule_date,
      status = excluded.status,
      destination_url = excluded.destination_url,
      sort_order = excluded.sort_order
  `);

  const upsertNotification = db.prepare(`
    INSERT INTO notifications (id, title, message, platform, image, action_button_name, action_button_link, is_popup, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      title = excluded.title,
      message = excluded.message,
      platform = excluded.platform,
      image = excluded.image,
      action_button_name = excluded.action_button_name,
      action_button_link = excluded.action_button_link,
      is_popup = excluded.is_popup,
      created_at = excluded.created_at
  `);

  const now = Date.now();
  const seenCategories = new Map<string, { label: string; icon: string; order: number }>();

  const importChapterList = (batchId: string, subjectId: string, list: any[]) => {
    list.forEach((ch, chIdx) => {
      if (!ch || typeof ch !== 'object') return;
      const chId = asString(ch.id || ch._id || ch.chapterId, makeId('ch'));
      const chName = asString(ch.name || ch.chapter || ch.title, 'Untitled Chapter').trim();
      const chDesc = asString(ch.description);
      const chOrder = asNumber(ch.sort_order ?? ch.sortOrder ?? ch.displayOrder ?? ch.order, chIdx);
      const vCount = asNumber(ch.videoCount ?? ch.video_count ?? ch.videos ?? ch.lectureVideos, 0);
      const nCount = asNumber(ch.notescount ?? ch.notesCount ?? ch.notes_count ?? ch.notes, 0);
      const dCount = asNumber(ch.dppcount ?? ch.dppCount ?? ch.dpp_count ?? ch.exercises, 0);

      const chUrl = sanitizeUrl(ch.sourceUrl || ch.source_url, false);

      upsertChapter.run(chId, batchId, subjectId, chName, chDesc, vCount, nCount, dCount, chUrl, chOrder);
      summary.chaptersImported += 1;

      const addContentItems = (items: any[], defaultType: 'Lectures' | 'Notes' | 'Dpps', defaultTeacher = '') => {
        items.forEach((item, cIdx) => {
          if (!item || typeof item !== 'object') return;
          const cType = asString(item.contentType || item.content_type, defaultType);
          const normalizedType =
            cType.toLowerCase().includes('note')
              ? 'Notes'
              : cType.toLowerCase().includes('dpp')
              ? 'Dpps'
              : 'Lectures';
          const cTeacher = asString(
            item.teacherName || item.teacher_name || item.teacher || item.faculty || item.instructor,
            defaultTeacher
          ).trim();
          const cName = asString(item.name || item.title || item.topic, 'Untitled Item').trim();
          const rawItemId = asString(item.id || item._id || item.lectureId || item.noteId || item.dppId);
          const itemId = scopeContentId(rawItemId, batchId, subjectId, chId, cTeacher, cName, cIdx);
          const cDesc = asString(item.description);
          const cImg =
            sanitizeUrl(item.image || item.thumbnail || item.videoDetails?.image, true) || '/noimage.png';
          const cDur = asString(item.duration || item.videoDetails?.duration);
          const cDate = asString(item.date || item.contentDate || item.content_date || item.startTime || item.createdAt);
          const rawDestUrl = sanitizeUrl(
            item.destinationUrl ||
              item.destination_url ||
              item.videoUrl ||
              item.pdfUrl ||
              item.fileUrl ||
              item.originalEncryptedUrl ||
              item.url ||
              item.videoDetails?.videoUrl ||
              (item.baseUrl && item.key ? `${item.baseUrl}${item.key}` : ''),
            false
          );
          const cNotesUrl = isValidNotesUrl(
            item.notesUrl ||
              item.notes_url ||
              (normalizedType === 'Notes' ? item.fileUrl || item.pdfUrl || rawDestUrl : '')
          );
          const cUrl =
            normalizedType === 'Notes' || normalizedType === 'Dpps'
              ? isValidNotesUrl(rawDestUrl || cNotesUrl)
              : rawDestUrl;
          const cOrder = asNumber(item.sort_order ?? item.sortOrder ?? item.displayOrder ?? item.order, cIdx);
          const cProgramId = asString(item.programId || item.program_id).trim();
          const cSourceSubjectId = asString(item.sourceSubjectId || item.source_subject_id || item.batchSubjectId).trim();
          const cTopicId = asString(item.topicId || item.topic_id).trim();
          const cVideoId = asString(item.videoId || item.video_id).trim();
          const cTypeId = asString(item.typeId || item.type_id || item.videoApiId).trim();
          const cVideoUrl = asString(item.videoUrl || item.video_url).trim();
          upsertContent.run(
            itemId,
            batchId,
            subjectId,
            chId,
            normalizedType,
            cTeacher,
            cName,
            cDesc,
            cImg,
            cDur,
            cDate,
            cUrl,
            cNotesUrl,
            cProgramId,
            cSourceSubjectId,
            cTopicId,
            cVideoId,
            cTypeId,
            cVideoUrl,
            cOrder
          );
          summary.contentsImported += 1;
        });
      };

      if (Array.isArray(ch.contents)) addContentItems(ch.contents, 'Lectures');
      if (Array.isArray(ch.lectures)) addContentItems(ch.lectures, 'Lectures');
      if (Array.isArray(ch.videos)) addContentItems(ch.videos, 'Lectures');
      if (Array.isArray(ch.notes)) addContentItems(ch.notes, 'Notes');
      if (Array.isArray(ch.dpps)) addContentItems(ch.dpps, 'Dpps');
      if (Array.isArray(ch.teachers)) {
        ch.teachers.forEach((t: any) => {
          if (!t || typeof t !== 'object') return;
          const tName = asString(t.teacherName || t.teacher_name || t.name || t.teacher).trim();
          if (Array.isArray(t.lectures)) addContentItems(t.lectures, 'Lectures', tName);
          if (Array.isArray(t.videos)) addContentItems(t.videos, 'Lectures', tName);
          if (Array.isArray(t.notes)) addContentItems(t.notes, 'Notes', tName);
          if (Array.isArray(t.dpps)) addContentItems(t.dpps, 'Dpps', tName);
        });
      }
    });
  };

  const importSubjectList = (batchId: string, list: any[]) => {
    list.forEach((sub, sIdx) => {
      if (!sub || typeof sub !== 'object') return;
      const subId = asString(sub.id || sub._id || sub.subjectId, makeId('sub'));
      const subName = asString(sub.subject || sub.name || sub.title, 'Untitled Subject').trim();
      const subDesc = asString(sub.description);
      const rawImg =
        sub.imageId?.baseUrl && sub.imageId?.key ? `${sub.imageId.baseUrl}${sub.imageId.key}` : sub.image;
      const subImg = sanitizeUrl(rawImg, true);
      const lecCount = asNumber(sub.lectureCount ?? sub.lecture_count, 0);
      const tagCount = asNumber(sub.tagCount ?? sub.tag_count, 0);
      const subIcon = asString(sub.icon, 'menu_book');
      const subOrder = asNumber(sub.sort_order ?? sub.sortOrder ?? sub.displayOrder ?? sub.order, sIdx);
      const subUrl = sanitizeUrl(sub.sourceUrl || sub.source_url, false);
      const subBatchSubjectId = asString(sub.batchSubjectId || sub.batch_subject_id).trim();

      upsertSubject.run(
        subId,
        batchId,
        subBatchSubjectId,
        subName,
        subDesc,
        subImg,
        lecCount,
        tagCount,
        subIcon,
        subUrl,
        subOrder
      );
      summary.subjectsImported += 1;

      if (Array.isArray(sub.chapters)) {
        importChapterList(batchId, subId, sub.chapters);
      }

      const hasDirectItems =
        (Array.isArray(sub.teachers) && sub.teachers.length > 0) ||
        (Array.isArray(sub.lectures) && sub.lectures.length > 0) ||
        (Array.isArray(sub.videos) && sub.videos.length > 0) ||
        (Array.isArray(sub.notes) && sub.notes.length > 0) ||
        (Array.isArray(sub.dpps) && sub.dpps.length > 0) ||
        (Array.isArray(sub.contents) && sub.contents.length > 0);

      if (hasDirectItems) {
        importChapterList(batchId, subId, [
          {
            id: `${subId}_general`,
            name: 'All Lectures',
            sortOrder: 0,
            teachers: sub.teachers,
            lectures: sub.lectures,
            videos: sub.videos,
            notes: sub.notes,
            dpps: sub.dpps,
            contents: sub.contents,
          },
        ]);
      }
    });
  };

  runInTransaction(() => {
    rawCategories.forEach((cat, idx) => {
      if (!cat) return;
      const label = asString(typeof cat === 'string' ? cat : cat.label || cat.name).trim();
      if (!label || label.toLowerCase() === 'all') return;
      const id = asString(typeof cat === 'object' ? cat.id : '', label) || label;
      const icon = asString(typeof cat === 'object' ? cat.icon : '', 'folder');
      const order = asNumber(typeof cat === 'object' ? cat.sort_order ?? cat.sortOrder ?? cat.order : idx, idx);
      upsertCategory.run(id, label, icon, order);
      seenCategories.set(id, { label, icon, order });
      summary.categoriesImported += 1;
    });

    rawBatches.forEach((b, idx) => {
      if (!b || typeof b !== 'object') return;
      const batchId = asString(b.id || b.batchId || b._id, makeId('batch'));
      const title = asString(b.title || b.name, 'Untitled Batch').trim();
      const description = asString(b.description);
      const exams: string[] = Array.isArray(b.exam)
        ? b.exam.map((x: unknown) => asString(x).trim()).filter(Boolean)
        : typeof b.exam === 'string' && b.exam.trim()
        ? b.exam
            .split(/[|,]/)
            .map((x: string) => x.trim())
            .filter(Boolean)
        : typeof b.category === 'string' && b.category.trim() && b.category !== 'all'
        ? [b.category.trim()]
        : [];
      const primaryCategory =
        (typeof b.category === 'string' && b.category.trim()) ||
        (exams.length > 0 ? slugifyCategory(exams[0]) : 'all');

      if (exams.length > 0) {
        exams.forEach((examName) => {
          const catId = examName;
          if (catId.toLowerCase() !== 'all' && !seenCategories.has(catId)) {
            seenCategories.set(catId, { label: examName, icon: 'folder', order: seenCategories.size + 1 });
            upsertCategory.run(catId, examName, 'folder', seenCategories.size);
            summary.categoriesImported += 1;
          }
        });
      } else if (primaryCategory && primaryCategory !== 'all' && !seenCategories.has(primaryCategory)) {
        seenCategories.set(primaryCategory, {
          label: primaryCategory,
          icon: 'folder',
          order: seenCategories.size + 1,
        });
        upsertCategory.run(primaryCategory, primaryCategory, 'folder', seenCategories.size);
        summary.categoriesImported += 1;
      }

      const image = sanitizeUrl(b.image || b.previewImage || b.thumbnail, true) || '/noimage.png';
      const startDate = asString(b.startDate || b.starts || b.start || b.start_date);
      const endDate = asString(b.endDate || b.ends || b.end || b.end_date);
      const price = asString(b.price, 'FREE');
      const discountPrice = asString(b.discountPrice || b.discount_price || b.price, 'FREE');
      const actionLabel = asString(b.action || b.action_label, 'Enroll Free');
      const sortOrder = asNumber(b.sort_order ?? b.sortOrder ?? b.displayOrder ?? b.order, idx);

      upsertBatch.run(
        batchId,
        title,
        description,
        primaryCategory,
        JSON.stringify(exams),
        image,
        startDate,
        endDate,
        price,
        discountPrice,
        actionLabel,
        sortOrder,
        now,
        now
      );
      summary.batchesImported += 1;

      if (Array.isArray(b.subjects)) {
        importSubjectList(batchId, b.subjects);
      }
      if (Array.isArray(b.liveSchedules)) {
        b.liveSchedules.forEach((lv: any, lIdx: number) => {
          if (!lv || typeof lv !== 'object') return;
          const lvId = asString(lv.id || lv._id, makeId('live'));
          upsertLive.run(
            lvId,
            batchId,
            asString(lv.name || lv.title || lv.topic, 'Live Session'),
            sanitizeUrl(lv.image || lv.thumbnail, true) || '/noimage.png',
            asString(lv.duration),
            asString(lv.date || lv.startTime || lv.scheduleDate || lv.schedule_date),
            asString(lv.status, 'COMPLETED').toUpperCase(),
            sanitizeUrl(lv.destinationUrl || lv.destination_url || lv.videoUrl || lv.url, false),
            asNumber(lv.sort_order ?? lv.sortOrder ?? lv.order, lIdx)
          );
          summary.liveSchedulesImported += 1;
        });
      }
    });

    rawSubjects.forEach((sub, sIdx) => {
      if (!sub || typeof sub !== 'object') return;
      const batchId = asString(sub.batchId || sub.batch_id);
      if (!batchId) return;
      const subId = asString(sub.id || sub._id || sub.subjectId, makeId('sub'));
      const rawImg =
        sub.imageId?.baseUrl && sub.imageId?.key ? `${sub.imageId.baseUrl}${sub.imageId.key}` : sub.image;
      upsertSubject.run(
        subId,
        batchId,
        asString(sub.batchSubjectId || sub.batch_subject_id).trim(),
        asString(sub.subject || sub.name || sub.title, 'Untitled Subject'),
        asString(sub.description),
        sanitizeUrl(rawImg, true),
        asNumber(sub.lectureCount ?? sub.lecture_count, 0),
        asNumber(sub.tagCount ?? sub.tag_count, 0),
        asString(sub.icon, 'menu_book'),
        sanitizeUrl(sub.sourceUrl || sub.source_url, false),
        asNumber(sub.sort_order ?? sub.sortOrder ?? sub.displayOrder ?? sub.order, sIdx)
      );
      summary.subjectsImported += 1;
    });

    rawChapters.forEach((ch, cIdx) => {
      if (!ch || typeof ch !== 'object') return;
      const batchId = asString(ch.batchId || ch.batch_id);
      const subjectId = asString(ch.subjectId || ch.subject_id);
      if (!batchId || !subjectId) return;
      const chId = asString(ch.id || ch._id || ch.chapterId, makeId('ch'));
      upsertChapter.run(
        chId,
        batchId,
        subjectId,
        asString(ch.chapter || ch.name || ch.title, 'Untitled Chapter'),
        asString(ch.description),
        asNumber(ch.videoCount ?? ch.video_count ?? ch.videos ?? ch.lectureVideos, 0),
        asNumber(ch.notescount ?? ch.notesCount ?? ch.notes_count ?? ch.notes, 0),
        asNumber(ch.dppcount ?? ch.dppCount ?? ch.dpp_count ?? ch.exercises, 0),
        sanitizeUrl(ch.sourceUrl || ch.source_url, false),
        asNumber(ch.sort_order ?? ch.sortOrder ?? ch.displayOrder ?? ch.order, cIdx)
      );
      summary.chaptersImported += 1;
    });

    rawContents.forEach((item, iIdx) => {
      if (!item || typeof item !== 'object') return;
      const rawBatchId = asString(item.batchId || item.batch_id);
      const rawBatchTitle = asString(item.batchTitle || item.batch_title || item.batchName || item.batch_name);
      const batchId = resolveExistingBatchId(rawBatchId, rawBatchTitle);

      const rawSubjectId = asString(item.subjectId || item.subject_id);
      const rawSubjectName = asString(item.subjectName || item.subject_name || item.subject);
      const subjectId = resolveExistingSubjectId(batchId, rawSubjectId, rawSubjectName);

      const rawChapterId = asString(item.chapterId || item.chapter_id);
      const rawChapterName = asString(item.chapterName || item.chapter_name || item.chapter);
      let chapterId = resolveExistingChapterId(batchId, subjectId, rawChapterId, rawChapterName);

      if (batchId && subjectId && !chapterId) {
        chapterId = `${subjectId}_general`;
        upsertChapter.run(chapterId, batchId, subjectId, 'All Lectures', '', 0, 0, 0, '', 0);
      }

      if (!batchId || !subjectId || !chapterId) return;

      const cType = asString(item.contentType || item.content_type, 'Lectures');
      const normalizedType =
        cType.toLowerCase().includes('note')
          ? 'Notes'
          : cType.toLowerCase().includes('dpp')
          ? 'Dpps'
          : 'Lectures';
      const cTeacher = asString(
        item.teacherName || item.teacher_name || item.teacher || item.faculty || item.instructor
      ).trim();
      const cName = asString(item.name || item.title || item.lectureTitle || item.lecture_title || item.topic, 'Untitled Item').trim();
      const rawItemId = asString(item.id || item._id || item.lectureId || item.noteId || item.dppId);
      const itemId = scopeContentId(rawItemId, batchId, subjectId, chapterId, cTeacher, cName, iIdx);

      const rawDestUrl = sanitizeUrl(
        item.destinationUrl ||
          item.destination_url ||
          item.videoUrl ||
          item.pdfUrl ||
          item.fileUrl ||
          item.originalEncryptedUrl ||
          item.url ||
          item.videoDetails?.videoUrl ||
          (item.baseUrl && item.key ? `${item.baseUrl}${item.key}` : ''),
        false
      );
      const cNotesUrl = isValidNotesUrl(
        item.notesUrl ||
          item.notes_url ||
          (normalizedType === 'Notes' ? item.fileUrl || item.pdfUrl || rawDestUrl : '')
      );
      const cUrl =
        normalizedType === 'Notes' || normalizedType === 'Dpps'
          ? isValidNotesUrl(rawDestUrl || cNotesUrl)
          : rawDestUrl;

      upsertContent.run(
        itemId,
        batchId,
        subjectId,
        chapterId,
        normalizedType,
        cTeacher,
        cName,
        asString(item.description),
        sanitizeUrl(item.image || item.thumbnail || item.videoDetails?.image, true) || '/noimage.png',
        asString(item.duration || item.videoDetails?.duration),
        asString(item.date || item.contentDate || item.content_date || item.startTime || item.createdAt),
        cUrl,
        cNotesUrl,
        asString(item.programId || item.program_id).trim(),
        asString(item.sourceSubjectId || item.source_subject_id || item.batchSubjectId).trim(),
        asString(item.topicId || item.topic_id).trim(),
        asString(item.videoId || item.video_id).trim(),
        asString(item.typeId || item.type_id || item.videoApiId).trim(),
        asString(item.videoUrl || item.video_url).trim(),
        asNumber(item.sort_order ?? item.sortOrder ?? item.displayOrder ?? item.order, iIdx)
      );
      summary.contentsImported += 1;
    });

    rawLive.forEach((lv, lIdx) => {
      if (!lv || typeof lv !== 'object') return;
      const batchId = asString(lv.batchId || lv.batch_id);
      if (!batchId) return;
      upsertLive.run(
        asString(lv.id || lv._id, makeId('live')),
        batchId,
        asString(lv.name || lv.title || lv.topic, 'Live Session'),
        sanitizeUrl(lv.image || lv.thumbnail, true) || '/noimage.png',
        asString(lv.duration),
        asString(lv.date || lv.startTime || lv.scheduleDate || lv.schedule_date),
        asString(lv.status, 'COMPLETED').toUpperCase(),
        sanitizeUrl(lv.destinationUrl || lv.destination_url || lv.videoUrl || lv.url, false),
        asNumber(lv.sort_order ?? lv.sortOrder ?? lv.order, lIdx)
      );
      summary.liveSchedulesImported += 1;
    });

    rawNotifications.forEach((nt) => {
      if (!nt || typeof nt !== 'object') return;
      const title = asString(nt.title).trim();
      if (!title) return;
      const ntId = asString(nt.id || nt._id, makeId('notif'));
      upsertNotification.run(
        ntId,
        title,
        asString(nt.message),
        asString(nt.platform, 'pw.muftukmall.in'),
        sanitizeUrl(nt.image, true),
        asString(nt.action_button_name || nt.actionButtonName),
        sanitizeUrl(nt.action_button_link || nt.actionButtonLink, false),
        nt.popup || nt.isPopup ? 1 : 0,
        asString(nt.createdAt || nt.created_at, new Date().toISOString())
      );
      summary.notificationsImported += 1;
    });
  });

  return summary;
}
