import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import VideoPlayerModal, { type PlayerLectureInput } from '../components/VideoPlayerModal.tsx';
import { useSync } from '../context/SyncContext.tsx';
import type { Batch, LiveScheduleItem, Subject } from '../types.ts';
import { getCatalogCache, setCatalogCache } from '../utils/catalogCache.ts';
import {
  FREEKY_STUDY_BANNER_URL,
  formatDateTime,
  formatShortDate,
  getTodayDateStr,
  getWeekDays,
  isExactLecturePlayUrl,
  isSafeExternalUrl,
  resolveBatchBannerUrl,
} from '../utils/format.ts';

export default function SubjectsPage() {
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const batchId = searchParams.get('batchid') || '';
  const { dataUpdatedTick } = useSync();

  const [tab, setTab] = useState<'subjects' | 'live'>('subjects');
  const [batch, setBatch] = useState<Batch | null>(null);
  const [subjects, setSubjects] = useState<Subject[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [subjectsError, setSubjectsError] = useState<string>('');
  const [subjectsRetryNonce, setSubjectsRetryNonce] = useState<number>(0);
  const [selectedDate, setSelectedDate] = useState<string>(getTodayDateStr);
  const [liveItems, setLiveItems] = useState<LiveScheduleItem[]>([]);
  const [liveLoading, setLiveLoading] = useState<boolean>(false);
  const [liveRefreshing, setLiveRefreshing] = useState<boolean>(false);
  const [liveError, setLiveError] = useState<string>('');
  const [liveRefreshTick, setLiveRefreshTick] = useState<number>(0);
  const [timetableImages, setTimetableImages] = useState<string[]>([]);
  const [activeLiveLecture, setActiveLiveLecture] = useState<PlayerLectureInput | null>(null);
  const [toast, setToast] = useState<string>('');
  const liveLoadedKeyRef = useRef<string>('');

  const todayIstStr = getTodayDateStr();
  const weekDays = useMemo(() => getWeekDays(), [todayIstStr]);

  const fallbackBatchName = useMemo(() => {
    try {
      const saved = JSON.parse(localStorage.getItem('selectedBatch') || '{}');
      return saved.name || 'Selected Batch';
    } catch {
      return 'Selected Batch';
    }
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(''), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  useEffect(() => {
    if (!batchId) {
      setLoading(false);
      return;
    }

    const cacheKey = `subjects:${batchId}`;
    const cached = getCatalogCache<{ batch: Batch | null; subjects: Subject[] }>(cacheKey, dataUpdatedTick);
    if (cached) {
      if (cached.data.batch) setBatch(cached.data.batch);
      setSubjects(cached.data.subjects);
      setSubjectsError('');
      setLoading(false);
      if (!cached.isStale && subjectsRetryNonce === 0) {
        return;
      }
    } else {
      setLoading(true);
      setSubjectsError('');
    }

    const controller = new AbortController();
    (async () => {
      let lastError = '';
      for (let attempt = 0; attempt < 2; attempt++) {
        if (controller.signal.aborted) return;
        try {
          const res = await fetch(`/api/batches/${encodeURIComponent(batchId)}/subjects`, {
            cache: 'no-store',
            signal: controller.signal,
          });
          if (!res.ok) {
            lastError = `Unable to load subjects right now (${res.status}).`;
            if (res.status >= 500 && attempt === 0) {
              await new Promise((r) => setTimeout(r, 400));
              continue;
            }
            break;
          }
          const json = await res.json();
          if (!controller.signal.aborted && json?.success) {
            const nextBatch = json.batch || null;
            const nextSubjects = Array.isArray(json.data) ? json.data : [];
            if (nextBatch) {
              setBatch(nextBatch);
              if (Array.isArray(nextBatch.timetableImages) && nextBatch.timetableImages.length > 0) {
                setTimetableImages(nextBatch.timetableImages);
              }
            }
            setSubjects(nextSubjects);
            setSubjectsError('');
            setCatalogCache(cacheKey, { batch: nextBatch, subjects: nextSubjects }, dataUpdatedTick);
            lastError = '';
            break;
          }
          lastError = json?.message || 'Unable to load subjects right now.';
          break;
        } catch (err: any) {
          if (err?.name === 'AbortError') return;
          lastError = 'Network error while loading subjects.';
          if (attempt === 0) {
            await new Promise((r) => setTimeout(r, 400));
            continue;
          }
        }
      }

      if (!controller.signal.aborted) {
        if (lastError && !cached) {
          setSubjectsError(lastError);
        }
        setLoading(false);
      }
    })();

    return () => {
      controller.abort();
    };
  }, [batchId, dataUpdatedTick, subjectsRetryNonce]);

  useEffect(() => {
    if (tab !== 'live' || !batchId) return;
    let active = true;
    const key = `${batchId}:${selectedDate}`;
    const isInitialForKey = liveLoadedKeyRef.current !== key;
    if (isInitialForKey) {
      setLiveItems([]);
      setLiveError('');
      setLiveLoading(true);
    }

    const fetchSchedule = async (showSpinner: boolean, forceRefresh: boolean) => {
      if (showSpinner && active) setLiveLoading(true);
      if (!showSpinner && forceRefresh && active) setLiveRefreshing(true);
      try {
        const currentToday = getTodayDateStr();
        const isToday = selectedDate === currentToday ? '1' : '0';
        const refreshParam = forceRefresh && isToday === '1' ? '&refresh=1' : '';
        const res = await fetch(
          `/api/batches/${encodeURIComponent(batchId)}/weekly-schedules?start_date=${encodeURIComponent(
            selectedDate
          )}&end_date=${encodeURIComponent(selectedDate)}&is_today=${isToday}${refreshParam}`,
          { cache: 'no-store' }
        );
        if (!res.ok) {
          if (active) {
            setLiveError(
              res.status === 429
                ? 'Source is temporarily busy. Please try refreshing again in a moment.'
                : 'Unable to load live schedule right now. Please try again.'
            );
          }
          return;
        }
        const json = await res.json();
        if (!active) return;

        if (!json?.success || !Array.isArray(json.data)) {
          setLiveError(json?.message || 'Unable to load live schedule right now.');
          return;
        }

        const filtered = json.data.filter(
          (item: LiveScheduleItem) => !item.batchId || item.batchId === batchId
        );
        liveLoadedKeyRef.current = key;
        setLiveItems(filtered);
        if (Array.isArray(json.timetableImages)) {
          setTimetableImages(json.timetableImages);
        }

        if (json.liveUnavailable && filtered.length === 0) {
          setLiveError(
            json.rateLimited
              ? 'Source is temporarily busy. Please try refreshing again in a moment.'
              : 'Could not reach the live schedule source right now.'
          );
        } else {
          setLiveError('');
        }
      } catch {
        if (active) {
          setLiveError('Network error while loading live schedule.');
          if (isInitialForKey) setLiveItems([]);
        }
      } finally {
        if (active) {
          setLiveLoading(false);
          setLiveRefreshing(false);
        }
      }
    };

    const forceInitialRefresh = isInitialForKey || liveRefreshTick > 0;
    void fetchSchedule(isInitialForKey, forceInitialRefresh);

    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'hidden') {
        void fetchSchedule(false, false);
      }
    }, 30_000);

    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        const latestToday = getTodayDateStr();
        if (selectedDate === todayIstStr && latestToday !== todayIstStr) {
          setSelectedDate(latestToday);
          return;
        }
        void fetchSchedule(false, false);
      }
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      active = false;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [tab, batchId, selectedDate, dataUpdatedTick, liveRefreshTick]);

  const openSubject = (sub: Subject) => {
    localStorage.setItem(
      'selectedSubject',
      JSON.stringify({
        id: sub.id,
        name: sub.name,
        description: sub.description || '',
        sourceUrl: sub.sourceUrl || '',
      })
    );
    navigate(`/chapter?batchid=${encodeURIComponent(batchId)}&subjectid=${encodeURIComponent(sub.id)}`);
  };

  return (
    <main className="mm-subjects-page">
      <button
        type="button"
        className="mm-subjects-back"
        onClick={() => navigate('/')}
        aria-label="Back to Batches"
      >
        <span className="material-symbols-outlined">chevron_left</span>
        <span>{batch?.title || fallbackBatchName}</span>
      </button>

      {batch && (() => {
        const detailImg = resolveBatchBannerUrl(batch.image);
        const isPromoBanner = detailImg === FREEKY_STUDY_BANNER_URL;
        return (
          <div className="mm-batch-detail-banner">
            <img
              src={detailImg}
              alt={batch.title}
              className={`mm-batch-detail-thumb ${isPromoBanner ? 'mm-promo-banner-image' : ''}`}
              referrerPolicy="no-referrer"
              onError={(e) => {
                e.currentTarget.onerror = null;
                e.currentTarget.src = '/noimage.png';
              }}
            />
          <div className="mm-batch-detail-info">
            {batch.description && <p className="mm-batch-detail-desc">{batch.description}</p>}
            <div className="mm-batch-detail-meta">
              {(batch.startDate || batch.endDate) && (
                <span>
                  Starts: {formatShortDate(batch.startDate) || 'TBA'} · Ends:{' '}
                  {formatShortDate(batch.endDate) || 'TBA'}
                </span>
              )}
              {batch.exam?.length > 0 && <span>Category: {batch.exam.join(', ')}</span>}
              <span>{batch.discountPrice || batch.price || 'FREE'}</span>
            </div>
            </div>
          </div>
        );
      })()}

      <div className="mm-subject-tabs">
        <button
          type="button"
          className={`mm-subject-tab ${tab === 'subjects' ? 'mm-subject-tab-active' : ''}`}
          onClick={() => setTab('subjects')}
        >
          <span className="material-symbols-outlined">folder</span>
          <span>Subjects</span>
        </button>
        <button
          type="button"
          className={`mm-subject-tab ${tab === 'live' ? 'mm-subject-tab-active' : ''}`}
          onClick={() => setTab('live')}
        >
          <span className="material-symbols-outlined">sensors</span>
          <span>Live</span>
        </button>
      </div>

      {tab === 'subjects' && (
        <section>
          {loading ? (
            <div className="mm-tab-placeholder">
              <span className="material-symbols-outlined mm-tab-placeholder-icon mm-spin">
                hourglass_top
              </span>
              <h3>Loading Subjects...</h3>
              <p>Fetching subjects for this batch</p>
            </div>
          ) : subjects.length > 0 ? (
            <div className="mm-subject-grid">
              {subjects.map((sub) => (
                <button
                  key={sub.id}
                  type="button"
                  className="mm-subject-card"
                  onClick={() => openSubject(sub)}
                >
                  <div className="mm-subject-left">
                    <div className="mm-subject-icon">
                      {sub.image ? (
                        <img src={sub.image} alt={sub.name} referrerPolicy="no-referrer" />
                      ) : (
                        <span className="material-symbols-outlined">{sub.icon || 'menu_book'}</span>
                      )}
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '2px', textAlign: 'left' }}>
                      <span className="mm-subject-name">{sub.name}</span>
                      {(sub.lectureCount > 0 || sub.description) && (
                        <span style={{ fontSize: '11px', color: '#8f8fa0' }}>
                          {[sub.lectureCount > 0 ? `${sub.lectureCount} Lectures` : '', sub.description]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      )}
                    </div>
                  </div>
                  <span className="material-symbols-outlined mm-subject-arrow">chevron_right</span>
                </button>
              ))}
            </div>
          ) : subjectsError ? (
            <div className="mm-tab-placeholder">
              <span className="material-symbols-outlined mm-tab-placeholder-icon">cloud_off</span>
              <h3>Subjects Temporarily Unavailable</h3>
              <p>{subjectsError}</p>
              <button
                type="button"
                onClick={() => setSubjectsRetryNonce((n) => n + 1)}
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
              <h3>No Subjects Available</h3>
              <p>No subjects have been added to this batch yet.</p>
            </div>
          )}
        </section>
      )}

      {tab === 'live' && (
        <section>
          <div className="mm-week-strip-container">
            <div className="mm-week-strip-header">
              <span className="mm-week-strip-title">
                <span className="material-symbols-outlined" style={{ fontSize: '17px' }}>
                  calendar_month
                </span>
                <span>Weekly Schedule</span>
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                <span style={{ fontSize: '12px', color: '#8f8fa0' }}>
                  {selectedDate === todayIstStr ? 'Today (IST)' : selectedDate}
                </span>
                <button
                  type="button"
                  onClick={() => {
                    const currentToday = getTodayDateStr();
                    if (selectedDate !== currentToday) {
                      setSelectedDate(currentToday);
                    }
                    setLiveRefreshTick((t) => t + 1);
                  }}
                  disabled={liveLoading || liveRefreshing}
                  aria-label="Refresh Live Schedule"
                  title="Refresh Live Schedule"
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '4px',
                    background: '#ffffff0d',
                    border: '1px solid #ffffff1a',
                    color: '#bec2ff',
                    borderRadius: '8px',
                    padding: '4px 9px',
                    fontSize: '11.5px',
                    fontWeight: 600,
                    cursor: liveLoading || liveRefreshing ? 'not-allowed' : 'pointer',
                    opacity: liveLoading || liveRefreshing ? 0.65 : 1,
                  }}
                >
                  <span
                    className={`material-symbols-outlined ${liveLoading || liveRefreshing ? 'mm-spin' : ''}`}
                    style={{ fontSize: '15px' }}
                  >
                    refresh
                  </span>
                  <span>Refresh</span>
                </button>
              </div>
            </div>
            <div className="mm-week-strip">
              {weekDays.map((d) => {
                const active = d.dateStr === selectedDate;
                return (
                  <button
                    key={d.dateStr}
                    type="button"
                    className={`mm-week-day-btn ${active ? 'mm-week-day-btn-active' : ''}`}
                    onClick={() => setSelectedDate(d.dateStr)}
                  >
                    <span className="mm-week-day-name">{d.dayName}</span>
                    <span className="mm-week-day-num">{d.dayNum}</span>
                    {d.isToday && <span className="mm-week-today-dot" title="Today" />}
                  </button>
                );
              })}
            </div>
          </div>

          {liveLoading ? (
            <div className="mm-tab-placeholder">
              <span className="material-symbols-outlined mm-tab-placeholder-icon mm-spin">
                progress_activity
              </span>
              <h3>Loading Live Schedule...</h3>
              <p>Fetching scheduled live sessions for {selectedDate === todayIstStr ? 'Today (IST)' : selectedDate}</p>
            </div>
          ) : liveError && liveItems.length === 0 ? (
            <div className="mm-tab-placeholder">
              <span className="material-symbols-outlined mm-tab-placeholder-icon">cloud_off</span>
              <h3>Live Schedule Unavailable</h3>
              <p>{liveError}</p>
              <button
                type="button"
                onClick={() => setLiveRefreshTick((t) => t + 1)}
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
          ) : liveItems.length > 0 ? (
            <div className="mm-batch-grid">
              {liveItems.map((item) => {
                const status = (item.status || '').toUpperCase();
                const isCancelled = status === 'CANCELED' || status === 'CANCELLED';
                const isEnded = status === 'COMPLETED' || status === 'ENDED';
                const isLive = status === 'LIVE' || status === 'LIVE_STREAMING';
                const isUpcoming = !isCancelled && !isEnded && !isLive;
                const safeUrl = isExactLecturePlayUrl(item.destinationUrl);
                const canOpen = (isLive || isEnded) && Boolean(safeUrl);

                const cardInner = (
                  <>
                    <div className="mm-batch-image-wrapper mm-live-image-wrapper">
                      <img
                        src={resolveBatchBannerUrl(item.image)}
                        alt={item.name}
                        className="mm-batch-image mm-live-image"
                        loading="lazy"
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          e.currentTarget.onerror = null;
                          e.currentTarget.src = '/noimage.png';
                        }}
                      />
                      {isLive && <span className="mm-live-badge-live">Live</span>}
                      {isEnded && <span className="mm-live-badge-completed">Ended</span>}
                      {isCancelled && <span className="mm-live-badge-upcoming">Cancelled</span>}
                      {isUpcoming && <span className="mm-live-badge-upcoming">Upcoming</span>}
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
                    <div className="mm-batch-content">
                      <h3>{item.name}</h3>
                      <div className="mm-batch-dates" style={{ fontSize: '11px', color: '#8f8fa0', flexDirection: 'column', gap: '3px', alignItems: 'flex-start' }}>
                        {(item.subjectName || item.teacherName) && (
                          <span>
                            {[item.subjectName, item.teacherName ? `By ${item.teacherName}` : '']
                              .filter(Boolean)
                              .join(' · ')}
                          </span>
                        )}
                        {(item.batchName || batch?.title) && (
                          <span>Batch: {item.batchName || batch?.title}</span>
                        )}
                        {item.date && <span>Scheduled: {formatDateTime(item.date)}</span>}
                      </div>
                      <div className="mm-batch-footer">
                        <div className="mm-batch-action">
                          <span className="material-symbols-outlined">
                            {isLive
                              ? 'sensors'
                              : isUpcoming
                              ? 'schedule'
                              : isCancelled
                              ? 'info'
                              : 'open_in_new'}
                          </span>
                          <span>
                            {canOpen
                              ? isLive
                                ? 'Join Live Lecture'
                                : 'Watch Lecture'
                              : isLive
                              ? 'Live session starting soon'
                              : isCancelled
                              ? 'Class Cancelled'
                              : isUpcoming
                              ? 'Lecture not started yet'
                              : 'Session URL unavailable'}
                          </span>
                        </div>
                        <span className="material-symbols-outlined mm-batch-arrow">
                          {canOpen ? 'arrow_forward' : 'hourglass_top'}
                        </span>
                      </div>
                    </div>
                  </>
                );

                if (canOpen && safeUrl) {
                  return (
                    <article
                      key={item.id}
                      className="mm-batch-card"
                      role="button"
                      tabIndex={0}
                      onClick={() => {
                        const match = safeUrl.match(/^\/api\/lectures\/([^/?#]+)\/open/i);
                        const lectureId = match?.[1] ? decodeURIComponent(match[1]) : item.id;
                        setActiveLiveLecture({
                          id: lectureId,
                          name: item.name,
                          teacherName: item.teacherName,
                          duration: item.duration,
                          image: item.image,
                          destinationUrl: item.destinationUrl,
                          batchId: item.batchId || batchId,
                        });
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          const match = safeUrl.match(/^\/api\/lectures\/([^/?#]+)\/open/i);
                          const lectureId = match?.[1] ? decodeURIComponent(match[1]) : item.id;
                          setActiveLiveLecture({
                            id: lectureId,
                            name: item.name,
                            teacherName: item.teacherName,
                            duration: item.duration,
                            image: item.image,
                            destinationUrl: item.destinationUrl,
                            batchId: item.batchId || batchId,
                          });
                        }
                      }}
                    >
                      {cardInner}
                    </article>
                  );
                }

                return (
                  <article
                    key={item.id}
                    className="mm-batch-card"
                    onClick={() => {
                      if (isCancelled) setToast('This live session was cancelled.');
                      else if (isLive) setToast('Live stream URL is not available yet.');
                      else if (isUpcoming) setToast('Lecture not started yet.');
                      else setToast('Exact lecture URL is not available for this session.');
                    }}
                  >
                    {cardInner}
                  </article>
                );
              })}
            </div>
          ) : timetableImages.length > 0 ? null : (
            <div className="mm-tab-placeholder">
              <span className="material-symbols-outlined mm-tab-placeholder-icon">sensors_off</span>
              <h3>No Live Classes On {selectedDate === todayIstStr ? 'Today' : selectedDate}</h3>
              <p>
                {selectedDate === todayIstStr
                  ? 'No live classes are scheduled for today in this batch.'
                  : 'No live schedule recorded for this date.'}
              </p>
            </div>
          )}

          {timetableImages.length > 0 && (
            <div className="mm-timetable-section">
              <div className="mm-timetable-header">
                <span className="material-symbols-outlined" style={{ fontSize: '18px' }}>
                  calendar_view_week
                </span>
                <span>Official Batch Time Table</span>
              </div>
              <div className="mm-timetable-grid">
                {timetableImages.map((rawImg, idx) => {
                  const safeImg = isSafeExternalUrl(rawImg);
                  if (!safeImg) return null;
                  return (
                    <a
                      key={`${safeImg}_${idx}`}
                      href={safeImg}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mm-timetable-card"
                    >
                      <img
                        src={safeImg}
                        alt={`Time Table ${idx + 1}`}
                        className="mm-timetable-img"
                        loading="lazy"
                        referrerPolicy="no-referrer"
                      />
                    </a>
                  );
                })}
              </div>
            </div>
          )}
        </section>
      )}

      <VideoPlayerModal lecture={activeLiveLecture} onClose={() => setActiveLiveLecture(null)} />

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
