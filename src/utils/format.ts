import type { Batch } from '../types.ts';

const SAVED_BATCHES_KEY = 'muftukmall_saved_batches';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const IST_TIMEZONE = 'Asia/Kolkata';
export const FREEKY_STUDY_BANNER_URL =
  '/assets/aistudio/file_00000000957481faad4563203b4d3e86_bc7bb6b0.png';

export function isOldPwMarcoBannerUrl(raw?: string): boolean {
  if (!raw || typeof raw !== 'string') return false;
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

export function resolveBatchBannerUrl(raw?: string): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return '/noimage.png';
  return isOldPwMarcoBannerUrl(trimmed) ? FREEKY_STUDY_BANNER_URL : trimmed;
}

function getIstDateParts(date: Date): {
  year: number;
  month: number;
  day: number;
  weekday: string;
  hour24: number;
  minute: number;
} {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: IST_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }

  const rawHour = Number(map.hour || '0');
  return {
    year: Number(map.year || '1970'),
    month: Number(map.month || '1'),
    day: Number(map.day || '1'),
    weekday: map.weekday || 'Mon',
    hour24: rawHour === 24 ? 0 : rawHour,
    minute: Number(map.minute || '0'),
  };
}

export function formatShortDate(val?: string): string {
  if (!val) return '';
  const trimmed = String(val).trim();
  if (trimmed.includes('T') || (trimmed.includes('-') && trimmed.length >= 8)) {
    const parsed = new Date(trimmed);
    if (!Number.isNaN(parsed.getTime())) {
      const p = getIstDateParts(parsed);
      return `${p.day} ${MONTHS[p.month - 1] || MONTHS[0]}`;
    }
  }
  return trimmed;
}

export function formatDateTime(val?: string): string {
  if (!val) return '';
  const trimmed = String(val).trim();
  const parsed = new Date(trimmed);
  if (!Number.isNaN(parsed.getTime())) {
    const p = getIstDateParts(parsed);
    const month = MONTHS[p.month - 1] || MONTHS[0];
    let hours = p.hour24;
    const ampm = hours >= 12 ? 'PM' : 'AM';
    hours %= 12;
    if (hours === 0) hours = 12;
    const mins = String(p.minute).padStart(2, '0');
    return `${p.day} ${month}, ${String(hours).padStart(2, '0')}:${mins} ${ampm} IST`;
  }
  return trimmed;
}

export function getTodayDateStr(): string {
  const p = getIstDateParts(new Date());
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

export function getWeekDays(): Array<{ dateStr: string; dayName: string; dayNum: number; isToday: boolean }> {
  const todayStr = getTodayDateStr();
  const [y, m, d] = todayStr.split('-').map(Number);
  const utcToday = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  const dow = utcToday.getUTCDay();
  const diff = dow === 0 ? -6 : 1 - dow;
  const monday = new Date(utcToday);
  monday.setUTCDate(utcToday.getUTCDate() + diff);

  const days: Array<{ dateStr: string; dayName: string; dayNum: number; isToday: boolean }> = [];
  for (let i = 0; i < 7; i++) {
    const cur = new Date(monday);
    cur.setUTCDate(monday.getUTCDate() + i);
    const dateStr = `${cur.getUTCFullYear()}-${String(cur.getUTCMonth() + 1).padStart(2, '0')}-${String(
      cur.getUTCDate()
    ).padStart(2, '0')}`;
    const dayName = cur.toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
    days.push({
      dateStr,
      dayName,
      dayNum: cur.getUTCDate(),
      isToday: dateStr === todayStr,
    });
  }
  return days;
}

export function isSafeExternalUrl(raw?: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function isExactLecturePlayUrl(raw?: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/^\/api\/lectures\/[^/?#]+\/open(?:\?.*)?$/i.test(trimmed)) {
    return trimmed;
  }
  const safe = isSafeExternalUrl(trimmed);
  if (!safe) return null;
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
          return parsed.toString();
        }
        return null;
      }
      if (pathLower === '/live') {
        const batchId = (parsed.searchParams.get('batchId') || '').trim();
        const childId = (
          parsed.searchParams.get('ChildId') ||
          parsed.searchParams.get('videoId') ||
          ''
        ).trim();
        if (batchId.length >= 4 && childId.length >= 8) {
          return parsed.toString();
        }
        return null;
      }
      if (pathLower.startsWith('/api/media/')) {
        return parsed.toString();
      }
      return null;
    }

    // Legacy Study Koala and VidCloud URLs must never be played directly; upgrade via /api/lectures/:id/open
    if (host === 'pw-studykoala.ai.studio' || host.endsWith('.pw-studykoala.ai.studio')) {
      return null;
    }
    if (host === 'vidcloud.eu.org' || host.endsWith('.vidcloud.eu.org')) {
      return null;
    }

    if ((pathLower === '/' || pathLower === '') && !parsed.search && !parsed.hash) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

