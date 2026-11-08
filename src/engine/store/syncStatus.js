// The card sync status machine (plan §4): a pure derivation, no React, no I/O.
//
// Nothing ever assigns a status. The replicator keeps one record per
// tournament (`{ failed, remaining, blockedSince, pullFailed }`) and knows
// which tournaments have a push in flight; every status the app shows is read
// off those facts here, so there is one place that decides it.
//
// States, per tournament:
//
//   idle     nothing unsent and nothing failing
//   pending  something unsent that no push is working on: published while
//            offline, or published and not pushed yet. Offline, EVERY unsettled
//            tournament is pending — without a connection a failure says
//            nothing about the write.
//   syncing  a push is in flight; or the push fails only because its setup
//            (round / tournament row) has not landed yet, and the first such
//            failure is under BLOCKED_GRACE_MS old
//   error    the push failed (blocked-by-setup: past the grace window), or the
//            last pull failed. A failing push being retried stays `error`
//            rather than blinking `syncing` on every backoff tick.
//
// Moves (each one a change in the facts above):
//
//   idle    -> pending   publish / agree / identify       (record: remaining)
//   pending -> syncing   push starts                      (in flight)
//   syncing -> idle      push landed everything           (record dropped)
//   syncing -> pending   went offline mid-push
//   syncing -> error     push failed / grace ran out / pull failed
//   error   -> idle      a retry landed everything, or the next pull succeeded
//   error   -> pending   went offline
//   any     -> pending   offline with anything unsent
//
// The app-wide status is the worst tournament's: error > syncing > pending > idle.

export const SYNC_STATUS = Object.freeze({
  IDLE: 'idle',
  PENDING: 'pending',
  SYNCING: 'syncing',
  ERROR: 'error',
});

// A card can outrun its own setup (see replicator.js, BLOCKED_BY_SETUP_CODES):
// the sync sheet stays quiet this long before it calls that an error.
export const BLOCKED_GRACE_MS = 5 * 60 * 1000;

const RANK = { idle: 0, pending: 1, syncing: 2, error: 3 };

/** The worse of two statuses — e.g. the card machine's and the setup queue's. */
export function worstSyncStatus(a, b) {
  return (RANK[b] ?? 0) > (RANK[a] ?? 0) ? b : a;
}

/** One tournament's status from its record (or none) and whether it is pushing. */
export function tidSyncStatus(rec, { inFlight = false, online = true, now = Date.now() } = {}) {
  const unsettled = inFlight || !!(rec && (rec.failed || rec.remaining || rec.pullFailed));
  if (!online) return unsettled ? SYNC_STATUS.PENDING : SYNC_STATUS.IDLE;
  if (rec?.pullFailed) return SYNC_STATUS.ERROR;
  if (rec?.failed) {
    const waiting = rec.blockedSince != null && now - rec.blockedSince < BLOCKED_GRACE_MS;
    return waiting ? SYNC_STATUS.SYNCING : SYNC_STATUS.ERROR;
  }
  if (inFlight) return SYNC_STATUS.SYNCING;
  if (rec?.remaining) return SYNC_STATUS.PENDING;
  return SYNC_STATUS.IDLE;
}

/**
 * Every tournament's status and the app-wide one.
 *
 * @param records  Map tid -> record
 * @param inFlight iterable of tids with a push in flight
 * @returns {{ status, byTid: Map }} — `byTid` lists only tournaments that are
 *   not idle; a tid missing from it is idle.
 */
export function deriveSyncStatus({ records, inFlight = [], online = true, now = Date.now() }) {
  const pushing = new Set(inFlight);
  const tids = new Set([...records.keys(), ...pushing]);
  const byTid = new Map();
  let status = SYNC_STATUS.IDLE;
  for (const tid of tids) {
    const s = tidSyncStatus(records.get(tid), { inFlight: pushing.has(tid), online, now });
    if (s === SYNC_STATUS.IDLE) continue;
    byTid.set(tid, s);
    status = worstSyncStatus(status, s);
  }
  return { status, byTid };
}
