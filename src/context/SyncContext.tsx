import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

interface SyncContextValue {
  dataUpdatedTick: number;
}

const SyncContext = createContext<SyncContextValue>({
  dataUpdatedTick: 0,
});

export function SyncProvider({ children }: { children: ReactNode }) {
  const [dataUpdatedTick, setDataUpdatedTick] = useState<number>(0);
  const lastSeenRevisionRef = useRef<number | null>(null);
  const mountedRef = useRef(true);

  const checkRevision = useCallback(async () => {
    if (document.visibilityState === 'hidden') return;
    try {
      const res = await fetch('/api/sync/revision');
      if (!res.ok) return;
      const json = await res.json();
      const rev = Number(json?.revision);
      if (!mountedRef.current || !Number.isFinite(rev)) return;

      if (lastSeenRevisionRef.current === null) {
        lastSeenRevisionRef.current = rev;
      } else if (rev > lastSeenRevisionRef.current) {
        lastSeenRevisionRef.current = rev;
        setDataUpdatedTick((t) => t + 1);
      }
    } catch {
      // Silent background check; ignore transient errors
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    checkRevision();

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        checkRevision();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    const timer = window.setInterval(checkRevision, 10000);

    return () => {
      mountedRef.current = false;
      document.removeEventListener('visibilitychange', handleVisibility);
      window.clearInterval(timer);
    };
  }, [checkRevision]);

  return (
    <SyncContext.Provider value={{ dataUpdatedTick }}>
      {children}
    </SyncContext.Provider>
  );
}

export function useSync(): SyncContextValue {
  return useContext(SyncContext);
}
