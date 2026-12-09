import { db } from './db.ts';
import {
  ensureNextToppersBatchLiveLoaded,
  ensureNextToppersChapterContentsLoaded,
  ensureNextToppersChaptersLoaded,
  ensureNextToppersSubjectsLoaded,
  fetchAllNextToppersBatches,
  isNextToppersRateLimited,
  NT_PORTAL_URL,
  NT_PROVIDER,
  upsertNextToppersBatchesToDb,
} from './nextToppersLoader.ts';

export interface AutoSyncStatus {
  status: 'idle' | 'syncing' | 'success' | 'error';
  isSyncing: boolean;
  lastAttemptAt: number | null;
  lastSuccessAt: number | null;
  sourceAvailable: boolean;
  revision: number;
  totalRuns: number;
  lastSummary: {
    newBatches: number;
    newSubjects: number;
    newChapters: number;
    newContents: number;
  };
  lastError: string;
  sourceUrl: string;
}

const BASE_TICK_MS = 20_000;
const MIN_TICK_FLOOR_MS = 15_000;
const SOFT_TICK_BUDGET_MS = 9_000;
const STALE_CHAPTER_RECHECK_MS = 6 * 60 * 60 * 1000;
const CATALOG_REFRESH_EVERY_N_TICKS = 3;
const DEEP_SYNC_EVERY_N_TICKS = 2;
const LIVE_REFRESH_EVERY_N_TICKS = 3;
const INITIAL_BACKOFF_MS = 45_000;
const MAX_BACKOFF_MS = 300_000;

let schedulerActive = false;
let schedulerTimer: ReturnType<typeof setTimeout> | null = null;
let inFlightSync: Promise<AutoSyncStatus> | null = null;
let tickCount = 0;
let consecutiveFailures = 0;
let backoffUntil = 0;

function computeBackoffMs(retryAfterMs = 0): number {
  const exp = Math.min(
    MAX_BACKOFF_MS,
    INITIAL_BACKOFF_MS * Math.pow(2, Math.max(0, consecutiveFailures - 1))
  );
  const jitter = Math.floor(Math.random() * 2000);
  return Math.max(exp + jitter, retryAfterMs);
}

export function getSyncRevision(): number {
  try {
    const row = db
      .prepare(`SELECT revision FROM sync_state WHERE id = 'auto_sync'`)
      .get() as { revision?: number } | undefined;
    return row?.revision ?? 0;
  } catch {
    return 0;
  }
}

export function getAutoSyncStatus(): AutoSyncStatus {
  const row = db
    .prepare(
      `SELECT last_attempt_at, last_success_at, status, last_error, source_available, revision,
              total_runs, new_batches_count, new_subjects_count, new_chapters_count, new_contents_count
       FROM sync_state WHERE id = 'auto_sync'`
    )
    .get() as
    | {
        last_attempt_at: number;
        last_success_at: number;
        status: string;
        last_error: string;
        source_available: number;
        revision: number;
        total_runs: number;
        new_batches_count: number;
        new_subjects_count: number;
        new_chapters_count: number;
        new_contents_count: number;
      }
    | undefined;

  const isSyncing = Boolean(inFlightSync);
  const rawStatus = row?.status || 'idle';
  const normalizedStatus: AutoSyncStatus['status'] = isSyncing
    ? 'syncing'
    : rawStatus === 'success' || rawStatus === 'error'
    ? rawStatus
    : row?.last_success_at
    ? 'success'
    : 'idle';

  return {
    status: normalizedStatus,
    isSyncing,
    lastAttemptAt: row?.last_attempt_at ? row.last_attempt_at : null,
    lastSuccessAt: row?.last_success_at ? row.last_success_at : null,
    sourceAvailable: row ? Boolean(row.source_available) : true,
    revision: row?.revision ?? 0,
    totalRuns: row?.total_runs ?? 0,
    lastSummary: {
      newBatches: row?.new_batches_count ?? 0,
      newSubjects: row?.new_subjects_count ?? 0,
      newChapters: row?.new_chapters_count ?? 0,
      newContents: row?.new_contents_count ?? 0,
    },
    lastError: row?.last_error || '',
    sourceUrl: NT_PORTAL_URL,
  };
}