export function isAffectedLectureUrl(raw?: string): boolean {
  if (raw && /^\/api\/lectures\/[^/?#]+\/open(?:\?.*)?$/i.test(raw.trim())) {
    return false;
  }
  const safe = isExactLecturePlayUrl(raw);
  if (!safe) return true;
  try {
    const parsed = new URL(safe);
    const host = parsed.hostname.toLowerCase();
    const pathLower = parsed.pathname.toLowerCase();

    if (host === 'web.pwmarco.xyz' || host.endsWith('.pwmarco.xyz')) {
      if (pathLower !== '/watch' && pathLower !== '/live') return true;
      return false;
    }

    if (host === 'pw-studykoala.ai.studio' || host.endsWith('.pw-studykoala.ai.studio')) {
      return true;
    }

    if (host === 'vidcloud.eu.org' || host.endsWith('.vidcloud.eu.org')) {
      return true;
    }
    return false;
  } catch {
    return true;
  }
}

export function isValidNotesUrl(raw?: string): string | null {
  const safe = isSafeExternalUrl(raw);
  if (!safe) return null;
  try {
    const parsed = new URL(safe);
    const host = parsed.hostname.toLowerCase();
    const pathLower = parsed.pathname.toLowerCase();
    const hashLower = parsed.hash.toLowerCase();

    // Never confuse video player or stream URLs with Notes URLs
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
      return null;
    }

    // For PW-MARCO, allow /api/media/* document links and reject portal/JSON/stream API routes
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
        return null;
      }
    }

    // Reject Study Koala routes
    if (host === 'pw-studykoala.ai.studio' || host.endsWith('.pw-studykoala.ai.studio')) {
      return null;
    }

    // Reject generic VidCloud portal/chapter/subject/batch routes used as fallback placeholders
    if (host === 'vidcloud.eu.org' || host.endsWith('.vidcloud.eu.org')) {
      if (
        hashLower.startsWith('#contents/') ||
        hashLower.startsWith('#subject/') ||
        hashLower.startsWith('#topic/') ||
        hashLower === '#batches' ||
        ((pathLower === '/' || pathLower === '') && !parsed.search)
      ) {
        return null;
      }
    }

    // Reject bare root URLs with no document path/query
    if ((pathLower === '/' || pathLower === '') && !parsed.search && !parsed.hash) {
      return null;
    }

    return parsed.toString();
  } catch {
    return null;
  }
}

export function getSavedBatches(): Batch[] {
  try {
    const raw = localStorage.getItem(SAVED_BATCHES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((b) =>
      b && typeof b === 'object' ? { ...b, image: resolveBatchBannerUrl(b.image) } : b
    );
  } catch {
    return [];
  }
}

export function setSavedBatchesStorage(batches: Batch[]): void {
  try {
    localStorage.setItem(SAVED_BATCHES_KEY, JSON.stringify(batches));
  } catch {
    // Ignore storage quota errors
  }
}
