import { useCallback, useEffect, useRef, useState } from 'react';

// Debounced, serialized autosave.
//
//   idle ──schedule──▶ saving ──latest save resolves──────────▶ saved
//                        │    ──latest save throws / returns false──▶ error
//
// A save returns `false` when the edit can't be sent (e.g. an invalid
// handicap): the status goes to error without calling onError.
//
// Each schedule() bumps a generation. After the debounce the job joins ONE
// serial queue, so two saves never write at the same time, and only the job
// of the latest generation may set the status (or report its error): an
// older save that finishes last can't overwrite "saving" / "saved" with its
// own stale outcome.
//
// On unmount nothing more is set. A pending (not yet fired) save is dropped,
// or with `flushOnUnmount` it is sent at once.
export const AUTOSAVE_STATUS = Object.freeze({
  IDLE: 'idle', SAVING: 'saving', SAVED: 'saved', ERROR: 'error',
});

export default function useAutosave({ delay = 400, flushOnUnmount = false } = {}) {
  const [status, setStatus] = useState(AUTOSAVE_STATUS.IDLE);
  const genRef = useRef(0);
  const timerRef = useRef(null);
  const pendingRef = useRef(null);
  const queueRef = useRef(Promise.resolve());
  const mountedRef = useRef(true);

  const enqueue = useCallback((job) => {
    const run = queueRef.current.then(async () => {
      const latest = () => mountedRef.current && job.gen === genRef.current;
      try {
        const result = await job.save();
        if (latest()) setStatus(result === false ? AUTOSAVE_STATUS.ERROR : AUTOSAVE_STATUS.SAVED);
      } catch (err) {
        if (latest()) {
          setStatus(AUTOSAVE_STATUS.ERROR);
          job.onError?.(err);
        }
      }
    });
    queueRef.current = run;
    return run;
  }, []);

  const flushOnUnmountRef = useRef(flushOnUnmount);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = null;
      const pending = pendingRef.current;
      pendingRef.current = null;
      if (pending && flushOnUnmountRef.current) enqueue(pending);
    };
  }, [enqueue]);

  // Debounce `save` (an async function); a later schedule() replaces it.
  const schedule = useCallback((save, { onError } = {}) => {
    genRef.current += 1;
    if (timerRef.current) clearTimeout(timerRef.current);
    pendingRef.current = { save, onError, gen: genRef.current };
    setStatus(AUTOSAVE_STATUS.SAVING);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      const job = pendingRef.current;
      pendingRef.current = null;
      if (job) enqueue(job);
    }, delay);
  }, [delay, enqueue]);

  return { status, schedule };
}