export async function runAutoSync(
  _triggerSource: 'startup' | 'interval' | 'manual' = 'interval'
): Promise<AutoSyncStatus> {
  if (inFlightSync) {
    return inFlightSync;
  }

  inFlightSync = (async () => {
    const startedAt = Date.now();
    const currentTick = tickCount++;
    const ntCountRow = db
      .prepare(`SELECT COUNT(*) AS cnt FROM batches WHERE source_provider = ?`)
      .get(NT_PROVIDER) as { cnt: number };
    const checkCatalog = (ntCountRow?.cnt ?? 0) === 0 || currentTick % CATALOG_REFRESH_EVERY_N_TICKS === 0;
    const runDeepSync = currentTick % DEEP_SYNC_EVERY_N_TICKS === 1 || currentTick === 0;
    const runLiveRefresh = currentTick % LIVE_REFRESH_EVERY_N_TICKS === 2;

    if (isNextToppersRateLimited()) {
      backoffUntil = Math.max(backoffUntil, Date.now() + INITIAL_BACKOFF_MS);
      return getAutoSyncStatus();
    }

    try {
      db.prepare(`UPDATE sync_state SET status = 'syncing', last_attempt_at = ? WHERE id = 'auto_sync'`).run(
        startedAt
      );
    } catch {
      // Ignore status write error
    }

    let newBatches = 0;
    let updatedBatches = 0;
    let newSubjects = 0;
    let newChapters = 0;
    let newContents = 0;
    let batchOk = false;
    let deepSourceOk = false;

    try {
      let newActiveIds: string[] = [];

      if (checkCatalog) {
        const res = await fetchAllNextToppersBatches();
        if (res.rateLimited || isNextToppersRateLimited()) {
          consecutiveFailures += 1;
          backoffUntil = Date.now() + computeBackoffMs();
          db.prepare(
            `UPDATE sync_state SET
              last_attempt_at = ?,
              status = 'error',
              last_error = 'Rate limited by Next Toppers; backing off safely.',
              source_available = 0,
              total_runs = total_runs + 1
            WHERE id = 'auto_sync'`
          ).run(Date.now());
          return getAutoSyncStatus();
        }
        batchOk = res.ok;
        if (res.ok && res.batches.length > 0) {
          const up = upsertNextToppersBatchesToDb(res.batches);
          newBatches = up.inserted;
          updatedBatches = up.updated;
          newActiveIds = up.newActiveIds;
        }
      }

      if (batchOk && (newBatches > 0 || updatedBatches > 0)) {
        db.prepare(
          `UPDATE sync_state SET last_success_at = ?, source_available = 1, revision = revision + 1 WHERE id = 'auto_sync'`
        ).run(Date.now());
      }

      if ((runDeepSync || runLiveRefresh || newActiveIds.length > 0) && !isNextToppersRateLimited()) {
        let targetBatchId = newActiveIds[0] || '';
        if (!targetBatchId) {
          const nextRow = db
            .prepare(
              `SELECT b.id
               FROM batches b
               LEFT JOIN batch_subject_sync bss ON bss.batch_id = b.id
               WHERE b.source_provider = ?
               ORDER BY COALESCE(bss.checked_at, 0) ASC, b.sort_order ASC
               LIMIT 1`
            )
            .get(NT_PROVIDER) as { id: string } | undefined;
          targetBatchId = nextRow?.id || '';
        }

        if (targetBatchId && Date.now() - startedAt < SOFT_TICK_BUDGET_MS) {
          const subBefore = (
            db.prepare('SELECT COUNT(*) AS cnt FROM subjects WHERE batch_id = ?').get(targetBatchId) as { cnt: number }
          ).cnt;
          await ensureNextToppersSubjectsLoaded(targetBatchId);
          const subAfter = (
            db.prepare('SELECT COUNT(*) AS cnt FROM subjects WHERE batch_id = ?').get(targetBatchId) as { cnt: number }
          ).cnt;
          if (subAfter > subBefore) newSubjects += subAfter - subBefore;
          deepSourceOk = true;

          if (runLiveRefresh && Date.now() - startedAt < SOFT_TICK_BUDGET_MS - 1_500) {
            await ensureNextToppersBatchLiveLoaded(targetBatchId, { forceRefresh: true }).catch(() => {});
          }

          if (runDeepSync && Date.now() - startedAt < SOFT_TICK_BUDGET_MS - 1_500) {
            const subRow = db
              .prepare(
                `SELECT s.id
                 FROM subjects s
                 LEFT JOIN subject_chapter_sync scs ON scs.subject_id = s.id
                 WHERE s.batch_id = ?
                 ORDER BY COALESCE(scs.checked_at, 0) ASC, s.sort_order ASC
                 LIMIT 1`
              )
              .get(targetBatchId) as { id: string } | undefined;

            if (subRow) {
              const chBefore = (
                db
                  .prepare('SELECT COUNT(*) AS cnt FROM chapters WHERE batch_id = ? AND subject_id = ?')
                  .get(targetBatchId, subRow.id) as { cnt: number }
              ).cnt;
              await ensureNextToppersChaptersLoaded(targetBatchId, subRow.id);
              const chAfter = (
                db
                  .prepare('SELECT COUNT(*) AS cnt FROM chapters WHERE batch_id = ? AND subject_id = ?')
                  .get(targetBatchId, subRow.id) as { cnt: number }
              ).cnt;
              if (chAfter > chBefore) newChapters += chAfter - chBefore;

              if (Date.now() - startedAt < SOFT_TICK_BUDGET_MS - 1_500) {
                const staleCutoff = Date.now() - STALE_CHAPTER_RECHECK_MS;
                const chRow = db
                  .prepare(
                    `SELECT ch.id
                     FROM chapters ch
                     LEFT JOIN chapter_content_sync ccs ON ccs.chapter_id = ch.id
                     WHERE ch.batch_id = ? AND ch.subject_id = ?
                       AND (ccs.chapter_id IS NULL OR ccs.checked_at < ?)
                     ORDER BY COALESCE(ccs.checked_at, 0) ASC, ch.sort_order ASC
                     LIMIT 1`
                  )
                  .get(targetBatchId, subRow.id, staleCutoff) as { id: string } | undefined;

                if (chRow) {
                  const cntBefore = (
                    db
                      .prepare('SELECT COUNT(*) AS cnt FROM contents WHERE chapter_id = ?')
                      .get(chRow.id) as { cnt: number }
                  ).cnt;
                  await ensureNextToppersChapterContentsLoaded(targetBatchId, subRow.id, chRow.id);
                  const cntAfter = (
                    db
                      .prepare('SELECT COUNT(*) AS cnt FROM contents WHERE chapter_id = ?')
                      .get(chRow.id) as { cnt: number }
                  ).cnt;
                  if (cntAfter > cntBefore) newContents += cntAfter - cntBefore;
                }
              }
            }
          }
        }
      }

      const completedAt = Date.now();
      if (isNextToppersRateLimited()) {
        consecutiveFailures += 1;
        backoffUntil = completedAt + computeBackoffMs();
        db.prepare(
          `UPDATE sync_state SET
            last_attempt_at = ?,
            status = 'error',
            last_error = 'Rate limited by Next Toppers; backing off safely.',
            source_available = 0,
            total_runs = total_runs + 1
          WHERE id = 'auto_sync'`
        ).run(completedAt);
        return getAutoSyncStatus();
      }

      const sourceAvailable = batchOk || deepSourceOk || !checkCatalog;
      const hasDeepChanges = newSubjects + newChapters + newContents > 0;

      if (sourceAvailable) {
        consecutiveFailures = 0;
        backoffUntil = 0;

        db.prepare(
          `UPDATE sync_state SET
            last_attempt_at = ?,
            last_success_at = CASE WHEN ? THEN ? ELSE last_success_at END,
            status = 'success',
            last_error = '',
            source_available = 1,
            revision = revision + ?,
            total_runs = total_runs + 1,
            new_batches_count = ?,
            new_subjects_count = ?,
            new_chapters_count = ?,
            new_contents_count = ?
          WHERE id = 'auto_sync'`
        ).run(
          completedAt,
          batchOk || deepSourceOk ? 1 : 0,
          completedAt,
          hasDeepChanges ? 1 : 0,
          newBatches,
          newSubjects,
          newChapters,
          newContents
        );
      } else {
        consecutiveFailures += 1;
        backoffUntil = completedAt + computeBackoffMs();

        db.prepare(
          `UPDATE sync_state SET
            last_attempt_at = ?,
            status = 'error',
            last_error = 'Next Toppers source temporarily unavailable; backing off safely.',
            source_available = 0,
            total_runs = total_runs + 1
          WHERE id = 'auto_sync'`
        ).run(completedAt);
      }
    } catch (err: any) {
      consecutiveFailures += 1;
      const completedAt = Date.now();
      backoffUntil = completedAt + computeBackoffMs();
      const msg = typeof err?.message === 'string' && err.message ? err.message : 'Sync failed';
      try {
        db.prepare(
          `UPDATE sync_state SET
            last_attempt_at = ?,
            status = 'error',
            last_error = ?,
            source_available = 0,
            total_runs = total_runs + 1
          WHERE id = 'auto_sync'`
        ).run(completedAt, msg.slice(0, 240));
      } catch {
        // Ignore error recording failure
      }
    } finally {
      inFlightSync = null;
    }

    return getAutoSyncStatus();
  })();

  return inFlightSync;
}

