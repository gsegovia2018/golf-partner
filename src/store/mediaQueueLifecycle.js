// The lifecycle of one queued media upload (an entry in mediaQueue). Pure: no
// I/O, no clock — callers pass `now`.
//
//   pending   ──start──▶ uploading           (when due: nextAttemptAt passed)
//   failed    ──start──▶ uploading           (when due, on the worker's triggers)
//   uploading ──start──▶ uploading           (a run that died mid-upload)
//   uploading ──fail───▶ pending             (attempts < MAX_ATTEMPTS; retry timer)
//   uploading ──fail───▶ failed              (attempts reached MAX_ATTEMPTS)
//   uploading ──(upload done)──▶ removed from the queue
//
// `failed` is not a dead end: nothing arms a timer for it, but the worker's
// own triggers (attach, reconnect, foreground) retry it at the capped backoff,
// so a photo taken with no signal for an hour still goes up — there is no
// retry button anywhere in the UI to do it instead.
// The worker is single-flight, so an entry it finds `uploading` belongs to a
// run the app was killed in, and starts again.

export const QUEUE_STATUS = Object.freeze({
  PENDING: 'pending',
  UPLOADING: 'uploading',
  FAILED: 'failed',
});

export const BACKOFF_MS = Object.freeze([1_000, 4_000, 15_000, 60_000, 300_000]);
export const MAX_ATTEMPTS = BACKOFF_MS.length;
const CAP_MS = BACKOFF_MS[BACKOFF_MS.length - 1];

export function newQueueEntry(entry, nowIso) {
  return {
    ...entry,
    status: QUEUE_STATUS.PENDING,
    attempts: 0,
    lastError: null,
    enqueuedAt: nowIso,
  };
}

export function isDue(entry, now) {
  return entry.nextAttemptAt == null || entry.nextAttemptAt <= now;
}

// Returns the next entry, or the SAME object for a rejected event.
export function transition(entry, event) {
  switch (event.type) {
    case 'start':
      if (!isDue(entry, event.now)) return entry;
      return { ...entry, status: QUEUE_STATUS.UPLOADING };
    case 'fail': {
      if (entry.status !== QUEUE_STATUS.UPLOADING) return entry;
      const attempts = (entry.attempts ?? 0) + 1;
      const failed = attempts >= MAX_ATTEMPTS;
      const delay = failed ? CAP_MS : BACKOFF_MS[Math.min(attempts, MAX_ATTEMPTS - 1)];
      return {
        ...entry,
        status: failed ? QUEUE_STATUS.FAILED : QUEUE_STATUS.PENDING,
        attempts,
        lastError: String(event.error?.message ?? event.error),
        nextAttemptAt: event.now + delay,
      };
    }
    default:
      return entry;
  }
}

// When the retry timer should next fire: the earliest nextAttemptAt of the
// pending entries, or null when none waits on a timer.
export function nextWakeAt(queue) {
  let at = null;
  for (const e of queue) {
    if (e.status !== QUEUE_STATUS.PENDING || e.nextAttemptAt == null) continue;
    if (at == null || e.nextAttemptAt < at) at = e.nextAttemptAt;
  }
  return at;
}
