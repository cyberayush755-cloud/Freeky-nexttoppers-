import crypto from 'node:crypto';
import {
  db,
  extractLectureNumberKey,
  isValidNotesUrl,
  normalizeNoteMatchTitle,
  replacePwMarcoBannerUrl,
  runInTransaction,
  sanitizeUrl,
  slugifyCategory,
  syncChapterCounts,
  syncLectureNotesUrlsForChapter,
  syncSubjectLectureCount,
} from './db.ts';

export const SOURCE_ORIGIN = 'https://web.pwmarco.xyz';
export const SOURCE_PORTAL_URL = 'https://web.pwmarco.xyz/study/batches';
export const SOURCE_API_BASE = 'https://web.pwmarco.xyz/api';
export const BATCHES_CATALOG_URL = 'https://web.pwmarco.xyz/api/AllBatches?page=1';
export const SOURCE_PROVIDER = 'pwmarco';

const RECHECK_TTL_MS = 15 * 60 * 1000;
const FALLBACK_RECHECK_TTL_MS = 15 * 60 * 1000;
const LIVE_RECHECK_TTL_MS = 30 * 1000;
const SOURCE_COOLDOWN_MS = 45 * 1000;
const GUEST_COOKIE_TTL_MS = 20 * 60 * 1000;
const MIN_REQUEST_INTERVAL_MS = 850;

