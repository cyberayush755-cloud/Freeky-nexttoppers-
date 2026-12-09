import crypto from 'node:crypto';
import {
  db,
  isValidNotesUrl,
  runInTransaction,
  sanitizeUrl,
  slugifyCategory,
  syncChapterCounts,
  syncLectureNotesUrlsForChapter,
  syncSubjectLectureCount,
} from './db.ts';
import { NT_SEED_BATCHES, NT_SEED_CATEGORIES } from './ntSeedCatalog.ts';

export const NT_PORTAL_URL = 'https://nt.nextmateofficial.xyz';
export const NT_API_BASE = process.env.NEXTTOPPERS_API_BASE || 'https://nextopers.vercel.app/api';
export const NT_PROVIDER = 'nexttoppers';

const NT_ACCESS_KEY = 'K7xP2qLm9ZaR4Tn8';
const NT_CLIENT_VERSION = '1.0.0';
const NT_DEVICE_ID = crypto.randomUUID();
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const IS_SERVERLESS = Boolean(process.env.VERCEL || process.env.VERCEL_ENV || process.env.AWS_LAMBDA_FUNCTION_NAME);
const BATCH_CATALOG_TTL_MS = 5 * 60 * 1000;
const SUBJECT_SYNC_TTL_MS = 5 * 60 * 1000;
const CHAPTER_SYNC_TTL_MS = 5 * 60 * 1000;
const CONTENT_SYNC_TTL_MS = 5 * 60 * 1000;
const LIVE_SYNC_TTL_MS = 30 * 1000;
const COOLDOWN_MS = 30 * 1000;

let authToken: string | null = null;
let sessionKeyBuf: Buffer | null = null;
let tokenExpiresAt = 0;
let refreshCookie = '';
let inFlightToken: Promise<void> | null = null;
let rateLimitUntil = 0;

export function isNextToppersRateLimited(): boolean {
  return Date.now() < rateLimitUntil;
}

