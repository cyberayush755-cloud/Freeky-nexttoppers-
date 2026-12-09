interface CacheEntry<T> {
  data: T;
  cachedAt: number;
  tick: number;
}

const MAX_CACHE_ENTRIES = 120;
const SOFT_STALE_MS = 60 * 1000;
const HARD_EXPIRE_MS = 10 * 60 * 1000;

const cacheStore = new Map<string, CacheEntry<unknown>>();

export function getCatalogCache<T>(
  key: string,
  currentTick: number
): { data: T; isStale: boolean } | null {
  const entry = cacheStore.get(key) as CacheEntry<T> | undefined;
  if (!entry) return null;

  const age = Date.now() - entry.cachedAt;
  if (age > HARD_EXPIRE_MS) {
    cacheStore.delete(key);
    return null;
  }

  // Refresh LRU recency
  cacheStore.delete(key);
  cacheStore.set(key, entry);

  const isStale = entry.tick !== currentTick || age > SOFT_STALE_MS;
  return { data: entry.data, isStale };
}

export function setCatalogCache<T>(key: string, data: T, currentTick: number): void {
  if (cacheStore.has(key)) {
    cacheStore.delete(key);
  } else if (cacheStore.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cacheStore.keys().next().value;
    if (oldestKey) cacheStore.delete(oldestKey);
  }
  cacheStore.set(key, {
    data,
    cachedAt: Date.now(),
    tick: currentTick,
  });
}
