import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import VideoPlayerModal, { type PlayerLectureInput } from '../components/VideoPlayerModal.tsx';
import { useSync } from '../context/SyncContext.tsx';
import type { Chapter, ContentItem } from '../types.ts';
import { getCatalogCache, setCatalogCache } from '../utils/catalogCache.ts';
import { formatShortDate, isAffectedLectureUrl, isExactLecturePlayUrl, isValidNotesUrl } from '../utils/format.ts';

const CHAPTER_LIMIT = 100;
const LECTURES_PAGE_SIZE = 200;

interface ChaptersCachePayload {
  chapters: Chapter[];
  totalCount: number;
  hasMore: boolean;
  teachers: string[];
  subjectName: string;
  subjectDesc: string;
}

interface SubjectLecturesCachePayload {
  lectures: ContentItem[];
  teachers: string[];
}

export default function ChaptersPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const batchId = searchParams.get('batchid') || '';
  const subjectId = searchParams.get('subjectid') || '';
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const { dataUpdatedTick } = useSync();

  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [subjectLectures, setSubjectLectures] = useState<ContentItem[]>([]);
  const [teachers, setTeachers] = useState<string[]>([]);
  const [selectedTeacher, setSelectedTeacher] = useState<string>('');
  const [viewMode, setViewMode] = useState<'chapters' | 'lectures'>('chapters');
  const [subjectName, setSubjectName] = useState<string>('');
  const [subjectDesc, setSubjectDesc] = useState<string>('');
  const [loading, setLoading] = useState<boolean>(true);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [chaptersError, setChaptersError] = useState<string>('');
  const [chaptersRetryNonce, setChaptersRetryNonce] = useState<number>(0);
  const [chaptersReady, setChaptersReady] = useState<boolean>(false);
  const [page, setPage] = useState<number>(1);
  const [totalCount, setTotalCount] = useState<number>(0);
  const [hasMore, setHasMore] = useState<boolean>(true);
  const [toast, setToast] = useState<string>('');
  const [activeLecture, setActiveLecture] = useState<PlayerLectureInput | null>(null);

  const chaptersRef = useRef<Chapter[]>(chapters);
  chaptersRef.current = chapters;

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const fallbackSubject = useMemo(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('selectedSubject') || '{}');
      return {
        name: saved.name || 'Selected Subject',
        description: saved.description || '',
      };
    } catch {
      return { name: 'Selected Subject', description: '' };
    }
  }, []);

  useEffect(() => {
    setPage(1);
    setSelectedTeacher('');
    setChaptersReady(false);

    if (!batchId || !subjectId) {
      setChapters([]);
      setSubjectLectures([]);
      setTeachers([]);
      setViewMode('chapters');
      setTotalCount(0);
      setHasMore(false);
      setLoading(false);
      return;
    }

    const chCache = getCatalogCache<ChaptersCachePayload>(`chapters:${batchId}:${subjectId}`, dataUpdatedTick);
    const lecCache = getCatalogCache<SubjectLecturesCachePayload>(
      `subjectLectures:${batchId}:${subjectId}`,
      dataUpdatedTick
    );

    if (chCache) {
      setChapters(chCache.data.chapters);
      setTotalCount(chCache.data.totalCount);
      setHasMore(chCache.data.hasMore);
      setTeachers(chCache.data.teachers);
      if (chCache.data.subjectName) setSubjectName(chCache.data.subjectName);
      if (chCache.data.subjectDesc) setSubjectDesc(chCache.data.subjectDesc);
      setLoading(false);
      setChaptersReady(true);
    } else {
      setChapters([]);
      setTeachers([]);
      setTotalCount(0);
      setHasMore(true);
      setLoading(true);
    }

    if (lecCache) {
      setSubjectLectures(lecCache.data.lectures);
      if (lecCache.data.teachers.length > 0) {
        setTeachers(lecCache.data.teachers);
      }
      if (lecCache.data.lectures.length > 0 && (chCache ? chCache.data.chapters.length <= 1 : false)) {
        setViewMode('lectures');
      } else {
        setViewMode('chapters');
      }
    } else {
      setSubjectLectures([]);
      setViewMode('chapters');
    }
  }, [batchId, subjectId]);

  useEffect(() => {
    if (!batchId || !subjectId) {
      setLoading(false);
      return;
    }

    const cacheKey = `chapters:${batchId}:${subjectId}`;
    const cached = page === 1 ? getCatalogCache<ChaptersCachePayload>(cacheKey, dataUpdatedTick) : null;
    if (cached && !cached.isStale && chaptersRetryNonce === 0) {
      setChapters(cached.data.chapters);
      setTotalCount(cached.data.totalCount);
      setHasMore(cached.data.hasMore);
      if (cached.data.teachers.length > 0) setTeachers(cached.data.teachers);
      if (cached.data.subjectName) setSubjectName(cached.data.subjectName);
      if (cached.data.subjectDesc) setSubjectDesc(cached.data.subjectDesc);
      setChaptersError('');
      setLoading(false);
      setChaptersReady(true);
      return;
    }

    const controller = new AbortController();
    (async () => {
      if (page === 1) {
        if (!cached) setLoading(true);
        setChaptersError('');
      } else {
        setLoadingMore(true);
      }

      let lastError = '';
      for (let attempt = 0; attempt < 2; attempt++) {
        if (controller.signal.aborted) return;
        try {
          const res = await fetch(
            `/api/batches/${encodeURIComponent(batchId)}/subjects/${encodeURIComponent(
              subjectId
            )}/chapters?page=${page}&limit=${CHAPTER_LIMIT}`,
            { cache: 'no-store', signal: controller.signal }
          );
          if (!res.ok) {
            lastError = `Unable to load chapters right now (${res.status}).`;
            if (res.status >= 500 && page === 1 && attempt === 0) {
              await new Promise((r) => setTimeout(r, 400));
              continue;
            }
            break;
          }
          const json = await res.json();

          if (!controller.signal.aborted && json?.success) {
            const nextName = json.subject?.name || '';
            const nextDesc = json.subject?.description || '';
            const nextTeachers: string[] = Array.isArray(json.teachers) ? json.teachers : [];
            if (nextName) setSubjectName(nextName);
            if (nextDesc) setSubjectDesc(nextDesc);
            if (nextTeachers.length > 0) setTeachers(nextTeachers);

            const list: Chapter[] = Array.isArray(json.data) ? json.data : [];
            const totalReported = Number(json.paginate?.totalCount ?? list.length);
            const totalPages = Number(json.paginate?.totalPages ?? 1);
            const nextHasMore = list.length > 0 && page < totalPages;

            setTotalCount(totalReported);
            setChapters((prev) => {
              if (page === 1) return list;
              const seen = new Set(prev.map((c) => String(c.id)));
              return [...prev, ...list.filter((c) => !seen.has(String(c.id)))];
            });
            setHasMore(nextHasMore);
            setChaptersError('');

            if (page === 1) {
              setCatalogCache<ChaptersCachePayload>(
                cacheKey,
                {
                  chapters: list,
                  totalCount: totalReported,
                  hasMore: nextHasMore,
                  teachers: nextTeachers,
                  subjectName: nextName,
                  subjectDesc: nextDesc,
                },
                dataUpdatedTick
              );
            }
            lastError = '';
            break;
          }
          lastError = json?.message || 'Unable to load chapters right now.';
          break;
        } catch (err: any) {
          if (err?.name === 'AbortError') return;
          lastError = 'Network error while loading chapters.';
          if (page === 1 && attempt === 0) {
            await new Promise((r) => setTimeout(r, 400));
            continue;
          }
          setHasMore(false);
        }
      }

      if (!controller.signal.aborted) {
        if (lastError && page === 1 && !cached) {
          setChaptersError(lastError);
        }
        setLoading(false);
        setLoadingMore(false);
        if (page === 1) setChaptersReady(true);
      }
    })();

    return () => {
      controller.abort();
    };
  }, [batchId, subjectId, page, dataUpdatedTick, chaptersRetryNonce]);

  // Progressive non-blocking subject lectures loader: runs after chapters load, streams pages immediately
  useEffect(() => {
    if (!batchId || !subjectId || !chaptersReady) return;

    const lecturesCacheKey = `subjectLectures:${batchId}:${subjectId}`;
    const cached = getCatalogCache<SubjectLecturesCachePayload>(lecturesCacheKey, dataUpdatedTick);
    if (cached) {
      setSubjectLectures(cached.data.lectures);
      if (cached.data.teachers.length > 0) {
        setTeachers(cached.data.teachers);
      }
      if (cached.data.lectures.length > 0 && chaptersRef.current.length <= 1) {
        setViewMode('lectures');
      }
      if (!cached.isStale) {
        return;
      }
    }

    const shouldLoadImmediately = chaptersRef.current.length <= 1 || viewMode === 'lectures';
    const deferMs = shouldLoadImmediately ? 0 : 400;

    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const collected: ContentItem[] = [];
        const seenIds = new Set<string>();
        let skip = 0;
        let totalExpected = Infinity;
        let detectedTeachers: string[] = [];

        while (!controller.signal.aborted && collected.length < totalExpected) {
          const res = await fetch(
            `/api/batches/${encodeURIComponent(batchId)}/subjects/${encodeURIComponent(
              subjectId
            )}/lectures?skip=${skip}&limit=${LECTURES_PAGE_SIZE}`,
            { cache: 'no-store', signal: controller.signal }
          );
          if (!res.ok) break;
          const lecJson = await res.json();
          if (controller.signal.aborted || !lecJson?.success || !Array.isArray(lecJson.data)) break;

          if (Array.isArray(lecJson.teachers) && lecJson.teachers.length > 0) {
            detectedTeachers = lecJson.teachers;
            setTeachers(detectedTeachers);
          }

          totalExpected = Number(lecJson.total ?? lecJson.data.length);
          const pageItems: ContentItem[] = lecJson.data;
          if (pageItems.length === 0) break;

          let added = 0;
          for (const item of pageItems) {
            const id = String(item.id);
            if (!seenIds.has(id)) {
              seenIds.add(id);
              collected.push(item);
              added += 1;
            }
          }

          if (added > 0) {
            setSubjectLectures([...collected]);
            if (chaptersRef.current.length <= 1) {
              setViewMode('lectures');
            }
          }

          if (added === 0 || pageItems.length < LECTURES_PAGE_SIZE) break;
          skip += LECTURES_PAGE_SIZE;
        }

        if (!controller.signal.aborted) {
          setSubjectLectures(collected);
          if (collected.length > 0 && chaptersRef.current.length <= 1) {
            setViewMode('lectures');
          }
          setCatalogCache<SubjectLecturesCachePayload>(
            lecturesCacheKey,
            { lectures: collected, teachers: detectedTeachers },
            dataUpdatedTick
          );
        }
      } catch (err: any) {
        if (err?.name !== 'AbortError') {
          // Ignore transient lecture prefetch errors
        }
      }
    }, deferMs);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [batchId, subjectId, chaptersReady, viewMode, dataUpdatedTick]);

  useEffect(() => {
    const el = sentinelRef.current;
    if (!el || !hasMore || viewMode !== 'chapters') return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && hasMore && !loading && !loadingMore) {
          setPage((p) => p + 1);
        }
      },
      { threshold: 0.1, rootMargin: '300px' }
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasMore, loading, loadingMore, viewMode]);

  const openChapter = (ch: Chapter) => {
    localStorage.setItem(
      'selectedChapter',
      JSON.stringify({
        id: ch.id,
        name: ch.name,
        description: ch.description || '',
        sourceUrl: ch.sourceUrl || '',
        videoCount: ch.videoCount ?? 0,
        notescount: ch.notescount ?? 0,
        dppcount: ch.dppcount ?? 0,
      })
    );
    navigate(
      `/contents?batchid=${encodeURIComponent(batchId)}&subjectid=${encodeURIComponent(
        subjectId
      )}&chapterid=${encodeURIComponent(ch.id)}`
    );
  };

  const visibleLectures = useMemo(() => {
    if (!selectedTeacher) return subjectLectures;
    return subjectLectures.filter((l) => (l.teacherName || '').trim() === selectedTeacher);
  }, [subjectLectures, selectedTeacher]);

  const groupedLectures = useMemo(() => {
    const groups = new Map<string, ContentItem[]>();
    for (const item of visibleLectures) {
      const key = item.teacherName?.trim() || 'Faculty';
      const list = groups.get(key) || [];
      list.push(item);
      groups.set(key, list);
    }
    return Array.from(groups.entries());
  }, [visibleLectures]);

  return (
    <main className="mm-subjects-page">
      <button
        type="button"
        className="mm-subjects-back"
        onClick={() => navigate(`/subjects?batchid=${encodeURIComponent(batchId)}`)}
        aria-label="Back to Subjects"
      >
        <span className="material-symbols-outlined">chevron_left</span>
        <span>{subjectName || fallbackSubject.name}</span>
      </button>

      {(subjectDesc || fallbackSubject.description) && (
        <p style={{ color: '#8f8fa0', fontSize: '13px', margin: '0 0 12px 29px' }}>
          {subjectDesc || fallbackSubject.description}
        </p>
      )}

      {subjectLectures.length > 0 && chapters.length > 0 && (
        <div className="mm-subject-tabs">
          <button
            type="button"
            className={`mm-subject-tab ${viewMode === 'lectures' ? 'mm-subject-tab-active' : ''}`}
            onClick={() => setViewMode('lectures')}
          >
            <span className="material-symbols-outlined">play_circle</span>
            <span>Lectures ({subjectLectures.length})</span>
          </button>
          <button
            type="button"
            className={`mm-subject-tab ${viewMode === 'chapters' ? 'mm-subject-tab-active' : ''}`}
            onClick={() => setViewMode('chapters')}
          >
            <span className="material-symbols-outlined">folder_open</span>
            <span>Chapters ({totalCount || chapters.length})</span>
          </button>
        </div>
      )}

      {viewMode === 'lectures' && teachers.length > 1 && (
        <div className="mm-category-scroll" style={{ marginTop: '12px', marginBottom: 0 }}>
          <button
            type="button"
            className={`mm-category ${selectedTeacher === '' ? 'mm-category-active' : ''}`}
            onClick={() => setSelectedTeacher('')}
          >
            All Teachers
          </button>
          {teachers.map((t) => (
            <button
              key={t}
              type="button"
              className={`mm-category ${selectedTeacher === t ? 'mm-category-active' : ''}`}
              onClick={() => setSelectedTeacher(t)}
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
            <p>Fetching chapters and lectures for {subjectName || fallbackSubject.name}</p>
          </div>
        ) : viewMode === 'lectures' && visibleLectures.length > 0 ? (
          groupedLectures.map(([teacher, groupItems]) => (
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
              <div className="mm-batch-grid">
                {groupItems.map((item) => {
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
                      chapterId: item.chapterId,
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
                              onClick={() => setToast('Notes are listed in the Notes tab or unavailable.')}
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
                })}
              </div>
            </div>
          ))
        ) : chapters.length > 0 ? (
          <>
            <div className="mm-subject-grid">
              {chapters.map((ch) => (
                <div
                  key={ch.id}
                  className="mm-subject-card"
                  onClick={() => openChapter(ch)}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      openChapter(ch);
                    }
                  }}
                >
                  <div className="mm-subject-left">
                    <div className="mm-subject-icon">
                      <span className="material-symbols-outlined" style={{ color: '#ffdb3c' }}>
                        folder_open
                      </span>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '4px', textAlign: 'left' }}>
                      <span className="mm-subject-name">{ch.name}</span>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: '8px',
                          flexWrap: 'wrap',
                          fontSize: '11px',
                          color: '#8f8fa0',
                        }}
                      >
                        {ch.videoCount > 0 && <span>{ch.videoCount} Videos</span>}
                        {ch.notescount > 0 && <span>{ch.notescount} Notes</span>}
                        {ch.dppcount > 0 && <span>{ch.dppcount} DPPs</span>}
                      </div>
                    </div>
                  </div>
                  <span className="material-symbols-outlined mm-subject-arrow">chevron_right</span>
                </div>
              ))}
            </div>

            {loadingMore && (
              <div className="mm-infinite-loader">
                <span className="material-symbols-outlined mm-spin">progress_activity</span>
                <span>
                  Loading more chapters ({chapters.length} of {totalCount})...
                </span>
              </div>
            )}

            {hasMore && <div ref={sentinelRef} style={{ height: '40px', width: '100%' }} />}
          </>
        ) : chaptersError ? (
          <div className="mm-tab-placeholder">
            <span className="material-symbols-outlined mm-tab-placeholder-icon">cloud_off</span>
            <h3>Content Temporarily Unavailable</h3>
            <p>{chaptersError}</p>
            <button
              type="button"
              onClick={() => setChaptersRetryNonce((n) => n + 1)}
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
        ) : (
          <div className="mm-tab-placeholder">
            <span className="material-symbols-outlined mm-tab-placeholder-icon">menu_book</span>
            <h3>No Chapters Available</h3>
            <p>
              No chapters or lectures have been added to {subjectName || fallbackSubject.name} yet.
            </p>
          </div>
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