export function toIstDayString(input: string | number | Date = Date.now()): string {
  const ms =
    input instanceof Date
      ? input.getTime()
      : typeof input === 'number'
      ? input
      : Date.parse(String(input));
  const safeMs = Number.isFinite(ms) ? ms : Date.now();
  const ist = new Date(safeMs + 5.5 * 60 * 60 * 1000);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function unixToIso(val: unknown): string {
  if (val === null || val === undefined || val === '') return '';
  const num = Number(val);
  if (Number.isFinite(num) && num > 1_000_000_000) {
    const ms = num > 10_000_000_000 ? num : num * 1000;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  const str = String(val).trim();
  if (!str) return '';
  const parsed = Date.parse(str);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : str;
}

function formatDurationSeconds(raw: unknown): string {
  const secs = Number(raw);
  if (!Number.isFinite(secs) || secs <= 0) return '';
  const total = Math.floor(secs);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function stripHtmlSummary(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (!/[<>]/.test(trimmed)) return trimmed;
  return trimmed
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&ndash;/gi, '–')
    .replace(/&#39;/gi, "'")
    .replace(/&quot;/gi, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

export function pickSubjectIcon(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes('physics')) return 'bolt';
  if (lower.includes('chem')) return 'science';
  if (lower.includes('math') || lower.includes('quant') || lower.includes('applied math')) return 'calculate';
  if (lower.includes('bio') || lower.includes('botany') || lower.includes('zoology')) return 'biotech';
  if (lower.includes('notice') || lower.includes('urgent') || lower.includes('orientation') || lower.includes('talk')) {
    return 'campaign';
  }
  if (
    lower.includes('english') ||
    lower.includes('hindi') ||
    lower.includes('sanskrit') ||
    lower.includes('हिंदी') ||
    lower.includes('संस्कृत')
  ) {
    return 'translate';
  }
  if (
    lower.includes('history') ||
    lower.includes('polity') ||
    lower.includes('geog') ||
    lower.includes('civics') ||
    lower.includes('econ') ||
    lower.includes('social') ||
    lower.includes('humanities') ||
    lower.includes('sociology') ||
    lower.includes('psychology')
  ) {
    return 'public';
  }
  if (
    lower.includes('computer') ||
    lower.includes('artificial intelligence') ||
    lower.includes('information technology') ||
    /\bit\b|\bai\b/.test(lower)
  ) {
    return 'computer';
  }
  if (lower.includes('account') || lower.includes('commerce') || lower.includes('business') || lower.includes('entrepreneur')) {
    return 'account_balance';
  }
  if (lower.includes('test') || lower.includes('sample paper') || lower.includes('marathon') || lower.includes('question')) {
    return 'quiz';
  }
  return 'menu_book';
}

export function extractTeacherFromTitle(title: string): string {
  const ofMatch = title.match(/\bof\s+([A-Z][a-zA-Z.\s]+?\s+(?:Sir|Ma['’]?am|Madam|Mam))\b/i);
  if (ofMatch?.[1]) return ofMatch[1].trim();
  const byMatch = title.match(/\bby\s+([A-Z][a-zA-Z.\s]+?\s+(?:Sir|Ma['’]?am|Madam|Mam|Prashant Kirad|Digraj|Shobhit))\b/i);
  if (byMatch?.[1]) return byMatch[1].trim();
  const pipeMatch = title.match(/\|\s*(Prashant Kirad|Digraj Sir|Shobhit Nirwan|Ravi Sir|Aashish Sir)\b/i);
  if (pipeMatch?.[1]) return pipeMatch[1].trim();
  return '';
}

function parseSetCookie(headers: Headers): string {
  const getSetCookieFn = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  const rawList = typeof getSetCookieFn === 'function' ? getSetCookieFn.call(headers) : [];
  const pairs: string[] = [];
  for (const raw of rawList) {
    const first = String(raw || '').split(';')[0].trim();
    if (first && first.includes('=')) pairs.push(first);
  }
  return pairs.join('; ');
}

async function fetchNewToken(endpoint: '/auth/token' | '/auth/refresh'): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), IS_SERVERLESS ? 4000 : 12000);
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'x-access-key': NT_ACCESS_KEY,
      'x-device-id': NT_DEVICE_ID,
      'x-client-version': NT_CLIENT_VERSION,
      Origin: NT_PORTAL_URL,
      Referer: `${NT_PORTAL_URL}/`,
      'User-Agent': BROWSER_UA,
    };
    if (endpoint === '/auth/refresh' && refreshCookie) {
      headers.Cookie = refreshCookie;
    }
    const res = await fetch(`${NT_API_BASE}${endpoint}`, {
      method: 'POST',
      signal: controller.signal,
      headers,
    });
    if (res.status === 429) {
      rateLimitUntil = Date.now() + COOLDOWN_MS;
      throw new Error('Next Toppers token rate limited');
    }
    if (!res.ok) {
      throw new Error(`Token request failed: ${res.status}`);
    }
    const freshCookie = parseSetCookie(res.headers);
    if (freshCookie) refreshCookie = freshCookie;
    const data = (await res.json()) as {
      token?: string;
      session_key?: string;
      expires_in?: number;
    };
    if (!data?.token || !data?.session_key) {
      throw new Error('Malformed token response');
    }
    authToken = data.token;
    sessionKeyBuf = Buffer.from(data.session_key, 'hex');
    tokenExpiresAt = Date.now() + (Number(data.expires_in) || 900) * 1000 - 60_000;
  } finally {
    clearTimeout(timer);
  }
}

async function ensureAuthToken(force = false): Promise<void> {
  if (!force && authToken && sessionKeyBuf && Date.now() < tokenExpiresAt) {
    return;
  }
  if (inFlightToken) {
    return inFlightToken;
  }
  inFlightToken = (async () => {
    try {
      if (!force && refreshCookie) {
        try {
          await fetchNewToken('/auth/refresh');
          return;
        } catch {
          // Fallback to fresh /auth/token
        }
      }
      await fetchNewToken('/auth/token');
    } finally {
      inFlightToken = null;
    }
  })();
  return inFlightToken;
}

function clearAuthToken(): void {
  authToken = null;
  sessionKeyBuf = null;
  tokenExpiresAt = 0;
}

export interface NtApiResponse<T = any> {
  ok: boolean;
  status: number;
  rateLimited: boolean;
  data: T | null;
}

export async function ntApiRequest<T = any>(
  apiPath: string,
  options: { method?: 'GET' | 'POST'; body?: unknown; timeoutMs?: number } = {}
): Promise<NtApiResponse<T>> {
  if (isNextToppersRateLimited()) {
    return { ok: false, status: 429, rateLimited: true, data: null };
  }

  const method = options.method || 'GET';
  const rawTimeout = options.timeoutMs ?? 15_000;
  const timeoutMs = IS_SERVERLESS ? Math.min(rawTimeout, 4500) : rawTimeout;
  const normalizedPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  const pathForSig = `/api${normalizedPath.split('?')[0]}`;
  const bodyStr = method === 'POST' ? JSON.stringify(options.body ?? {}) : '';
  const bodyHash = crypto.createHash('sha256').update(bodyStr).digest('hex');

  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await ensureAuthToken(attempt > 0);
      if (!authToken || !sessionKeyBuf) {
        return { ok: false, status: 401, rateLimited: false, data: null };
      }

      const reqId = crypto.randomUUID();
      const ts = Date.now().toString();
      const sigMsg = [method.toUpperCase(), pathForSig, ts, reqId, bodyHash].join('\n');
      const signature = crypto.createHmac('sha256', sessionKeyBuf).update(sigMsg).digest('hex');

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(`${NT_API_BASE}${normalizedPath}`, {
          method,
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${authToken}`,
            'x-access-key': NT_ACCESS_KEY,
            'x-device-id': NT_DEVICE_ID,
            'x-client-version': NT_CLIENT_VERSION,
            'x-timestamp': ts,
            'x-request-id': reqId,
            'x-signature': signature,
            Origin: NT_PORTAL_URL,
            Referer: `${NT_PORTAL_URL}/`,
            'User-Agent': BROWSER_UA,
          },
          body: method === 'POST' ? bodyStr : undefined,
        });

        if (res.status === 429) {
          rateLimitUntil = Date.now() + COOLDOWN_MS;
          return { ok: false, status: 429, rateLimited: true, data: null };
        }
        if (res.status === 401 && attempt === 0) {
          clearAuthToken();
          continue;
        }
        const json = (await res.json().catch(() => null)) as T | null;
        return { ok: res.ok, status: res.status, rateLimited: false, data: json };
      } finally {
        clearTimeout(timer);
      }
    } catch {
      if (attempt === 1) {
        return { ok: false, status: 500, rateLimited: false, data: null };
      }
    }
  }
  return { ok: false, status: 500, rateLimited: false, data: null };
}

export function inferNextToppersTags(title: string): string[] {
  const t = title.toLowerCase();
  const tags: string[] = [];

  if (/\b12th\b|class[\s-]*12\b/.test(t)) tags.push('Class 12');
  if (/\b11th\b|class[\s-]*11\b/.test(t)) tags.push('Class 11');
  if (/\b10th\b|class[\s-]*10\b/.test(t)) tags.push('Class 10');
  if (/\b9th\b|class[\s-]*9\b/.test(t)) tags.push('Class 9');
  if (/\b8th\b|class[\s-]*8\b/.test(t)) tags.push('Class 8');
  if (/\b7th\b|class[\s-]*7\b/.test(t)) tags.push('Class 7');

  if (/\bscience\b|\bpcmb?\b/.test(t)) tags.push('Science');
  if (/\bcommerce\b/.test(t)) tags.push('Commerce');
  if (/\bhumanities\b/.test(t)) tags.push('Humanities');
  if (/\bcuet\b/.test(t)) tags.push('CUET');
  if (/\bioqm\b|\bnsejs\b|\bsehss\b|\bolympiad\b/.test(t)) tags.push('Olympiad');
  if (/\bfoundation\b|\bnirmaan\b/.test(t)) tags.push('Foundation');
  if (/\bfree\b/.test(t)) tags.push('Free Courses');

  if (tags.length === 0) tags.push('Courses');
  return Array.from(new Set(tags));
}

function getCategoryIcon(label: string): string {
  const l = label.toLowerCase();
  if (l.includes('class')) return 'school';
  if (l.includes('science')) return 'science';
  if (l.includes('commerce')) return 'account_balance';
  if (l.includes('humanities')) return 'public';
  if (l.includes('cuet')) return 'workspace_premium';
  if (l.includes('olympiad')) return 'emoji_events';
  if (l.includes('free')) return 'lock_open';
  return 'folder';
}

export async function fetchAllNextToppersBatches(): Promise<{
  ok: boolean;
  rateLimited: boolean;
  batches: any[];
}> {
  const collected: any[] = [];
  const seen = new Set<string>();
  let anyOk = false;

  for (let page = 1; page <= 20; page++) {
    const res = await ntApiRequest<any>('/course/all-course', {
      method: 'POST',
      body: { view_type: 'all', cat_id: '0', page: String(page), limit: '50' },
      timeoutMs: 15_000,
    });
    if (res.rateLimited) {
      return { ok: anyOk, rateLimited: true, batches: collected };
    }
    if (!res.ok || !res.data) break;
    anyOk = true;

    const layouts = Array.isArray(res.data.data) ? res.data.data : [];
    const pageList = layouts
      .filter((x: any) => x && typeof x === 'object' && x.layout_type === 'course_list_layout')
      .flatMap((x: any) => (Array.isArray(x.list) ? x.list : []));

    if (pageList.length === 0) break;
    let addedOnPage = 0;
    for (const item of pageList) {
      const id = String(item?.id || '').trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      collected.push(item);
      addedOnPage += 1;
    }
    if (addedOnPage === 0 || pageList.length < 50) break;
  }

  return { ok: anyOk, rateLimited: false, batches: collected };
}

export function upsertNextToppersBatchesToDb(rawBatches: any[]): {
  inserted: number;
  updated: number;
  newActiveIds: string[];
} {
  if (!Array.isArray(rawBatches) || rawBatches.length === 0) {
    return { inserted: 0, updated: 0, newActiveIds: [] };
  }

  const now = Date.now();
  const findExisting = db.prepare(
    'SELECT id, title, description, category, exam_json, image, start_date, end_date, price, sort_order, source_provider FROM batches WHERE id = ?'
  );
  const insertBatch = db.prepare(`
    INSERT OR IGNORE INTO batches (
      id, title, description, category, exam_json, image,
      start_date, end_date, price, discount_price, action_label,
      sort_order, marco_synced, source_provider, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
  `);
  const updateBatch = db.prepare(`
    UPDATE batches
    SET title = ?,
        category = ?,
        exam_json = ?,
        image = CASE WHEN ? != '/noimage.png' THEN ? ELSE image END,
        start_date = CASE WHEN ? != '' THEN ? ELSE start_date END,
        end_date = CASE WHEN ? != '' THEN ? ELSE end_date END,
        price = ?,
        discount_price = ?,
        action_label = ?,
        sort_order = ?,
        marco_synced = 1,
        source_provider = ?,
        updated_at = ?
    WHERE id = ?
  `);
  const upsertCategory = db.prepare(`
    INSERT INTO categories (id, label, icon, sort_order, source_provider)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      label = excluded.label,
      icon = excluded.icon,
      sort_order = excluded.sort_order,
      source_provider = excluded.source_provider
  `);

  let inserted = 0;
  let updated = 0;
  const newActiveIds: string[] = [];
  const discoveredCategories = new Map<string, number>();

  const preferredOrder = [
    'Class 12',
    'Class 11',
    'Class 10',
    'Class 9',
    'Class 8',
    'Class 7',
    'Science',
    'Commerce',
    'Humanities',
    'CUET',
    'Foundation',
    'Olympiad',
    'Free Courses',
  ];

  runInTransaction(() => {
    rawBatches.forEach((raw, idx) => {
      const id = String(raw?.id || '').trim();
      if (!id) return;
      const title = String(raw?.title || 'Untitled Batch').trim();
      const tags = inferNextToppersTags(title);
      for (const tag of tags) {
        discoveredCategories.set(tag, (discoveredCategories.get(tag) || 0) + 1);
      }
      const primaryCategory = slugifyCategory(tags[0] || 'all');
      const examJson = JSON.stringify(tags);
      const image = sanitizeUrl(raw?.thumbnail, true) || '/noimage.png';
      const startDate = unixToIso(raw?.start_date);
      const endDate = unixToIso(raw?.end_date);
      const offerNum = Number(raw?.offer_price);
      const mrpNum = Number(raw?.mrp);
      const priceNum = Number.isFinite(offerNum) && offerNum > 0 ? offerNum : Number.isFinite(mrpNum) && mrpNum > 0 ? mrpNum : 0;
      const priceLabel = priceNum > 0 ? `₹${Math.round(priceNum)}` : 'FREE';
      const discountLabel = 'FREE';
      const actionLabel = raw?.is_trending ? 'Trending · Explore' : 'Explore Batch';
      const sortOrder = idx + 1;

      const existing = findExisting.get(id) as
        | {
            id: string;
            title: string;
            description: string;
            category: string;
            exam_json: string;
            image: string;
            start_date: string;
            end_date: string;
            price: string;
            sort_order: number;
            source_provider: string;
          }
        | undefined;

      if (existing) {
        const changed =
          existing.source_provider !== NT_PROVIDER ||
          existing.title !== title ||
          existing.category !== primaryCategory ||
          existing.exam_json !== examJson ||
          (image !== '/noimage.png' && existing.image !== image) ||
          (startDate && existing.start_date !== startDate) ||
          (endDate && existing.end_date !== endDate) ||
          existing.price !== priceLabel ||
          existing.sort_order !== sortOrder;

        if (changed) {
          updateBatch.run(
            title,
            primaryCategory,
            examJson,
            image,
            image,
            startDate,
            startDate,
            endDate,
            endDate,
            priceLabel,
            discountLabel,
            actionLabel,
            sortOrder,
            NT_PROVIDER,
            now,
            id
          );
          updated += 1;
        }
        return;
      }

      const res = insertBatch.run(
        id,
        title,
        tags.join(' · '),
        primaryCategory,
        examJson,
        image,
        startDate,
        endDate,
        priceLabel,
        discountLabel,
        actionLabel,
        sortOrder,
        NT_PROVIDER,
        now,
        now
      );
      if (Number(res.changes) > 0) {
        inserted += 1;
        newActiveIds.push(id);
      }
    });

    const sortedCats = Array.from(discoveredCategories.keys()).sort((a, b) => {
      const ia = preferredOrder.indexOf(a);
      const ib = preferredOrder.indexOf(b);
      if (ia !== -1 && ib !== -1) return ia - ib;
      if (ia !== -1) return -1;
      if (ib !== -1) return 1;
      return a.localeCompare(b);
    });

    sortedCats.forEach((label, idx) => {
      upsertCategory.run(label, label, getCategoryIcon(label), idx + 1, NT_PROVIDER);
    });
  });

  return { inserted, updated, newActiveIds };
}

let lastCatalogCheckAt = 0;
let inFlightInitialBatches: Promise<void> | null = null;

export function seedNextToppersFromSnapshotIfEmpty(): boolean {
  const row = db
    .prepare(`SELECT COUNT(*) AS cnt FROM batches WHERE source_provider = ?`)
    .get(NT_PROVIDER) as { cnt: number };
  if ((row?.cnt ?? 0) > 0) return false;

  const insertCat = db.prepare(`
    INSERT OR IGNORE INTO categories (id, label, icon, sort_order, source_provider)
    VALUES (?, ?, ?, ?, ?)
  `);
  const insertBatch = db.prepare(`
    INSERT OR IGNORE INTO batches (
      id, title, description, category, exam_json, image,
      start_date, end_date, price, discount_price, action_label,
      timetable_json, sort_order, marco_synced, source_provider, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
  `);

  runInTransaction(() => {
    for (const c of NT_SEED_CATEGORIES) {
      insertCat.run(c.id, c.label, c.icon, c.sort_order, NT_PROVIDER);
    }
    for (const b of NT_SEED_BATCHES) {
      insertBatch.run(
        b.id,
        b.title,
        b.description,
        b.category,
        b.exam_json,
        b.image,
        b.start_date,
        b.end_date,
        b.price,
        b.discount_price,
        b.action_label,
        b.timetable_json,
        b.sort_order,
        NT_PROVIDER,
        b.created_at,
        b.updated_at
      );
    }
  });

  return true;
}

export async function ensureInitialNextToppersBatchesLoaded(force = false): Promise<void> {
  const isServerless = Boolean(process.env.VERCEL || process.env.VERCEL_ENV || process.env.AWS_LAMBDA_FUNCTION_NAME);
  const row = db
    .prepare(`SELECT COUNT(*) AS cnt FROM batches WHERE source_provider = ?`)
    .get(NT_PROVIDER) as { cnt: number };
  const existingCount = row?.cnt ?? 0;

  if (!force && existingCount > 0) {
    // In serverless environments (Vercel), never block catalog responses on upstream refresh
    // when batches are already present in SQLite; cached batches serve in <15ms and avoid timeouts/locks.
    if (isServerless) {
      return;
    }
    if (lastCatalogCheckAt === 0) {
      try {
        const syncRow = db
          .prepare(`SELECT last_success_at FROM sync_state WHERE id = 'auto_sync'`)
          .get() as { last_success_at?: number } | undefined;
        if (syncRow?.last_success_at && syncRow.last_success_at > 0) {
          lastCatalogCheckAt = syncRow.last_success_at;
        }
      } catch {
        // Ignore sync_state lookup error
      }
    }
    if (Date.now() - lastCatalogCheckAt < BATCH_CATALOG_TTL_MS) {
      return;
    }
  }

  if (inFlightInitialBatches) {
    if (!force && existingCount > 0) return;
    await inFlightInitialBatches;
    return;
  }

  inFlightInitialBatches = (async () => {
    try {
      const fetchPromise = fetchAllNextToppersBatches();
      const res = isServerless
        ? await Promise.race([
            fetchPromise,
            new Promise<{ ok: boolean; rateLimited: boolean; batches: any[] }>((resolve) =>
              setTimeout(() => resolve({ ok: false, rateLimited: false, batches: [] }), 4500)
            ),
          ])
        : await fetchPromise;

      if (res.ok && res.batches.length > 0) {
        upsertNextToppersBatchesToDb(res.batches);
        lastCatalogCheckAt = Date.now();
        try {
          db.prepare(
            `UPDATE sync_state SET last_success_at = ?, source_available = 1 WHERE id = 'auto_sync'`
          ).run(lastCatalogCheckAt);
        } catch {
          // Ignore sync_state write failure
        }
      }
    } catch {
      // Upstream fetch failed; fall through to snapshot fallback if DB is still empty
    } finally {
      seedNextToppersFromSnapshotIfEmpty();
    }
  })().finally(() => {
    inFlightInitialBatches = null;
  });

  if (!force && existingCount > 0) {
    await Promise.race([
      inFlightInitialBatches,
      new Promise<void>((resolve) => setTimeout(resolve, 1500)),
    ]);
    return;
  }

  await inFlightInitialBatches;
}

function extractTimetableImages(html: string): string[] {
  if (!html || typeof html !== 'string') return [];
  const urls: string[] = [];
  const regex = /<img[^>]+src=["']([^"']+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(html)) !== null) {
    const clean = sanitizeUrl(match[1], false);
    if (clean && !urls.includes(clean)) urls.push(clean);
  }
  return urls;
}

export async function fetchAndSaveBatchDetails(courseId: string): Promise<{
  ok: boolean;
  timetableImages: string[];
}> {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(courseId)) return { ok: false, timetableImages: [] };
  const res = await ntApiRequest<any>('/course/course-details', {
    method: 'POST',
    body: { course_id: String(courseId), parent_id: '0' },
    timeoutMs: 12_000,
  });
  if (!res.ok || !res.data || !Array.isArray(res.data.data)) {
    return { ok: false, timetableImages: [] };
  }

  const sections = res.data.data as any[];
  const overviewSec = sections.find(
    (s) => typeof s?.type === 'string' && s.type.toLowerCase() === 'overview'
  );
  const detailsBlock = Array.isArray(overviewSec?.data)
    ? overviewSec.data.find((d: any) => d?.layout_type === 'details')?.layout_data?.[0]
    : null;

  const ttSec = sections.find(
    (s) => typeof s?.title === 'string' && s.title.toLowerCase().includes('time table')
  );
  const timetableImages = extractTimetableImages(String(ttSec?.description || ''));

  if (detailsBlock && typeof detailsBlock === 'object') {
    const title = String(detailsBlock.title || '').trim();
    const desc = stripHtmlSummary(String(detailsBlock.description || ''));
    const startDate = unixToIso(detailsBlock.start_date);
    const endDate = unixToIso(detailsBlock.end_date);
    const thumb = sanitizeUrl(detailsBlock.thumbnail, true) || '/noimage.png';
    const offerNum = Number(detailsBlock.offer_price);
    const mrpNum = Number(detailsBlock.mrp);
    const priceNum = Number.isFinite(offerNum) && offerNum > 0 ? offerNum : Number.isFinite(mrpNum) && mrpNum > 0 ? mrpNum : 0;
    const priceLabel = priceNum > 0 ? `₹${Math.round(priceNum)}` : 'FREE';
    const tags = inferNextToppersTags(title || 'Course');

    db.prepare(`
      INSERT INTO batches (
        id, title, description, category, exam_json, image,
        start_date, end_date, price, discount_price, action_label,
        sort_order, marco_synced, source_provider, timetable_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'FREE', 'Explore Batch', 9999, 1, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        title = CASE WHEN excluded.title != '' THEN excluded.title ELSE batches.title END,
        description = CASE WHEN excluded.description != '' THEN excluded.description ELSE batches.description END,
        image = CASE WHEN excluded.image != '/noimage.png' THEN excluded.image ELSE batches.image END,
        start_date = CASE WHEN excluded.start_date != '' THEN excluded.start_date ELSE batches.start_date END,
        end_date = CASE WHEN excluded.end_date != '' THEN excluded.end_date ELSE batches.end_date END,
        price = CASE WHEN excluded.price != 'FREE' THEN excluded.price ELSE batches.price END,
        timetable_json = ?,
        source_provider = ?,
        updated_at = ?
    `).run(
      courseId,
      title || `Course ${courseId}`,
      desc.slice(0, 600),
      slugifyCategory(tags[0] || 'all'),
      JSON.stringify(tags),
      thumb,
      startDate,
      endDate,
      priceLabel,
      NT_PROVIDER,
      JSON.stringify(timetableImages),
      Date.now(),
      Date.now(),
      JSON.stringify(timetableImages),
      NT_PROVIDER,
      Date.now()
    );
  } else if (timetableImages.length > 0) {
    db.prepare(`UPDATE batches SET timetable_json = ?, updated_at = ? WHERE id = ?`).run(
      JSON.stringify(timetableImages),
      Date.now(),
      courseId
    );
  }

  return { ok: true, timetableImages };
}

export async function ensureNextToppersBatchExists(batchId: string): Promise<boolean> {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(batchId)) return false;
  const row = db
    .prepare('SELECT id, source_provider FROM batches WHERE id = ?')
    .get(batchId) as { id: string; source_provider: string } | undefined;
  if (row && row.source_provider === NT_PROVIDER) return true;
  const det = await fetchAndSaveBatchDetails(batchId);
  return det.ok || Boolean(db.prepare('SELECT id FROM batches WHERE id = ? AND source_provider = ?').get(batchId, NT_PROVIDER));
}

async function fetchFolderAllContent(courseId: string, folderId: string): Promise<any[] | null> {
  const items: any[] = [];
  const seen = new Set<string>();
  let anyOk = false;

  for (let page = 1; page <= 20; page++) {
    const res = await ntApiRequest<any>('/course/all-content', {
      method: 'POST',
      body: {
        course_id: String(courseId),
        folder_id: String(folderId),
        page: String(page),
        limit: '200',
        keyword: '',
        parent_course_id: '0',
        is_free: '',
      },
      timeoutMs: 15_000,
    });
    if (!res.ok || !res.data) break;
    anyOk = true;
    const rows = Array.isArray(res.data.data) ? res.data.data : [];
    if (rows.length === 0) break;

    let added = 0;
    for (const r of rows) {
      const key = `${r?.type || ''}:${r?.entity_id || ''}:${r?.title || ''}`;
      if (!seen.has(key)) {
        seen.add(key);
        items.push(r);
        added += 1;
      }
    }
    if (added === 0 || rows.length < 200) break;
  }

  return anyOk ? items : null;
}

function sumCounts(counts: any): { videos: number; pdfs: number } {
  if (!counts || typeof counts !== 'object') return { videos: 0, pdfs: 0 };
  const videos = Number(counts.video?.free || 0) + Number(counts.video?.paid || 0);
  const pdfs =
    Number(counts.pdf?.free || 0) +
    Number(counts.pdf?.paid || 0) +
    Number(counts.notes?.free || 0) +
    Number(counts.notes?.paid || 0);
  return { videos, pdfs };
}

function isBucketFolderTitle(title: string): boolean {
  const clean = title.trim().toLowerCase();
  return /^(videos?|lectures?|pdfs?|notes?|class\s*notes?|handwritten\s*notes?|dpps?|worksheets?|nyqs?|pcps?|one\s*pagers?|schedules?|tests?|quiz(?:zes)?|slides?|assignments?|practice\s*sheets?|study\s*material)$/i.test(
    clean
  );
}

function isDppBucketTitle(title: string): boolean {
  const clean = title.trim().toLowerCase();
  return /\b(dpp|worksheet|nyq|pcp|test|quiz|practice|assignment|exercise)\b/i.test(clean);
}

const inFlightSubjectLoads = new Map<string, Promise<void>>();
const inFlightChapterLoads = new Map<string, Promise<void>>();
const inFlightContentLoads = new Map<string, Promise<void>>();
const inFlightLiveLoads = new Map<string, Promise<{ ok: boolean; rateLimited: boolean }>>();

export async function ensureNextToppersSubjectsLoaded(
  batchId: string,
  options: { backgroundIfCached?: boolean } = {}
): Promise<void> {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(batchId)) return;

  const syncRow = db
    .prepare('SELECT subject_count, source_provider, checked_at FROM batch_subject_sync WHERE batch_id = ?')
    .get(batchId) as { subject_count: number; source_provider: string; checked_at: number } | undefined;

  const existingSubjects = (
    db.prepare('SELECT COUNT(*) AS cnt FROM subjects WHERE batch_id = ?').get(batchId) as { cnt: number }
  ).cnt;

  const isFresh =
    syncRow &&
    syncRow.source_provider === NT_PROVIDER &&
    Date.now() - syncRow.checked_at < SUBJECT_SYNC_TTL_MS;

  if (existingSubjects > 0 && isFresh) return;

  const startLoad = async () => {
    if (isNextToppersRateLimited()) return;
    await fetchAndSaveBatchDetails(batchId).catch(() => {});
    const rootItems = await fetchFolderAllContent(batchId, '0');
    if (rootItems === null) return;

    const folders = rootItems.filter((x) => x?.type === 'folder');
    const rootFiles = rootItems.filter(
      (x) => x?.type === 'file' && (x?.data?.file_type === 1 || x?.data?.file_type === 2)
    );

    const now = Date.now();
    const upsertSub = db.prepare(`
      INSERT INTO subjects (id, batch_id, batch_subject_id, name, description, image, lecture_count, tag_count, icon, source_url, teachers_json, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]', ?)
      ON CONFLICT(id) DO UPDATE SET
        batch_subject_id = excluded.batch_subject_id,
        name = excluded.name,
        description = excluded.description,
        image = CASE WHEN excluded.image != '' THEN excluded.image ELSE subjects.image END,
        lecture_count = excluded.lecture_count,
        tag_count = excluded.tag_count,
        icon = excluded.icon,
        source_url = excluded.source_url,
        sort_order = excluded.sort_order
    `);

    const upsertSync = db.prepare(`
      INSERT INTO batch_subject_sync (batch_id, subject_count, source_provider, checked_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(batch_id) DO UPDATE SET
        subject_count = excluded.subject_count,
        source_provider = excluded.source_provider,
        checked_at = excluded.checked_at
    `);

    runInTransaction(() => {
      const activeIds: string[] = [];
      folders.forEach((f, idx) => {
        const fid = String(f.entity_id || '').trim();
        if (!fid) return;
        const subId = `nt_${batchId}_sub_${fid}`;
        const name = String(f.title || 'Untitled Subject').trim();
        const img = sanitizeUrl(f.data?.thumbnail, true);
        const counts = sumCounts(f.data?.content_counts);
        const foldersCount = Number(f.data?.content_counts?.folders?.total || 0);
        const parts: string[] = [];
        if (counts.pdfs > 0) parts.push(`${counts.pdfs} Notes/PDFs`);
        if (foldersCount > 0) parts.push(`${foldersCount} Folders`);
        const sourceUrl = `${NT_PORTAL_URL}/browse?course=${encodeURIComponent(batchId)}&folder=${encodeURIComponent(fid)}`;

        upsertSub.run(
          subId,
          batchId,
          fid,
          name,
          parts.join(' · '),
          img,
          counts.videos,
          counts.pdfs,
          pickSubjectIcon(name),
          sourceUrl,
          idx
        );
        activeIds.push(subId);
      });

      if (rootFiles.length > 0) {
        const subId = `nt_${batchId}_sub_root`;
        const videoCnt = rootFiles.filter((f) => f?.data?.file_type === 2).length;
        const pdfCnt = rootFiles.filter((f) => f?.data?.file_type === 1).length;
        upsertSub.run(
          subId,
          batchId,
          '0',
          'Highlights & Orientation',
          pdfCnt > 0 ? `${pdfCnt} PDFs` : 'Batch Sessions',
          '',
          videoCnt,
          pdfCnt,
          'campaign',
          `${NT_PORTAL_URL}/browse?course=${encodeURIComponent(batchId)}`,
          folders.length
        );
        activeIds.push(subId);
      }

      upsertSync.run(batchId, activeIds.length, NT_PROVIDER, now);
    });
  };

  if (existingSubjects > 0 && options.backgroundIfCached) {
    if (IS_SERVERLESS) return;
    if (!inFlightSubjectLoads.has(batchId)) {
      const p = startLoad().finally(() => inFlightSubjectLoads.delete(batchId));
      inFlightSubjectLoads.set(batchId, p);
    }
    return;
  }

  let p = inFlightSubjectLoads.get(batchId);
  if (!p) {
    p = startLoad().finally(() => inFlightSubjectLoads.delete(batchId));
    inFlightSubjectLoads.set(batchId, p);
  }
  await p;
}

export async function ensureNextToppersChaptersLoaded(
  batchId: string,
  subjectId: string,
  options: { backgroundIfCached?: boolean } = {}
): Promise<void> {
  if (!batchId || !subjectId) return;

  const syncRow = db
    .prepare('SELECT chapter_count, source_provider, checked_at FROM subject_chapter_sync WHERE subject_id = ?')
    .get(subjectId) as { chapter_count: number; source_provider: string; checked_at: number } | undefined;

  const existingCount = (
    db.prepare('SELECT COUNT(*) AS cnt FROM chapters WHERE batch_id = ? AND subject_id = ?').get(batchId, subjectId) as {
      cnt: number;
    }
  ).cnt;

  const isFresh =
    syncRow &&
    syncRow.source_provider === NT_PROVIDER &&
    Date.now() - syncRow.checked_at < CHAPTER_SYNC_TTL_MS;

  if (existingCount > 0 && isFresh) return;

  const subRow = db
    .prepare('SELECT id, name, batch_subject_id FROM subjects WHERE id = ? AND batch_id = ?')
    .get(subjectId, batchId) as { id: string; name: string; batch_subject_id: string } | undefined;
  if (!subRow) return;

  const folderId = subRow.batch_subject_id || (subjectId.startsWith(`nt_${batchId}_sub_`) ? subjectId.replace(`nt_${batchId}_sub_`, '') : '');
  if (!folderId) return;

  const startLoad = async () => {
    if (isNextToppersRateLimited()) return;
    const now = Date.now();

    const upsertCh = db.prepare(`
      INSERT INTO chapters (id, batch_id, subject_id, name, description, video_count, notes_count, dpp_count, source_url, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        description = CASE WHEN excluded.description != '' THEN excluded.description ELSE chapters.description END,
        video_count = MAX(excluded.video_count, chapters.video_count),
        notes_count = MAX(excluded.notes_count, chapters.notes_count),
        dpp_count = MAX(excluded.dpp_count, chapters.dpp_count),
        source_url = excluded.source_url,
        sort_order = excluded.sort_order
    `);

    const upsertSync = db.prepare(`
      INSERT INTO subject_chapter_sync (subject_id, batch_id, chapter_count, source_provider, checked_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(subject_id) DO UPDATE SET
        batch_id = excluded.batch_id,
        chapter_count = excluded.chapter_count,
        source_provider = excluded.source_provider,
        checked_at = excluded.checked_at
    `);

    if (folderId === '0' || folderId === 'root') {
      const rootItems = await fetchFolderAllContent(batchId, '0');
      if (rootItems === null) return;
      const rootFiles = rootItems.filter(
        (x) => x?.type === 'file' && (x?.data?.file_type === 1 || x?.data?.file_type === 2)
      );
      const vCount = rootFiles.filter((f) => f?.data?.file_type === 2).length;
      const nCount = rootFiles.filter((f) => f?.data?.file_type === 1).length;
      runInTransaction(() => {
        upsertCh.run(
          `nt_${batchId}_ch_root`,
          batchId,
          subjectId,
          'All Sessions',
          `${vCount} Lectures`,
          vCount,
          nCount,
          0,
          `nt://folder/0:direct`,
          0
        );
        upsertSync.run(subjectId, batchId, 1, NT_PROVIDER, now);
      });
      return;
    }

    const items = await fetchFolderAllContent(batchId, folderId);
    if (items === null) return;

    const folders = items.filter((x) => x?.type === 'folder');
    const directFiles = items.filter(
      (x) => x?.type === 'file' && (x?.data?.file_type === 1 || x?.data?.file_type === 2)
    );

    const bucketFolders = folders.filter((f) => isBucketFolderTitle(String(f.title || '')));
    const topicFolders = folders.filter((f) => !isBucketFolderTitle(String(f.title || '')));

    runInTransaction(() => {
      let totalCh = 0;

      if (topicFolders.length === 0) {
        // Subject directly holds Video / PDF / Worksheet folders or direct files
        let vCount = directFiles.filter((f) => f?.data?.file_type === 2).length;
        let nCount = directFiles.filter((f) => f?.data?.file_type === 1).length;
        let dCount = 0;

        for (const bf of bucketFolders) {
          const c = sumCounts(bf.data?.content_counts);
          vCount += c.videos;
          if (isDppBucketTitle(String(bf.title || ''))) {
            dCount += c.pdfs;
          } else {
            nCount += c.pdfs;
          }
        }

        const descParts: string[] = [];
        if (vCount > 0) descParts.push(`${vCount} Lectures`);
        if (nCount > 0) descParts.push(`${nCount} Notes`);
        if (dCount > 0) descParts.push(`${dCount} DPPs`);

        upsertCh.run(
          `nt_${batchId}_ch_${folderId}_all`,
          batchId,
          subjectId,
          subRow.name,
          descParts.join(' · '),
          vCount,
          nCount,
          dCount,
          `nt://folder/${folderId}`,
          0
        );
        totalCh = 1;
      } else {
        topicFolders.forEach((tf, idx) => {
          const tid = String(tf.entity_id || '').trim();
          if (!tid) return;
          const counts = sumCounts(tf.data?.content_counts);
          const descParts: string[] = [];
          if (counts.videos > 0) descParts.push(`${counts.videos} Lectures`);
          if (counts.pdfs > 0) descParts.push(`${counts.pdfs} Notes/PDFs`);

          upsertCh.run(
            `nt_${batchId}_ch_${tid}`,
            batchId,
            subjectId,
            String(tf.title || 'Untitled Chapter').trim(),
            descParts.join(' · '),
            counts.videos,
            counts.pdfs,
            0,
            `nt://folder/${tid}`,
            idx
          );
          totalCh += 1;
        });

        if (directFiles.length > 0 || bucketFolders.length > 0) {
          let vCount = directFiles.filter((f) => f?.data?.file_type === 2).length;
          let nCount = directFiles.filter((f) => f?.data?.file_type === 1).length;
          let dCount = 0;
          for (const bf of bucketFolders) {
            const c = sumCounts(bf.data?.content_counts);
            vCount += c.videos;
            if (isDppBucketTitle(String(bf.title || ''))) dCount += c.pdfs;
            else nCount += c.pdfs;
          }
          const descParts: string[] = [];
          if (vCount > 0) descParts.push(`${vCount} Lectures`);
          if (nCount > 0) descParts.push(`${nCount} Notes`);
          if (dCount > 0) descParts.push(`${dCount} DPPs`);

          upsertCh.run(
            `nt_${batchId}_ch_${folderId}_general`,
            batchId,
            subjectId,
            'General & Marathons',
            descParts.join(' · '),
            vCount,
            nCount,
            dCount,
            `nt://folder/${folderId}:direct`,
            topicFolders.length
          );
          totalCh += 1;
        }
      }

      upsertSync.run(subjectId, batchId, totalCh, NT_PROVIDER, now);
    });
  };

  if (existingCount > 0 && options.backgroundIfCached) {
    if (IS_SERVERLESS) return;
    if (!inFlightChapterLoads.has(subjectId)) {
      const p = startLoad().finally(() => inFlightChapterLoads.delete(subjectId));
      inFlightChapterLoads.set(subjectId, p);
    }
    return;
  }

  let p = inFlightChapterLoads.get(subjectId);
  if (!p) {
    p = startLoad().finally(() => inFlightChapterLoads.delete(subjectId));
    inFlightChapterLoads.set(subjectId, p);
  }
  await p;
}

interface CollectedFileItem {
  item: any;
  folderTrail: string[];
}

async function collectFilesRecursive(
  courseId: string,
  folderId: string,
  directOnly: boolean,
  trail: string[],
  depth = 0
): Promise<CollectedFileItem[] | null> {
  if (depth > 4) return [];
  const rows = await fetchFolderAllContent(courseId, folderId);
  if (rows === null) return null;

  const results: CollectedFileItem[] = [];
  for (const r of rows) {
    if (r?.type === 'file') {
      results.push({ item: r, folderTrail: trail });
    } else if (r?.type === 'folder') {
      const fTitle = String(r.title || '').trim();
      const childFid = String(r.entity_id || '').trim();
      if (!childFid) continue;
      if (directOnly && !isBucketFolderTitle(fTitle)) {
        continue;
      }
      const subFiles = await collectFilesRecursive(courseId, childFid, false, [...trail, fTitle], depth + 1);
      if (subFiles) {
        results.push(...subFiles);
      }
    }
  }
  return results;
}

function upsertCollectedContents(
  batchId: string,
  subjectId: string,
  chapterId: string,
  collected: CollectedFileItem[]
): number {
  const now = Date.now();
  const upsertContent = db.prepare(`
    INSERT INTO contents (
      id, batch_id, subject_id, chapter_id, content_type, teacher_name, name, description,
      image, duration, content_date, destination_url, notes_url,
      program_id, source_subject_id, topic_id, video_id, type_id, video_url, sort_order
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      content_type = excluded.content_type,
      teacher_name = CASE WHEN excluded.teacher_name != '' THEN excluded.teacher_name ELSE contents.teacher_name END,
      name = excluded.name,
      description = CASE WHEN excluded.description != '' THEN excluded.description ELSE contents.description END,
      image = CASE WHEN excluded.image != '/noimage.png' THEN excluded.image ELSE contents.image END,
      duration = CASE WHEN excluded.duration != '' THEN excluded.duration ELSE contents.duration END,
      content_date = CASE WHEN excluded.content_date != '' THEN excluded.content_date ELSE contents.content_date END,
      destination_url = CASE WHEN excluded.destination_url != '' THEN excluded.destination_url ELSE contents.destination_url END,
      notes_url = CASE WHEN excluded.notes_url != '' THEN excluded.notes_url ELSE contents.notes_url END,
      program_id = excluded.program_id,
      source_subject_id = excluded.source_subject_id,
      topic_id = excluded.topic_id,
      video_id = excluded.video_id,
      type_id = excluded.type_id,
      video_url = excluded.video_url,
      sort_order = excluded.sort_order
  `);

  const upsertSync = db.prepare(`
    INSERT INTO chapter_content_sync (chapter_id, subject_id, batch_id, item_count, source_provider, checked_at)
    VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(chapter_id) DO UPDATE SET
      subject_id = excluded.subject_id,
      batch_id = excluded.batch_id,
      item_count = excluded.item_count,
      source_provider = excluded.source_provider,
      checked_at = excluded.checked_at
  `);

  let count = 0;

  runInTransaction(() => {
    collected.forEach((entry, idx) => {
      const raw = entry.item;
      const d = raw?.data && typeof raw.data === 'object' ? raw.data : {};
      const fileType = Number(d.file_type);
      if (fileType !== 1 && fileType !== 2) return;

      const entityId = String(raw.entity_id || d.id || '').trim();
      if (!entityId) return;

      const trailStr = entry.folderTrail.join(' ');
      const isDpp = fileType === 1 && isDppBucketTitle(trailStr);
      const contentType: 'Lectures' | 'Notes' | 'Dpps' =
        fileType === 2 ? 'Lectures' : isDpp ? 'Dpps' : 'Notes';

      const name = String(raw.title || d.title || 'Untitled').trim();
      const teacher = extractTeacherFromTitle(name);
      const image = sanitizeUrl(d.thumbnail, true) || '/noimage.png';
      const duration = fileType === 2 ? formatDurationSeconds(d.duration) : '';
      const contentDate = unixToIso(d.created_at);
      const desc = stripHtmlSummary(String(d.description || ''));
      const vdcId = String(d.vdc_id || '').trim();
      const videoType = String(d.video_type ?? '').trim();
      const rawFileUrl = sanitizeUrl(d.file_url, false);
      const downloadUrlsJson =
        typeof d.download_urls === 'string' && d.download_urls.trim() ? d.download_urls.trim() : '';

      const itemId = `nt_cnt_${batchId}_${entityId}`;
      const destUrl =
        fileType === 2
          ? rawFileUrl || (vdcId || downloadUrlsJson ? `/api/lectures/${encodeURIComponent(itemId)}/open` : '')
          : isValidNotesUrl(rawFileUrl);
      const notesUrl = fileType === 1 ? isValidNotesUrl(rawFileUrl) : '';

      upsertContent.run(
        itemId,
        batchId,
        subjectId,
        chapterId,
        contentType,
        teacher,
        name,
        desc,
        image,
        duration,
        contentDate,
        destUrl,
        notesUrl,
        entityId,
        batchId,
        String(raw.parent_id || ''),
        vdcId,
        videoType,
        downloadUrlsJson,
        idx
      );
      count += 1;
    });

    syncLectureNotesUrlsForChapter(chapterId);
    syncChapterCounts(chapterId);
    syncSubjectLectureCount(subjectId);
    upsertSync.run(chapterId, subjectId, batchId, count, NT_PROVIDER, now);
  });

  return count;
}

export async function ensureNextToppersChapterContentsLoaded(
  batchId: string,
  subjectId: string,
  chapterId: string,
  options: { backgroundIfCached?: boolean; forceRefresh?: boolean } = {}
): Promise<void> {
  if (!batchId || !subjectId || !chapterId) return;

  const syncRow = db
    .prepare('SELECT item_count, source_provider, checked_at FROM chapter_content_sync WHERE chapter_id = ?')
    .get(chapterId) as { item_count: number; source_provider: string; checked_at: number } | undefined;

  const existingCount = (
    db
      .prepare('SELECT COUNT(*) AS cnt FROM contents WHERE batch_id = ? AND subject_id = ? AND chapter_id = ?')
      .get(batchId, subjectId, chapterId) as { cnt: number }
  ).cnt;

  const isFresh =
    !options.forceRefresh &&
    syncRow &&
    syncRow.source_provider === NT_PROVIDER &&
    Date.now() - syncRow.checked_at < CONTENT_SYNC_TTL_MS;

  if (!options.forceRefresh && existingCount > 0 && isFresh) return;

  const chRow = db
    .prepare('SELECT id, source_url FROM chapters WHERE id = ? AND subject_id = ? AND batch_id = ?')
    .get(chapterId, subjectId, batchId) as { id: string; source_url: string } | undefined;
  if (!chRow) return;

  const match = String(chRow.source_url || '').match(/^nt:\/\/folder\/([^:]+)(:direct)?$/);
  if (!match?.[1]) return;

  const targetFolderId = match[1];
  const directOnly = Boolean(match[2]);

  const startLoad = async () => {
    if (isNextToppersRateLimited()) return;
    const collected = await collectFilesRecursive(batchId, targetFolderId, directOnly, []);
    if (collected === null) return;
    upsertCollectedContents(batchId, subjectId, chapterId, collected);
  };

  if (existingCount > 0 && options.backgroundIfCached) {
    if (IS_SERVERLESS) return;
    if (!inFlightContentLoads.has(chapterId)) {
      const p = startLoad().finally(() => inFlightContentLoads.delete(chapterId));
      inFlightContentLoads.set(chapterId, p);
    }
    return;
  }

  let p = inFlightContentLoads.get(chapterId);
  if (!p) {
    p = startLoad().finally(() => inFlightContentLoads.delete(chapterId));
    inFlightContentLoads.set(chapterId, p);
  }
  await p;
}

export async function ensureNextToppersSubjectAllContentsLoaded(
  batchId: string,
  subjectId: string,
  options: { backgroundIfCached?: boolean } = {}
): Promise<void> {
  const startedAt = Date.now();
  await ensureNextToppersChaptersLoaded(batchId, subjectId, options);
  const chapters = db
    .prepare('SELECT id FROM chapters WHERE batch_id = ? AND subject_id = ? ORDER BY sort_order ASC')
    .all(batchId, subjectId) as Array<{ id: string }>;

  const concurrency = IS_SERVERLESS ? 3 : 2;
  for (let i = 0; i < chapters.length; i += concurrency) {
    if (isNextToppersRateLimited()) break;
    if (IS_SERVERLESS && Date.now() - startedAt > 4800) break;
    const chunk = chapters.slice(i, i + concurrency);
    await Promise.all(
      chunk.map((ch) => ensureNextToppersChapterContentsLoaded(batchId, subjectId, ch.id, options).catch(() => {}))
    );
  }
}

export interface PlayInfoResult {
  available: boolean;
  type: 'hls' | 'dash' | 'mp4' | 'youtube' | 'pdf' | 'unavailable';
  title: string;
  teacherName: string;
  duration: string;
  thumbnail: string;
  streamUrl: string;
  qualities: Array<{ title: string; url: string }>;
  clearKeySecret?: string;
  reason?: string;
}

function parseDownloadQualities(rawJson: string): Array<{ title: string; url: string }> {
  if (!rawJson) return [];
  try {
    const parsed = JSON.parse(rawJson);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((q) => q && typeof q === 'object' && typeof q.url === 'string')
      .map((q) => ({
        title: String(q.title || 'Stream').replace(/p30$/i, 'p').replace(/^(\d+)$/, '$1p'),
        url: sanitizeUrl(q.url, false),
      }))
      .filter((q) => Boolean(q.url))
      .sort((a, b) => (parseInt(b.title, 10) || 0) - (parseInt(a.title, 10) || 0));
  } catch {
    return [];
  }
}

export interface PlayInfoContext {
  batchId?: string;
  subjectId?: string;
  chapterId?: string;
  videoId?: string;
  title?: string;
  teacherName?: string;
  duration?: string;
  image?: string;
  destinationUrl?: string;
}

function buildRowFromRawNtItem(batchId: string, entityId: string, rawItem: any) {
  const d = rawItem?.data && typeof rawItem.data === 'object' ? rawItem.data : rawItem || {};
  const fileType = Number(d.file_type);
  const inferredType = fileType === 1 ? 'Notes' : 'Lectures';
  const rawFileUrl = sanitizeUrl(d.file_url, false);
  const downloadUrlsJson =
    typeof d.download_urls === 'string' && d.download_urls.trim() ? d.download_urls.trim() : '';
  return {
    id: `nt_cnt_${batchId}_${entityId}`,
    batch_id: batchId,
    content_type: inferredType,
    name: String(rawItem?.title || d.title || 'Lecture').trim(),
    teacher_name: extractTeacherFromTitle(String(rawItem?.title || d.title || '')),
    duration: fileType === 1 ? '' : formatDurationSeconds(d.duration),
    image: sanitizeUrl(d.thumbnail, true) || '/noimage.png',
    destination_url: rawFileUrl,
    notes_url: fileType === 1 ? isValidNotesUrl(rawFileUrl) : '',
    program_id: entityId,
    source_subject_id: batchId,
    video_id: String(d.vdc_id || '').trim(),
    type_id: String(d.video_type ?? '').trim(),
    video_url: downloadUrlsJson,
  };
}

export async function resolveNextToppersPlayInfo(
  contentId: string,
  context: PlayInfoContext = {}
): Promise<PlayInfoResult> {
  const selectRowSql = `SELECT id, batch_id, content_type, name, teacher_name, duration, image, destination_url, notes_url,
              program_id, source_subject_id, video_id, type_id, video_url
       FROM contents WHERE id = ?`;

  let row = db.prepare(selectRowSql).get(contentId) as any;

  // Multi-container serverless recovery when local /tmp SQLite hasn't synced this chapter's contents yet
  if (!row) {
    const ntMatch = contentId.match(/^nt_(?:cnt|live)_([a-zA-Z0-9-]+)_([a-zA-Z0-9-]+)$/);
    const fallbackCourseId = (context.batchId || ntMatch?.[1] || '').trim();
    const fallbackEntityId = (ntMatch?.[2] || '').trim();

    // Fast path 1: caller passed videoId + batchId directly from already-loaded chapter/subject list
    if (fallbackCourseId && fallbackEntityId && context.videoId) {
      row = {
        id: contentId,
        batch_id: fallbackCourseId,
        content_type: 'Lectures',
        name: context.title || 'Lecture',
        teacher_name: context.teacherName || '',
        duration: context.duration || '',
        image: context.image || '/noimage.png',
        destination_url: context.destinationUrl || '',
        notes_url: '',
        program_id: fallbackEntityId,
        source_subject_id: fallbackCourseId,
        video_id: context.videoId.trim(),
        type_id: '',
        video_url: '',
      };
    }

    // Fast path 2: caller passed batchId + subjectId + chapterId -> hydrate that exact chapter
    if (!row && fallbackCourseId && context.subjectId && context.chapterId) {
      await ensureNextToppersBatchExists(fallbackCourseId).catch(() => false);
      await ensureNextToppersSubjectsLoaded(fallbackCourseId, { backgroundIfCached: true }).catch(() => {});
      await ensureNextToppersChaptersLoaded(fallbackCourseId, context.subjectId, { backgroundIfCached: true }).catch(
        () => {}
      );
      await ensureNextToppersChapterContentsLoaded(fallbackCourseId, context.subjectId, context.chapterId, {
        forceRefresh: true,
      }).catch(() => {});
      row = db.prepare(selectRowSql).get(contentId) as any;
    }

    // Fast path 3: stateless lookup using only nt_cnt_<batchId>_<entityId> / nt_live_<batchId>_<entityId>
    if (!row && fallbackCourseId && fallbackEntityId) {
      const recoveryStarted = Date.now();
      const recoveryBudgetMs = IS_SERVERLESS ? 4200 : 12000;

      // Check root items first (live classes & Highlights/Orientation videos)
      const rootItems = await fetchFolderAllContent(fallbackCourseId, '0').catch(() => null);
      if (Array.isArray(rootItems)) {
        const directMatch = rootItems.find(
          (x) => x?.type === 'file' && String(x.entity_id || x.data?.id || '').trim() === fallbackEntityId
        );
        if (directMatch) {
          row = buildRowFromRawNtItem(fallbackCourseId, fallbackEntityId, directMatch);
        }
      }

      // If still not found, ensure subjects & chapters exist, then scan chapters prioritizing un-synced & _general/_all
      if (!row && !isNextToppersRateLimited() && Date.now() - recoveryStarted < recoveryBudgetMs) {
        await ensureNextToppersSubjectsLoaded(fallbackCourseId, { backgroundIfCached: true }).catch(() => {});
        const subjects = db
          .prepare('SELECT id FROM subjects WHERE batch_id = ? ORDER BY sort_order ASC')
          .all(fallbackCourseId) as Array<{ id: string }>;

        for (const sub of subjects) {
          if (isNextToppersRateLimited() || Date.now() - recoveryStarted > recoveryBudgetMs) break;
          const chCnt = (
            db.prepare('SELECT COUNT(*) AS cnt FROM chapters WHERE batch_id = ? AND subject_id = ?').get(
              fallbackCourseId,
              sub.id
            ) as { cnt: number }
          ).cnt;
          if (chCnt === 0) {
            await ensureNextToppersChaptersLoaded(fallbackCourseId, sub.id, { backgroundIfCached: true }).catch(() => {});
          }
        }

        const chapters = db
          .prepare(
            `SELECT c.id, c.subject_id, s.checked_at
             FROM chapters c
             LEFT JOIN chapter_content_sync s ON s.chapter_id = c.id
             WHERE c.batch_id = ?
             ORDER BY
               CASE WHEN s.checked_at IS NULL THEN 0 ELSE 1 END ASC,
               CASE WHEN c.id LIKE '%\\_general' ESCAPE '\\' OR c.id LIKE '%\\_all' ESCAPE '\\' OR c.id LIKE '%\\_root' ESCAPE '\\' THEN 0 ELSE 1 END ASC,
               c.sort_order ASC`
          )
          .all(fallbackCourseId) as Array<{ id: string; subject_id: string; checked_at: number | null }>;

        const concurrency = IS_SERVERLESS ? 3 : 2;
        for (let i = 0; i < chapters.length; i += concurrency) {
          if (isNextToppersRateLimited() || Date.now() - recoveryStarted > recoveryBudgetMs) break;
          const chunk = chapters.slice(i, i + concurrency);
          await Promise.all(
            chunk.map((ch) =>
              ensureNextToppersChapterContentsLoaded(fallbackCourseId, ch.subject_id, ch.id, {
                forceRefresh: ch.checked_at !== null,
              }).catch(() => {})
            )
          );
          row = db.prepare(selectRowSql).get(contentId) as any;
          if (row) break;
        }
      }
    }
  }

  if (!row) {
    return {
      available: false,
      type: 'unavailable',
      title: context.title || 'Lecture',
      teacherName: context.teacherName || '',
      duration: context.duration || '',
      thumbnail: context.image || '/noimage.png',
      streamUrl: '',
      qualities: [],
      reason: 'Lecture not found.',
    };
  }

  const title = row.name || 'Lecture';
  const teacherName = row.teacher_name || '';
  const duration = row.duration || '';
  const thumbnail = row.image || '/noimage.png';
  const courseId = row.source_subject_id || row.batch_id;
  const entityId = row.program_id || '';
  const vdcId = row.video_id || '';
  const qualities = parseDownloadQualities(row.video_url || '');

  // If this is a Notes / DPP PDF item
  if (row.content_type === 'Notes' || row.content_type === 'Dpps') {
    const existingPdf = isValidNotesUrl(row.notes_url || row.destination_url);
    if (existingPdf) {
      return {
        available: true,
        type: 'pdf',
        title,
        teacherName,
        duration,
        thumbnail,
        streamUrl: existingPdf,
        qualities: [],
      };
    }
    if (courseId && entityId) {
      const cd = await ntApiRequest<any>(
        `/course/content-details?content_id=${encodeURIComponent(entityId)}&course_id=${encodeURIComponent(courseId)}`,
        { method: 'GET', timeoutMs: 10_000 }
      );
      const fetchedUrl = isValidNotesUrl(cd.data?.data?.file_url || cd.data?.file_url);
      if (fetchedUrl) {
        db.prepare(`UPDATE contents SET destination_url = ?, notes_url = ? WHERE id = ?`).run(
          fetchedUrl,
          fetchedUrl,
          contentId
        );
        return {
          available: true,
          type: 'pdf',
          title,
          teacherName,
          duration,
          thumbnail,
          streamUrl: fetchedUrl,
          qualities: [],
        };
      }
    }
    return {
      available: false,
      type: 'unavailable',
      title,
      teacherName,
      duration,
      thumbnail,
      streamUrl: '',
      qualities: [],
      reason: 'This PDF is currently locked or unavailable from Next Toppers.',
    };
  }

  // 1. Authorized Next Toppers CloudFront VOD/HLS/DASH resolution via /video-url
  let resolvedUrl = '';
  if (courseId && entityId && vdcId) {
    const vu = await ntApiRequest<any>(
      `/video-url?content_id=${encodeURIComponent(entityId)}&course_id=${encodeURIComponent(courseId)}&videoid=${encodeURIComponent(vdcId)}`,
      { method: 'GET', timeoutMs: 12_000 }
    );
    const candidate = sanitizeUrl(vu.data?.data?.file_url, false);
    if (candidate) {
      resolvedUrl = candidate;
    }
  }

  // 2. Fallback to /course/content-details if no vdc_id (e.g. YouTube or direct file_url)
  if (!resolvedUrl && courseId && entityId) {
    const cd = await ntApiRequest<any>(
      `/course/content-details?content_id=${encodeURIComponent(entityId)}&course_id=${encodeURIComponent(courseId)}`,
      { method: 'GET', timeoutMs: 10_000 }
    );
    const detailUrl = sanitizeUrl(cd.data?.data?.file_url || cd.data?.file_url, false);
    if (detailUrl) {
      resolvedUrl = detailUrl;
    }
  }

  // 3. Fallback to highest-quality download_url if primary stream endpoint failed
  if (!resolvedUrl && qualities.length > 0) {
    resolvedUrl = qualities[0].url;
  }

  if (!resolvedUrl) {
    return {
      available: false,
      type: 'unavailable',
      title,
      teacherName,
      duration,
      thumbnail,
      streamUrl: '',
      qualities,
      reason: 'Playback URL is locked or unavailable from Next Toppers.',
    };
  }

  const lower = resolvedUrl.toLowerCase();
  let type: PlayInfoResult['type'] = 'hls';
  if (lower.includes('youtube.com') || lower.includes('youtu.be')) {
    type = 'youtube';
  } else if (lower.includes('.mpd')) {
    type = 'dash';
  } else if (/\.(mp4|webm|mov|m4v)(\?|$)/.test(lower) || lower.includes('/videos/download/')) {
    type = 'mp4';
  } else {
    type = 'hls';
  }

  return {
    available: true,
    type,
    title,
    teacherName,
    duration,
    thumbnail,
    streamUrl: resolvedUrl,
    qualities,
    ...(type === 'dash' ? { clearKeySecret: 'x7!LD@L8wV1Lm' } : {}),
  };
}

export async function ensureNextToppersBatchLiveLoaded(
  batchId: string,
  options: { forceRefresh?: boolean } = {}
): Promise<{ ok: boolean; rateLimited: boolean; timetableImages: string[] }> {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(batchId)) {
    return { ok: false, rateLimited: false, timetableImages: [] };
  }

  const syncRow = db
    .prepare('SELECT checked_at, source_provider FROM batch_live_sync WHERE batch_id = ?')
    .get(batchId) as { checked_at: number; source_provider: string } | undefined;

  const isFresh =
    !options.forceRefresh &&
    syncRow &&
    syncRow.source_provider === NT_PROVIDER &&
    Date.now() - syncRow.checked_at < LIVE_SYNC_TTL_MS;

  if (isFresh) {
    const batchRow = db
      .prepare('SELECT timetable_json FROM batches WHERE id = ?')
      .get(batchId) as { timetable_json?: string } | undefined;
    let timetableImages: string[] = [];
    try {
      const parsed = JSON.parse(batchRow?.timetable_json || '[]');
      if (Array.isArray(parsed)) timetableImages = parsed;
    } catch {
      timetableImages = [];
    }
    return { ok: true, rateLimited: false, timetableImages };
  }

  const run = async () => {
    const det = await fetchAndSaveBatchDetails(batchId);
    // Check root items for any live-flagged items (is_live === 1)
    const rootItems = await fetchFolderAllContent(batchId, '0');
    const now = Date.now();
    const todayIst = toIstDayString(now);

    if (rootItems !== null) {
      const liveItems = rootItems.filter(
        (x) => x?.type === 'file' && Number(x?.data?.is_live) > 0
      );

      runInTransaction(() => {
        db.prepare(`DELETE FROM live_schedules WHERE batch_id = ? AND source_provider = ?`).run(
          batchId,
          NT_PROVIDER
        );

        const upsertLive = db.prepare(`
          INSERT INTO live_schedules (
            id, batch_id, name, subject_name, teacher_name, image, duration,
            schedule_date, schedule_day, status, destination_url, source_provider, sort_order
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `);

        liveItems.forEach((item, idx) => {
          const d = item.data || {};
          const entityId = String(item.entity_id || d.id || idx).trim();
          const createdIso = unixToIso(d.created_at) || new Date(now).toISOString();
          const schedDay = toIstDayString(createdIso);
          const status = Number(d.is_live) === 1 ? 'LIVE' : Number(d.is_live) === 2 ? 'UPCOMING' : 'ENDED';
          const contentId = `nt_cnt_${batchId}_${entityId}`;
          const destUrl = d.vdc_id || d.download_urls ? `/api/lectures/${encodeURIComponent(contentId)}/open` : '';
          const title = String(item.title || 'Live Class').trim();

          upsertLive.run(
            `nt_live_${batchId}_${entityId}`,
            batchId,
            title,
            '',
            extractTeacherFromTitle(title),
            sanitizeUrl(d.thumbnail, true) || '/noimage.png',
            formatDurationSeconds(d.duration),
            createdIso,
            schedDay || todayIst,
            status,
            destUrl,
            NT_PROVIDER,
            idx
          );
        });

        db.prepare(`
          INSERT INTO batch_live_sync (batch_id, item_count, source_day, source_provider, checked_at)
          VALUES (?, ?, ?, ?, ?)
          ON CONFLICT(batch_id) DO UPDATE SET
            item_count = excluded.item_count,
            source_day = excluded.source_day,
            source_provider = excluded.source_provider,
            checked_at = excluded.checked_at
        `).run(batchId, liveItems.length, todayIst, NT_PROVIDER, now);
      });
    }

    const batchRow = db
      .prepare('SELECT timetable_json FROM batches WHERE id = ?')
      .get(batchId) as { timetable_json?: string } | undefined;
    let timetableImages: string[] = det.timetableImages;
    if (timetableImages.length === 0 && batchRow?.timetable_json) {
      try {
        const parsed = JSON.parse(batchRow.timetable_json);
        if (Array.isArray(parsed)) timetableImages = parsed;
      } catch {
        timetableImages = [];
      }
    }

    return { ok: det.ok || rootItems !== null, rateLimited: isNextToppersRateLimited(), timetableImages };
  };

  let pending = inFlightLiveLoads.get(batchId);
  if (!pending) {
    pending = run().finally(() => inFlightLiveLoads.delete(batchId));
    inFlightLiveLoads.set(batchId, pending);
  }
  const result = await pending;
  const batchRow = db
    .prepare('SELECT timetable_json FROM batches WHERE id = ?')
    .get(batchId) as { timetable_json?: string } | undefined;
  let timetableImages: string[] = [];
  try {
    const parsed = JSON.parse(batchRow?.timetable_json || '[]');
    if (Array.isArray(parsed)) timetableImages = parsed;
  } catch {
    timetableImages = [];
  }
  return { ...result, timetableImages };
}