function scheduleNextTick(): void {
  if (!schedulerActive) return;

  const rawInterval = Number(process.env.AUTO_SYNC_INTERVAL_MS);
  const baseMs = Number.isFinite(rawInterval) && rawInterval >= MIN_TICK_FLOOR_MS ? rawInterval : BASE_TICK_MS;
  const now = Date.now();
  const waitMs = backoffUntil > now ? Math.max(baseMs, backoffUntil - now) : baseMs;

  schedulerTimer = setTimeout(async () => {
    if (!schedulerActive) return;
    try {
      await runAutoSync('interval');
    } catch {
      // Handled inside runAutoSync with backoff
    } finally {
      scheduleNextTick();
    }
  }, waitMs);

  if (typeof schedulerTimer.unref === 'function') {
    schedulerTimer.unref();
  }
}

export function startAutoSyncScheduler(): void {
  if (schedulerActive) return;
  schedulerActive = true;

  try {
    db.prepare(
      `UPDATE sync_state SET status = CASE WHEN last_success_at > 0 THEN 'success' ELSE 'idle' END WHERE id = 'auto_sync' AND status = 'syncing'`
    ).run();
  } catch {
    // Ignore cleanup errors
  }

  schedulerTimer = setTimeout(async () => {
    if (!schedulerActive) return;
    try {
      await runAutoSync('startup');
    } catch {
      // Handled inside runAutoSync with backoff
    } finally {
      scheduleNextTick();
    }
  }, 5_000);

  if (typeof schedulerTimer.unref === 'function') {
    schedulerTimer.unref();
  }
}

export function stopAutoSyncScheduler(): void {
  schedulerActive = false;
  if (schedulerTimer) {
    clearTimeout(schedulerTimer);
    schedulerTimer = null;
  }
}
