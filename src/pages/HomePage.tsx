import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useSync } from '../context/SyncContext.tsx';
import type { Batch, Category } from '../types.ts';
import {
  FREEKY_STUDY_BANNER_URL,
  formatShortDate,
  getSavedBatches,
  resolveBatchBannerUrl,
  setSavedBatchesStorage,
} from '../utils/format.ts';

interface HomePageProps {
  searchQuery: string;
  setSearchQuery: (q: string) => void;
}

const PAGE_LIMIT = 20;

export default function HomePage({ searchQuery, setSearchQuery }: HomePageProps) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const { dataUpdatedTick } = useSync();

  const initialCategory = searchParams.get('category') || 'all';
  const [selectedCategory, setSelectedCategory] = useState<string>(initialCategory);
  const [categories, setCategories] = useState<Category[]>([{ id: 'all', label: 'All', icon: 'apps' }]);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [fetchError, setFetchError] = useState<string>('');
  const [retryNonce, setRetryNonce] = useState<number>(0);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [loadMoreError, setLoadMoreError] = useState<string>('');
  const [hasMore, setHasMore] = useState<boolean>(false);
  const [total, setTotal] = useState<number>(0);
  const [savedBatches, setSavedBatches] = useState<Batch[]>(getSavedBatches);

  const nextCursorRef = useRef<string | null>(null);
  const nextPageRef = useRef<number>(2);
  const inFlightLoadMoreRef = useRef<boolean>(false);
  const loadMoreAbortRef = useRef<AbortController | null>(null);
  const filterKeyRef = useRef<string>(`${initialCategory}::`);
  const requestSeqRef = useRef<number>(0);
  const lastHandledTickRef = useRef<number>(dataUpdatedTick);

  useEffect(() => {
    setSavedBatchesStorage(savedBatches);
  }, [savedBatches]);

  useEffect(() => {
    let active = true;
    (async () => {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const res = await fetch('/api/categories', { cache: 'no-store' });
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const json = await res.json();
          if (active && json?.success && Array.isArray(json.data) && json.data.length > 0) {
            setCategories([{ id: 'all', label: 'All', icon: 'apps' }, ...json.data]);
            try {
              localStorage.setItem('freeky_home_categories_v1', JSON.stringify(json.data));
            } catch {
              // Ignore storage quota errors
            }
            return;
          }
          throw new Error('Empty categories');
        } catch {
          if (!active) return;
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 400));
          }
        }
      }
      if (!active) return;
      try {
        const cached = JSON.parse(localStorage.getItem('freeky_home_categories_v1') || '[]');
        if (Array.isArray(cached) && cached.length > 0) {
          setCategories([{ id: 'all', label: 'All', icon: 'apps' }, ...cached]);
        }
      } catch {
        // Keep default 'All' category
      }
    })();
    return () => {
      active = false;
    };
  }, [retryNonce]);

  // Initial batch loading with sequence guard, retry backoff, and safe fallback on error
  useEffect(() => {
    const controller = new AbortController();
    const seq = ++requestSeqRef.current;
    const trimmedSearch = searchQuery.trim();
    const currentFilterKey = `${selectedCategory}::${trimmedSearch}`;
    const isUnfilteredAll = selectedCategory === 'all' && !trimmedSearch;
    filterKeyRef.current = currentFilterKey;

    if (loadMoreAbortRef.current) {
      loadMoreAbortRef.current.abort();
      loadMoreAbortRef.current = null;
    }
    inFlightLoadMoreRef.current = false;
    nextCursorRef.current = null;
    nextPageRef.current = 2;

    const delay = trimmedSearch ? 250 : 0;

    setBatches([]);
    setLoading(true);
    setFetchError('');
    setLoadingMore(false);
    setLoadMoreError('');
    setHasMore(false);

    const timer = setTimeout(async () => {
      const params = new URLSearchParams({
        category: selectedCategory,
        q: trimmedSearch,
        page: '1',
        limit: String(PAGE_LIMIT),
      });
      const url = `/api/batches?${params.toString()}`;
      const retryDelays = [350, 900];
      let loaded = false;

      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
          if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
          }
          const json = await res.json();
          if (controller.signal.aborted || requestSeqRef.current !== seq) {
            return;
          }
          if (!json?.success || !Array.isArray(json.data)) {
            throw new Error('Invalid batch response');
          }
          if (isUnfilteredAll && json.data.length === 0) {
            throw new Error('Empty unfiltered batch catalog');
          }

          setBatches(json.data);
          const totalCount = Number(json.total ?? json.data.length);
          const totalPages = Number(json.totalPages ?? Math.max(1, Math.ceil(totalCount / PAGE_LIMIT)));
          setTotal(totalCount);
          nextCursorRef.current = typeof json.nextCursor === 'string' && json.nextCursor ? json.nextCursor : null;
          nextPageRef.current = 2;
          const more = Boolean(json.hasMore ?? (1 < totalPages && json.data.length > 0));
          setHasMore(more);

          if (isUnfilteredAll && json.data.length > 0) {
            try {
              localStorage.setItem(
                'freeky_home_catalog_v1',
                JSON.stringify({
                  data: json.data,
                  total: totalCount,
                  hasMore: more,
                  nextCursor: nextCursorRef.current,
                })
              );
            } catch {
              // Ignore storage quota errors
            }
          }
          loaded = true;
          break;
        } catch (err: any) {
          if (err?.name === 'AbortError' || controller.signal.aborted || requestSeqRef.current !== seq) {
            return;
          }
          if (attempt < retryDelays.length) {
            await new Promise((r) => setTimeout(r, retryDelays[attempt]));
          }
        }
      }

      if (!loaded && !controller.signal.aborted && requestSeqRef.current === seq) {
        let restoredFromCache = false;
        if (isUnfilteredAll) {
          try {
            const cachedRaw = localStorage.getItem('freeky_home_catalog_v1');
            if (cachedRaw) {
              const cached = JSON.parse(cachedRaw);
              if (Array.isArray(cached?.data) && cached.data.length > 0) {
                setBatches(cached.data);
                setTotal(Number(cached.total ?? cached.data.length));
                nextCursorRef.current =
                  typeof cached.nextCursor === 'string' && cached.nextCursor ? cached.nextCursor : null;
                setHasMore(Boolean(cached.hasMore));
                restoredFromCache = true;
              }
            }
          } catch {
            // Ignore malformed local cache
          }
        }
        if (!restoredFromCache) {
          setFetchError('Unable to load batches right now. Please try again.');
        }
      }

      if (!controller.signal.aborted && requestSeqRef.current === seq) {
        setLoading(false);
      }
    }, delay);

    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [selectedCategory, searchQuery, retryNonce]);

  // Silent background sync update: only runs when dataUpdatedTick changes, never clearing existing batches
  useEffect(() => {
    if (dataUpdatedTick === 0 || dataUpdatedTick === lastHandledTickRef.current) return;
    lastHandledTickRef.current = dataUpdatedTick;

    let active = true;
    const expectedKey = `${selectedCategory}::${searchQuery.trim()}`;
    (async () => {
      try {
        const params = new URLSearchParams({
          category: selectedCategory,
          q: searchQuery.trim(),
          page: '1',
          limit: String(PAGE_LIMIT),
        });
        const res = await fetch(`/api/batches?${params.toString()}`, { cache: 'no-store' });
        if (!res.ok) return;
        const json = await res.json();
        if (
          active &&
          filterKeyRef.current === expectedKey &&
          json?.success &&
          Array.isArray(json.data) &&
          json.data.length > 0
        ) {
          const totalCount = Number(json.total ?? 0);
          setTotal(totalCount);
          setBatches((prev) => {
            if (prev.length <= PAGE_LIMIT) {
              return json.data;
            }
            const freshMap = new Map<string, Batch>(
              json.data.map((b: Batch) => [String(b.id), b])
            );
            const updatedExisting = prev.map((b) => freshMap.get(String(b.id)) || b);
            const existingIds = new Set(updatedExisting.map((b) => String(b.id)));
            const newlyAdded = json.data.filter((b: Batch) => !existingIds.has(String(b.id)));
            return newlyAdded.length > 0 ? [...newlyAdded, ...updatedExisting] : updatedExisting;
          });
        }
      } catch {
        // Ignore silent refresh failures
      }
    })();
    return () => {
      active = false;
    };
  }, [dataUpdatedTick, selectedCategory, searchQuery]);

  const loadMoreBatches = async () => {
    if (inFlightLoadMoreRef.current || loading || !hasMore) return;

    inFlightLoadMoreRef.current = true;
    setLoadingMore(true);
    setLoadMoreError('');

    const controller = new AbortController();
    loadMoreAbortRef.current = controller;
    const expectedFilterKey = filterKeyRef.current;

    try {
      const params = new URLSearchParams({
        category: selectedCategory,
        q: searchQuery.trim(),
        limit: String(PAGE_LIMIT),
      });
      if (nextCursorRef.current) {
        params.set('cursor', nextCursorRef.current);
      } else {
        params.set('page', String(nextPageRef.current));
      }

      const res = await fetch(`/api/batches?${params.toString()}`, { signal: controller.signal });
      if (!res.ok) {
        throw new Error(`Request failed (${res.status})`);
      }
      const json = await res.json();
      if (!json?.success || !Array.isArray(json.data)) {
        throw new Error(json?.message || 'Invalid response while loading more batches.');
      }

      if (controller.signal.aborted || filterKeyRef.current !== expectedFilterKey) {
        return;
      }

      const incomingRows: Batch[] = json.data;
      setBatches((prev) => {
        const seen = new Set(prev.map((b) => String(b.id)));
        const incoming = incomingRows.filter((b) => !seen.has(String(b.id)));
        return incoming.length > 0 ? [...prev, ...incoming] : prev;
      });

      const totalCount = Number(json.total ?? total);
      setTotal(totalCount);

      const serverNextCursor =
        typeof json.nextCursor === 'string' && json.nextCursor ? json.nextCursor : null;
      nextCursorRef.current = serverNextCursor;
      nextPageRef.current += 1;

      const moreRemaining =
        typeof json.hasMore === 'boolean'
          ? json.hasMore
          : incomingRows.length >= PAGE_LIMIT && Boolean(serverNextCursor);
      setHasMore(moreRemaining && incomingRows.length > 0);
    } catch (err: any) {
      if (err?.name !== 'AbortError' && filterKeyRef.current === expectedFilterKey) {
        setLoadMoreError('Failed to load more batches. Please try again.');
      }
    } finally {
      if (loadMoreAbortRef.current === controller) {
        loadMoreAbortRef.current = null;
      }
      inFlightLoadMoreRef.current = false;
      setLoadingMore(false);
    }
  };

  const loadMoreBatchesRef = useRef(loadMoreBatches);
  loadMoreBatchesRef.current = loadMoreBatches;

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore || loadMoreError) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && hasMore && !loading && !loadingMore && !loadMoreError) {
          void loadMoreBatchesRef.current();
        }
      },
      { threshold: 0.1, rootMargin: '300px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, loading, loadingMore, loadMoreError]);

  const handleCategoryClick = (catId: string) => {
    setSelectedCategory(catId);
    if (catId === 'all') {
      searchParams.delete('category');
    } else {
      searchParams.set('category', catId);
    }
    setSearchParams(searchParams, { replace: true });
  };

  const isSaved = (id: string) => savedBatches.some((b) => String(b.id) === String(id));

  const toggleSave = (batch: Batch, e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    setSavedBatches((prev) =>
      prev.some((b) => String(b.id) === String(batch.id))
        ? prev.filter((b) => String(b.id) !== String(batch.id))
        : [...prev, batch]
    );
  };

  const openBatch = (batch: Batch) => {
    localStorage.setItem('selectedBatch', JSON.stringify({ id: batch.id, name: batch.title }));
    navigate(`/subjects?batchid=${encodeURIComponent(batch.id)}`);
  };

  return (
    <main className="mm-home-page">
      <div className="mm-category-scroll">
        {categories.map((cat) => {
          const active = selectedCategory === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              className={`mm-category ${active ? 'mm-category-active' : ''}`}
              onClick={() => handleCategoryClick(cat.id)}
            >
              <span className="material-symbols-outlined">{cat.icon || 'folder'}</span>
              <span>{cat.label}</span>
            </button>
          );
        })}
      </div>

      {loading ? (
        <div className="mm-tab-placeholder">
          <span className="material-symbols-outlined mm-tab-placeholder-icon mm-spin">progress_activity</span>
          <h3>Loading Batches...</h3>
          <p>Fetching courses from database</p>
        </div>
      ) : batches.length > 0 ? (
        <>
          <section className="mm-batch-grid">
            {batches.map((batch) => {
              const saved = isSaved(batch.id);
              const badgeText = batch.discountPrice || batch.price || 'FREE';
              return (
                <article
                  key={batch.id}
                  className="mm-batch-card"
                  onClick={() => openBatch(batch)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openBatch(batch);
                    }
                  }}
                >
                  {(() => {
                    const batchImage = resolveBatchBannerUrl(batch.image);
                    const isPromoBanner = batchImage === FREEKY_STUDY_BANNER_URL;
                    return (
                      <div className={`mm-batch-image-wrapper ${isPromoBanner ? 'mm-promo-banner-wrapper' : ''}`}>
                        <img
                          src={batchImage}
                          alt={batch.title}
                          className={`mm-batch-image ${isPromoBanner ? 'mm-promo-banner-image' : ''}`}
                          loading="lazy"
                          decoding="async"
                          referrerPolicy="no-referrer"
                          onError={(e) => {
                            e.currentTarget.onerror = null;
                            e.currentTarget.src = '/noimage.png';
                          }}
                        />
                        <span className="mm-batch-free">{badgeText}</span>
                        <button
                          type="button"
                          className={`mm-batch-favorite ${saved ? 'mm-batch-favorite-active' : ''}`}
                          onClick={(e) => toggleSave(batch, e)}
                          aria-label={saved ? 'Remove from saved' : 'Save batch'}
                        >
                          <span className="material-symbols-outlined">
                            {saved ? 'favorite' : 'favorite_border'}
                          </span>
                        </button>
                      </div>
                    );
                  })()}

                  <div className="mm-batch-content">
                    <h3>{batch.title}</h3>
                    {batch.description && <p className="mm-batch-desc-snippet">{batch.description}</p>}
                    <div className="mm-batch-dates">
                      {batch.startDate || batch.endDate ? (
                        <>
                          Starts: {formatShortDate(batch.startDate) || 'TBA'}
                          <span>•</span>
                          Ends: {formatShortDate(batch.endDate) || 'TBA'}
                        </>
                      ) : (
                        <span>{batch.exam?.join(', ') || batch.category || 'Study Batch'}</span>
                      )}
                    </div>
                    <div className="mm-batch-footer">
                      <div className="mm-batch-action">
                        <span className="material-symbols-outlined">schedule</span>
                        <span>{batch.action || 'Enroll Free'}</span>
                      </div>
                      <span className="material-symbols-outlined mm-batch-arrow">arrow_forward</span>
                    </div>
                  </div>
                </article>
              );
            })}
          </section>

          {loadingMore && (
            <div className="mm-infinite-loader">
              <span className="material-symbols-outlined mm-spin">progress_activity</span>
              <span>
                Loading more batches ({batches.length} of {total})...
              </span>
            </div>
          )}

          {loadMoreError && !loadingMore && (
            <div className="mm-load-more-wrapper" style={{ flexDirection: 'column', gap: '10px', alignItems: 'center' }}>
              <span style={{ color: '#ff8a96', fontSize: '13px', fontWeight: 600 }}>{loadMoreError}</span>
              <button
                type="button"
                className="mm-btn-load-more"
                onClick={() => void loadMoreBatches()}
              >
                <span className="material-symbols-outlined">refresh</span>
                <span>Retry Loading More Batches</span>
              </button>
            </div>
          )}

          {hasMore && !loadMoreError && (
            <>
              <div className="mm-load-more-wrapper">
                <button
                  type="button"
                  className="mm-btn-load-more"
                  onClick={() => void loadMoreBatches()}
                  disabled={loadingMore}
                >
                  <span className="material-symbols-outlined">
                    {loadingMore ? 'progress_activity' : 'add_circle'}
                  </span>
                  <span>
                    {loadingMore
                      ? 'Loading More Batches...'
                      : `Load More Batches (${batches.length} of ${total})`}
                  </span>
                </button>
              </div>
              <div ref={sentinelRef} style={{ height: '40px', width: '100%' }} />
            </>
          )}
        </>
      ) : fetchError ? (
        <div className="mm-empty-container">
          <h3 className="mm-empty-title">Unable to load batches right now.</h3>
          <p className="mm-empty-text">{fetchError}</p>
          <button
            type="button"
            className="mm-btn-primary"
            onClick={() => setRetryNonce((n) => n + 1)}
          >
            Retry Loading Batches
          </button>
        </div>
      ) : (
        <div className="mm-empty-container">
          <h3 className="mm-empty-title">No batches found matching your criteria.</h3>
          <p className="mm-empty-text">Try resetting search or selecting another category.</p>
          {(searchQuery.trim() || selectedCategory !== 'all') && (
            <button
              type="button"
              className="mm-btn-primary"
              onClick={() => {
                setSearchQuery('');
                handleCategoryClick('all');
              }}
            >
              Reset Filters
            </button>
          )}
        </div>
      )}
    </main>
  );
}
