import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import * as dashjs from 'dashjs';

export interface PlayerLectureInput {
  id: string;
  name: string;
  teacherName?: string;
  duration?: string;
  image?: string;
  destinationUrl?: string;
  batchId?: string;
  subjectId?: string;
  chapterId?: string;
  videoId?: string;
}

interface QualityOption {
  id: string;
  label: string;
  mode: 'hls-level' | 'url';
  levelIndex?: number;
  url?: string;
}

interface PlayInfoPayload {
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

interface VideoPlayerModalProps {
  lecture: PlayerLectureInput | null;
  onClose: () => void;
}

type FullscreenDocument = Document & {
  webkitFullscreenElement?: Element | null;
  mozFullScreenElement?: Element | null;
  msFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
  mozCancelFullScreen?: () => Promise<void> | void;
  msExitFullscreen?: () => Promise<void> | void;
  webkitFullscreenEnabled?: boolean;
};

type FullscreenElement = HTMLDivElement & {
  webkitRequestFullscreen?: () => Promise<void> | void;
  mozRequestFullScreen?: () => Promise<void> | void;
  msRequestFullscreen?: () => Promise<void> | void;
};

type FullscreenVideoElement = HTMLVideoElement & {
  webkitEnterFullscreen?: () => void;
  webkitExitFullscreen?: () => void;
};

function getNativeFullscreenElement(): Element | null {
  const doc = document as FullscreenDocument;
  return (
    doc.fullscreenElement ||
    doc.webkitFullscreenElement ||
    doc.mozFullScreenElement ||
    doc.msFullscreenElement ||
    null
  );
}

async function exitNativeFullscreen(): Promise<boolean> {
  const doc = document as FullscreenDocument;
  try {
    if (typeof doc.exitFullscreen === 'function') {
      await doc.exitFullscreen();
      return true;
    }
    if (typeof doc.webkitExitFullscreen === 'function') {
      await doc.webkitExitFullscreen();
      return true;
    }
    if (typeof doc.mozCancelFullScreen === 'function') {
      await doc.mozCancelFullScreen();
      return true;
    }
    if (typeof doc.msExitFullscreen === 'function') {
      await doc.msExitFullscreen();
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

function formatVideoTime(sec: number): string {
  if (!Number.isFinite(sec) || sec < 0) return '00:00';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function extractYoutubeEmbedId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    let candidate = '';
    if (host.includes('youtu.be')) {
      candidate = parsed.pathname.replace(/^\//, '').split('/')[0] || '';
    } else if (host.includes('youtube.com') || host.includes('youtube-nocookie.com')) {
      if (parsed.pathname.startsWith('/embed/')) {
        candidate = parsed.pathname.split('/')[2] || '';
      } else if (parsed.pathname.startsWith('/live/')) {
        candidate = parsed.pathname.split('/')[2] || '';
      } else {
        candidate = parsed.searchParams.get('v') || '';
      }
    }
    return /^[a-zA-Z0-9_-]{6,20}$/.test(candidate) ? candidate : null;
  } catch {
    return null;
  }
}

export default function VideoPlayerModal({ lecture, onClose }: VideoPlayerModalProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const dashRef = useRef<dashjs.MediaPlayerClass | null>(null);
  const hideControlsTimerRef = useRef<number | null>(null);
  const tapTimerRef = useRef<number | null>(null);
  const controlsVisibleRef = useRef(true);
  const lastPointerPosRef = useRef<{ x: number; y: number } | null>(null);
  const autoRevealedAtRef = useRef<number>(0);

  const [fetching, setFetching] = useState(false);
  const [buffering, setBuffering] = useState(false);
  const [playInfo, setPlayInfo] = useState<PlayInfoPayload | null>(null);
  const [activeUrl, setActiveUrl] = useState('');
  const [activeType, setActiveType] = useState<PlayInfoPayload['type']>('hls');
  const [errorMsg, setErrorMsg] = useState('');
  const [retrySeed, setRetrySeed] = useState(0);

  const [playing, setPlaying] = useState(false);
  const [ytPlaying, setYtPlaying] = useState(true);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedPct, setBufferedPct] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [isNativeFullscreen, setIsNativeFullscreen] = useState(false);
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);
  const [hlsLevels, setHlsLevels] = useState<Array<{ index: number; height: number }>>([]);
  const [selectedQualityId, setSelectedQualityId] = useState<string>('auto');
  const [seekOverlay, setSeekOverlay] = useState<string>('');
  const pendingResumeRef = useRef<{ time: number; shouldPlay: boolean } | null>(null);

  const effectiveFullscreen = isNativeFullscreen || pseudoFullscreen;

  const updateControlsVisible = useCallback((visible: boolean) => {
    controlsVisibleRef.current = visible;
    setControlsVisible(visible);
  }, []);

  const clearHideTimer = useCallback(() => {
    if (hideControlsTimerRef.current !== null) {
      window.clearTimeout(hideControlsTimerRef.current);
      hideControlsTimerRef.current = null;
    }
  }, []);

  const scheduleHideControls = useCallback(
    (isCurrentlyPlaying: boolean) => {
      clearHideTimer();
      if (!isCurrentlyPlaying) return;
      hideControlsTimerRef.current = window.setTimeout(() => {
        updateControlsVisible(false);
      }, 3500);
    },
    [clearHideTimer, updateControlsVisible]
  );

  const revealControls = useCallback(
    (isCurrentlyPlaying = playing) => {
      updateControlsVisible(true);
      scheduleHideControls(isCurrentlyPlaying);
    },
    [playing, scheduleHideControls, updateControlsVisible]
  );

  const destroyPlayers = useCallback(() => {
    if (hlsRef.current) {
      try {
        hlsRef.current.destroy();
      } catch {
        // Ignore cleanup errors
      }
      hlsRef.current = null;
    }
    if (dashRef.current) {
      try {
        dashRef.current.destroy();
      } catch {
        // Ignore cleanup errors
      }
      dashRef.current = null;
    }
    if (videoRef.current) {
      try {
        videoRef.current.pause();
        videoRef.current.removeAttribute('src');
        videoRef.current.load();
      } catch {
        // Ignore video reset errors
      }
    }
  }, []);

  const togglePlayPause = useCallback(() => {
    if (activeType === 'youtube') {
      const iframeWin = iframeRef.current?.contentWindow;
      if (iframeWin) {
        const nextPlay = !ytPlaying;
        iframeWin.postMessage(
          JSON.stringify({
            event: 'command',
            func: nextPlay ? 'playVideo' : 'pauseVideo',
            args: [],
          }),
          'https://www.youtube.com'
        );
        setYtPlaying(nextPlay);
      }
      return;
    }

    const v = videoRef.current;
    if (!v) return;
    if (v.paused || v.ended) {
      void v
        .play()
        .then(() => {
          setPlaying(true);
          revealControls(true);
        })
        .catch(() => {
          setPlaying(false);
          updateControlsVisible(true);
        });
    } else {
      v.pause();
      setPlaying(false);
      clearHideTimer();
      updateControlsVisible(true);
    }
  }, [activeType, ytPlaying, revealControls, clearHideTimer, updateControlsVisible]);

  const toggleFullscreen = useCallback(async () => {
    const el = containerRef.current as FullscreenElement | null;
    const videoEl = videoRef.current as FullscreenVideoElement | null;

    if (getNativeFullscreenElement()) {
      await exitNativeFullscreen();
      setIsNativeFullscreen(false);
      setPseudoFullscreen(false);
      revealControls();
      return;
    }

    if (pseudoFullscreen) {
      setPseudoFullscreen(false);
      revealControls();
      return;
    }

    const doc = document as FullscreenDocument;
    const fullscreenAllowed = doc.fullscreenEnabled ?? doc.webkitFullscreenEnabled ?? true;

    if (el && fullscreenAllowed) {
      try {
        if (typeof el.requestFullscreen === 'function') {
          await el.requestFullscreen();
          setIsNativeFullscreen(true);
          revealControls();
          return;
        }
        if (typeof el.webkitRequestFullscreen === 'function') {
          await el.webkitRequestFullscreen();
          setIsNativeFullscreen(true);
          revealControls();
          return;
        }
        if (typeof el.mozRequestFullScreen === 'function') {
          await el.mozRequestFullScreen();
          setIsNativeFullscreen(true);
          revealControls();
          return;
        }
        if (typeof el.msRequestFullscreen === 'function') {
          await el.msRequestFullscreen();
          setIsNativeFullscreen(true);
          revealControls();
          return;
        }
      } catch {
        // Fall through to mobile/graceful fallback below
      }
    }

    // iOS Safari fallback if native element fullscreen was rejected and video element supports native fullscreen
    if (
      activeType !== 'youtube' &&
      videoEl &&
      typeof videoEl.webkitEnterFullscreen === 'function' &&
      /iP(hone|ad|od)/i.test(navigator.userAgent)
    ) {
      try {
        videoEl.webkitEnterFullscreen();
        revealControls();
        return;
      } catch {
        // Fall back to viewport pseudo-fullscreen
      }
    }

    // Graceful viewport fullscreen fallback (works across iframes, desktop, and mobile)
    setPseudoFullscreen(true);
    revealControls();
  }, [pseudoFullscreen, activeType, revealControls]);

  useEffect(() => {
    if (!lecture) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKeyDown = (e: KeyboardEvent) => {
      const targetTag = (e.target as HTMLElement | null)?.tagName?.toLowerCase() || '';
      const isInputFocused = targetTag === 'input' || targetTag === 'select' || targetTag === 'textarea';

      if (e.key === 'Escape') {
        if (getNativeFullscreenElement()) {
          void exitNativeFullscreen().then(() => {
            setIsNativeFullscreen(false);
            setPseudoFullscreen(false);
          });
        } else if (pseudoFullscreen) {
          setPseudoFullscreen(false);
        } else {
          onClose();
        }
        return;
      }

      if (isInputFocused) return;

      if (e.key === ' ' || e.key.toLowerCase() === 'k') {
        e.preventDefault();
        togglePlayPause();
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        void toggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [lecture, pseudoFullscreen, onClose, togglePlayPause, toggleFullscreen]);

  useEffect(() => {
    const onFsChange = () => {
      setIsNativeFullscreen(Boolean(getNativeFullscreenElement()));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    document.addEventListener('webkitfullscreenchange', onFsChange);
    document.addEventListener('mozfullscreenchange', onFsChange);
    document.addEventListener('MSFullscreenChange', onFsChange);
    return () => {
      document.removeEventListener('fullscreenchange', onFsChange);
      document.removeEventListener('webkitfullscreenchange', onFsChange);
      document.removeEventListener('mozfullscreenchange', onFsChange);
      document.removeEventListener('MSFullscreenChange', onFsChange);
    };
  }, []);

  useEffect(() => {
    const onYtMessage = (event: MessageEvent) => {
      if (!String(event.origin || '').includes('youtube.com')) return;
      try {
        const parsed = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
        if (parsed?.event === 'onStateChange' && typeof parsed.info === 'number') {
          if (parsed.info === 1) setYtPlaying(true);
          if (parsed.info === 2 || parsed.info === 0) setYtPlaying(false);
        } else if (parsed?.event === 'infoDelivery' && typeof parsed.info?.playerState === 'number') {
          if (parsed.info.playerState === 1) setYtPlaying(true);
          if (parsed.info.playerState === 2 || parsed.info.playerState === 0) setYtPlaying(false);
        }
      } catch {
        // Ignore non-JSON iframe messages
      }
    };
    window.addEventListener('message', onYtMessage);

    return () => {
      window.removeEventListener('message', onYtMessage);
      clearHideTimer();
      if (tapTimerRef.current !== null) {
        window.clearTimeout(tapTimerRef.current);
      }
    };
  }, [clearHideTimer]);

  // Resolve playback URL from backend on lecture change / retry
  useEffect(() => {
    if (!lecture) {
      destroyPlayers();
      setPlayInfo(null);
      setActiveUrl('');
      setErrorMsg('');
      setPseudoFullscreen(false);
      setIsNativeFullscreen(false);
      updateControlsVisible(true);
      clearHideTimer();
      return;
    }

    const controller = new AbortController();
    setFetching(true);
    setErrorMsg('');
    setPlayInfo(null);
    setActiveUrl('');
    setHlsLevels([]);
    setSelectedQualityId('auto');
    setCurrentTime(0);
    setDuration(0);
    setBufferedPct(0);
    setPlaying(false);
    setYtPlaying(true);
    updateControlsVisible(true);
    pendingResumeRef.current = null;

    (async () => {
      try {
        const params = new URLSearchParams();
        if (lecture.batchId) params.set('batchId', lecture.batchId);
        if (lecture.subjectId) params.set('subjectId', lecture.subjectId);
        if (lecture.chapterId) params.set('chapterId', lecture.chapterId);
        if (lecture.videoId) params.set('videoId', lecture.videoId);
        const qs = params.toString();
        const res = await fetch(
          `/api/lectures/${encodeURIComponent(lecture.id)}/play-info${qs ? `?${qs}` : ''}`,
          {
            cache: 'no-store',
            signal: controller.signal,
          }
        );
        const json = await res.json().catch(() => null);
        if (controller.signal.aborted) return;

        const info: PlayInfoPayload | undefined = json?.data;
        if (info && info.available && info.streamUrl) {
          setPlayInfo(info);
          setActiveUrl(info.streamUrl);
          setActiveType(info.type);
          return;
        }

        // Fallback if destinationUrl is already a direct external HTTP(S) stream URL
        const dest = (lecture.destinationUrl || '').trim();
        if (/^https?:\/\//i.test(dest) && !dest.includes('nt.nextmateofficial.xyz')) {
          const lower = dest.toLowerCase();
          const detectedType: PlayInfoPayload['type'] =
            lower.includes('youtube.com') || lower.includes('youtu.be')
              ? 'youtube'
              : lower.includes('.mpd')
              ? 'dash'
              : /\.(mp4|webm|mov|m4v)(\?|$)/.test(lower)
              ? 'mp4'
              : 'hls';
          setPlayInfo({
            available: true,
            type: detectedType,
            title: lecture.name,
            teacherName: lecture.teacherName || '',
            duration: lecture.duration || '',
            thumbnail: lecture.image || '/noimage.png',
            streamUrl: dest,
            qualities: [],
          });
          setActiveUrl(dest);
          setActiveType(detectedType);
          return;
        }

        setErrorMsg(info?.reason || 'Playback URL is locked or unavailable from Next Toppers.');
      } catch (err: any) {
        if (err?.name !== 'AbortError') {
          setErrorMsg('Failed to load lecture stream. Please try again.');
        }
      } finally {
        if (!controller.signal.aborted) {
          setFetching(false);
        }
      }
    })();

    return () => {
      controller.abort();
      destroyPlayers();
    };
  }, [lecture, retrySeed, destroyPlayers, clearHideTimer]);

  // Mount video player engine whenever activeUrl/activeType changes
  useEffect(() => {
    const videoEl = videoRef.current;
    if (!activeUrl || activeType === 'youtube' || activeType === 'unavailable' || activeType === 'pdf') {
      return;
    }
    if (!videoEl) return;

    destroyPlayers();
    setBuffering(true);
    setErrorMsg('');

    const applyPendingResume = () => {
      const pending = pendingResumeRef.current;
      if (pending && videoEl) {
        try {
          if (pending.time > 0) videoEl.currentTime = pending.time;
          if (pending.shouldPlay) {
            void videoEl.play().catch(() => {
              updateControlsVisible(true);
            });
          }
        } catch {
          // Ignore seek errors before ready
        }
        pendingResumeRef.current = null;
      } else {
        void videoEl.play().catch(() => {
          setPlaying(false);
          updateControlsVisible(true);
        });
      }
    };

    if (activeType === 'hls') {
      if (Hls.isSupported()) {
        const hls = new Hls({
          enableWorker: true,
          lowLatencyMode: false,
        });
        hlsRef.current = hls;
        hls.on(Hls.Events.MANIFEST_PARSED, (_evt, data) => {
          const levels = (data.levels || [])
            .map((lvl, index) => ({ index, height: Number(lvl.height || 0) }))
            .filter((lvl) => lvl.height > 0)
            .sort((a, b) => b.height - a.height);
          setHlsLevels(levels);
          setBuffering(false);
          applyPendingResume();
        });
        hls.on(Hls.Events.ERROR, (_evt, data) => {
          if (!data.fatal) return;
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            hls.startLoad();
            return;
          }
          if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
            hls.recoverMediaError();
            return;
          }
          if (playInfo && playInfo.qualities.length > 0) {
            const fallbackQ = playInfo.qualities[0];
            setActiveType('mp4');
            setActiveUrl(fallbackQ.url);
            setSelectedQualityId(`url:${fallbackQ.url}`);
            return;
          }
          setErrorMsg('Stream playback error occurred. Please retry or select another quality.');
          setBuffering(false);
        });
        hls.loadSource(activeUrl);
        hls.attachMedia(videoEl);
      } else if (videoEl.canPlayType('application/vnd.apple.mpegurl')) {
        videoEl.src = activeUrl;
        videoEl.addEventListener('loadedmetadata', applyPendingResume, { once: true });
      } else if (playInfo && playInfo.qualities.length > 0) {
        const fallbackQ = playInfo.qualities[0];
        setActiveType('mp4');
        setActiveUrl(fallbackQ.url);
        setSelectedQualityId(`url:${fallbackQ.url}`);
      } else {
        setErrorMsg('Your browser does not support HLS video playback.');
      }
      return () => destroyPlayers();
    }

    if (activeType === 'dash') {
      try {
        const player = dashjs.MediaPlayer().create();
        dashRef.current = player;
        if (playInfo?.clearKeySecret) {
          const key = btoa(playInfo.clearKeySecret).replace(/=/g, '');
          player.setProtectionData({
            'org.w3.clearkey': {
              clearkeys: {
                [key]: key,
              },
            },
          });
        }
        player.on(dashjs.MediaPlayer.events.STREAM_INITIALIZED, () => {
          setBuffering(false);
          applyPendingResume();
        });
        player.on(dashjs.MediaPlayer.events.ERROR, () => {
          if (playInfo && playInfo.qualities.length > 0) {
            const fallbackQ = playInfo.qualities[0];
            setActiveType('mp4');
            setActiveUrl(fallbackQ.url);
            setSelectedQualityId(`url:${fallbackQ.url}`);
            return;
          }
          setErrorMsg('Encrypted DASH playback failed. Please try another quality or retry.');
          setBuffering(false);
        });
        player.initialize(videoEl, activeUrl, true);
      } catch {
        setErrorMsg('Unable to initialize DASH video player.');
        setBuffering(false);
      }
      return () => destroyPlayers();
    }

    // Native MP4 / VOD
    videoEl.src = activeUrl;
    videoEl.addEventListener('loadedmetadata', applyPendingResume, { once: true });

    return () => destroyPlayers();
  }, [activeUrl, activeType, destroyPlayers, playInfo, updateControlsVisible]);

  useEffect(() => {
    if (videoRef.current) {
      videoRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, activeUrl]);

  const qualityOptions = useMemo<QualityOption[]>(() => {
    const opts: QualityOption[] = [{ id: 'auto', label: 'Auto', mode: 'hls-level', levelIndex: -1 }];
    if (playInfo?.type === 'hls' && hlsLevels.length > 0 && activeType === 'hls') {
      const seen = new Set<number>();
      for (const lvl of hlsLevels) {
        if (seen.has(lvl.height)) continue;
        seen.add(lvl.height);
        opts.push({
          id: `hls:${lvl.index}`,
          label: `${lvl.height}p`,
          mode: 'hls-level',
          levelIndex: lvl.index,
        });
      }
    }
    if (playInfo?.qualities?.length) {
      for (const q of playInfo.qualities) {
        opts.push({
          id: `url:${q.url}`,
          label: q.title,
          mode: 'url',
          url: q.url,
        });
      }
    }
    return opts;
  }, [playInfo, hlsLevels, activeType]);

  const handleQualityChange = (optionId: string) => {
    setSelectedQualityId(optionId);
    revealControls();
    const chosen = qualityOptions.find((o) => o.id === optionId);
    if (!chosen || !playInfo) return;

    if (chosen.id === 'auto') {
      if (activeType === 'hls' && hlsRef.current) {
        hlsRef.current.currentLevel = -1;
      } else {
        pendingResumeRef.current = {
          time: videoRef.current?.currentTime || 0,
          shouldPlay: !videoRef.current?.paused,
        };
        setActiveType(playInfo.type);
        setActiveUrl(playInfo.streamUrl);
      }
      return;
    }

    if (chosen.mode === 'hls-level' && typeof chosen.levelIndex === 'number' && hlsRef.current) {
      hlsRef.current.currentLevel = chosen.levelIndex;
      return;
    }

    if (chosen.mode === 'url' && chosen.url) {
      pendingResumeRef.current = {
        time: videoRef.current?.currentTime || 0,
        shouldPlay: !videoRef.current?.paused,
      };
      setActiveType('mp4');
      setActiveUrl(chosen.url);
    }
  };

  const seekBy = (deltaSeconds: number) => {
    const v = videoRef.current;
    if (!v) return;
    const next = Math.min(Math.max(0, v.currentTime + deltaSeconds), v.duration || Infinity);
    v.currentTime = next;
    setCurrentTime(next);
    setSeekOverlay(deltaSeconds > 0 ? `+${deltaSeconds}s` : `${deltaSeconds}s`);
    revealControls();
    window.setTimeout(() => setSeekOverlay(''), 600);
  };

  const handleVideoSurfaceClick = () => {
    if (tapTimerRef.current !== null) {
      window.clearTimeout(tapTimerRef.current);
      tapTimerRef.current = null;
      return;
    }
    tapTimerRef.current = window.setTimeout(() => {
      tapTimerRef.current = null;
      if (Date.now() - autoRevealedAtRef.current < 350) {
        autoRevealedAtRef.current = 0;
        revealControls(playing);
        return;
      }
      const next = !controlsVisibleRef.current;
      updateControlsVisible(next);
      if (next) {
        scheduleHideControls(playing);
      } else {
        clearHideTimer();
      }
    }, 200);
  };

  const handleVideoDoubleClick = (clientX: number, rect: DOMRect) => {
    if (tapTimerRef.current !== null) {
      window.clearTimeout(tapTimerRef.current);
      tapTimerRef.current = null;
    }
    const isLeft = clientX - rect.left < rect.width / 2;
    seekBy(isLeft ? -5 : 5);
  };

  const toggleMute = () => {
    const v = videoRef.current;
    if (!v) return;
    const next = !v.muted;
    v.muted = next;
    setMuted(next);
    revealControls();
  };

  const handleVolumeChange = (nextVol: number) => {
    const v = videoRef.current;
    setVolume(nextVol);
    if (v) {
      v.volume = nextVol;
      v.muted = nextVol === 0;
      setMuted(nextVol === 0);
    }
    revealControls();
  };

  if (!lecture) return null;

  const ytEmbedId = activeType === 'youtube' && activeUrl ? extractYoutubeEmbedId(activeUrl) : null;
  const displayTitle = playInfo?.title || lecture.name;
  const displayTeacher = playInfo?.teacherName || lecture.teacherName || '';
  const showOverlayControls = controlsVisible || !playing;
  const isHtml5VideoReady = !fetching && !errorMsg && activeType !== 'youtube' && Boolean(activeUrl);
  const isYoutubeReady = !fetching && !errorMsg && activeType === 'youtube' && Boolean(ytEmbedId);

  return (
    <div
      className={`mm-player-overlay ${effectiveFullscreen ? 'mm-player-overlay-fs' : ''}`}
      onClick={(e) => {
        if (e.target === e.currentTarget && !effectiveFullscreen) onClose();
      }}
      role="dialog"
      aria-modal="true"
      aria-label={displayTitle}
    >
      <div
        className={`mm-player-modal ${effectiveFullscreen ? 'mm-player-modal-fullscreen' : ''}`}
        ref={containerRef}
        onPointerMove={(e) => {
          if (e.pointerType !== 'mouse' || !isHtml5VideoReady || !playing) return;
          const prev = lastPointerPosRef.current;
          lastPointerPosRef.current = { x: e.clientX, y: e.clientY };
          if (prev && Math.hypot(e.clientX - prev.x, e.clientY - prev.y) < 4) {
            return;
          }
          if (!controlsVisibleRef.current) {
            autoRevealedAtRef.current = Date.now();
          }
          revealControls(true);
        }}
      >
        <div
          className={`mm-player-topbar ${
            effectiveFullscreen && isHtml5VideoReady && !showOverlayControls ? 'mm-player-topbar-hidden' : ''
          }`}
        >
          <div className="mm-player-title-wrap">
            <span className="material-symbols-outlined mm-player-title-icon">play_circle</span>
            <div style={{ minWidth: 0 }}>
              <h3 className="mm-player-title">{displayTitle}</h3>
              {displayTeacher && <span className="mm-player-subtitle">{displayTeacher}</span>}
            </div>
          </div>
          <button
            type="button"
            className="mm-player-close-btn"
            onClick={() => {
              if (getNativeFullscreenElement()) {
                void exitNativeFullscreen().then(() => {
                  setIsNativeFullscreen(false);
                  setPseudoFullscreen(false);
                  onClose();
                });
              } else {
                onClose();
              }
            }}
            aria-label="Close Video Player"
          >
            <span className="material-symbols-outlined">close</span>
          </button>
        </div>

        <div className={`mm-player-stage ${effectiveFullscreen ? 'mm-player-stage-fullscreen' : ''}`}>
          {fetching ? (
            <div className="mm-player-state">
              <span className="material-symbols-outlined mm-spin" style={{ fontSize: '40px', color: '#bec2ff' }}>
                progress_activity
              </span>
              <p>Loading authorized video stream...</p>
            </div>
          ) : errorMsg ? (
            <div className="mm-player-state">
              <span className="material-symbols-outlined" style={{ fontSize: '42px', color: '#ffdb3c' }}>
                lock_clock
              </span>
              <h4>Playback Unavailable</h4>
              <p>{errorMsg}</p>
              <button
                type="button"
                className="mm-btn-primary"
                onClick={() => setRetrySeed((s) => s + 1)}
              >
                <span className="material-symbols-outlined" style={{ fontSize: '18px' }}>
                  refresh
                </span>
                <span>Retry Stream</span>
              </button>
            </div>
          ) : isYoutubeReady ? (
            <iframe
              ref={iframeRef}
              className="mm-player-iframe"
              src={`https://www.youtube.com/embed/${ytEmbedId}?autoplay=1&rel=0&controls=1&playsinline=1&enablejsapi=1`}
              title={displayTitle}
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; fullscreen"
              allowFullScreen
              onLoad={() => {
                iframeRef.current?.contentWindow?.postMessage(
                  JSON.stringify({ event: 'listening' }),
                  'https://www.youtube.com'
                );
              }}
            />
          ) : (
            <div
              className="mm-player-video-wrap"
              onClick={handleVideoSurfaceClick}
              onDoubleClick={(e) => {
                handleVideoDoubleClick(e.clientX, e.currentTarget.getBoundingClientRect());
              }}
            >
              <video
                ref={videoRef}
                className="mm-player-video"
                poster={playInfo?.thumbnail || lecture.image || undefined}
                playsInline
                onPlay={() => {
                  setPlaying(true);
                  setBuffering(false);
                  scheduleHideControls(true);
                }}
                onPause={() => {
                  setPlaying(false);
                  clearHideTimer();
                  updateControlsVisible(true);
                }}
                onEnded={() => {
                  setPlaying(false);
                  clearHideTimer();
                  updateControlsVisible(true);
                }}
                onWaiting={() => setBuffering(true)}
                onCanPlay={() => setBuffering(false)}
                onLoadedMetadata={(e) => {
                  const v = e.currentTarget;
                  if (Number.isFinite(v.duration)) setDuration(v.duration);
                }}
                onTimeUpdate={(e) => {
                  const v = e.currentTarget;
                  setCurrentTime(v.currentTime || 0);
                  if (Number.isFinite(v.duration) && v.duration > 0) {
                    setDuration(v.duration);
                    if (v.buffered.length > 0) {
                      const end = v.buffered.end(v.buffered.length - 1);
                      setBufferedPct(Math.min(100, (end / v.duration) * 100));
                    }
                  }
                }}
                onError={() => {
                  if (activeType === 'mp4' && playInfo && playInfo.qualities.length > 1) {
                    const currentIdx = playInfo.qualities.findIndex((q) => q.url === activeUrl);
                    const nextQ = playInfo.qualities[currentIdx + 1];
                    if (nextQ) {
                      setActiveUrl(nextQ.url);
                      setSelectedQualityId(`url:${nextQ.url}`);
                      return;
                    }
                  }
                  if (!errorMsg && activeUrl) {
                    setBuffering(false);
                  }
                }}
              />

              {buffering && (
                <div className="mm-player-buffer-badge">
                  <span className="material-symbols-outlined mm-spin" style={{ fontSize: '34px', color: '#ffdb3c' }}>
                    progress_activity
                  </span>
                </div>
              )}

              {seekOverlay && <div className="mm-player-seek-badge">{seekOverlay}</div>}

              {isHtml5VideoReady && (
                <button
                  type="button"
                  className={`mm-player-center-play ${
                    showOverlayControls && !buffering ? 'mm-player-center-play-visible' : ''
                  }`}
                  onClick={(e) => {
                    e.stopPropagation();
                    togglePlayPause();
                  }}
                  aria-label={playing ? 'Pause video' : 'Play video'}
                  title={playing ? 'Pause' : 'Play'}
                >
                  <span className="material-symbols-outlined">
                    {playing ? 'pause' : 'play_arrow'}
                  </span>
                </button>
              )}

              {isHtml5VideoReady && (
                <div
                  className={`mm-player-controls mm-player-controls-overlay ${
                    showOverlayControls ? 'mm-player-controls-visible' : 'mm-player-controls-hidden'
                  }`}
                  onClick={(e) => e.stopPropagation()}
                  onDoubleClick={(e) => e.stopPropagation()}
                >
                  <div className="mm-player-progress-row">
                    <div className="mm-player-progress-track">
                      <div className="mm-player-progress-buffered" style={{ width: `${bufferedPct}%` }} />
                      <input
                        type="range"
                        min={0}
                        max={duration || 100}
                        step={0.5}
                        value={Math.min(currentTime, duration || 100)}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          if (videoRef.current) videoRef.current.currentTime = val;
                          setCurrentTime(val);
                          revealControls();
                        }}
                        className="mm-player-range"
                        aria-label="Seek video"
                      />
                    </div>
                  </div>

                  <div className="mm-player-btn-row">
                    <div className="mm-player-controls-left">
                      <button
                        type="button"
                        className="mm-player-ctrl-btn mm-player-playpause-btn"
                        onClick={togglePlayPause}
                        aria-label={playing ? 'Pause' : 'Play'}
                        title={playing ? 'Pause' : 'Play'}
                      >
                        <span className="material-symbols-outlined">{playing ? 'pause' : 'play_arrow'}</span>
                      </button>
                      <button
                        type="button"
                        className="mm-player-ctrl-btn"
                        onClick={() => seekBy(-5)}
                        aria-label="Rewind 5 seconds"
                        title="-5s"
                      >
                        <span className="material-symbols-outlined">replay_5</span>
                      </button>
                      <button
                        type="button"
                        className="mm-player-ctrl-btn"
                        onClick={() => seekBy(5)}
                        aria-label="Forward 5 seconds"
                        title="+5s"
                      >
                        <span className="material-symbols-outlined">forward_5</span>
                      </button>
                      <span className="mm-player-time">
                        {formatVideoTime(currentTime)} / {formatVideoTime(duration)}
                      </span>
                    </div>

                    <div className="mm-player-controls-right">
                      <div className="mm-player-vol-group">
                        <button
                          type="button"
                          className="mm-player-ctrl-btn"
                          onClick={toggleMute}
                          aria-label={muted ? 'Unmute' : 'Mute'}
                          title={muted ? 'Unmute' : 'Mute'}
                        >
                          <span className="material-symbols-outlined">
                            {muted || volume === 0 ? 'volume_off' : 'volume_up'}
                          </span>
                        </button>
                        <input
                          type="range"
                          min={0}
                          max={1}
                          step={0.05}
                          value={muted ? 0 : volume}
                          onChange={(e) => handleVolumeChange(Number(e.target.value))}
                          className="mm-player-vol-slider"
                          aria-label="Volume"
                        />
                      </div>

                      <select
                        className="mm-player-select"
                        value={playbackRate}
                        onChange={(e) => {
                          setPlaybackRate(Number(e.target.value));
                          revealControls();
                        }}
                        aria-label="Playback speed"
                      >
                        <option value={0.75}>0.75x</option>
                        <option value={1}>1x</option>
                        <option value={1.25}>1.25x</option>
                        <option value={1.5}>1.5x</option>
                        <option value={2}>2x</option>
                      </select>

                      {qualityOptions.length > 1 && (
                        <select
                          className="mm-player-select"
                          value={selectedQualityId}
                          onChange={(e) => handleQualityChange(e.target.value)}
                          aria-label="Video quality"
                        >
                          {qualityOptions.map((q) => (
                            <option key={q.id} value={q.id}>
                              {q.label}
                            </option>
                          ))}
                        </select>
                      )}

                      <button
                        type="button"
                        className="mm-player-ctrl-btn mm-player-fullscreen-btn"
                        onClick={() => void toggleFullscreen()}
                        aria-label={effectiveFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
                        title={effectiveFullscreen ? 'Exit Fullscreen (Esc)' : 'Fullscreen (F)'}
                      >
                        <span className="material-symbols-outlined">
                          {effectiveFullscreen ? 'fullscreen_exit' : 'fullscreen'}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>

        {isYoutubeReady && (
          <div className="mm-player-controls mm-player-controls-docked">
            <div className="mm-player-btn-row">
              <div className="mm-player-controls-left">
                <button
                  type="button"
                  className="mm-player-ctrl-btn mm-player-playpause-btn"
                  onClick={togglePlayPause}
                  aria-label={ytPlaying ? 'Pause' : 'Play'}
                  title={ytPlaying ? 'Pause' : 'Play'}
                >
                  <span className="material-symbols-outlined">{ytPlaying ? 'pause' : 'play_arrow'}</span>
                </button>
                <span className="mm-player-time">Player controls enabled</span>
              </div>
              <div className="mm-player-controls-right">
                <button
                  type="button"
                  className="mm-player-ctrl-btn mm-player-fullscreen-btn"
                  onClick={() => void toggleFullscreen()}
                  aria-label={effectiveFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}
                  title={effectiveFullscreen ? 'Exit Fullscreen (Esc)' : 'Fullscreen (F)'}
                >
                  <span className="material-symbols-outlined">
                    {effectiveFullscreen ? 'fullscreen_exit' : 'fullscreen'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
