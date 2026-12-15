import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchNewTrains, mergeWithLastSeen } from '../lib/newTrains.js';

// Poll MARTA's tracker for the new trains. 15s matches how often the feed
// itself moves (updates arrive every ~10–40s) without hammering a backend we
// don't own. Polling pauses while the tab is hidden and refreshes immediately
// when it comes back, so a phone left in a pocket costs nothing. Trains that
// drop out of the feed are kept, marked `missing`, by mergeWithLastSeen; that
// memory lives only in this hook (nothing is written to browser storage), as
// does the list of runs that recently reported new cars (rememberNewCarRuns).
export const POLL_MS = 15_000;

/**
 * @returns {{
 *   trains: Array<object> | null,  // live + recently missing; null until the first load
 *   error: string | null,          // latest failure; cleared on success
 *   checkedAt: number | null,      // epoch ms of the latest successful poll
 *   loading: boolean,
 *   refresh: () => void,
 * }}
 */
export function useNewTrains(intervalMs = POLL_MS) {
  const [trains, setTrains] = useState(null);
  const [error, setError] = useState(null);
  const [checkedAt, setCheckedAt] = useState(null);
  const [loading, setLoading] = useState(false);
  const inflight = useRef(null);
  // Runs that recently reported new cars, so a blank car list doesn't drop them.
  const newCarRuns = useRef(new Map());

  const load = useCallback(async () => {
    inflight.current?.abort();
    const ctrl = new AbortController();
    inflight.current = ctrl;
    setLoading(true);
    try {
      const next = await fetchNewTrains({ signal: ctrl.signal, newCarRuns: newCarRuns.current });
      if (ctrl.signal.aborted) return;
      setTrains((prev) => mergeWithLastSeen(prev, next, Date.now()));
      setError(null);
      setCheckedAt(Date.now());
    } catch (e) {
      if (ctrl.signal.aborted) return;
      setError(e?.message || 'Could not reach the MARTA tracker');
    } finally {
      if (inflight.current === ctrl) {
        inflight.current = null;
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    let timer = null;
    const schedule = () => {
      clearInterval(timer);
      timer = setInterval(() => {
        if (!document.hidden) load();
      }, intervalMs);
    };
    const onVisible = () => {
      if (!document.hidden) {
        load();
        schedule();
      }
    };
    load();
    schedule();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      inflight.current?.abort();
    };
  }, [load, intervalMs]);

  return { trains, error, checkedAt, loading, refresh: load };
}