export function isMarcoRateLimited(): boolean {
  return Date.now() < sourceCooldownUntil;
}

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function toIstDayString(input: string | number | Date = Date.now()): string {
  const ms = input instanceof Date ? input.getTime() : typeof input === 'number' ? input : Date.parse(String(input));
  const safeMs = Number.isFinite(ms) ? ms : Date.now();
  const ist = new Date(safeMs + 5.5 * 60 * 60 * 1000);
  const y = ist.getUTCFullYear();
  const m = String(ist.getUTCMonth() + 1).padStart(2, '0');
  const d = String(ist.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function pickSubjectIcon(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes('physics')) return 'bolt';
  if (lower.includes('chem')) return 'science';
  if (lower.includes('math') || lower.includes('quant') || lower.includes('aptitude')) return 'calculate';
  if (lower.includes('bio') || lower.includes('botany') || lower.includes('zoology')) return 'biotech';
  if (lower.includes('notice') || lower.includes('announc') || lower.includes('orientation')) return 'campaign';
  if (
    lower.includes('english') ||
    lower.includes('hindi') ||
    lower.includes('sanskrit') ||
    lower.includes('marathi') ||
    lower.includes('bengali')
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
    lower.includes('gk') ||
    lower.includes('current') ||
    lower.includes('general studies')
  ) {
    return 'public';
  }
  if (lower.includes('computer') || lower.includes('coding') || lower.includes('it')) return 'computer';
  if (lower.includes('account') || lower.includes('commerce') || lower.includes('business')) return 'account_balance';
  if (lower.includes('test') || lower.includes('mock') || lower.includes('dpp') || lower.includes('practice')) {
    return 'quiz';
  }
  return 'menu_book';
}

export function extractTeacherFromSubjectName(name: string): string {
  const trimmed = name.trim();
  const match = trimmed.match(/^.+?\s+by\s+(.+)$/i);
  if (match && match[1]) {
    return match[1].trim();
  }
  return '';
}

export function extractTeacherFromContentTitle(title: string): string {
  const inlineMatch = title.match(/\bby\s+([A-Z][a-zA-Z.\s()]+?\s+(?:Sir|Ma['’]?am|Madam|Mam))\b/i);
  if (inlineMatch && inlineMatch[1]) {
    return inlineMatch[1].trim();
  }
  const suffixMatch = title.match(/\|\|\s*(?:[a-zA-Z\s]+?\s+by\s+)?([^|]+?)\s*$/i);
  if (suffixMatch && suffixMatch[1]) {
    const candidate = suffixMatch[1].trim();
    if (/sir|ma['’]?am|madam|mam/i.test(candidate)) {
      return candidate.replace(/^(?:physics|chemistry|maths?|biology|botany|zoology)\s+by\s+/i, '').trim();
    }
  }
  return '';
}

export function extractSubjectSlug(batchId: string, subjectId: string, sourceUrl = ''): string {
  if (sourceUrl) {
    try {
      const parsed = new URL(sourceUrl);
      const qSlug = (parsed.searchParams.get('subjectSlug') || '').trim();
      if (qSlug) return qSlug;
      const pathMatch = parsed.pathname.match(/\/subjects\/([^/?#]+)/i);
      if (pathMatch?.[1]) return decodeURIComponent(pathMatch[1]);
    } catch {
      // Fall through to legacy pattern matching
    }
    const match = sourceUrl.match(/#(?:subject|contents|topic)\/[^/]+\/([^/?#]+)/);
    if (match?.[1]) return decodeURIComponent(match[1]);
  }
  if (subjectId.startsWith(`${batchId}_`)) {
    return subjectId.slice(batchId.length + 1);
  }
  return subjectId;
}

export function extractGlobalSubjectIdFromUrl(sourceUrl = ''): string {
  if (!sourceUrl) return '';
  try {
    const parsed = new URL(sourceUrl);
    const val = (parsed.searchParams.get('globalSubjectId') || '').trim();
    return /^[0-9a-f]{24}$/i.test(val) ? val : '';
  } catch {
    return '';
  }
}

export function extractTopicId(subjectId: string, chapterId: string, sourceUrl = ''): string {
  if (sourceUrl) {
    try {
      const parsed = new URL(sourceUrl);
      const qTopicId = (parsed.searchParams.get('topicId') || parsed.searchParams.get('topicSlug') || '').trim();
      if (qTopicId) return qTopicId;
      const pathMatch = parsed.pathname.match(/\/subject-topics\/([^/?#]+)/i);
      if (pathMatch?.[1]) return decodeURIComponent(pathMatch[1]);
    } catch {
      // Fall through to legacy pattern matching
    }
    const match = sourceUrl.match(/#(?:topic|contents)\/[^/]+\/[^/]+\/([^/?#]+)/);
    if (match?.[1]) return decodeURIComponent(match[1]);
  }
  if (chapterId.startsWith(`${subjectId}_`)) {
    return chapterId.slice(subjectId.length + 1);
  }
  return chapterId;
}

export function decodePwEnc(payload: unknown): any {
  if (!payload || typeof payload !== 'object') return payload;
  const obj = payload as Record<string, unknown>;
  if (obj.v !== '1' || typeof obj.d !== 'string') {
    return payload;
  }

  const d = obj.d;
  const dot = d.indexOf('.');
  if (dot <= 0) return payload;

  try {
    const salt = d.slice(0, dot);
    const bytes = Array.from(Buffer.from(d.slice(dot + 1), 'base64')).reverse();
    const key = `p9Wm4rc0::sEaLv1${salt}`;

    let hash = 0x811c9dc5;
    for (let i = 0; i < key.length; i++) {
      hash ^= key.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }

    let state = (hash >>> 0) || 0x9e3779b9;
    const out = Buffer.alloc(bytes.length);
    for (let i = 0; i < bytes.length; i++) {
      state ^= (state << 13) >>> 0;
      state ^= (state >>> 17) >>> 0;
      state ^= (state << 5) >>> 0;
      state >>>= 0;
      out[i] = bytes[i] ^ (state & 0xff);
    }
    return JSON.parse(out.toString('utf8'));
  } catch {
    return payload;
  }
}

let lastRequestAt = 0;
let queueChain: Promise<void> = Promise.resolve();
let sourceCooldownUntil = 0;

let sessionCookieHeader = '';
let sessionCookieFetchedAt = 0;
let inFlightCookieSeed: Promise<string> | null = null;

function scheduleMarcoSlot(): Promise<void> {
  const next = queueChain.then(async () => {
    const now = Date.now();
    const wait = Math.max(0, lastRequestAt + MIN_REQUEST_INTERVAL_MS - now);
    if (wait > 0) {
      await new Promise((r) => setTimeout(r, wait));
    }
    lastRequestAt = Date.now();
  });
  queueChain = next.catch(() => {});
  return next;
}

function parseSetCookieHeaders(headers: Headers): string {
  const getSetCookieFn = (headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  let rawCookies: string[] = [];
  if (typeof getSetCookieFn === 'function') {
    rawCookies = getSetCookieFn.call(headers);
  } else {
    const combined = headers.get('set-cookie');
    if (combined) {
      rawCookies = combined.split(/,(?=\s*[^;=,\s]+=[^;,]+)/g);
    }
  }

  const pairs: string[] = [];
  for (const raw of rawCookies) {
    const firstPart = String(raw || '').split(';')[0].trim();
    if (firstPart && firstPart.includes('=')) {
      pairs.push(firstPart);
    }
  }
  return pairs.join('; ');
}

async function ensureGuestCookies(forceRefresh = false): Promise<string> {
  if (
    !forceRefresh &&
    sessionCookieHeader &&
    Date.now() - sessionCookieFetchedAt < GUEST_COOKIE_TTL_MS
  ) {
    return sessionCookieHeader;
  }

  if (inFlightCookieSeed) {
    return inFlightCookieSeed;
  }

  inFlightCookieSeed = (async () => {
    try {
      await scheduleMarcoSlot();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 15000);
      try {
        const res = await fetch(`${SOURCE_API_BASE}/AllBatches?page=1`, {
          signal: controller.signal,
          headers: {
            Accept: 'application/json, text/plain, */*',
            Referer: SOURCE_PORTAL_URL,
            'User-Agent': BROWSER_UA,
          },
        });
        const cookieStr = parseSetCookieHeaders(res.headers);
        if (cookieStr) {
          sessionCookieHeader = cookieStr;
          sessionCookieFetchedAt = Date.now();
        }
      } finally {
        clearTimeout(timer);
      }
    } catch {
      // Ignore transient seed failures
    }
    return sessionCookieHeader;
  })().finally(() => {
    inFlightCookieSeed = null;
  });

  return inFlightCookieSeed;
}

export interface MarcoApiResponse {
  ok: boolean;
  status: number;
  rateLimited: boolean;
  data: any | null;
}

export async function pwMarcoApiFetch(
  apiPath: string,
  options: {
    method?: 'GET' | 'POST';
    body?: unknown;
    timeoutMs?: number;
    maxAttempts?: number;
    skipCookieSeed?: boolean;
  } = {}
): Promise<MarcoApiResponse> {
  if (Date.now() < sourceCooldownUntil) {
    return { ok: false, status: 429, rateLimited: true, data: null };
  }

  const method = options.method || 'GET';
  const timeoutMs = options.timeoutMs ?? 20000;
  const maxAttempts = options.maxAttempts ?? 3;
  const normalizedPath = apiPath.startsWith('/') ? apiPath : `/${apiPath}`;
  const url = `${SOURCE_API_BASE}${normalizedPath}`;

  if (!options.skipCookieSeed) {
    await ensureGuestCookies(false);
  }

  let cookieRefreshedOn401 = false;

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (Date.now() < sourceCooldownUntil) {
      return { ok: false, status: 429, rateLimited: true, data: null };
    }

    await scheduleMarcoSlot();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      const headers: Record<string, string> = {
        Accept: 'application/json, text/plain, */*',
        Referer: SOURCE_PORTAL_URL,
        'User-Agent': BROWSER_UA,
      };
      if (sessionCookieHeader) {
        headers.Cookie = sessionCookieHeader;
      }
      if (method === 'POST') {
        headers['Content-Type'] = 'application/json';
      }

      const res = await fetch(url, {
        method,
        signal: controller.signal,
        headers,
        body: method === 'POST' && options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });

      const freshCookies = parseSetCookieHeaders(res.headers);
      if (freshCookies) {
        sessionCookieHeader = freshCookies;
        sessionCookieFetchedAt = Date.now();
      }

      if (res.status === 429) {
        const retrySec = Number(res.headers.get('retry-after'));
        const cooldown = Number.isFinite(retrySec) && retrySec > 0
          ? Math.min(180_000, Math.max(SOURCE_COOLDOWN_MS, retrySec * 1000))
          : SOURCE_COOLDOWN_MS;
        sourceCooldownUntil = Date.now() + cooldown;
        return { ok: false, status: 429, rateLimited: true, data: null };
      }

      if (res.status === 401 && !cookieRefreshedOn401) {
        cookieRefreshedOn401 = true;
        sessionCookieHeader = '';
        await ensureGuestCookies(true);
        continue;
      }

      if (res.status === 400 || res.status === 401 || res.status === 403 || res.status === 404) {
        return { ok: false, status: res.status, rateLimited: false, data: null };
      }

      if (res.ok) {
        const rawText = await res.text();
        if (!rawText) {
          return { ok: false, status: res.status, rateLimited: false, data: null };
        }
        const parsed = decodePwEnc(JSON.parse(rawText));
        return { ok: true, status: res.status, rateLimited: false, data: parsed };
      }
    } catch {
      // Transient timeout / network failure -> retry
    } finally {
      clearTimeout(timer);
    }

    if (attempt < maxAttempts - 1) {
      await new Promise((r) => setTimeout(r, 550 * (attempt + 1)));
    }
  }

  return { ok: false, status: 500, rateLimited: false, data: null };
}

export async function pwMarcoApiGet(apiPath: string, timeoutMs = 20000): Promise<any | null> {
  const res = await pwMarcoApiFetch(apiPath, { method: 'GET', timeoutMs });
  return res.ok ? res.data : null;
}

export async function pwMarcoApiPost(apiPath: string, body: unknown, timeoutMs = 20000): Promise<any | null> {
  const res = await pwMarcoApiFetch(apiPath, { method: 'POST', body, timeoutMs });
  return res.ok ? res.data : null;
}

export function inferBatchTags(name: string, byName: string, examRaw = '', classRaw = ''): string[] {
  const text = `${name} ${byName} ${examRaw} ${classRaw}`.toLowerCase();
  const tags: string[] = [];

  if (/vidyapeeth|offline|pathshala/.test(text)) {
    tags.push('Offline');
  } else {
    tags.push('Online');
  }

  if (/\bjee\b|iit-jee|iit jee/.test(text)) tags.push('JEE');
  if (/\bneet\b/.test(text)) tags.push('NEET');
  if (/foundation/.test(text)) tags.push('Foundation');
  if (/class[\s-]*9\b|\b9th\b|\bneev\b|\bclass\b.*\b9\b/.test(text) || classRaw.trim() === '9') tags.push('Class 9');
  if (/class[\s-]*10\b|\b10th\b|\budaan\b|\bclass\b.*\b10\b/.test(text) || classRaw.trim() === '10') tags.push('Class 10');
  if (/class[\s-]*11\b|\b11th\b|\buday\b|\b1st\s*puc\b|\barjuna\b|\bclass\b.*\b11\b/.test(text) || classRaw.trim() === '11') tags.push('Class 11');
  if (/class[\s-]*12\b|\b12th\b|\bparishram\b|\bvijeta\b|\b2nd\s*puc\b|\b2\s*puc\b|\blakshya\b|\bclass\b.*\b12\b/.test(text) || classRaw.trim() === '12') tags.push('Class 12');
  if (/\bgate\b/.test(text)) tags.push('GATE');
  if (/\bupsc\b|\bstate pcs\b/.test(text)) tags.push('UPSC');
  if (/\bssc\b/.test(text)) tags.push('SSC');
  if (/\bca\b|\bcaiib\b|\bcommerce\b/.test(text)) tags.push('Commerce & Banking');

  if (examRaw) {
    examRaw
      .split(/[,|]/)
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((rawTag) => {
        if (!tags.some((t) => t.toLowerCase() === rawTag.toLowerCase())) {
          tags.push(rawTag);
        }
      });
  }

  return Array.from(new Set(tags));
}

export interface NormalizedMarcoBatch {
  id: string;
  title: string;
  description: string;
  category: string;
  exam: string[];
  image: string;
  startDate: string;
  endDate: string;
  price: string;
  discountPrice: string;
  action: string;
}

function stripHtmlSummary(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (!/[<>]/.test(trimmed)) return trimmed;
  if (/<!doctype|<html|<style|<head/i.test(trimmed)) return '';
  return trimmed.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
}

export function normalizeMarcoBatchEntry(b: any): NormalizedMarcoBatch | null {
  if (!b || typeof b !== 'object') return null;
  const id = String(b.batchId || b.batch_id || b._id || b.id || '').trim();
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(id)) return null;

  const title = String(b.batchName || b.name || b.title || 'Untitled Batch').trim();
  const byName = stripHtmlSummary(String(b.byName || '')) || stripHtmlSummary(String(b.shortDescription || b.description || ''));
  const examRaw = Array.isArray(b.exam)
    ? b.exam.map((x: unknown) => String(x || '').trim()).filter(Boolean).join(', ')
    : String(b.exam || '').trim();
  const classRaw = String(b.class || '').trim();
  const tags = inferBatchTags(title, byName, examRaw, classRaw);

  const amountNum = Number(b.batchPrice ?? b.amount ?? b.feeTotal);
  const priceLabel = Number.isFinite(amountNum) && amountNum > 0 ? `₹${amountNum}` : 'FREE';
  const primaryExam = tags.find((t) => t !== 'Online' && t !== 'Offline') || tags[0] || 'all';

  let rawImage = '';
  if (typeof b.batchImage === 'string' && b.batchImage.trim()) {
    rawImage = b.batchImage.trim();
  } else if (typeof b.previewImage === 'string' && b.previewImage.trim()) {
    rawImage = b.previewImage.trim();
  } else if (b.previewImage && typeof b.previewImage === 'object' && b.previewImage.baseUrl && b.previewImage.key) {
    rawImage = `${b.previewImage.baseUrl}${b.previewImage.key}`;
  } else if (typeof b.image === 'string' && b.image.trim()) {
    rawImage = b.image.trim();
  } else if (typeof b.photo === 'string' && b.photo.trim()) {
    rawImage = b.photo.trim();
  }

  const image = replacePwMarcoBannerUrl(sanitizeUrl(rawImage, true)) || '/noimage.png';

  return {
    id,
    title,
    description: [b.language, byName, examRaw].filter(Boolean).join(' · '),
    category: slugifyCategory(primaryExam),
    exam: tags,
    image,
    startDate: String(b.startDate || b.start_date || '').trim(),
    endDate: String(b.endDate || b.end_date || '').trim(),
    price: priceLabel,
    discountPrice: 'FREE',
    action: 'Explore Batch',
  };
}

export interface MarcoBatchPageResult {
  ok: boolean;
  rateLimited: boolean;
  currentPage: number;
  totalPages: number;
  totalItems: number;
  batches: any[];
}

export async function fetchBatchesPageFromMarco(page = 1, timeoutMs = 15000): Promise<MarcoBatchPageResult> {
  const safePage = Math.max(1, Math.trunc(page));
  const res = await pwMarcoApiFetch(`/AllBatches?page=${safePage}`, {
    method: 'GET',
    timeoutMs,
    maxAttempts: 2,
    skipCookieSeed: safePage === 1,
  });
  if (!res.ok || !res.data || typeof res.data !== 'object') {
    return {
      ok: false,
      rateLimited: res.rateLimited,
      currentPage: safePage,
      totalPages: 0,
      totalItems: 0,
      batches: [],
    };
  }
  const rows = Array.isArray(res.data.data) ? res.data.data : [];
  return {
    ok: Boolean(res.data.success !== false),
    rateLimited: false,
    currentPage: Number(res.data.currentPage) || safePage,
    totalPages: Number(res.data.totalPages) || 1,
    totalItems: Number(res.data.totalItems) || rows.length,
    batches: rows,
  };
}

export async function searchBatchesFromMarco(
  query: string,
  page = 1,
  timeoutMs = 8000
): Promise<MarcoBatchPageResult> {
  const trimmed = query.trim();
  if (!trimmed) {
    return { ok: true, rateLimited: false, currentPage: 1, totalPages: 1, totalItems: 0, batches: [] };
  }
  const safePage = Math.max(1, Math.trunc(page));
  const res = await pwMarcoApiFetch(
    `/searchBatch?name=${encodeURIComponent(trimmed)}&page=${safePage}`,
    {
      method: 'GET',
      timeoutMs,
      maxAttempts: 1,
    }
  );
  if (!res.ok || !res.data || typeof res.data !== 'object') {
    return {
      ok: false,
      rateLimited: res.rateLimited,
      currentPage: safePage,
      totalPages: 0,
      totalItems: 0,
      batches: [],
    };
  }
  const rows = Array.isArray(res.data.data) ? res.data.data : [];
  return {
    ok: Boolean(res.data.success !== false),
    rateLimited: false,
    currentPage: Number(res.data.currentPage) || safePage,
    totalPages: Number(res.data.totalPages) || 1,
    totalItems: Number(res.data.totalItems) || rows.length,
    batches: rows,
  };
}

export function upsertMarcoBatchesToDb(
  rawBatches: any[],
  options: { page?: number } = {}
): {
  inserted: number;
  updated: number;
  newActiveIds: string[];
} {
  if (!Array.isArray(rawBatches) || rawBatches.length === 0) {
    return { inserted: 0, updated: 0, newActiveIds: [] };
  }

  const normalizedList: NormalizedMarcoBatch[] = [];
  const seen = new Set<string>();
  for (const raw of rawBatches) {
    const norm = normalizeMarcoBatchEntry(raw);
    if (!norm || seen.has(norm.id)) continue;
    seen.add(norm.id);
    normalizedList.push(norm);
  }
  if (normalizedList.length === 0) {
    return { inserted: 0, updated: 0, newActiveIds: [] };
  }

  const now = Date.now();
  const hasCatalogPage = typeof options.page === 'number' && Number.isFinite(options.page) && options.page >= 1;
  const pageBase = hasCatalogPage ? (Math.trunc(options.page!) - 1) * 10 : 0;

  let unrankedSortCursor = 500_000;
  if (!hasCatalogPage) {
    const maxUnrankedRow = db
      .prepare('SELECT COALESCE(MAX(sort_order), 500000) AS maxSort FROM batches WHERE sort_order >= 500000 AND sort_order < 1000000')
      .get() as { maxSort: number };
    unrankedSortCursor = Math.max(500_000, Number(maxUnrankedRow?.maxSort ?? 500_000)) + 1;
  }

  const findExisting = db.prepare(
    'SELECT id, title, description, category, exam_json, image, start_date, end_date, price, sort_order, marco_synced FROM batches WHERE id = ?'
  );
  const insertBatch = db.prepare(`
    INSERT OR IGNORE INTO batches (
      id, title, description, category, exam_json, image,
      start_date, end_date, price, discount_price, action_label,
      sort_order, marco_synced, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
  `);
  const updateBatchFromMarco = db.prepare(`
    UPDATE batches
    SET title = CASE WHEN ? != '' AND ? != 'Untitled Batch' THEN ? ELSE title END,
        description = CASE WHEN ? != '' THEN ? ELSE description END,
        category = CASE WHEN ? != 'all' THEN ? ELSE category END,
        exam_json = CASE WHEN ? != '[]' THEN ? ELSE exam_json END,
        image = CASE WHEN ? != '/noimage.png' THEN ? ELSE image END,
        start_date = CASE WHEN ? != '' THEN ? ELSE start_date END,
        end_date = CASE WHEN ? != '' THEN ? ELSE end_date END,
        price = CASE WHEN ? != '' THEN ? ELSE price END,
        sort_order = ?,
        marco_synced = 1,
        updated_at = ?
    WHERE id = ?
  `);

  let inserted = 0;
  let updated = 0;
  const newActiveIds: string[] = [];

  runInTransaction(() => {
    for (let idx = 0; idx < normalizedList.length; idx++) {
      const batch = normalizedList[idx];
      const examJson = JSON.stringify(batch.exam);
      const rankedSortOrder = hasCatalogPage ? pageBase + idx + 1 : unrankedSortCursor++;

      const existing = findExisting.get(batch.id) as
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
            marco_synced: number;
          }
        | undefined;

      if (existing) {
        const nextSortOrder = hasCatalogPage
          ? rankedSortOrder
          : existing.sort_order > 0 && existing.sort_order < 500_000
          ? existing.sort_order
          : existing.sort_order >= 500_000 && existing.sort_order < 1_000_000 && existing.marco_synced === 1
          ? existing.sort_order
          : rankedSortOrder;

        const changed =
          existing.marco_synced !== 1 ||
          existing.sort_order !== nextSortOrder ||
          (batch.title && batch.title !== 'Untitled Batch' && existing.title !== batch.title) ||
          (batch.description && existing.description !== batch.description) ||
          (batch.image !== '/noimage.png' && existing.image !== batch.image) ||
          (batch.startDate && existing.start_date !== batch.startDate) ||
          (batch.endDate && existing.end_date !== batch.endDate) ||
          (batch.price && existing.price !== batch.price);

        if (changed) {
          updateBatchFromMarco.run(
            batch.title,
            batch.title,
            batch.title,
            batch.description,
            batch.description,
            batch.category,
            batch.category,
            examJson,
            examJson,
            batch.image,
            batch.image,
            batch.startDate,
            batch.startDate,
            batch.endDate,
            batch.endDate,
            batch.price,
            batch.price,
            nextSortOrder,
            now,
            batch.id
          );
          updated += 1;
        }
        continue;
      }

      const startMs = Date.parse(batch.startDate || '');
      const isFuture = Number.isFinite(startMs) && startMs > now;

      const res = insertBatch.run(
        batch.id,
        batch.title,
        batch.description,
        batch.category,
        examJson,
        batch.image,
        batch.startDate,
        batch.endDate,
        batch.price,
        batch.discountPrice,
        batch.action,
        rankedSortOrder,
        now,
        now
      );

      if (Number(res.changes) > 0) {
        inserted += 1;
        if (!isFuture) {
          newActiveIds.push(batch.id);
        }
      }
    }
  });

  return { inserted, updated, newActiveIds };
}

let inFlightInitialBatches: Promise<void> | null = null;
let inFlightCatalogAdvance: Promise<number> | null = null;

export async function ensureInitialMarcoBatchesLoaded(minCount = 20): Promise<void> {
  const syncedRow = db.prepare('SELECT COUNT(*) AS cnt FROM batches WHERE marco_synced = 1 AND sort_order <= 100').get() as {
    cnt: number;
  };
  if ((syncedRow?.cnt ?? 0) >= minCount) return;

  if (inFlightInitialBatches) {
    await inFlightInitialBatches;
    return;
  }

  inFlightInitialBatches = (async () => {
    const pagesNeeded = Math.max(2, Math.min(4, Math.ceil(minCount / 10)));
    let highestSyncedPage = 0;
    for (let p = 1; p <= pagesNeeded; p++) {
      if (isMarcoRateLimited()) break;
      const res = await fetchBatchesPageFromMarco(p, 12_000);
      if (res.rateLimited || !res.ok) break;
      highestSyncedPage = p;
      if (res.batches.length > 0) {
        upsertMarcoBatchesToDb(res.batches, { page: p });
      }
    }
    if (highestSyncedPage > 0) {
      try {
        db.prepare(
          `UPDATE sync_state SET catalog_page = MAX(catalog_page, ?) WHERE id = 'auto_sync'`
        ).run(highestSyncedPage + 1);
      } catch {
        // Ignore catalog_page advance errors
      }
    }
  })().finally(() => {
    inFlightInitialBatches = null;
  });

  await inFlightInitialBatches;
}

export async function syncNextMarcoCatalogPages(pageCount = 2): Promise<number> {
  if (isMarcoRateLimited()) return 0;
  if (inFlightCatalogAdvance) {
    return inFlightCatalogAdvance;
  }

  inFlightCatalogAdvance = (async () => {
    let syncedCount = 0;
    const count = Math.max(1, Math.min(4, Math.trunc(pageCount)));
    const stateRow = db.prepare(`SELECT catalog_page FROM sync_state WHERE id = 'auto_sync'`).get() as
      | { catalog_page?: number }
      | undefined;
    let curPage = Math.max(1, Number(stateRow?.catalog_page) || 1);

    for (let i = 0; i < count; i++) {
      if (isMarcoRateLimited()) break;
      const res = await fetchBatchesPageFromMarco(curPage, 12_000);
      if (res.rateLimited || !res.ok) break;
      if (res.batches.length > 0) {
        const up = upsertMarcoBatchesToDb(res.batches, { page: curPage });
        syncedCount += up.inserted + up.updated;
      }
      const totalPages = Math.max(1, res.totalPages || 1);
      curPage = curPage >= totalPages ? 1 : curPage + 1;
      try {
        db.prepare(`UPDATE sync_state SET catalog_page = ? WHERE id = 'auto_sync'`).run(curPage);
      } catch {
        // Ignore cursor update failures
      }
    }
    return syncedCount;
  })().finally(() => {
    inFlightCatalogAdvance = null;
  });

  return inFlightCatalogAdvance;
}

export interface SubjectTeacherEntry {
  _id: string;
  name: string;
  image?: string;
}

export interface ParsedSourceSubject {
  id: string;
  batchId: string;
  batchSubjectId: string;
  globalSubjectId?: string;
  slug: string;
  name: string;
  description: string;
  teacherName: string;
  teachersJson: string;
  image: string;
  lectureCount: number;
  tagCount: number;
  icon: string;
  sourceUrl: string;
  sortOrder: number;
  sourceProvider?: string;
}

function buildTeacherList(rawTeacherIds: any): SubjectTeacherEntry[] {
  if (!Array.isArray(rawTeacherIds)) return [];
  const entries: SubjectTeacherEntry[] = [];
  const seen = new Set<string>();
  for (const t of rawTeacherIds) {
    if (!t || typeof t !== 'object') continue;
    const id = String(t._id || t.id || '').trim();
    const fullName = [t.firstName, t.lastName].filter(Boolean).join(' ').trim() || String(t.name || '').trim();
    if (!id || !fullName || seen.has(id)) continue;
    seen.add(id);
    const img = t.imageId?.baseUrl && t.imageId?.key ? `${t.imageId.baseUrl}${t.imageId.key}` : '';
    entries.push({ _id: id, name: fullName, ...(img ? { image: img } : {}) });
  }
  return entries;
}

export async function fetchBatchSubjectsFromSource(batchId: string): Promise<ParsedSourceSubject[] | null> {
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(batchId)) return null;
  const json = await pwMarcoApiGet(`/BatchInfo?BatchId=${encodeURIComponent(batchId)}&Type=details`);

  const batchObj = json?.data && typeof json.data === 'object' ? json.data : null;
  if (batchObj && (batchObj.batchName || batchObj.name)) {
    try {
      upsertMarcoBatchesToDb([{ ...batchObj, batchId }]);
    } catch {
      // Best-effort batch enrichment
    }
  }

  const rawSubjects = Array.isArray(json?.data?.subjects)
    ? json.data.subjects
    : Array.isArray(json?.data?.batch?.subjects)
    ? json.data.batch.subjects
    : null;

  if (!json || json.success === false || !rawSubjects || rawSubjects.length === 0) {
    return null;
  }

  return rawSubjects.map((sub: any, idx: number) => {
    const rawSlug = String(sub.slug || sub._id || sub.id || `sub_${idx}`).trim();
    const rawSubHexId = String(sub._id || sub.batchSubjectId || '').trim();
    const batchSubjectId = /^[0-9a-f]{24}$/i.test(rawSubHexId) ? rawSubHexId : '';
    const rawGlobalSubId = String(sub.subjectId || '').trim();
    const globalSubjectId = /^[0-9a-f]{24}$/i.test(rawGlobalSubId) ? rawGlobalSubId : '';
    const scopedId = `${batchId}_${rawSlug}`;
    const name = String(sub.subject || sub.name || 'Untitled Subject').trim();
    const teacherEntries = buildTeacherList(sub.teacherIds);
    const teacherNames = teacherEntries.map((t) => t.name);
    const teacherFromTitle = extractTeacherFromSubjectName(name);
    const teacherName = teacherNames.join(', ') || teacherFromTitle;
    const description = teacherName ? `Teacher: ${teacherName}` : '';
    const rawImg =
      sub.imageId?.baseUrl && sub.imageId?.key ? `${sub.imageId.baseUrl}${sub.imageId.key}` : sub.image || '';
    const image = sanitizeUrl(rawImg, true);

    const urlParams = new URLSearchParams({
      subjectSlug: rawSlug,
      subjectId: batchSubjectId || rawSlug,
    });
    if (globalSubjectId) {
      urlParams.set('globalSubjectId', globalSubjectId);
    }
    const sourceUrl = `${SOURCE_ORIGIN}/study/batches/${encodeURIComponent(batchId)}/subjects/${encodeURIComponent(
      rawSlug
    )}?${urlParams.toString()}`;

    return {
      id: scopedId,
      batchId,
      batchSubjectId,
      globalSubjectId,
      slug: rawSlug,
      name,
      description,
      teacherName,
      teachersJson: JSON.stringify(teacherEntries),
      image,
      lectureCount: Number(sub.lectureCount) || 0,
      tagCount: Number(sub.tagCount) || 0,
      icon: pickSubjectIcon(name),
      sourceUrl,
      sortOrder: Number.isFinite(Number(sub.displayOrder)) ? Number(sub.displayOrder) : idx,
      sourceProvider: SOURCE_PROVIDER,
    };
  });
}

export async function ensureBatchExistsFromSource(batchId: string): Promise<boolean> {
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(batchId)) return false;
  const existing = db.prepare('SELECT id FROM batches WHERE id = ?').get(batchId);
  if (existing) return true;
  const subs = await fetchBatchSubjectsFromSource(batchId);
  if (subs && subs.length > 0) {
    mergeBatchSubjects(batchId, subs);
  }
  return Boolean(db.prepare('SELECT id FROM batches WHERE id = ?').get(batchId));
}

export function extractVideoIdFromUrl(rawUrl: string): string {
  if (!rawUrl) return '';
  try {
    const parsed = new URL(rawUrl);
    const childId = (
      parsed.searchParams.get('ChildId') ||
      parsed.searchParams.get('ContentId') ||
      parsed.searchParams.get('findKey') ||
      parsed.searchParams.get('childId') ||
      parsed.searchParams.get('scheduleId') ||
      ''
    ).trim();
    if (childId) return childId;
    const vid = (parsed.searchParams.get('video_id') || parsed.searchParams.get('videoId') || '').trim();
    if (vid) return vid;
    const typeId = (parsed.searchParams.get('typeId') || '').trim();
    if (typeId) return typeId;
  } catch {
    // Ignore non-URL strings
  }
  return '';
}

function isLegacySubjectOrChapterUrl(url: string): boolean {
  if (!url) return true;
  const lower = url.toLowerCase();
  return lower.includes('vidcloud.eu.org') || lower.includes('pw-studykoala.ai.studio');
}

export function mergeBatchSubjects(
  batchId: string,
  subjects: ParsedSourceSubject[]
): { inserted: number; total: number } {
  const now = Date.now();
  const provider = subjects[0]?.sourceProvider || SOURCE_PROVIDER;

  const existingRows = db
    .prepare('SELECT id, name, source_url, batch_subject_id, teachers_json, lecture_count, tag_count FROM subjects WHERE batch_id = ?')
    .all(batchId) as Array<{
    id: string;
    name: string;
    source_url: string;
    batch_subject_id: string;
    teachers_json: string;
    lecture_count: number;
    tag_count: number;
  }>;

  const byId = new Map<string, (typeof existingRows)[number]>();
  const byUrl = new Map<string, (typeof existingRows)[number]>();
  const byName = new Map<string, (typeof existingRows)[number]>();

  for (const r of existingRows) {
    byId.set(r.id, r);
    if (r.source_url) byUrl.set(r.source_url, r);
    const norm = r.name.trim().toLowerCase();
    if (norm) byName.set(norm, r);
  }

  const insertSubject = db.prepare(`
    INSERT OR IGNORE INTO subjects (id, batch_id, batch_subject_id, name, description, image, lecture_count, tag_count, icon, source_url, teachers_json, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateBatchSubjectId = db.prepare(`UPDATE subjects SET batch_subject_id = ? WHERE id = ?`);
  const updateTeachersJson = db.prepare(`UPDATE subjects SET teachers_json = ? WHERE id = ?`);
  const updateSourceUrl = db.prepare(`UPDATE subjects SET source_url = ? WHERE id = ?`);
  const updateCounts = db.prepare(`UPDATE subjects SET lecture_count = ?, tag_count = ? WHERE id = ?`);

  const upsertSync = db.prepare(`
    INSERT INTO batch_subject_sync (batch_id, subject_count, source_provider, checked_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT(batch_id) DO UPDATE SET
      subject_count = excluded.subject_count,
      source_provider = excluded.source_provider,
      checked_at = excluded.checked_at
  `);

  let inserted = 0;

  runInTransaction(() => {
    for (const s of subjects) {
      const normName = s.name.trim().toLowerCase();
      const existing =
        byId.get(s.id) ||
        (s.sourceUrl ? byUrl.get(s.sourceUrl) : undefined) ||
        (normName ? byName.get(normName) : undefined);

      if (existing) {
        if (!existing.batch_subject_id && s.batchSubjectId) {
          updateBatchSubjectId.run(s.batchSubjectId, existing.id);
          existing.batch_subject_id = s.batchSubjectId;
        }
        if ((!existing.teachers_json || existing.teachers_json === '[]') && s.teachersJson && s.teachersJson !== '[]') {
          updateTeachersJson.run(s.teachersJson, existing.id);
          existing.teachers_json = s.teachersJson;
        }
        if (s.sourceUrl && isLegacySubjectOrChapterUrl(existing.source_url)) {
          updateSourceUrl.run(s.sourceUrl, existing.id);
          existing.source_url = s.sourceUrl;
        }
        if (s.lectureCount > (existing.lecture_count || 0) || s.tagCount > (existing.tag_count || 0)) {
          updateCounts.run(
            Math.max(s.lectureCount, existing.lecture_count || 0),
            Math.max(s.tagCount, existing.tag_count || 0),
            existing.id
          );
        }
        continue;
      }

      const result = insertSubject.run(
        s.id,
        batchId,
        s.batchSubjectId || '',
        s.name,
        s.description,
        s.image,
        s.lectureCount,
        s.tagCount,
        s.icon,
        s.sourceUrl,
        s.teachersJson || '[]',
        s.sortOrder
      );
      if (Number(result.changes) > 0) {
        inserted += 1;
        const created = {
          id: s.id,
          name: s.name,
          source_url: s.sourceUrl,
          batch_subject_id: s.batchSubjectId || '',
          teachers_json: s.teachersJson || '[]',
          lecture_count: s.lectureCount,
          tag_count: s.tagCount,
        };
        byId.set(s.id, created);
        if (s.sourceUrl) byUrl.set(s.sourceUrl, created);
        if (normName) byName.set(normName, created);
      }
    }
    upsertSync.run(batchId, existingRows.length + inserted, provider, now);
  });

  return { inserted, total: existingRows.length + inserted };
}

export function saveBatchSubjects(batchId: string, subjects: ParsedSourceSubject[]): number {
  return mergeBatchSubjects(batchId, subjects).total;
}

export interface ParsedSourceChapter {
  id: string;
  topicId: string;
  batchId: string;
  subjectId: string;
  name: string;
  description: string;
  videoCount: number;
  notescount: number;
  dppcount: number;
  sourceUrl: string;
  sortOrder: number;
  sourceProvider?: string;
}

export async function fetchSubjectChaptersFromSource(
  batchId: string,
  subjectId: string,
  subjectSlug: string,
  batchSubjectId = ''
): Promise<ParsedSourceChapter[] | null> {
  if (!batchId || (!subjectSlug && !batchSubjectId)) return null;

  const candidateParams = Array.from(new Set([subjectSlug, batchSubjectId].filter(Boolean)));
  const allTopics: any[] = [];
  const seenIds = new Set<string>();
  let gotValidResponse = false;

  for (const subjectParam of candidateParams) {
    for (let page = 1; page <= 100; page++) {
      const json = await pwMarcoApiGet(
        `/SubjectInfo?BatchId=${encodeURIComponent(batchId)}&SubjectId=${encodeURIComponent(subjectParam)}&page=${page}`
      );
      if (!json || json.success === false || !Array.isArray(json.data)) {
        break;
      }
      gotValidResponse = true;
      const rows = json.data as any[];
      if (rows.length === 0) break;

      let addedOnPage = 0;
      for (const t of rows) {
        const tid = String(t?._id || t?.id || t?.slug || '').trim();
        if (!tid || seenIds.has(tid)) continue;
        seenIds.add(tid);
        allTopics.push(t);
        addedOnPage += 1;
      }
      if (addedOnPage === 0) break;

      const totalReported = Number(json.paginate?.totalCount || json.totalItems || 0);
      if (totalReported > 0 && allTopics.length >= totalReported) {
        break;
      }
      if (totalReported === 0 && rows.length < 20) {
        break;
      }
    }

    if (gotValidResponse) break;
  }

  if (!gotValidResponse) return null;

  const resolvedSlug = subjectSlug || batchSubjectId;

  return allTopics.map((t: any, idx: number) => {
    const topicId = String(t._id || t.id || t.slug || `ch_${idx}`).trim();
    const topicSlug = String(t.slug || topicId).trim();
    const topicName = String(t.name || 'Untitled Chapter').trim();
    const scopedId = `${subjectId}_${topicId}`;
    const videoCount = Number(t.videos ?? t.lectureVideos) || 0;
    const notescount = Number(t.notes) || 0;
    const dppcount = Number(t.exercises) || 0;
    const parts: string[] = [];
    if (videoCount > 0) parts.push(`${videoCount} Lectures`);
    if (notescount > 0) parts.push(`${notescount} Notes`);
    if (dppcount > 0) parts.push(`${dppcount} DPPs`);

    const sourceUrl = `${SOURCE_ORIGIN}/study/batches/${encodeURIComponent(
      batchId
    )}/subjects/${encodeURIComponent(resolvedSlug)}/subject-topics/${encodeURIComponent(
      topicSlug
    )}?topicId=${encodeURIComponent(topicId)}&subjectSlug=${encodeURIComponent(
      resolvedSlug
    )}&subjectId=${encodeURIComponent(batchSubjectId || resolvedSlug)}`;

    return {
      id: scopedId,
      topicId,
      batchId,
      subjectId,
      name: topicName,
      description: parts.join(' · '),
      videoCount,
      notescount,
      dppcount,
      sourceUrl,
      sortOrder: Number.isFinite(Number(t.displayOrder)) ? Number(t.displayOrder) : idx,
      sourceProvider: SOURCE_PROVIDER,
    };
  });
}

export function mergeSubjectChapters(
  batchId: string,
  subjectId: string,
  chapters: ParsedSourceChapter[]
): { inserted: number; total: number; chaptersWithNewContent: string[] } {
  const now = Date.now();
  const provider = chapters[0]?.sourceProvider || SOURCE_PROVIDER;

  const existingRows = db
    .prepare(
      'SELECT id, name, source_url, video_count, notes_count, dpp_count, sort_order FROM chapters WHERE batch_id = ? AND subject_id = ?'
    )
    .all(batchId, subjectId) as Array<{
    id: string;
    name: string;
    source_url: string;
    video_count: number;
    notes_count: number;
    dpp_count: number;
    sort_order: number;
  }>;

  const byId = new Map<string, (typeof existingRows)[number]>();
  const byUrl = new Map<string, (typeof existingRows)[number]>();
  const byName = new Map<string, (typeof existingRows)[number]>();
  let maxSort = -1;

  for (const r of existingRows) {
    byId.set(r.id, r);
    if (r.source_url) byUrl.set(r.source_url, r);
    const norm = r.name.trim().toLowerCase();
    if (norm) byName.set(norm, r);
    if (r.sort_order > maxSort) maxSort = r.sort_order;
  }

  const insertChapter = db.prepare(`
    INSERT OR IGNORE INTO chapters (id, batch_id, subject_id, name, description, video_count, notes_count, dpp_count, source_url, sort_order)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateChapterSourceUrl = db.prepare(`UPDATE chapters SET source_url = ? WHERE id = ?`);

  const upsertSync = db.prepare(`
    INSERT INTO subject_chapter_sync (subject_id, batch_id, chapter_count, source_provider, checked_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(subject_id) DO UPDATE SET
      batch_id = excluded.batch_id,
      chapter_count = excluded.chapter_count,
      source_provider = excluded.source_provider,
      checked_at = excluded.checked_at
  `);

  let inserted = 0;
  const chaptersWithNewContent: string[] = [];

  runInTransaction(() => {
    for (const c of chapters) {
      const normName = c.name.trim().toLowerCase();
      const existing =
        byId.get(c.id) ||
        (c.sourceUrl ? byUrl.get(c.sourceUrl) : undefined) ||
        (normName ? byName.get(normName) : undefined);

      if (existing) {
        if (c.sourceUrl && isLegacySubjectOrChapterUrl(existing.source_url)) {
          updateChapterSourceUrl.run(c.sourceUrl, existing.id);
          existing.source_url = c.sourceUrl;
        }
        if (
          c.videoCount > (existing.video_count || 0) ||
          c.notescount > (existing.notes_count || 0) ||
          c.dppcount > (existing.dpp_count || 0)
        ) {
          chaptersWithNewContent.push(existing.id);
        }
        continue;
      }

      maxSort += 1;
      const result = insertChapter.run(
        c.id,
        batchId,
        subjectId,
        c.name,
        c.description,
        c.videoCount,
        c.notescount,
        c.dppcount,
        c.sourceUrl,
        maxSort
      );
      if (Number(result.changes) > 0) {
        inserted += 1;
        const created = {
          id: c.id,
          name: c.name,
          source_url: c.sourceUrl,
          video_count: c.videoCount,
          notes_count: c.notescount,
          dpp_count: c.dppcount,
          sort_order: maxSort,
        };
        byId.set(c.id, created);
        if (c.sourceUrl) byUrl.set(c.sourceUrl, created);
        if (normName) byName.set(normName, created);
        if (c.videoCount > 0 || c.notescount > 0 || c.dppcount > 0) {
          chaptersWithNewContent.push(c.id);
        }
      }
    }
    upsertSync.run(subjectId, batchId, existingRows.length + inserted, provider, now);
  });

  return {
    inserted,
    total: existingRows.length + inserted,
    chaptersWithNewContent,
  };
}

export function saveSubjectChapters(
  batchId: string,
  subjectId: string,
  chapters: ParsedSourceChapter[]
): number {
  return mergeSubjectChapters(batchId, subjectId, chapters).total;
}

export interface ParsedSourceContent {
  id: string;
  batchId: string;
  subjectId: string;
  chapterId: string;
  contentType: 'Lectures' | 'Notes' | 'Dpps';
  teacherName: string;
  name: string;
  description: string;
  image: string;
  duration: string;
  contentDate: string;
  destinationUrl: string;
  notesUrl: string;
  programId?: string;
  sourceSubjectId?: string;
  topicId?: string;
  videoId?: string;
  typeId?: string;
  videoUrl?: string;
  sourceItemId?: string;
  sortOrder: number;
  sourceProvider?: string;
}

function resolveCandidateMediaUrl(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('/api/media/') || trimmed.startsWith('/')) {
    if (trimmed.startsWith('/api/media/')) {
      return `${SOURCE_ORIGIN}${trimmed}`;
    }
    return '';
  }
  return trimmed;
}

function extractAttachmentPairUrl(obj: any): string {
  if (!obj || typeof obj !== 'object') return '';
  const directUrl = resolveCandidateMediaUrl(obj.url);
  if (directUrl) {
    const valid = isValidNotesUrl(directUrl);
    if (valid) return valid;
  }
  const base = String(obj.baseUrl || '').trim();
  const key = String(obj.key || '').trim();
  if (base && key) {
    return isValidNotesUrl(`${base}${key}`);
  }
  return '';
}

function extractNotesUrlFromSourceItem(item: any, includeGenericUrlFields = true): string {
  if (!item || typeof item !== 'object') return '';

  const directCandidates: unknown[] = [
    resolveCandidateMediaUrl(item.notesUrl),
    resolveCandidateMediaUrl(item.notes_url),
    resolveCandidateMediaUrl(item.fileUrl),
    resolveCandidateMediaUrl(item.pdfUrl),
    resolveCandidateMediaUrl(item.documentUrl),
    resolveCandidateMediaUrl(item.docUrl),
    resolveCandidateMediaUrl(item.attachmentUrl),
    extractAttachmentPairUrl(item.attachment),
    extractAttachmentPairUrl(item.attachmentDetails),
    resolveCandidateMediaUrl(item.attachment?.url),
    extractAttachmentPairUrl(item),
  ];

  if (Array.isArray(item.attachmentIds)) {
    for (const att of item.attachmentIds) {
      if (!att || typeof att !== 'object') continue;
      directCandidates.push(
        extractAttachmentPairUrl(att),
        resolveCandidateMediaUrl(att.fileUrl),
        resolveCandidateMediaUrl(att.pdfUrl),
        resolveCandidateMediaUrl(att.url)
      );
    }
  }

  if (Array.isArray(item.homeworkIds)) {
    for (const hw of item.homeworkIds) {
      if (!hw || typeof hw !== 'object') continue;
      if (Array.isArray(hw.attachmentIds)) {
        for (const att of hw.attachmentIds) {
          if (!att || typeof att !== 'object') continue;
          directCandidates.push(
            extractAttachmentPairUrl(att),
            resolveCandidateMediaUrl(att.fileUrl),
            resolveCandidateMediaUrl(att.pdfUrl),
            resolveCandidateMediaUrl(att.url)
          );
        }
      }
      directCandidates.push(
        resolveCandidateMediaUrl(hw.fileUrl),
        resolveCandidateMediaUrl(hw.pdfUrl),
        resolveCandidateMediaUrl(hw.notesUrl),
        resolveCandidateMediaUrl(hw.url)
      );
    }
  }

  if (includeGenericUrlFields) {
    directCandidates.push(
      resolveCandidateMediaUrl(item.url),
      resolveCandidateMediaUrl(item.link),
      resolveCandidateMediaUrl(item.destinationUrl),
      resolveCandidateMediaUrl(item.destination_url)
    );
  }

  for (const candidate of directCandidates) {
    const valid = isValidNotesUrl(candidate);
    if (valid) return valid;
  }

  return '';
}

function attachNotesUrlsToLectures(items: ParsedSourceContent[]): void {
  const validNotes = items.filter((i) => i.contentType === 'Notes' && isValidNotesUrl(i.notesUrl || i.destinationUrl) !== '');
  if (validNotes.length === 0) return;

  const bySourceId = new Map<string, string>();
  const annotatedNotes = validNotes.map((n) => {
    const url = isValidNotesUrl(n.notesUrl || n.destinationUrl);
    if (n.sourceItemId) {
      bySourceId.set(n.sourceItemId, url);
    }
    return {
      url,
      numKey: extractLectureNumberKey(n.name),
      normTitle: normalizeNoteMatchTitle(n.name),
      dateDay: (n.contentDate || '').slice(0, 10),
      teacherNorm: (n.teacherName || '').trim().toLowerCase(),
    };
  });

  for (const lec of items) {
    if (lec.contentType !== 'Lectures') continue;
    if (isValidNotesUrl(lec.notesUrl)) continue;

    if (lec.sourceItemId && bySourceId.has(lec.sourceItemId)) {
      lec.notesUrl = bySourceId.get(lec.sourceItemId) || '';
      continue;
    }

    const lecNum = extractLectureNumberKey(lec.name);
    const lecNorm = normalizeNoteMatchTitle(lec.name);
    const lecDate = (lec.contentDate || '').slice(0, 10);
    const lecTeacher = (lec.teacherName || '').trim().toLowerCase();

    if (lecNum) {
      const candidates = annotatedNotes.filter((n) => {
        if (n.numKey !== lecNum) return false;
        if (lecTeacher && n.teacherNorm && lecTeacher !== n.teacherNorm) return false;
        return true;
      });
      if (candidates.length === 1) {
        lec.notesUrl = candidates[0].url;
        continue;
      }
      if (candidates.length > 1 && lecDate) {
        const sameDay = candidates.filter((n) => n.dateDay === lecDate);
        if (sameDay.length === 1) {
          lec.notesUrl = sameDay[0].url;
          continue;
        }
      }
    }

    if (lecNorm) {
      const candidates = annotatedNotes.filter((n) => {
        if (lecTeacher && n.teacherNorm && lecTeacher !== n.teacherNorm) return false;
        if (n.normTitle && (n.normTitle === lecNorm || lecNorm.startsWith(n.normTitle) || n.normTitle.startsWith(lecNorm))) {
          return !lecDate || !n.dateDay || lecDate === n.dateDay;
        }
        return false;
      });
      if (candidates.length === 1) {
        lec.notesUrl = candidates[0].url;
      }
    }
  }
}

function makeContentId(
  batchId: string,
  subjectId: string,
  chapterId: string,
  contentType: string,
  rawId: string,
  idx: number
): string {
  const hash = crypto
    .createHash('sha1')
    .update(`${batchId}::${subjectId}::${chapterId}::${contentType}::${rawId || idx}`)
    .digest('hex')
    .slice(0, 16);
  return `cnt_${hash}`;
}

export function parseTeacherMapJson(teachersJson: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!teachersJson) return map;
  try {
    const parsed = JSON.parse(teachersJson);
    if (Array.isArray(parsed)) {
      for (const t of parsed) {
        if (t && typeof t === 'object' && t._id && t.name) {
          map.set(String(t._id), String(t.name));
        }
      }
    }
  } catch {
    // Ignore malformed JSON
  }
  return map;
}

async function fetchAllPaginatedContents(
  batchId: string,
  subjectSlug: string,
  topicId: string,
  apiContentType: 'videos' | 'DppVideos' | 'notes' | 'DppNotes'
): Promise<{ ok: boolean; items: any[]; rateLimited: boolean }> {
  const collected: any[] = [];
  const seenIds = new Set<string>();
  let ok = false;
  let rateLimited = false;

  for (let page = 1; page <= 200; page++) {
    const res = await pwMarcoApiFetch(
      `/TopicInfo?BatchId=${encodeURIComponent(batchId)}&SubjectId=${encodeURIComponent(
        subjectSlug
      )}&TopicId=${encodeURIComponent(topicId)}&ContentType=${encodeURIComponent(apiContentType)}&page=${page}`
    );

    if (res.rateLimited) {
      rateLimited = true;
      break;
    }

    if (!res.ok || !res.data || res.data.success === false || !Array.isArray(res.data.data)) {
      break;
    }

    ok = true;
    const rows = res.data.data as any[];
    if (rows.length === 0) break;

    let addedOnPage = 0;
    rows.forEach((row, idxOnPage) => {
      if (!row || typeof row !== 'object') return;
      const rid = String(row._id || row.id || `${page}_${idxOnPage}`).trim();
      if (seenIds.has(rid)) return;
      seenIds.add(rid);
      collected.push({ ...row, __apiIndex: collected.length });
      addedOnPage += 1;
    });

    if (addedOnPage === 0) break;

    const totalReported = Number(res.data.paginate?.totalCount || res.data.totalItems || 0);
    if (totalReported > 0 && collected.length >= totalReported) {
      break;
    }
    if (totalReported === 0 && rows.length < 20) {
      break;
    }
  }

  return { ok, items: collected, rateLimited };
}

function sortItemsChronologicallyAscending(items: any[]): any[] {
  return [...items].sort((a, b) => {
    const ta = Date.parse(String(a.startTime || a.date || ''));
    const tb = Date.parse(String(b.startTime || b.date || ''));
    const aValid = Number.isFinite(ta);
    const bValid = Number.isFinite(tb);
    if (aValid && bValid && ta !== tb) {
      return ta - tb;
    }
    return (b.__apiIndex ?? 0) - (a.__apiIndex ?? 0);
  });
}

function resolveTeacherNames(
  rawTeachers: unknown,
  teacherMap: Map<string, string>,
  title: string,
  subjectTeacher: string
): string {
  if (Array.isArray(rawTeachers) && rawTeachers.length > 0) {
    const names = rawTeachers
      .map((entry) => {
        if (typeof entry === 'string') {
          return teacherMap.get(entry) || '';
        }
        if (entry && typeof entry === 'object') {
          const obj = entry as Record<string, unknown>;
          const id = String(obj._id || obj.id || '');
          const mapped = id ? teacherMap.get(id) : '';
          if (mapped) return mapped;
          return [obj.firstName, obj.lastName].filter(Boolean).join(' ').trim() || String(obj.name || '').trim();
        }
        return '';
      })
      .filter(Boolean);
    if (names.length > 0) {
      return Array.from(new Set(names)).join(', ');
    }
  }

  const fromTitle = extractTeacherFromContentTitle(title);
  if (fromTitle) return fromTitle;

  if (teacherMap.size === 1) {
    return Array.from(teacherMap.values())[0];
  }
  return subjectTeacher;
}

export function isAffectedLectureDestinationUrl(rawUrl?: string): boolean {
  const safe = sanitizeUrl(rawUrl, false);
  if (!safe) return true;
  try {
    const parsed = new URL(safe);
    const host = parsed.hostname.toLowerCase();
    const pathLower = parsed.pathname.toLowerCase();

    if (host === 'web.pwmarco.xyz' || host.endsWith('.pwmarco.xyz')) {
      if (pathLower === '/watch') {
        const batchId = (parsed.searchParams.get('batchId') || '').trim();
        const subjectId = (parsed.searchParams.get('SubjectId') || parsed.searchParams.get('subjectId') || '').trim();
        const childId = (
          parsed.searchParams.get('ChildId') ||
          parsed.searchParams.get('ContentId') ||
          parsed.searchParams.get('scheduleId') ||
          parsed.searchParams.get('videoId') ||
          ''
        ).trim();
        if (batchId.length >= 4 && subjectId.length >= 4 && childId.length >= 8) {
          return false;
        }
        return true;
      }
      if (pathLower === '/live') {
        const batchId = (parsed.searchParams.get('batchId') || '').trim();
        const childId = (parsed.searchParams.get('ChildId') || parsed.searchParams.get('videoId') || '').trim();
        if (batchId.length >= 4 && childId.length >= 8) {
          return false;
        }
        return true;
      }
      return true;
    }

    // Legacy Study Koala and VidCloud URLs must upgrade to PW-MARCO
    if (host === 'pw-studykoala.ai.studio' || host.endsWith('.pw-studykoala.ai.studio')) {
      return true;
    }
    if (host === 'vidcloud.eu.org' || host.endsWith('.vidcloud.eu.org')) {
      return true;
    }

    if ((parsed.pathname === '/' || parsed.pathname === '') && !parsed.search && !parsed.hash) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function extractYouTubeWatchUrl(
  rawVideoType = '',
  rawVideoId = '',
  rawUrl = '',
  rawThumbnail = ''
): string {
  const candidates = [rawUrl, rawVideoId];
  for (const cand of candidates) {
    const val = String(cand || '').trim();
    if (!val) continue;
    if (/^(?:https?:)?\/\/(?:www\.|m\.)?(?:youtube\.com|youtu\.be)\//i.test(val)) {
      const safe = sanitizeUrl(val, false);
      if (safe) return safe;
    }
  }

  const vType = String(rawVideoType || '').trim().toLowerCase();
  const vId = String(rawVideoId || '').trim();
  if (vType === 'youtube' && /^[a-zA-Z0-9_-]{11}$/.test(vId)) {
    return `https://www.youtube.com/watch?v=${encodeURIComponent(vId)}`;
  }

  const thumb = String(rawThumbnail || '').trim();
  const thumbMatch = thumb.match(/i\.ytimg\.com\/vi(?:_webp)?\/([a-zA-Z0-9_-]{11})\//i);
  if (thumbMatch?.[1]) {
    return `https://www.youtube.com/watch?v=${encodeURIComponent(thumbMatch[1])}`;
  }

  return '';
}

function isPreservedExternalVideoUrl(rawUrl: string): boolean {
  const safe = sanitizeUrl(rawUrl, false);
  if (!safe) return false;
  try {
    const parsed = new URL(safe);
    const host = parsed.hostname.toLowerCase();
    const pathLower = parsed.pathname.toLowerCase();
    if (host === 'vidcloud.eu.org' || host.endsWith('.vidcloud.eu.org')) return false;
    if (host === 'pw-studykoala.ai.studio' || host.endsWith('.pw-studykoala.ai.studio')) return false;
    if (host === 'web.pwmarco.xyz' || host.endsWith('.pwmarco.xyz')) return false;
    if (pathLower.endsWith('.mpd') || pathLower.endsWith('.m3u8')) return false;
    if (host.includes('cloudfront.net') || host.includes('penpencil') || host.includes('static.pw.live')) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function buildPwMarcoPlayUrl(params: {
  batchId: string;
  subjectId: string;
  childId: string;
  videoId?: string;
  topicId?: string;
  type?: string;
  isLocked?: boolean;
  title: string;
  thumb?: string;
}): string {
  const qs = new URLSearchParams({
    batchId: params.batchId.trim(),
    SubjectId: params.subjectId.trim(),
    ChildId: params.childId.trim(),
  });
  if (params.videoId && params.videoId.trim()) {
    qs.set('videoId', params.videoId.trim());
  }
  if (params.topicId && params.topicId.trim()) {
    qs.set('topicId', params.topicId.trim());
  }
  qs.set('scheduleId', params.childId.trim());
  qs.set('Type', (params.type || 'penpencilvdo').trim() || 'penpencilvdo');
  qs.set('isLocked', params.isLocked ? 'true' : 'false');
  qs.set('title', params.title.trim() || 'Lecture');
  if (params.thumb && params.thumb.trim() && params.thumb.trim() !== '/noimage.png') {
    qs.set('thumb', params.thumb.trim());
  }
  return `${SOURCE_ORIGIN}/watch?${qs.toString()}`;
}

export function buildPwMarcoLiveUrl(params: {
  batchId: string;
  subjectId: string;
  childId: string;
  videoId?: string;
  topicId?: string;
  startMs?: number;
  title: string;
}): string {
  const qs = new URLSearchParams({
    batchId: params.batchId.trim(),
    SubjectId: params.subjectId.trim(),
    ChildId: params.childId.trim(),
    Type: 'awsVideo',
    videoId: (params.videoId || params.childId).trim(),
    topicId: (params.topicId || '').trim(),
  });
  if (params.startMs && Number.isFinite(params.startMs)) {
    qs.set('start', String(Math.trunc(params.startMs)));
  }
  qs.set('title', params.title.trim() || 'Live Lecture');
  return `${SOURCE_ORIGIN}/live?${qs.toString()}`;
}

async function resolvePdfViaGetPdf(
  batchId: string,
  subjectSlug: string,
  pdfItemId: string
): Promise<{ notesUrl: string; status: number; rateLimited: boolean }> {
  if (!batchId || !subjectSlug || !pdfItemId) {
    return { notesUrl: '', status: 400, rateLimited: false };
  }
  const res = await pwMarcoApiFetch(
    `/GetPdf?BatchId=${encodeURIComponent(batchId)}&SubjectId=${encodeURIComponent(
      subjectSlug
    )}&PdfId=${encodeURIComponent(pdfItemId)}`,
    { method: 'GET', timeoutMs: 12000, maxAttempts: 1 }
  );
  if (!res.ok || !res.data || typeof res.data !== 'object') {
    return { notesUrl: '', status: res.status, rateLimited: res.rateLimited };
  }
  const d = res.data.data ?? res.data;
  const extracted = extractNotesUrlFromSourceItem(d, true);
  return { notesUrl: extracted, status: res.status, rateLimited: false };
}

function getOrResolveBatchSubjectIdFromDb(batchId: string, subjectId: string): string {
  try {
    const row = db
      .prepare('SELECT batch_subject_id FROM subjects WHERE id = ? AND batch_id = ?')
      .get(subjectId, batchId) as { batch_subject_id?: string } | undefined;
    const val = String(row?.batch_subject_id || '').trim();
    return /^[0-9a-f]{24}$/i.test(val) ? val : '';
  } catch {
    return '';
  }
}

export async function fetchChapterContentsFromSource(
  batchId: string,
  subjectId: string,
  chapterId: string,
  subjectSlug: string,
  topicId: string,
  subjectTeacher: string,
  teacherMap: Map<string, string> = new Map(),
  batchSubjectId = '',
  hints?: { videoCount?: number; notescount?: number; dppcount?: number }
): Promise<ParsedSourceContent[] | null> {
  if (!batchId || (!subjectSlug && !batchSubjectId) || !topicId) return null;

  let resolvedBatchSubjectId = /^[0-9a-f]{24}$/i.test(batchSubjectId)
    ? batchSubjectId
    : getOrResolveBatchSubjectIdFromDb(batchId, subjectId);

  if (!resolvedBatchSubjectId) {
    const fetchedSubs = await fetchBatchSubjectsFromSource(batchId);
    if (fetchedSubs && fetchedSubs.length > 0) {
      mergeBatchSubjects(batchId, fetchedSubs);
      resolvedBatchSubjectId = getOrResolveBatchSubjectIdFromDb(batchId, subjectId);
      if (!resolvedBatchSubjectId) {
        const matched = fetchedSubs.find((s) => s.id === subjectId || s.slug === subjectSlug);
        if (matched?.batchSubjectId) {
          resolvedBatchSubjectId = matched.batchSubjectId;
        }
      }
    }
  }

  const contentsSubParam = subjectSlug || resolvedBatchSubjectId;

  const shouldCheckVideos = !hints || (hints.videoCount ?? 0) > 0 || ((hints.notescount ?? 0) === 0 && (hints.dppcount ?? 0) === 0);
  const shouldCheckDppVideos = !hints || (hints.dppcount ?? 0) > 0;
  const shouldCheckNotes = !hints || (hints.notescount ?? 0) > 0 || (hints.videoCount ?? 0) > 0;
  const shouldCheckDppNotes = !hints || (hints.dppcount ?? 0) > 0;

  const emptyRes = { ok: false, items: [] as any[], rateLimited: false };

  const vidRes = shouldCheckVideos
    ? await fetchAllPaginatedContents(batchId, contentsSubParam, topicId, 'videos')
    : emptyRes;
  const dppVidRes =
    shouldCheckDppVideos && !vidRes.rateLimited
      ? await fetchAllPaginatedContents(batchId, contentsSubParam, topicId, 'DppVideos')
      : emptyRes;
  const noteRes =
    shouldCheckNotes && !vidRes.rateLimited && !dppVidRes.rateLimited
      ? await fetchAllPaginatedContents(batchId, contentsSubParam, topicId, 'notes')
      : emptyRes;
  const dppNoteRes =
    shouldCheckDppNotes && !vidRes.rateLimited && !dppVidRes.rateLimited && !noteRes.rateLimited
      ? await fetchAllPaginatedContents(batchId, contentsSubParam, topicId, 'DppNotes')
      : emptyRes;

  if (!vidRes.ok && !dppVidRes.ok && !noteRes.ok && !dppNoteRes.ok) {
    return null;
  }

  const items: ParsedSourceContent[] = [];
  const seenVideoKeys = new Set<string>();

  const regularVideos = sortItemsChronologicallyAscending(vidRes.items);
  const dppVideos = sortItemsChronologicallyAscending(dppVidRes.items);

  let lecOrder = 0;
  const pushVideoItem = (item: any, isDppVideo: boolean) => {
    const scheduleId = String(item._id || item.id || '').trim();
    if (!scheduleId) return;
    const dedupeKey = `${isDppVideo ? 'dppv' : 'vid'}_${scheduleId}`;
    if (seenVideoKeys.has(dedupeKey)) return;
    seenVideoKeys.add(dedupeKey);

    const rawTitle = String(item.topic || item.videoDetails?.name || item.name || item.title || 'Untitled Lecture').trim();
    const title = isDppVideo && !/dpp/i.test(rawTitle) ? `${rawTitle} (DPP Video)` : rawTitle;
    const teacher = resolveTeacherNames(item.teachers, teacherMap, title, subjectTeacher);
    const thumbnail = sanitizeUrl(item.videoDetails?.image || item.image || item.thumbnail, true) || '/noimage.png';
    const rawProgramId = String(item.programId || '').trim();

    const rawVideoObj = item.videoDetails && typeof item.videoDetails === 'object' ? item.videoDetails : {};
    const rawSubField = item.subjectId || item.batchSubjectId || rawVideoObj.subjectId || '';
    const extractedItemSubId = String(
      typeof rawSubField === 'object' && rawSubField ? rawSubField._id || rawSubField.id || '' : rawSubField
    ).trim();
    const rawSourceSubjectId =
      (/^[0-9a-f]{24}$/i.test(extractedItemSubId) ? extractedItemSubId : '') ||
      resolvedBatchSubjectId ||
      contentsSubParam;

    const rawTag =
      (Array.isArray(item.tagIds) && item.tagIds[0]) ||
      (Array.isArray(item.tags) && item.tags[0]) ||
      null;
    const tagTopicId = String(
      item.tagsId ||
        item.tags_id ||
        item.tagId ||
        (rawTag && typeof rawTag === 'object' ? rawTag._id || rawTag.id : rawTag) ||
        topicId ||
        ''
    ).trim();

    const videoDetailsId = String(rawVideoObj._id || rawVideoObj.id || rawVideoObj.videoId || item.videoId || '').trim();
    const findKey = String(rawVideoObj.findKey || item.findKey || scheduleId).trim();
    const videoUrl = String(item.url || rawVideoObj.videoUrl || rawVideoObj.hls_url || '').trim();
    const rawVideoType = String(item.urlType || rawVideoObj.videoType || item.videoType || 'penpencilvdo').trim();
    const isLocked = Boolean(item.isLocked);

    const youtubeWatchUrl = extractYouTubeWatchUrl(
      rawVideoType,
      String(rawVideoObj.videoId || item.videoId || ''),
      videoUrl,
      thumbnail
    );
    const hasValidIds = scheduleId.length >= 8 && rawSourceSubjectId.length >= 4;

    const destinationUrl = youtubeWatchUrl
      ? youtubeWatchUrl
      : isPreservedExternalVideoUrl(videoUrl)
      ? sanitizeUrl(videoUrl, false)
      : hasValidIds
      ? buildPwMarcoPlayUrl({
          batchId,
          subjectId: rawSourceSubjectId,
          childId: scheduleId,
          videoId: videoDetailsId || findKey,
          topicId: tagTopicId,
          type: rawVideoType,
          isLocked,
          title,
          thumb: thumbnail,
        })
      : '';

    const directNotesUrl = extractNotesUrlFromSourceItem(item, false);

    items.push({
      id: makeContentId(batchId, subjectId, chapterId, 'Lectures', dedupeKey, lecOrder),
      batchId,
      subjectId,
      chapterId,
      contentType: 'Lectures',
      teacherName: teacher,
      name: title,
      description: isDppVideo ? 'DPP Video Solution' : '',
      image: thumbnail,
      duration: String(rawVideoObj.duration || item.duration || '').trim(),
      contentDate: String(item.date || item.startTime || '').trim(),
      destinationUrl,
      notesUrl: directNotesUrl,
      programId: rawProgramId,
      sourceSubjectId: rawSourceSubjectId,
      topicId: tagTopicId || topicId,
      videoId: scheduleId,
      typeId: findKey,
      videoUrl: youtubeWatchUrl || videoUrl,
      sourceItemId: scheduleId,
      sortOrder: lecOrder++,
      sourceProvider: SOURCE_PROVIDER,
    });
  };

  regularVideos.forEach((item) => pushVideoItem(item, false));
  dppVideos.forEach((item) => pushVideoItem(item, true));

  const pushDocumentItems = (rawItems: any[], contentType: 'Notes' | 'Dpps') => {
    const sorted = sortItemsChronologicallyAscending(rawItems);
    let docOrder = 0;

    for (const item of sorted) {
      const baseItemId = String(item._id || item.id || docOrder).trim();
      const baseTitle = String(item.topic || item.name || item.title || '').trim();
      const hwList = Array.isArray(item.homeworkIds) && item.homeworkIds.length > 0 ? item.homeworkIds : [item];
      const baseTeacher = resolveTeacherNames(item.teachers, teacherMap, baseTitle, subjectTeacher);
      const itemDate = String(item.date || item.startTime || '').trim();

      for (let hwIdx = 0; hwIdx < hwList.length; hwIdx++) {
        const hw = hwList[hwIdx];
        if (!hw || typeof hw !== 'object') continue;
        const hwId = String(hw._id || hw.id || hwIdx).trim();
        const hwTitle = String(hw.topic || hw.note || baseTitle || (contentType === 'Notes' ? 'Class Notes' : 'DPP PDF')).trim();
        const attachments =
          Array.isArray(hw.attachmentIds) && hw.attachmentIds.length > 0 ? hw.attachmentIds : [null];

        for (let attIdx = 0; attIdx < attachments.length; attIdx++) {
          const att = attachments[attIdx];
          const attId = String(att?._id || att?.id || attIdx).trim();
          const attName = String(att?.name || '').trim();
          const pdfFromAtt = extractAttachmentPairUrl(att);
          const pdfFallback = resolveCandidateMediaUrl(
            att?.fileUrl || att?.pdfUrl || att?.url || hw.fileUrl || hw.pdfUrl || hw.url || ''
          );
          const destinationUrl =
            pdfFromAtt ||
            isValidNotesUrl(pdfFallback) ||
            extractNotesUrlFromSourceItem(hw, true) ||
            extractNotesUrlFromSourceItem(item, true);
          const displayTitle =
            attName && hwTitle && attName.toLowerCase() !== hwTitle.toLowerCase() && attachments.length > 1
              ? `${hwTitle} - ${attName}`
              : attName || hwTitle;

          items.push({
            id: makeContentId(
              batchId,
              subjectId,
              chapterId,
              contentType,
              `${baseItemId}::${hwId}::${attId}`,
              docOrder
            ),
            batchId,
            subjectId,
            chapterId,
            contentType,
            teacherName: baseTeacher,
            name: displayTitle,
            description: String(hw.note || '').trim(),
            image: '/noimage.png',
            duration: '',
            contentDate: itemDate,
            destinationUrl,
            notesUrl: contentType === 'Notes' ? destinationUrl : '',
            sourceItemId: /^[a-f0-9]{24}$/i.test(baseItemId) ? baseItemId : undefined,
            sortOrder: docOrder++,
            sourceProvider: SOURCE_PROVIDER,
          });
        }
      }
    }
  };

  pushDocumentItems(noteRes.items, 'Notes');
  pushDocumentItems(dppNoteRes.items, 'Dpps');
  attachNotesUrlsToLectures(items);

  // Skip /api/GetPdf for items that already have a valid PDF URL cached in SQLite
  const existingValidPdfNames = new Set<string>();
  const existingValidPdfIds = new Set<string>();
  try {
    const existingDocRows = db
      .prepare(
        `SELECT id, name, destination_url, notes_url
         FROM contents
         WHERE batch_id = ? AND subject_id = ? AND chapter_id = ? AND content_type IN ('Notes', 'Dpps')`
      )
      .all(batchId, subjectId, chapterId) as Array<{
      id: string;
      name: string;
      destination_url: string;
      notes_url: string;
    }>;
    for (const r of existingDocRows) {
      if (isValidNotesUrl(r.notes_url || r.destination_url)) {
        existingValidPdfIds.add(r.id);
        const norm = r.name.trim().toLowerCase();
        if (norm) existingValidPdfNames.add(norm);
      }
    }
  } catch {
    // Ignore DB pre-check failure
  }

  // Resolve missing attachment PDFs via PW-MARCO's authorized /api/GetPdf endpoint (Notes/Dpps only)
  const unresolvedIds: string[] = [];
  const seenUnresolved = new Set<string>();
  for (const item of items) {
    if (item.contentType !== 'Notes' && item.contentType !== 'Dpps') continue;
    if (!item.sourceItemId || !/^[a-f0-9]{24}$/i.test(item.sourceItemId)) continue;
    if (existingValidPdfIds.has(item.id) || existingValidPdfNames.has(item.name.trim().toLowerCase())) {
      continue;
    }
    const hasUrl = Boolean(isValidNotesUrl(item.destinationUrl));
    if (!hasUrl && !seenUnresolved.has(item.sourceItemId)) {
      seenUnresolved.add(item.sourceItemId);
      unresolvedIds.push(item.sourceItemId);
    }
  }

  if (unresolvedIds.length > 0 && contentsSubParam) {
    const resolvedByPdfId = new Map<string, string>();
    const idsToResolve = unresolvedIds.slice(0, 6);
    let consecutiveMisses = 0;

    for (const nextId of idsToResolve) {
      const pdfRes = await resolvePdfViaGetPdf(batchId, contentsSubParam, nextId);
      if (pdfRes.rateLimited) break;
      if (pdfRes.notesUrl) {
        resolvedByPdfId.set(nextId, pdfRes.notesUrl);
        consecutiveMisses = 0;
      } else if (pdfRes.status === 404 || pdfRes.status === 403) {
        consecutiveMisses += 1;
        if (consecutiveMisses >= 2) break;
      }
    }

    if (resolvedByPdfId.size > 0) {
      for (const item of items) {
        if (!item.sourceItemId) continue;
        const resolvedPdf = resolvedByPdfId.get(item.sourceItemId);
        if (!resolvedPdf) continue;
        if (item.contentType === 'Lectures') {
          if (!isValidNotesUrl(item.notesUrl)) {
            item.notesUrl = resolvedPdf;
          }
        } else if (!isValidNotesUrl(item.destinationUrl)) {
          item.destinationUrl = resolvedPdf;
          if (item.contentType === 'Notes') {
            item.notesUrl = resolvedPdf;
          }
        }
      }
      attachNotesUrlsToLectures(items);
    }
  }

  return items;
}

export function mergeChapterContents(
  batchId: string,
  subjectId: string,
  chapterId: string,
  items: ParsedSourceContent[]
): { inserted: number; updated: number; total: number } {
  const now = Date.now();
  const provider = items[0]?.sourceProvider || SOURCE_PROVIDER;

  const existingRows = db
    .prepare(
      `SELECT id, content_type, name, teacher_name, destination_url, notes_url,
              program_id, source_subject_id, topic_id, video_id, type_id, video_url, sort_order
       FROM contents WHERE batch_id = ? AND subject_id = ? AND chapter_id = ?`
    )
    .all(batchId, subjectId, chapterId) as Array<{
    id: string;
    content_type: string;
    name: string;
    teacher_name: string;
    destination_url: string;
    notes_url: string;
    program_id: string;
    source_subject_id: string;
    topic_id: string;
    video_id: string;
    type_id: string;
    video_url: string;
    sort_order: number;
  }>;

  const byId = new Map<string, (typeof existingRows)[number]>();
  const byUrl = new Map<string, (typeof existingRows)[number]>();
  const byVideoId = new Map<string, (typeof existingRows)[number]>();
  const byTitleKey = new Map<string, (typeof existingRows)[number]>();
  const maxSortByType: Record<string, number> = {
    Lectures: -1,
    Notes: -1,
    Dpps: -1,
  };

  for (const r of existingRows) {
    byId.set(r.id, r);
    if (r.destination_url && isValidNotesUrl(r.destination_url)) {
      byUrl.set(r.destination_url, r);
    }
    const vid = r.video_id || (r.destination_url ? extractVideoIdFromUrl(r.destination_url) : '');
    if (vid) byVideoId.set(vid, r);
    const titleKey = `${r.content_type}::${r.name.trim().toLowerCase()}::${r.teacher_name.trim().toLowerCase()}`;
    byTitleKey.set(titleKey, r);
    const curMax = maxSortByType[r.content_type] ?? -1;
    if (r.sort_order > curMax) {
      maxSortByType[r.content_type] = r.sort_order;
    }
  }

  const insertContent = db.prepare(`
    INSERT OR IGNORE INTO contents (
      id, batch_id, subject_id, chapter_id, content_type, teacher_name, name, description,
      image, duration, content_date, destination_url, notes_url,
      program_id, source_subject_id, topic_id, video_id, type_id, video_url, sort_order
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const updateLectureNotes = db.prepare(`UPDATE contents SET notes_url = ? WHERE id = ?`);
  const updateLectureMetadataAndUrl = db.prepare(`
    UPDATE contents
    SET destination_url = ?,
        program_id = ?,
        source_subject_id = ?,
        topic_id = ?,
        video_id = ?,
        type_id = ?,
        video_url = ?
    WHERE id = ?
  `);
  const updateDocUrls = db.prepare(`UPDATE contents SET destination_url = ?, notes_url = ? WHERE id = ?`);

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

  let inserted = 0;
  let updated = 0;

  runInTransaction(() => {
    for (const item of items) {
      const vidId = (item.videoId || extractVideoIdFromUrl(item.destinationUrl) || '').trim();
      const titleKey = `${item.contentType}::${item.name.trim().toLowerCase()}::${item.teacherName.trim().toLowerCase()}`;
      const cleanNotesUrl = isValidNotesUrl(item.notesUrl);
      const cleanDestUrl =
        item.contentType === 'Lectures' ? item.destinationUrl : isValidNotesUrl(item.destinationUrl || cleanNotesUrl);

      const existing =
        byId.get(item.id) ||
        (vidId !== '' ? byVideoId.get(vidId) : undefined) ||
        (cleanDestUrl !== '' ? byUrl.get(cleanDestUrl) : undefined) ||
        (vidId === '' ? byTitleKey.get(titleKey) : undefined);

      if (existing) {
        if (existing.content_type === 'Lectures') {
          if (!isValidNotesUrl(existing.notes_url) && cleanNotesUrl) {
            const res = updateLectureNotes.run(cleanNotesUrl, existing.id);
            if (Number(res.changes) > 0) {
              existing.notes_url = cleanNotesUrl;
              updated += 1;
            }
          }
          const nextProgramId = (item.programId || '').trim();
          const nextSourceSubjectId = (item.sourceSubjectId || '').trim();
          const nextTopicId = (item.topicId || '').trim();
          const nextVideoId = (item.videoId || vidId || '').trim();
          const nextTypeId = (item.typeId || '').trim();
          const nextVideoUrl = (item.videoUrl || '').trim();

          const needsUpgrade =
            isAffectedLectureDestinationUrl(existing.destination_url) ||
            (nextSourceSubjectId !== '' && existing.source_subject_id !== nextSourceSubjectId) ||
            (nextTypeId !== '' && existing.type_id !== nextTypeId);

          if (cleanDestUrl && !isAffectedLectureDestinationUrl(cleanDestUrl) && needsUpgrade) {
            const res = updateLectureMetadataAndUrl.run(
              cleanDestUrl,
              nextProgramId,
              nextSourceSubjectId,
              nextTopicId,
              nextVideoId,
              nextTypeId,
              nextVideoUrl,
              existing.id
            );
            if (Number(res.changes) > 0) {
              existing.destination_url = cleanDestUrl;
              existing.program_id = nextProgramId;
              existing.source_subject_id = nextSourceSubjectId;
              existing.topic_id = nextTopicId;
              existing.video_id = nextVideoId;
              existing.type_id = nextTypeId;
              existing.video_url = nextVideoUrl;
              updated += 1;
            }
          }
        } else {
          const existingValidDoc = isValidNotesUrl(existing.notes_url || existing.destination_url);
          if (!existingValidDoc && cleanDestUrl) {
            const nextNotes = existing.content_type === 'Notes' ? cleanDestUrl : '';
            const res = updateDocUrls.run(cleanDestUrl, nextNotes, existing.id);
            if (Number(res.changes) > 0) {
              existing.destination_url = cleanDestUrl;
              existing.notes_url = nextNotes;
              updated += 1;
            }
          } else if (existing.destination_url && !isValidNotesUrl(existing.destination_url)) {
            const res = updateDocUrls.run('', '', existing.id);
            if (Number(res.changes) > 0) {
              existing.destination_url = '';
              existing.notes_url = '';
              updated += 1;
            }
          } else if (existing.content_type === 'Notes' && existingValidDoc && !isValidNotesUrl(existing.notes_url)) {
            const res = updateLectureNotes.run(existingValidDoc, existing.id);
            if (Number(res.changes) > 0) {
              existing.notes_url = existingValidDoc;
              updated += 1;
            }
          }
        }
        continue;
      }

      const nextSort = (maxSortByType[item.contentType] ?? -1) + 1;
      maxSortByType[item.contentType] = nextSort;

      const nextProgramId = (item.programId || '').trim();
      const nextSourceSubjectId = (item.sourceSubjectId || '').trim();
      const nextTopicId = (item.topicId || '').trim();
      const nextVideoId = (item.videoId || vidId || '').trim();
      const nextTypeId = (item.typeId || '').trim();
      const nextVideoUrl = (item.videoUrl || '').trim();

      const result = insertContent.run(
        item.id,
        batchId,
        subjectId,
        chapterId,
        item.contentType,
        item.teacherName,
        item.name,
        item.description,
        item.image,
        item.duration,
        item.contentDate,
        cleanDestUrl,
        cleanNotesUrl,
        nextProgramId,
        nextSourceSubjectId,
        nextTopicId,
        nextVideoId,
        nextTypeId,
        nextVideoUrl,
        nextSort
      );

      if (Number(result.changes) > 0) {
        inserted += 1;
        const created = {
          id: item.id,
          content_type: item.contentType,
          name: item.name,
          teacher_name: item.teacherName,
          destination_url: cleanDestUrl,
          notes_url: cleanNotesUrl,
          program_id: nextProgramId,
          source_subject_id: nextSourceSubjectId,
          topic_id: nextTopicId,
          video_id: nextVideoId,
          type_id: nextTypeId,
          video_url: nextVideoUrl,
          sort_order: nextSort,
        };
        byId.set(item.id, created);
        if (nextVideoId) byVideoId.set(nextVideoId, created);
        if (cleanDestUrl && item.contentType !== 'Lectures') byUrl.set(cleanDestUrl, created);
        byTitleKey.set(titleKey, created);
      }
    }

    upsertSync.run(chapterId, subjectId, batchId, existingRows.length + inserted, provider, now);
  });

  const linkedCount = syncLectureNotesUrlsForChapter(chapterId);
  updated += linkedCount;

  if (inserted > 0) {
    syncChapterCounts(chapterId);
    syncSubjectLectureCount(subjectId);
  }

  return { inserted, updated, total: existingRows.length + inserted };
}

export function saveChapterContents(
  batchId: string,
  subjectId: string,
  chapterId: string,
  items: ParsedSourceContent[]
): number {
  return mergeChapterContents(batchId, subjectId, chapterId, items).total;
}

function recordOnDemandSyncChange(newSubjects: number, newChapters: number, newContents: number): void {
  const now = Date.now();
  try {
    if (newSubjects > 0 || newChapters > 0 || newContents > 0) {
      db.prepare(
        `UPDATE sync_state SET
          last_attempt_at = ?,
          last_success_at = ?,
          source_available = 1,
          last_error = '',
          revision = revision + 1,
          new_subjects_count = new_subjects_count + ?,
          new_chapters_count = new_chapters_count + ?,
          new_contents_count = new_contents_count + ?
        WHERE id = 'auto_sync'`
      ).run(now, now, newSubjects, newChapters, newContents);
    }
  } catch {
    // Ignore sync_state update errors
  }
}

function recordLiveSyncRevision(): void {
  const now = Date.now();
  try {
    db.prepare(
      `UPDATE sync_state SET
        last_attempt_at = ?,
        last_success_at = ?,
        source_available = 1,
        last_error = '',
        revision = revision + 1
      WHERE id = 'auto_sync'`
    ).run(now, now);
  } catch {
    // Ignore sync_state update errors
  }
}

const inFlightSubjects = new Map<string, Promise<void>>();
const inFlightChapters = new Map<string, Promise<void>>();
const inFlightContents = new Map<string, Promise<void>>();
const inFlightSubjectAllContents = new Map<string, Promise<void>>();
const inFlightLive = new Map<string, Promise<boolean>>();

export async function ensureBatchSubjectsLoaded(
  batchId: string,
  options: { backgroundIfCached?: boolean } = {}
): Promise<void> {
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(batchId)) return;

  const existing = (
    db.prepare('SELECT COUNT(*) AS cnt FROM subjects WHERE batch_id = ?').get(batchId) as { cnt: number }
  ).cnt;
  const syncRow = db
    .prepare('SELECT checked_at, source_provider FROM batch_subject_sync WHERE batch_id = ?')
    .get(batchId) as { checked_at: number; source_provider: string } | undefined;

  if (
    syncRow &&
    syncRow.source_provider === SOURCE_PROVIDER &&
    existing > 0 &&
    Date.now() - syncRow.checked_at < RECHECK_TTL_MS
  ) {
    return;
  }
  if (
    syncRow &&
    syncRow.source_provider === SOURCE_PROVIDER &&
    existing === 0 &&
    Date.now() - syncRow.checked_at < FALLBACK_RECHECK_TTL_MS
  ) {
    return;
  }

  let active = inFlightSubjects.get(batchId);
  if (!active) {
    const job = (async () => {
      const subjects = await fetchBatchSubjectsFromSource(batchId);
      if (subjects && (subjects.length > 0 || existing === 0)) {
        const { inserted } = mergeBatchSubjects(batchId, subjects);
        if (inserted > 0) {
          recordOnDemandSyncChange(inserted, 0, 0);
        }
      }
    })();

    active = job.finally(() => {
      inFlightSubjects.delete(batchId);
    });
    inFlightSubjects.set(batchId, active);
  }

  if (options.backgroundIfCached && existing > 0 && syncRow?.source_provider === SOURCE_PROVIDER) {
    void active.catch(() => {});
    return;
  }

  await active;
}

export async function ensureSubjectChaptersLoaded(
  batchId: string,
  subjectId: string,
  options: { backgroundIfCached?: boolean } = {}
): Promise<void> {
  if (!batchId || !subjectId) return;

  const existing = (
    db
      .prepare('SELECT COUNT(*) AS cnt FROM chapters WHERE batch_id = ? AND subject_id = ?')
      .get(batchId, subjectId) as { cnt: number }
  ).cnt;
  const syncRow = db
    .prepare('SELECT checked_at, source_provider FROM subject_chapter_sync WHERE subject_id = ?')
    .get(subjectId) as { checked_at: number; source_provider: string } | undefined;

  if (
    syncRow &&
    syncRow.source_provider === SOURCE_PROVIDER &&
    existing > 0 &&
    Date.now() - syncRow.checked_at < RECHECK_TTL_MS
  ) {
    return;
  }
  if (
    syncRow &&
    syncRow.source_provider === SOURCE_PROVIDER &&
    existing === 0 &&
    Date.now() - syncRow.checked_at < FALLBACK_RECHECK_TTL_MS
  ) {
    return;
  }

  let subjectRow = db
    .prepare('SELECT id, source_url, batch_subject_id FROM subjects WHERE id = ? AND batch_id = ?')
    .get(subjectId, batchId) as { id: string; source_url: string; batch_subject_id: string } | undefined;
  if (!subjectRow) {
    await ensureBatchSubjectsLoaded(batchId);
    subjectRow = db
      .prepare('SELECT id, source_url, batch_subject_id FROM subjects WHERE id = ? AND batch_id = ?')
      .get(subjectId, batchId) as { id: string; source_url: string; batch_subject_id: string } | undefined;
  }
  if (!subjectRow) return;

  const key = `${batchId}:${subjectId}`;
  let active = inFlightChapters.get(key);
  if (!active) {
    const capturedSourceUrl = subjectRow.source_url;
    const capturedBatchSubjectId = subjectRow.batch_subject_id || '';
    const job = (async () => {
      const slug = extractSubjectSlug(batchId, subjectId, capturedSourceUrl);
      const chapters = await fetchSubjectChaptersFromSource(batchId, subjectId, slug, capturedBatchSubjectId);
      if (chapters && (chapters.length > 0 || existing === 0)) {
        const { inserted } = mergeSubjectChapters(batchId, subjectId, chapters);
        if (inserted > 0) {
          recordOnDemandSyncChange(0, inserted, 0);
        }
      }
    })();

    active = job.finally(() => {
      inFlightChapters.delete(key);
    });
    inFlightChapters.set(key, active);
  }

  if (options.backgroundIfCached && existing > 0 && syncRow?.source_provider === SOURCE_PROVIDER) {
    void active.catch(() => {});
    return;
  }

  await active;
}

export async function ensureChapterContentsLoaded(
  batchId: string,
  subjectId: string,
  chapterId: string,
  options: { backgroundIfCached?: boolean } = {}
): Promise<void> {
  if (!batchId || !subjectId || !chapterId) return;

  const syncRow = db
    .prepare('SELECT checked_at, source_provider, item_count FROM chapter_content_sync WHERE chapter_id = ?')
    .get(chapterId) as { checked_at: number; source_provider: string; item_count: number } | undefined;

  const existing = (
    db
      .prepare('SELECT COUNT(*) AS cnt FROM contents WHERE batch_id = ? AND subject_id = ? AND chapter_id = ?')
      .get(batchId, subjectId, chapterId) as { cnt: number }
  ).cnt;

  if (
    syncRow &&
    syncRow.source_provider === SOURCE_PROVIDER &&
    existing > 0 &&
    Date.now() - syncRow.checked_at < RECHECK_TTL_MS
  ) {
    return;
  }
  if (
    syncRow &&
    syncRow.source_provider === SOURCE_PROVIDER &&
    existing === 0 &&
    Date.now() - syncRow.checked_at < FALLBACK_RECHECK_TTL_MS
  ) {
    return;
  }

  const key = `${batchId}:${subjectId}:${chapterId}`;
  let active = inFlightContents.get(key);
  if (!active) {
    const job = (async () => {
      let subjectRow = db
        .prepare('SELECT id, name, source_url, teachers_json, batch_subject_id FROM subjects WHERE id = ? AND batch_id = ?')
        .get(subjectId, batchId) as
        | { id: string; name: string; source_url: string; teachers_json: string; batch_subject_id: string }
        | undefined;
      if (!subjectRow) {
        await ensureBatchSubjectsLoaded(batchId);
        subjectRow = db
          .prepare('SELECT id, name, source_url, teachers_json, batch_subject_id FROM subjects WHERE id = ? AND batch_id = ?')
          .get(subjectId, batchId) as
          | { id: string; name: string; source_url: string; teachers_json: string; batch_subject_id: string }
          | undefined;
      }

      let chapterRow = db
        .prepare('SELECT id, source_url, video_count, notes_count, dpp_count FROM chapters WHERE id = ? AND subject_id = ? AND batch_id = ?')
        .get(chapterId, subjectId, batchId) as
        | { id: string; source_url: string; video_count: number; notes_count: number; dpp_count: number }
        | undefined;
      if (!chapterRow) {
        await ensureSubjectChaptersLoaded(batchId, subjectId);
        chapterRow = db
          .prepare('SELECT id, source_url, video_count, notes_count, dpp_count FROM chapters WHERE id = ? AND subject_id = ? AND batch_id = ?')
          .get(chapterId, subjectId, batchId) as
          | { id: string; source_url: string; video_count: number; notes_count: number; dpp_count: number }
          | undefined;
      }

      if (!subjectRow || !chapterRow) return;

      const subjectSlug = extractSubjectSlug(batchId, subjectId, subjectRow.source_url);
      const topicId = extractTopicId(subjectId, chapterId, chapterRow.source_url);
      const teacherMap = parseTeacherMapJson(subjectRow.teachers_json);
      const subjectTeacher =
        teacherMap.size === 1
          ? Array.from(teacherMap.values())[0]
          : extractTeacherFromSubjectName(subjectRow.name);

      const items = await fetchChapterContentsFromSource(
        batchId,
        subjectId,
        chapterId,
        subjectSlug,
        topicId,
        subjectTeacher,
        teacherMap,
        subjectRow.batch_subject_id || '',
        {
          videoCount: chapterRow.video_count ?? 0,
          notescount: chapterRow.notes_count ?? 0,
          dppcount: chapterRow.dpp_count ?? 0,
        }
      );
      if (items && (items.length > 0 || existing === 0)) {
        const { inserted, updated } = mergeChapterContents(batchId, subjectId, chapterId, items);
        if (inserted > 0 || updated > 0) {
          recordOnDemandSyncChange(0, 0, inserted + updated);
        }
      }
    })();

    active = job.finally(() => {
      inFlightContents.delete(key);
    });
    inFlightContents.set(key, active);
  }

  if (options.backgroundIfCached && existing > 0 && syncRow?.source_provider === SOURCE_PROVIDER) {
    void active.catch(() => {});
    return;
  }

  await active;
}

export async function ensureSubjectAllContentsLoaded(
  batchId: string,
  subjectId: string,
  options: { backgroundIfCached?: boolean } = {}
): Promise<void> {
  if (!batchId || !subjectId) return;

  const existingLectures = (
    db
      .prepare("SELECT COUNT(*) AS cnt FROM contents WHERE batch_id = ? AND subject_id = ? AND content_type = 'Lectures'")
      .get(batchId, subjectId) as { cnt: number }
  ).cnt;

  const key = `${batchId}:${subjectId}`;
  let active = inFlightSubjectAllContents.get(key);

  if (!active) {
    const job = (async () => {
      await ensureSubjectChaptersLoaded(batchId, subjectId, { backgroundIfCached: true });

      const staleBefore = Date.now() - RECHECK_TTL_MS;
      const missingChapters = db
        .prepare(
          `SELECT ch.id
           FROM chapters ch
           LEFT JOIN chapter_content_sync ccs ON ccs.chapter_id = ch.id
           WHERE ch.batch_id = ? AND ch.subject_id = ?
             AND (ch.video_count > 0 OR ch.notes_count > 0)
             AND (
               ccs.chapter_id IS NULL
               OR ccs.checked_at = 0
               OR ccs.source_provider != ?
               OR (
                 ccs.checked_at < ?
                 AND (
                   SELECT COUNT(*) FROM contents cnt
                   WHERE cnt.chapter_id = ch.id AND cnt.content_type = 'Lectures'
                 ) < ch.video_count
               )
             )
           ORDER BY ch.sort_order ASC`
        )
        .all(batchId, subjectId, SOURCE_PROVIDER, staleBefore) as Array<{ id: string }>;

      if (missingChapters.length === 0) return;

      for (const next of missingChapters) {
        if (Date.now() < sourceCooldownUntil) break;
        await ensureChapterContentsLoaded(batchId, subjectId, next.id, { backgroundIfCached: true });
      }
    })();

    active = job.finally(() => {
      inFlightSubjectAllContents.delete(key);
    });
    inFlightSubjectAllContents.set(key, active);
  }

  if (options.backgroundIfCached && existingLectures > 0) {
    void active.catch(() => {});
    return;
  }

  await active;
}

const inFlightLectureResolve = new Map<string, Promise<string | null>>();

export async function resolveAffectedLectureById(contentId: string): Promise<string | null> {
  if (!contentId || typeof contentId !== 'string' || contentId.length > 128) return null;

  const row = db
    .prepare(
      `SELECT id, batch_id, subject_id, chapter_id, name, image, destination_url, notes_url,
              program_id, source_subject_id, topic_id, video_id, type_id, video_url
       FROM contents
       WHERE id = ? AND content_type = 'Lectures'`
    )
    .get(contentId) as
    | {
        id: string;
        batch_id: string;
        subject_id: string;
        chapter_id: string;
        name: string;
        image: string;
        destination_url: string;
        notes_url: string;
        program_id: string;
        source_subject_id: string;
        topic_id: string;
        video_id: string;
        type_id: string;
        video_url: string;
      }
    | undefined;

  if (!row) return null;

  if (!isAffectedLectureDestinationUrl(row.destination_url)) {
    return row.destination_url;
  }

  const active = inFlightLectureResolve.get(contentId);
  if (active) return active;

  const job = (async (): Promise<string | null> => {
    const ytFromThumb = extractYouTubeWatchUrl('', '', row.video_url || '', row.image || '');
    if (ytFromThumb) {
      db.prepare(`UPDATE contents SET destination_url = ?, video_url = ? WHERE id = ?`).run(
        ytFromThumb,
        ytFromThumb,
        row.id
      );
      return ytFromThumb;
    }

    let batchId = row.batch_id;
    let childId = (row.video_id || row.type_id || '').trim();
    let topicId = (row.topic_id || '').trim();
    let title = row.name || 'Lecture';

    const subRow = db
      .prepare('SELECT source_url, batch_subject_id FROM subjects WHERE id = ?')
      .get(row.subject_id) as { source_url?: string; batch_subject_id?: string } | undefined;

    let subjectIdParam =
      (row.source_subject_id && /^[0-9a-f]{24}$/i.test(row.source_subject_id) ? row.source_subject_id : '') ||
      (subRow?.batch_subject_id && /^[0-9a-f]{24}$/i.test(subRow.batch_subject_id) ? subRow.batch_subject_id : '');

    if (row.destination_url) {
      try {
        const parsed = new URL(row.destination_url);
        batchId = (parsed.searchParams.get('batchId') || parsed.searchParams.get('batch_id') || batchId).trim();
        const urlSub = (
          parsed.searchParams.get('SubjectId') ||
          parsed.searchParams.get('subjectId') ||
          parsed.searchParams.get('subject_id') ||
          ''
        ).trim();
        if (!subjectIdParam && urlSub.length >= 4) {
          subjectIdParam = urlSub;
        }
        const urlChild = (
          parsed.searchParams.get('ChildId') ||
          parsed.searchParams.get('ContentId') ||
          parsed.searchParams.get('findKey') ||
          parsed.searchParams.get('childId') ||
          parsed.searchParams.get('video_id') ||
          parsed.searchParams.get('scheduleId') ||
          ''
        ).trim();
        if (!childId && urlChild.length >= 8) {
          childId = urlChild;
        }
        if (!topicId) {
          topicId = (parsed.searchParams.get('topicId') || parsed.searchParams.get('smex_id') || '').trim();
        }
        title = (parsed.searchParams.get('title') || parsed.searchParams.get('video_name') || title).trim();
      } catch {
        // Ignore URL parse error and fall back to DB metadata
      }
    }

    if (!topicId && row.chapter_id) {
      topicId = extractTopicId(row.subject_id, row.chapter_id);
    }

    if (!subjectIdParam && batchId) {
      const subs = await fetchBatchSubjectsFromSource(batchId);
      if (subs && subs.length > 0) {
        mergeBatchSubjects(batchId, subs);
        const refreshed = db
          .prepare('SELECT batch_subject_id, source_url FROM subjects WHERE id = ?')
          .get(row.subject_id) as { batch_subject_id?: string; source_url?: string } | undefined;
        if (refreshed?.batch_subject_id && /^[0-9a-f]{24}$/i.test(refreshed.batch_subject_id)) {
          subjectIdParam = refreshed.batch_subject_id;
        } else if (refreshed?.source_url) {
          subjectIdParam = extractSubjectSlug(batchId, row.subject_id, refreshed.source_url);
        }
      }
    }

    if (!subjectIdParam && row.subject_id) {
      subjectIdParam = extractSubjectSlug(batchId, row.subject_id, subRow?.source_url || '');
    }

    let resolvedNotes = isValidNotesUrl(row.notes_url);
    if (!resolvedNotes && batchId && subRow?.source_url && childId && /^[0-9a-f]{24}$/i.test(childId)) {
      const subjectSlug = extractSubjectSlug(batchId, row.subject_id, subRow.source_url);
      if (subjectSlug) {
        const pdfRes = await resolvePdfViaGetPdf(batchId, subjectSlug, childId);
        if (pdfRes.notesUrl) {
          resolvedNotes = pdfRes.notesUrl;
        }
      }
    }

    let nextUrl = '';
    if (isPreservedExternalVideoUrl(row.video_url)) {
      nextUrl = sanitizeUrl(row.video_url, false);
    } else if (batchId && subjectIdParam && childId && childId.length >= 8) {
      nextUrl = buildPwMarcoPlayUrl({
        batchId,
        subjectId: subjectIdParam,
        childId,
        videoId: childId,
        topicId,
        type: 'penpencilvdo',
        isLocked: false,
        title,
        thumb: row.image || '',
      });
    }

    if (nextUrl && !isAffectedLectureDestinationUrl(nextUrl)) {
      db.prepare(
        `UPDATE contents
         SET destination_url = ?,
             notes_url = CASE WHEN ? != '' THEN ? ELSE notes_url END,
             source_subject_id = CASE WHEN ? != '' THEN ? ELSE source_subject_id END,
             topic_id = CASE WHEN ? != '' THEN ? ELSE topic_id END,
             video_id = CASE WHEN ? != '' THEN ? ELSE video_id END,
             type_id = CASE WHEN ? != '' THEN ? ELSE type_id END
         WHERE id = ?`
      ).run(
        nextUrl,
        resolvedNotes,
        resolvedNotes,
        subjectIdParam,
        subjectIdParam,
        topicId,
        topicId,
        childId,
        childId,
        childId,
        childId,
        row.id
      );
      return nextUrl;
    }

    return null;
  })();

  inFlightLectureResolve.set(contentId, job);
  try {
    return await job;
  } finally {
    inFlightLectureResolve.delete(contentId);
  }
}

export async function repairAffectedLecturesBatch(limit = 10): Promise<number> {
  const safeLimit = Math.max(1, Math.min(50, Math.floor(limit)));
  const rows = db
    .prepare(
      `SELECT c.id
       FROM contents c
       LEFT JOIN batches b ON b.id = c.batch_id
       WHERE c.content_type = 'Lectures'
         AND c.destination_url NOT LIKE '%youtube.com%'
         AND c.destination_url NOT LIKE '%youtu.be%'
         AND (
           c.destination_url = ''
           OR LOWER(c.destination_url) LIKE '%vidcloud.eu.org%'
           OR LOWER(c.destination_url) LIKE '%pw-studykoala.ai.studio%'
           OR (
             LOWER(c.destination_url) LIKE '%pwmarco.xyz%'
             AND LOWER(c.destination_url) NOT LIKE '%/watch?%childid=%'
           )
         )
       ORDER BY COALESCE(b.sort_order, 999999) ASC, c.sort_order ASC
       LIMIT ?`
    )
    .all(safeLimit) as Array<{ id: string }>;

  if (rows.length === 0) return 0;

  let fixed = 0;
  for (const row of rows) {
    const resolved = await resolveAffectedLectureById(row.id);
    if (resolved && !isAffectedLectureDestinationUrl(resolved)) {
      fixed += 1;
    }
  }
  return fixed;
}

export interface ParsedSourceLiveItem {
  id: string;
  sourceScheduleId: string;
  batchId: string;
  name: string;
  subjectName: string;
  teacherName: string;
  image: string;
  duration: string;
  scheduleDate: string;
  scheduleDay: string;
  status: 'LIVE' | 'UPCOMING' | 'COMPLETED' | 'CANCELED';
  destinationUrl: string;
  sortOrder: number;
  sourceProvider: string;
}

const LIVE_STATUS_RANK: Record<ParsedSourceLiveItem['status'], number> = {
  LIVE: 0,
  UPCOMING: 1,
  COMPLETED: 2,
  CANCELED: 3,
};

export async function fetchBatchLiveFromSource(batchId: string): Promise<ParsedSourceLiveItem[] | null> {
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(batchId)) return null;

  const res = await pwMarcoApiFetch('/todays-schedule', {
    method: 'POST',
    body: { batchId },
    timeoutMs: 15000,
    maxAttempts: 2,
  });

  if (!res.ok || !res.data || typeof res.data !== 'object') {
    return null;
  }

  const rawArray = Array.isArray(res.data?.data?.data)
    ? res.data.data.data
    : Array.isArray(res.data?.data)
    ? res.data.data
    : [];

  if (!Array.isArray(rawArray)) {
    return null;
  }

  // Preload teacher names & avatars and subject fallback images from batch subjects if cached
  const subjectFallbackImages = new Map<string, string>();
  const teacherImageMap = new Map<string, string>();
  const teacherNameMap = new Map<string, string>();
  try {
    const subRows = db
      .prepare('SELECT id, name, image, teachers_json, batch_subject_id FROM subjects WHERE batch_id = ?')
      .all(batchId) as Array<{
      id: string;
      name: string;
      image: string;
      teachers_json: string;
      batch_subject_id: string;
    }>;
    for (const sr of subRows) {
      if (sr.image) {
        if (sr.batch_subject_id) subjectFallbackImages.set(sr.batch_subject_id, sr.image);
        if (sr.name) subjectFallbackImages.set(sr.name.trim().toLowerCase(), sr.image);
      }
      try {
        const parsed = JSON.parse(sr.teachers_json || '[]');
        if (Array.isArray(parsed)) {
          for (const t of parsed) {
            const tid = String(t?._id || t?.id || '').trim();
            const tName =
              [t?.firstName, t?.lastName].filter(Boolean).join(' ').trim() || String(t?.name || '').trim();
            const img = t?.image || (t?.imageId?.baseUrl && t?.imageId?.key ? `${t.imageId.baseUrl}${t.imageId.key}` : '');
            if (tid && tName) teacherNameMap.set(tid, tName);
            if (tid && img) teacherImageMap.set(tid, img);
          }
        }
      } catch {
        // Ignore invalid teachers_json
      }
    }
  } catch {
    // Ignore subject fallback lookup errors
  }

  // Deduplicate rawArray entries preferring entries with isVideoLecture=true & defined status/urlType
  const bestEntryById = new Map<string, { entry: any; d: any; score: number }>();
  for (const entry of rawArray) {
    if (!entry || typeof entry !== 'object') continue;
    const d =
      entry.data && typeof entry.data === 'object' && !Array.isArray(entry.data) && (entry.type || !entry.startTime)
        ? entry.data
        : entry;
    if (!d || typeof d !== 'object') continue;

    const itemBatchId = String(d.batchId || '').trim();
    if (itemBatchId && itemBatchId !== batchId) continue;

    const scheduleId = String(d._id || entry._id || '').trim();
    if (!scheduleId) continue;

    let score = 0;
    if (d.isVideoLecture === true || String(entry.type || '').toUpperCase() === 'LECTURE') score += 4;
    if (d.status) score += 2;
    if (d.urlType || d.scheduleType) score += 1;

    const prev = bestEntryById.get(scheduleId);
    if (!prev || score > prev.score) {
      bestEntryById.set(scheduleId, { entry, d, score });
    }
  }

  const dedupedEntries = Array.from(bestEntryById.values());

  // Best-effort fetch missing teacher names & avatars from PW-MARCO get-user-details-list
  const missingTeacherIds = new Set<string>();
  for (const { d } of dedupedEntries) {
    if (Array.isArray(d?.teachers)) {
      for (const tid of d.teachers) {
        const cleanTid = String(tid || '').trim();
        if (cleanTid && (!teacherNameMap.has(cleanTid) || !teacherImageMap.has(cleanTid))) {
          missingTeacherIds.add(cleanTid);
        }
      }
    }
  }
  if (missingTeacherIds.size > 0 && missingTeacherIds.size <= 25) {
    const tJson = await pwMarcoApiPost(
      '/get-user-details-list',
      {
        idsParam: Array.from(missingTeacherIds).join(','),
      },
      8000
    );
    if (Array.isArray(tJson?.data)) {
      for (const u of tJson.data) {
        const uid = String(u?._id || u?.id || '').trim();
        const fullName =
          [u?.firstName, u?.lastName].filter(Boolean).join(' ').trim() || String(u?.name || '').trim();
        const img = u?.imageId?.baseUrl && u?.imageId?.key ? `${u.imageId.baseUrl}${u.imageId.key}` : '';
        if (uid && fullName) teacherNameMap.set(uid, fullName);
        if (uid && img) teacherImageMap.set(uid, img);
      }
    }
  }

  const results: ParsedSourceLiveItem[] = [];
  const nowMs = Date.now();

  for (let idx = 0; idx < dedupedEntries.length; idx++) {
    const { entry, d } = dedupedEntries[idx];
    const entryType = String(entry.type || '').toUpperCase();
    const rawUrlType = String(d.urlType || d.videoDetails?.videoType || d.scheduleType || '').trim();
    const urlTypeLower = rawUrlType.toLowerCase();
    const isLectureUrlType =
      urlTypeLower === 'vimeo' ||
      urlTypeLower === 'awsvideo' ||
      urlTypeLower === 'penpencilvdo' ||
      urlTypeLower === 'youtube';
    const isVideoLecture = d.isVideoLecture === true || entryType === 'LECTURE' || isLectureUrlType;
    if (!isVideoLecture) continue;

    const scheduleId = String(d._id || entry._id || '').trim();
    if (!scheduleId) continue;

    const topic = String(d.topic || d.title || d.videoDetails?.name || 'Live Session').trim();
    const topicLower = topic.toLowerCase();
    const rawStatus = String(d.status || '').toUpperCase();
    const rawTag = String(d.tag || '').toLowerCase();
    const startTimeStr = String(d.startTime || d.date || '').trim() || new Date(nowMs).toISOString();
    const startMs = Date.parse(startTimeStr);

    let status: 'LIVE' | 'UPCOMING' | 'COMPLETED' | 'CANCELED';
    if (
      rawStatus === 'CANCELED' ||
      rawStatus === 'CANCELLED' ||
      topicLower.includes('cancelled') ||
      topicLower.includes('canceled')
    ) {
      status = 'CANCELED';
    } else if (rawTag === 'live' || rawStatus === 'LIVE' || rawStatus === 'LIVE_STREAMING') {
      status = 'LIVE';
    } else if (rawTag === 'upcoming' || (rawStatus === 'PENDING' && rawTag !== 'ended')) {
      status = 'UPCOMING';
    } else {
      status = 'COMPLETED';
    }

    const batchSubjectId = String(d.batchSubjectId || '').trim();
    const rawSubjectId = String(d.subjectId?._id || d.subjectId || '').trim();
    const subjectSlug = String(d.subjectId?.slug || '').trim();
    const subjectName = String(d.subjectId?.name || '').trim();
    const subjectIdForPlay =
      (/^[0-9a-f]{24}$/i.test(rawSubjectId) ? rawSubjectId : '') ||
      (/^[0-9a-f]{24}$/i.test(batchSubjectId) ? batchSubjectId : '') ||
      subjectSlug;

    const previewImg = String(d.videoDetails?.image || d.previewImageUrl || d.previewImageUrlMWeb || '').trim();
    const tagTopicId = String(
      (Array.isArray(d.tags) && d.tags[0] && (d.tags[0]._id || d.tags[0].id)) || d.chapterId || ''
    ).trim();

    let destinationUrl = '';
    if (status === 'LIVE' || status === 'COMPLETED') {
      const rawVideoDetailsId = String(d.videoDetails?._id || d.videoDetails?.id || '').trim();
      const rawFindKey = String(d.videoDetails?.findKey || d.findKey || scheduleId).trim();
      const rawVideoUrl = String(d.url || d.videoDetails?.videoUrl || '').trim();

      const ytUrl = extractYouTubeWatchUrl(rawUrlType, rawFindKey, rawVideoUrl, previewImg);
      if (ytUrl) {
        destinationUrl = ytUrl;
      } else if (isPreservedExternalVideoUrl(rawVideoUrl)) {
        destinationUrl = sanitizeUrl(rawVideoUrl, false);
      } else if (urlTypeLower === 'awsvideo') {
        if (status === 'LIVE' && subjectIdForPlay && scheduleId) {
          destinationUrl = buildPwMarcoLiveUrl({
            batchId,
            subjectId: subjectIdForPlay,
            childId: scheduleId,
            videoId: rawVideoDetailsId || scheduleId,
            topicId: tagTopicId,
            startMs: Number.isFinite(startMs) ? startMs : nowMs,
            title: topic,
          });
        } else if (status === 'COMPLETED' && subjectIdForPlay && scheduleId && (rawVideoDetailsId || rawFindKey)) {
          destinationUrl = buildPwMarcoPlayUrl({
            batchId,
            subjectId: subjectIdForPlay,
            childId: scheduleId,
            videoId: rawVideoDetailsId || rawFindKey,
            topicId: tagTopicId,
            type: rawUrlType || 'penpencilvdo',
            isLocked: false,
            title: topic,
            thumb: previewImg,
          });
        }
      } else if (urlTypeLower === 'vimeo' && rawStatus === 'PENDING') {
        status = 'UPCOMING';
      } else if (subjectIdForPlay && scheduleId) {
        destinationUrl = buildPwMarcoPlayUrl({
          batchId,
          subjectId: subjectIdForPlay,
          childId: scheduleId,
          videoId: rawVideoDetailsId || rawFindKey,
          topicId: tagTopicId,
          type: rawUrlType || 'penpencilvdo',
          isLocked: false,
          title: topic,
          thumb: previewImg,
        });
      }
    }

    const teacherIds = Array.isArray(d.teachers)
      ? d.teachers.map((tid: unknown) => String(tid || '').trim()).filter(Boolean)
      : [];
    const resolvedTeacherNames = Array.from(
      new Set(teacherIds.map((tid: string) => teacherNameMap.get(tid) || '').filter(Boolean))
    );
    const teacherName =
      resolvedTeacherNames.join(', ') || extractTeacherFromSubjectName(subjectName);
    const firstTeacherId = teacherIds[0] || '';
    const candidateImage =
      previewImg ||
      (firstTeacherId ? teacherImageMap.get(firstTeacherId) : '') ||
      (batchSubjectId ? subjectFallbackImages.get(batchSubjectId) : '') ||
      (subjectName ? subjectFallbackImages.get(subjectName.toLowerCase()) : '') ||
      '';
    const image = replacePwMarcoBannerUrl(sanitizeUrl(candidateImage, false)) || '/noimage.png';
    const duration = String(d.videoDetails?.duration || '').trim();
    const scheduleDay = toIstDayString(startTimeStr);

    results.push({
      id: `live_${batchId}_${scheduleId}`,
      sourceScheduleId: scheduleId,
      batchId,
      name: topic,
      subjectName,
      teacherName,
      image,
      duration,
      scheduleDate: startTimeStr,
      scheduleDay,
      status,
      destinationUrl,
      sortOrder: idx,
      sourceProvider: SOURCE_PROVIDER,
    });
  }

  results.sort((a, b) => {
    const rankDiff = (LIVE_STATUS_RANK[a.status] ?? 9) - (LIVE_STATUS_RANK[b.status] ?? 9);
    if (rankDiff !== 0) return rankDiff;
    const ta = Date.parse(a.scheduleDate);
    const tb = Date.parse(b.scheduleDate);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
      return ta - tb;
    }
    return a.name.localeCompare(b.name);
  });
  results.forEach((item, i) => {
    item.sortOrder = i;
  });

  return results;
}

export function mergeBatchLiveSchedules(
  batchId: string,
  items: ParsedSourceLiveItem[]
): { changed: boolean; count: number } {
  const now = Date.now();
  const todayIst = toIstDayString(now);
  const activeDays = Array.from(new Set(items.map((i) => i.scheduleDay).filter(Boolean)));
  const currentDay = todayIst;
  const daysToReconcile = Array.from(new Set([todayIst, ...activeDays]));

  const existingAll = db
    .prepare(
      `SELECT id, name, subject_name, teacher_name, image, duration, schedule_date, schedule_day, status, destination_url, source_provider, sort_order
       FROM live_schedules
       WHERE batch_id = ?`
    )
    .all(batchId) as Array<{
    id: string;
    name: string;
    subject_name: string;
    teacher_name: string;
    image: string;
    duration: string;
    schedule_date: string;
    schedule_day: string;
    status: string;
    destination_url: string;
    source_provider: string;
    sort_order: number;
  }>;

  const existingById = new Map(existingAll.map((r) => [r.id, r]));
  const incomingIds = new Set(items.map((i) => i.id));
  const daysSet = new Set(daysToReconcile);

  const delById = db.prepare(`DELETE FROM live_schedules WHERE id = ? AND batch_id = ?`);
  const upsertLive = db.prepare(`
    INSERT INTO live_schedules (
      id, batch_id, name, subject_name, teacher_name, image, duration, schedule_date, schedule_day,
      status, destination_url, source_provider, sort_order
    )
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      batch_id = excluded.batch_id,
      name = excluded.name,
      subject_name = excluded.subject_name,
      teacher_name = excluded.teacher_name,
      image = excluded.image,
      duration = excluded.duration,
      schedule_date = excluded.schedule_date,
      schedule_day = excluded.schedule_day,
      status = excluded.status,
      destination_url = excluded.destination_url,
      source_provider = excluded.source_provider,
      sort_order = excluded.sort_order
  `);
  const upsertLiveSync = db.prepare(`
    INSERT INTO batch_live_sync (batch_id, item_count, source_day, source_provider, checked_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(batch_id) DO UPDATE SET
      item_count = excluded.item_count,
      source_day = excluded.source_day,
      source_provider = excluded.source_provider,
      checked_at = excluded.checked_at
  `);

  let changed = false;

  runInTransaction(() => {
    for (const row of existingAll) {
      const rowDay = row.schedule_day || (row.schedule_date ? toIstDayString(row.schedule_date) : '');
      const isReconciledDay = daysSet.has(rowDay) || !row.source_provider || row.source_provider !== SOURCE_PROVIDER;
      if (isReconciledDay && !incomingIds.has(row.id)) {
        delById.run(row.id, batchId);
        changed = true;
      }
    }

    for (const item of items) {
      const prev = existingById.get(item.id);
      if (
        !prev ||
        prev.name !== item.name ||
        prev.subject_name !== item.subjectName ||
        prev.teacher_name !== item.teacherName ||
        prev.image !== item.image ||
        prev.duration !== item.duration ||
        prev.schedule_date !== item.scheduleDate ||
        prev.schedule_day !== item.scheduleDay ||
        prev.status !== item.status ||
        prev.destination_url !== item.destinationUrl ||
        prev.source_provider !== item.sourceProvider ||
        prev.sort_order !== item.sortOrder
      ) {
        changed = true;
      }

      upsertLive.run(
        item.id,
        batchId,
        item.name,
        item.subjectName,
        item.teacherName,
        item.image,
        item.duration,
        item.scheduleDate,
        item.scheduleDay,
        item.status,
        item.destinationUrl,
        item.sourceProvider,
        item.sortOrder
      );
    }

    upsertLiveSync.run(batchId, items.length, currentDay, SOURCE_PROVIDER, now);
  });

  return { changed, count: items.length };
}

export async function ensureBatchLiveLoaded(
  batchId: string,
  options: { forceRefresh?: boolean; backgroundIfCached?: boolean } = {}
): Promise<{ ok: boolean; rateLimited: boolean; fromCache: boolean }> {
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(batchId)) {
    return { ok: false, rateLimited: false, fromCache: false };
  }

  const syncRow = db
    .prepare('SELECT checked_at, source_day, source_provider, item_count FROM batch_live_sync WHERE batch_id = ?')
    .get(batchId) as
    | { checked_at: number; source_day: string; source_provider: string; item_count: number }
    | undefined;

  const todayIst = toIstDayString(Date.now());
  const isFresh =
    !options.forceRefresh &&
    syncRow &&
    syncRow.source_provider === SOURCE_PROVIDER &&
    syncRow.source_day === todayIst &&
    Date.now() - syncRow.checked_at < LIVE_RECHECK_TTL_MS;

  if (isFresh) {
    return { ok: true, rateLimited: false, fromCache: true };
  }

  let active = inFlightLive.get(batchId);
  if (!active) {
    const job = (async (): Promise<boolean> => {
      const items = await fetchBatchLiveFromSource(batchId);
      if (items !== null) {
        const { changed } = mergeBatchLiveSchedules(batchId, items);
        if (changed) {
          recordLiveSyncRevision();
        }
        return true;
      }
      return false;
    })();

    active = job.finally(() => {
      inFlightLive.delete(batchId);
    });
    inFlightLive.set(batchId, active);
  }

  if (options.backgroundIfCached && syncRow && syncRow.source_provider === SOURCE_PROVIDER && syncRow.source_day === todayIst) {
    void active.catch(() => false);
    return { ok: true, rateLimited: false, fromCache: true };
  }

  const fetchOk = await active;
  return { ok: fetchOk, rateLimited: isMarcoRateLimited(), fromCache: false };
}

export async function refreshActiveBatchLiveSchedules(limit = 3): Promise<number> {
  const safeLimit = Math.max(1, Math.min(10, Math.floor(limit)));
  const todayIst = toIstDayString(Date.now());
  const staleCutoff = Date.now() - 60_000;

  const staleSynced = db
    .prepare(
      `SELECT bls.batch_id
       FROM batch_live_sync bls
       WHERE bls.source_day != ? OR bls.checked_at < ? OR bls.source_provider != ?
       ORDER BY CASE WHEN bls.source_day != ? THEN 0 ELSE 1 END ASC, bls.checked_at ASC
       LIMIT ?`
    )
    .all(todayIst, staleCutoff, SOURCE_PROVIDER, todayIst, safeLimit) as Array<{ batch_id: string }>;

  const targetIds = new Set(staleSynced.map((r) => r.batch_id));
  if (targetIds.size < safeLimit) {
    const remaining = safeLimit - targetIds.size;
    const unseededMarcoBatches = db
      .prepare(
        `SELECT b.id AS batch_id
         FROM batches b
         LEFT JOIN batch_live_sync bls ON bls.batch_id = b.id
         WHERE b.marco_synced = 1 AND bls.batch_id IS NULL
         ORDER BY b.sort_order ASC
         LIMIT ?`
      )
      .all(remaining) as Array<{ batch_id: string }>;
    for (const r of unseededMarcoBatches) {
      targetIds.add(r.batch_id);
    }
  }

  let changedCount = 0;
  for (const batchId of targetIds) {
    if (isMarcoRateLimited()) break;
    const items = await fetchBatchLiveFromSource(batchId);
    if (items !== null) {
      const { changed } = mergeBatchLiveSchedules(batchId, items);
      if (changed) changedCount += 1;
    }
  }
  return changedCount;
}
