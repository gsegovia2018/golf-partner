import { useCallback, useEffect, useRef, useState } from 'react';

// One async action with a ref-guarded busy flag.
//
//   idle ──run()──▶ running ──settles──▶ idle (error set when it threw)
//   running ──run()──▶ running (ignored: returns the in-flight promise)
//
// The guard is a ref, so a second tap in the same frame (before `busy` has
// re-rendered) is still ignored. `run` never rejects: it resolves
// { ok: true, value } or { ok: false, error }, so a caller that only wants
// the `error` state doesn't leave an unhandled rejection behind. Nothing is
// set after unmount.
export default function useAsyncAction(fn) {
  const fnRef = useRef(fn);
  useEffect(() => { fnRef.current = fn; }, [fn]);
  const inFlightRef = useRef(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const run = useCallback((...args) => {
    if (inFlightRef.current) return inFlightRef.current;
    setBusy(true);
    setError(null);
    const promise = (async () => {
      try {
        const value = await fnRef.current(...args);
        return { ok: true, value };
      } catch (err) {
        if (mountedRef.current) setError(err);
        return { ok: false, error: err };
      } finally {
        inFlightRef.current = null;
        if (mountedRef.current) setBusy(false);
      }
    })();
    inFlightRef.current = promise;
    return promise;
  }, []);

  const reset = useCallback(() => { setError(null); }, []);

  return { run, busy, error, reset };
}
