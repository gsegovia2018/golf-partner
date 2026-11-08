// Round tracking's two machines. Pure transitions plus one tiny holder for
// the app-wide session; no React, no I/O.
//
// 1. Session: which live scorecard drives "this round is being tracked" — the
//    location service (lib/roundTracking), the GPS trail (store/gpsTrailStore),
//    shot listening (lib/shotSense) and the watch mirror (hooks/useWatchBridge).
//    A scorecard rebuilt in place mounts its new instance before the old one
//    unmounts; without an owner the old cleanup stopped what the new one had
//    just started.
//
//      idle         --acquire-->       owned(t1)
//      owned(t1)    --acquire-->       owned(t2)   a newer scorecard takes over
//      owned(t)     --release(t)-->    idle
//      owned(t1)    --release(t0)-->   owned(t1)   (same object: a stale release is a no-op)
//      idle         --release(any)-->  idle        (same object)
//
//    mayDrive(state, token): the token is the newest one handed out. Only it
//    may start, update or stop a subsystem — including the stops its own
//    unmount runs after it released. A superseded token may do nothing.
//
// 2. Service: a foreground service's run state (location service, microphone
//    service). Android may refuse a start (app not visible) or kill a running
//    service; `failed` is what the next foreground (or the next change) retries.
//
//      stopped  --start--> starting
//      starting --started--> running    --failed--> failed
//      running  --start--> starting  (new text / new session)
//      running  --lost--> failed     (found not running on a return to the foreground)
//      failed   --start--> starting
//      any      --stop--> stopped
//    Any other event returns the same state.

export const SESSION_IDLE = Object.freeze({ owner: null, seq: 0 });

export function acquire(state) {
  const token = state.seq + 1;
  return { state: Object.freeze({ owner: token, seq: token }), token };
}

export function release(state, token) {
  if (token == null || state.owner !== token) return state;
  return Object.freeze({ owner: null, seq: state.seq });
}

export const mayDrive = (state, token) => token != null && token === state.seq;

export const isTracked = (state) => state.owner != null;

// The app's one session. Hooks hold their token in a ref.
let session = SESSION_IDLE;

export function acquireTracking() {
  const next = acquire(session);
  session = next.state;
  return next.token;
}

// True when the token still owned the session (and now nobody does).
export function releaseTracking(token) {
  const next = release(session, token);
  const released = next !== session;
  session = next;
  return released;
}

export const mayDriveTracking = (token) => mayDrive(session, token);

export function __resetTrackingSessionForTests() {
  session = SESSION_IDLE;
}

export const SERVICE = Object.freeze({
  STOPPED: 'stopped',
  STARTING: 'starting',
  RUNNING: 'running',
  FAILED: 'failed',
});

export const SERVICE_EVENT = Object.freeze({
  START: 'start',
  STARTED: 'started',
  FAILED: 'failed',
  LOST: 'lost',
  STOP: 'stop',
});

const SERVICE_MOVES = {
  [SERVICE.STOPPED]: { start: SERVICE.STARTING },
  [SERVICE.STARTING]: { started: SERVICE.RUNNING, failed: SERVICE.FAILED, stop: SERVICE.STOPPED },
  [SERVICE.RUNNING]: { start: SERVICE.STARTING, lost: SERVICE.FAILED, stop: SERVICE.STOPPED },
  [SERVICE.FAILED]: { start: SERVICE.STARTING, stop: SERVICE.STOPPED },
};

export function serviceTransition(state, event) {
  return SERVICE_MOVES[state]?.[event] ?? state;
}
