import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import VideoPlayerModal, { type PlayerLectureInput } from '../components/VideoPlayerModal.tsx';
import { useSync } from '../context/SyncContext.tsx';
import type { ContentItem } from '../types.ts';
import { getCatalogCache, setCatalogCache } from '../utils/catalogCache.ts';
import { formatShortDate, isAffectedLectureUrl, isExactLecturePlayUrl, isValidNotesUrl } from '../utils/format.ts';

const CONTENT_LIMIT = 100;

interface ContentsCachePayload {
  items: ContentItem[];
  teachers: string[];
  chapterName: string;
  chapterCounts: { v: number; n: number; d: number };
  totalItems: number;
  hasMore: boolean;
}

export default function ContentsPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const batchId = searchParams.get('batchid') || '';
  const subjectId = searchParams.get('subjectid') || '';
  const chapterId = searchParams.get('chapterid') || '';
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const { dataUpdatedTick } = useSync();

  const [tab, setTab] = useState<'Lectures' | 'Notes' | 'Dpps'>('Lectures');
  const [items, setItems] = useState<ContentItem[]>([]);
  const [teachers, setTeachers] = useState<string[]>([]);
  const [selectedTeacher, setSelectedTeacher] = useState<string>('');
  const [chapterName, setChapterName] = useState<string>('');
  const [chapterCounts, setChapterCounts] = useState<{ v: number; n: number; d: number }>({ v: 0, n: 0, d: 0 });
  const [loading, setLoading] = useState<boolean>(true);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [contentsError, setContentsError] = useState<string>('');
  const [contentsRetryNonce, setContentsRetryNonce] = useState<number>(0);
  const [skip, setSkip] = useState<number>(0);
  const [hasMore, setHasMore] = useState<boolean>(true);
  const [toast, setToast] = useState<string>('');
  const [activeLecture, setActiveLecture] = useState<PlayerLectureInput | null>(null);
  const [resolvingDocId, setResolvingDocId] = useState<string | null>(null);

  const fallbackChapter = useMemo(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('selectedChapter') || '{}');
      return {
        name: saved.name || 'Selected Chapter',
        v: Number(saved.videoCount || 0),
        n: Number(saved.notescount || 0),
        d: Number(saved.dppcount || 0),
      };
    } catch {
      return { name: 'Selected Chapter', v: 0, n: 0, d: 0 };
    }
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    setSkip(0);
    setSelectedTeacher('');
  }, [batchId, subjectId, chapterId, tab]);

  useEffect(() => {
    if (!batchId || !subjectId || !chapterId) {
      setLoading(false);
      return;
    }

    const cacheKey = `contents:${batchId}:${subjectId}:${chapterId}:${tab}:${selectedTeacher}`;
    const cached = skip === 0 ? getCatalogCache<ContentsCachePayload>(cacheKey, dataUpdatedTick) : null;

    if (cached && skip === 0) {
      setItems(cached.data.items);
      if (cached.data.teachers.length > 0) setTeachers(cached.data.teachers);
      if (cached.data.chapterName) setChapterName(cached.data.chapterName);
      setChapterCounts(cached.data.chapterCounts);
      setHasMore(cached.data.hasMore);
      setContentsError('');
      setLoading(false);
      if (!cached.isStale && contentsRetryNonce === 0) {
        return;
      }
    }

    const controller = new AbortController();
    (async () => {
      if (skip === 0) {
        if (!cached) {
          setItems([]);
          setLoading(true);
        }
        setContentsError('');
      } else {
        setLoadingMore(true);
      }

      let lastError = '';
      for (let attempt = 0; attempt < 2; attempt++) {
        if (controller.signal.aborted) return;
        try {
          const teacherParam = selectedTeacher ? `&teacher=${encodeURIComponent(selectedTeacher)}` : '';
          const res = await fetch(
            `/api/batches/${encodeURIComponent(batchId)}/subjects/${encodeURIComponent(
              subjectId
            )}/chapters/${encodeURIComponent(
              chapterId
            )}/contents?skip=${skip}&limit=${CONTENT_LIMIT}&contentType=${encodeURIComponent(tab)}${teacherParam}`,
            { cache: 'no-store', signal: controller.signal }
          );
          if (!res.ok) {
            lastError = `Unable to load ${tab.toLowerCase()} right now (${res.status}).`;
            if (res.status >= 500 && skip === 0 && attempt === 0) {
              await new Promise((r) => setTimeout(r, 400));
              continue;
            }
            break;
          }
          const json = await res.json();
          if (!controller.signal.aborted && json?.success) {
            const nextName = json.chapter?.name || '';
            const nextTeachers: string[] = Array.isArray(json.teachers) ? json.teachers : [];
            const nextCounts = json.chapter
              ? {
                  v: Number(json.chapter.videoCount || 0),
                  n: Number(json.chapter.notescount || 0),
                  d: Number(json.chapter.dppcount || 0),
                }
              : { v: 0, n: 0, d: 0 };

            if (nextName) setChapterName(nextName);
            if (nextTeachers.length > 0) setTeachers(nextTeachers);
            if (json.chapter) setChapterCounts(nextCounts);

            const list: ContentItem[] = Array.isArray(json.data) ? json.data : [];
            const totalReported = Number(json.total ?? list.length);

            setItems((prev) => {
              if (skip === 0) return list;
              const seen = new Set(prev.map((i) => String(i.id)));
              return [...prev, ...list.filter((i) => !seen.has(String(i.id)))];
            });
            setContentsError('');

            const moreAvailable = list.length >= CONTENT_LIMIT && skip + list.length < totalReported;
            setHasMore(moreAvailable);

            if (skip === 0) {
              setCatalogCache<ContentsCachePayload>(
                cacheKey,
                {
                  items: list,
                  teachers: nextTeachers,
                  chapterName: nextName,
                  chapterCounts: nextCounts,
                  totalItems: totalReported,
                  hasMore: moreAvailable,
                },
                dataUpdatedTick
              );
            }
            lastError = '';
            break;
          }
          lastError = json?.message || `Unable to load ${tab.toLowerCase()} right now.`;
          break;
        } catch (err: any) {
          if (err?.name === 'AbortError') return;
          lastError = 'Network error while loading chapter content.';
          if (skip === 0 && attempt === 0) {
            await new Promise((r) => setTimeout(r, 400));
            continue;
          }
          setHasMore(false);
        }
      }

      if (!controller.signal.aborted) {
        if (lastError && skip === 0 && !cached) {
          setContentsError(lastError);
        }
        setLoading(false);
        setLoadingMore(false);
      }
    })();

    return () => {
      controller.abort();
    };
  }, [batchId, subjectId, chapterId, tab, skip, selectedTeacher, dataUpdatedTick, contentsRetryNonce]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && hasMore && !loading && !loadingMore) {
          setSkip((s) => s + CONTENT_LIMIT);
        }
      },
      { threshold: 0.1, rootMargin: '300px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, loading, loadingMore]);

  const counts = {
    v: chapterCounts.v || fallbackChapter.v,
    n: chapterCounts.n || fallbackChapter.n,
    d: chapterCounts.d || fallbackChapter.d,
  };

  const handleResolveDocument = async (item: ContentItem, unavailableLabel: string) => {
    if (resolvingDocId === item.id) return;
    setResolvingDocId(item.id);
    try {
      const params = new URLSearchParams();
      if (batchId) params.set('batchId', batchId);
      if (subjectId) params.set('subjectId', subjectId);
      if (chapterId) params.set('chapterId', chapterId);
      const qs = params.toString();
      const res = await fetch(`/api/contents/${encodeURIComponent(item.id)}/resolve${qs ? `?${qs}` : ''}`, {
        cache: 'no-store',
      });
      const json = await res.json().catch(() => null);
      const resolvedUrl = isValidNotesUrl(json?.url);
      if (json?.success && resolvedUrl) {
        setItems((prev) =>
          prev.map((row) =>
            row.id === item.id ? { ...row, destinationUrl: resolvedUrl, notes_url: resolvedUrl, notesUrl: resolvedUrl } : row
          )
        );
        const link = document.createElement('a');
        link.href = resolvedUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        document.body.appendChild(link);
        link.click();
        link.remove();
        return;
      }
      setToast(json?.reason || unavailableLabel);
    } catch {
      setToast(unavailableLabel);
    } finally {
      setResolvingDocId(null);
    }
  };

  return (
    <main className="mm-subjects-page">
      <button
        type="button"
        className="mm-subjects-back"
        onClick={() =>
          navigate(`/chapter?batchid=${encodeURIComponent(batchId)}&subjectid=${encodeURIComponent(subjectId)}`)
        }
        aria-label="Back to Chapters"
      >
        <span className="material-symbols-outlined">chevron_left</span>
        <span>{chapterName || fallbackChapter.name}</span>
      </button>

      <div className="mm-subject-tabs">
        <button
          type="button"
          className={`mm-subject-tab ${tab === 'Lectures' ? 'mm-subject-tab-active' : ''}`}
          onClick={() => setTab('Lectures')}
        >
          <span className="material-symbols-outlined">play_circle</span>
          <span>Videos{counts.v > 0 ? ` (${counts.v})` : ''}</span>
        </button>
        <button
          type="button"
          className={`mm-subject-tab ${tab === 'Notes' ? 'mm-subject-tab-active' : ''}`}
          onClick={() => setTab('Notes')}
        >
          <span className="material-symbols-outlined">description</span>
          <span>Notes{counts.n > 0 ? ` (${counts.n})` : ''}</span>
        </button>
        <button
          type="button"
          className={`mm-subject-tab ${tab === 'Dpps' ? 'mm-subject-tab-active' : ''}`}
          onClick={() => setTab('Dpps')}
        >
          <span className="material-symbols-outlined">quiz</span>
          <span>DPP PDF{counts.d > 0 ? ` (${counts.d})` : ''}</span>
        </button>
      </div>

      {teachers.length > 1 && (
        <div className="mm-category-scroll" style={{ marginTop: '12px', marginBottom: 0 }}>
          <button
            type="button"
            className={`mm-category ${selectedTeacher === '' ? 'mm-category-active' : ''}`}
            onClick={() => {
              setSkip(0);
              setSelectedTeacher('');
            }}
          >
            All Teachers
          </button>
          {teachers.map((t) => (
            <button
              key={t}
              type="button"
              className={`mm-category ${selectedTeacher === t ? 'mm-category-active' : ''}`}
              onClick={() => {
                setSkip(0);
                setSelectedTeacher(t);
              }}
            >
              {t}
            </button>
          ))}
        </div>
      )}

      <section style={{ marginTop: '16px' }}>
        {loading ? (
          <div className="mm-tab-placeholder">
            <span className="material-symbols-outlined mm-tab-placeholder-icon mm-spin">
              hourglass_top
            </span>
            <h3>Loading Content...</h3>
            <p>
              Fetching {tab} for {chapterName || fallbackChapter.name}
            </p>
          </div>
        ) : items.length === 0 && contentsError ? (
          <div className="mm-tab-placeholder">
            <span className="material-symbols-outlined mm-tab-placeholder-icon">cloud_off</span>
            <h3>Content Temporarily Unavailable</h3>
            <p>{contentsError}</p>
            <button
              type="button"
              onClick={() => setContentsRetryNonce((n) => n + 1)}
              style={{
                marginTop: '12px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '6px',
                background: '#5865f2',
                border: 'none',
                color: '#fff',
                borderRadius: '8px',
                padding: '8px 14px',
                fontSize: '13px',
                fontWeight: 700,
                cursor: 'pointer',
              }}
            >
              <span className="material-symbols-outlined" style={{ fontSize: '16px' }}>
                refresh
              </span>
              <span>Try Again</span>
            </button>
          </div>
        ) : items.length === 0 ? (
          <div className="mm-tab-placeholder">
            <span className="material-symbols-outlined mm-tab-placeholder-icon">folder_open</span>
            <h3>No {tab === 'Lectures' ? 'Videos' : tab === 'Notes' ? 'Notes' : 'DPP PDFs'} Available</h3>
            <p>
              No {tab === 'Lectures' ? 'video lectures' : tab === 'Notes' ? 'notes' : 'DPPs'} have been added to this chapter yet.
            </p>
          </div>
        ) : (
          <>
            {tab === 'Lectures' && (() => {
              const renderCard = (item: ContentItem) => {
                const exactUrl = isExactLecturePlayUrl(item.destinationUrl);
                const playableUrl =
                  exactUrl && !isAffectedLectureUrl(exactUrl)
                    ? exactUrl
                    : item.videoId && item.id
                    ? `/api/lectures/${encodeURIComponent(item.id)}/open`
                    : exactUrl;
                const safeNotesUrl = isValidNotesUrl(item.notes_url || item.notesUrl);
                const openLecturePlayer = () => {
                  if (!playableUrl) {
                    setToast('Playback URL is locked or unavailable from Next Toppers.');
                    return;
                  }
                  setActiveLecture({
                    id: item.id,
                    name: item.name,
                    teacherName: item.teacherName,
                    duration: item.duration,
                    image: item.image,
                    destinationUrl: item.destinationUrl,
                    batchId: item.batchId || batchId,
                    subjectId: item.subjectId || subjectId,
                    chapterId: item.chapterId || chapterId,
                    videoId: item.videoId,
                  });
                };

                const videoTop = (
                  <>
                    <div className="mm-batch-image-wrapper">
                      <img
                        src={item.image || '/noimage.png'}
                        alt={item.name}
                        className="mm-batch-image"
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          e.currentTarget.onerror = null;
                          e.currentTarget.src = '/noimage.png';
                        }}
                      />
                      {item.duration && (
                        <div
                          style={{
                            position: 'absolute',
                            bottom: '8px',
                            right: '8px',
                            background: 'rgba(0,0,0,0.8)',
                            color: '#fff',
                            fontSize: '11px',
                            fontWeight: 700,
                            padding: '2px 6px',
                            borderRadius: '4px',
                          }}
                        >
                          {item.duration}
                        </div>
                      )}
                    </div>
                    <div className="mm-batch-content" style={{ paddingBottom: 0 }}>
                      <h3>{item.name}</h3>
                      {(item.teacherName || item.description) && (
                        <p className="mm-batch-desc-snippet">
                          {[item.teacherName, item.description].filter(Boolean).join(' · ')}
                        </p>
                      )}
                      {item.date && (
                        <div className="mm-batch-dates" style={{ fontSize: '11px', color: '#8f8fa0' }}>
                          Date: {formatShortDate(item.date)}
                        </div>
                      )}
                    </div>
                  </>
                );

                return (
                  <article key={item.id} className="mm-batch-card">
                    <div
                      style={{
                        cursor: 'pointer',
                        display: 'flex',
                        flexDirection: 'column',
                        flex: 1,
                      }}
                      role="button"
                      tabIndex={0}
                      onClick={openLecturePlayer}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          openLecturePlayer();
                        }
                      }}
                    >
                      {videoTop}
                    </div>
                    <div className="mm-batch-content" style={{ flex: '0 0 auto', paddingTop: 0 }}>
                      <div className="mm-batch-footer">
                        <button
                          type="button"
                          className="mm-batch-action"
                          style={{ background: 'transparent', border: 'none', padding: 0, cursor: 'pointer' }}
                          onClick={openLecturePlayer}
                        >
                          <span className="material-symbols-outlined">
                            {playableUrl ? 'play_circle' : 'error_outline'}
                          </span>
                          <span>{playableUrl ? 'Watch Video' : 'Unavailable'}</span>
                        </button>
                        {safeNotesUrl ? (
                          <a
                            href={safeNotesUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mm-btn-action mm-btn-notes"
                          >
                            <span className="material-symbols-outlined" style={{ fontSize: '15px' }}>
                              description
                            </span>
                            <span>Notes</span>
                          </a>
                        ) : (
                          <button
                            type="button"
                            className="mm-btn-action mm-btn-notes"
                            onClick={() => setToast('Notes are listed in the Notes tab or unavailable for this lecture.')}
                          >
                            <span className="material-symbols-outlined" style={{ fontSize: '15px' }}>
                              description
                            </span>
                            <span>Notes</span>
                          </button>
                        )}
                      </div>
                    </div>
                  </article>
                );
              };

              const hasTeachers = items.some((i) => Boolean(i.teacherName?.trim()));
              if (!hasTeachers) {
                return <div className="mm-batch-grid">{items.map(renderCard)}</div>;
              }

              const groups = new Map<string, ContentItem[]>();
              for (const item of items) {
                const key = item.teacherName?.trim() || 'Faculty';
                const list = groups.get(key) || [];
                list.push(item);
                groups.set(key, list);
              }

              return Array.from(groups.entries()).map(([teacher, groupItems]) => (
                <div key={teacher} style={{ marginBottom: '22px' }}>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '8px',
                      marginBottom: '10px',
                      color: '#bec2ff',
                      fontWeight: 700,
                      fontSize: '14px',
                    }}
                  >
                    <span className="material-symbols-outlined" style={{ fontSize: '18px' }}>
                      person
                    </span>
                    <span>{teacher}</span>
                    <span style={{ color: '#8f8fa0', fontSize: '12px', fontWeight: 500 }}>
                      ({groupItems.length} Lectures)
                    </span>
                  </div>
                  <div className="mm-batch-grid">{groupItems.map(renderCard)}</div>
                </div>
              ));
            })()}

            {(tab === 'Notes' || tab === 'Dpps') && (
              <div className="mm-lecture-list">
                {items.map((item) => {
                  const isDpp = tab === 'Dpps';
                  const safeUrl = isValidNotesUrl(
                    isDpp ? item.destinationUrl : item.notes_url || item.notesUrl || item.destinationUrl
                  );
                  const unavailableLabel = isDpp
                    ? 'DPP PDF is locked or unavailable from Next Toppers'
                    : 'Notes PDF is locked or unavailable from Next Toppers';
                  const isResolving = resolvingDocId === item.id;

                  const rowContent = (
                    <>
                      <div className="mm-lecture-left">
                        <div
                          className="mm-lecture-icon-wrapper"
                          style={
                            isDpp
                              ? { background: 'rgba(255, 219, 60, 0.12)', color: '#ffdb3c' }
                              : undefined
                          }
                        >
                          <span className="material-symbols-outlined">
                            {isDpp ? 'quiz' : 'description'}
                          </span>
                        </div>
                        <div className="mm-lecture-info">
                          <h4>{item.name}</h4>
                          <span style={{ fontSize: '11px', color: '#8f8fa0' }}>
                            {[
                              item.teacherName,
                              item.description,
                              item.date ? `Date: ${formatShortDate(item.date)}` : safeUrl ? 'Available' : 'Tap to check access',
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        </div>
                      </div>
                      <div className="mm-lecture-actions">
                        <span className="mm-btn-action mm-btn-notes">
                          <span className={`material-symbols-outlined ${isResolving ? 'mm-spin' : ''}`} style={{ fontSize: '16px' }}>
                            {isResolving ? 'progress_activity' : safeUrl ? 'open_in_new' : 'picture_as_pdf'}
                          </span>
                          <span>{isResolving ? 'Checking...' : safeUrl ? 'Open PDF' : 'Check PDF'}</span>
                        </span>
                      </div>
                    </>
                  );

                  if (safeUrl) {
                    return (
                      <a
                        key={item.id}
                        href={safeUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mm-lecture-item"
                      >
                        {rowContent}
                      </a>
                    );
                  }

                  return (
                    <article
                      key={item.id}
                      className="mm-lecture-item"
                      style={{ cursor: 'pointer' }}
                      role="button"
                      tabIndex={0}
                      onClick={() => void handleResolveDocument(item, unavailableLabel)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          void handleResolveDocument(item, unavailableLabel);
                        }
                      }}
                    >
                      {rowContent}
                    </article>
                  );
                })}
              </div>
            )}

            {loadingMore && (
              <div className="mm-infinite-loader">
                <span className="material-symbols-outlined mm-spin">progress_activity</span>
                <span>Loading more content...</span>
              </div>
            )}

            {hasMore && <div ref={sentinelRef} style={{ height: '40px', width: '100%' }} />}
          </>
        )}
      </section>

      <VideoPlayerModal lecture={activeLecture} onClose={() => setActiveLecture(null)} />

      {toast && (
        <div className="mm-floating-toast">
          <span className="material-symbols-outlined" style={{ fontSize: '18px' }}>
            info
          </span>
          <span>{toast}</span>
        </div>
      )}
    </main>
  );
}
