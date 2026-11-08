import { supabase } from '../lib/supabase';
import { syncQueue } from './syncQueue';
import {
  saveLocal, readLocal, _setSyncStatus, _setLastSyncAt, recordSyncFailure, _purgeLocalTournament,
} from './tournamentStore';
import { fetchTournament } from './tournamentRepo';
import { executeMutation } from './mutationWrites';
import { applyPendingMutations, unionLocalRoster } from './mutate';
import { upsertPlayer } from './libraryStore';
import { isOnline, subscribeConnectivity } from '../lib/connectivity';
import { runExclusiveForTournament } from './tournamentMutex';
import { captureException, captureMessage } from '../lib/errorReporting';

const BACKOFF_MS = [1000, 2000, 4000, 8000, 16000, 32000, 60000];
let _attempt = 0;
let _timer = null;
let _running = false;

// How many times a RECOVERABLE coded error may fail before we give up on an
// entry as poison (see isPermanentSyncError below for why "has a .code"
// alone can't be trusted to mean "give up now").
const RECOVERABLE_ATTEMPT_CAP = 8;

// Classifies a write failure as PERMANENT (retrying can never succeed, so
// drop the mutation now) vs RECOVERABLE (the write may succeed on a later
// attempt, so keep it queued).
//
// The historical heuristic here was "has a .code -> permanent". That is
// backwards for a whole class of coded errors that ARE transient: an
// expired/invalid session (PostgREST 'PGRST301', JWT expired), plain
// 401/403, 429 rate-limiting, 5xx, and SQLSTATE class 08 (connection
// exception) all carry a `.code` but describe a temporary condition, not a
// malformed or rejected write. Treating them as permanent silently and
// PERMANENTLY drops the user's action (e.g. a "Finish tournament" mutation
// dropped because the JWT happened to be stale at drain time).
//
// Genuinely permanent (drop-now) cases:
//   - SQLSTATE class 22 (data exception, e.g. 22P02 invalid text repr.)
//   - SQLSTATE class 23 (integrity constraint violation, e.g. 23505 unique)
//   - SQLSTATE class 42 (syntax error / undefined object / insufficient
//     privilege, e.g. 42501)
//   - PostgREST 'PGRST116' (no rows) and other PGRST1xx malformed-request
//     codes
//   - the "unknown mutation type" throw from executeMutation — the op
//     itself is unprocessable, not a server hiccup
//
// Everything else that carries a `.code` (auth, rate-limit, 5xx, connection
// errors, or any code this list doesn't recognize) is treated as
// RECOVERABLE, same as the historical no-code/network-error path.
export function isPermanentSyncError(error) {
  if (!error) return false;
  if (typeof error.message === 'string' && error.message.startsWith('unknown mutation type')) {
    return true;
  }
  const code = error.code;
  if (!code) return false;
  const codeStr = String(code);
  if (codeStr === 'PGRST116') return true;
  if (codeStr.startsWith('PGRST1')) return true; // PostgREST malformed/parse-request codes
  // PL/pgSQL RAISE default class: a `RAISE EXCEPTION 'party locked'` with no
  // explicit errcode surfaces as SQLSTATE P0001 (P0002 no_data_found, P0003
  // too_many_rows, P0004 assert_failure). These are business-rule raises
  // (e.g. official-mode submit_score rejecting a locked party / invalid
  // token) — never transient, so retrying can never succeed.
  if (codeStr.length === 5 && codeStr.startsWith('P0')) return true;
  // SQLSTATE codes are always 5 characters (e.g. '23505', '22P02',
  // '42501') — gate on length too, or a 3-digit HTTP code like '429'
  // (rate-limit, recoverable) would false-positive on the '42' prefix.
  if (codeStr.length === 5 && /^(22|23|42)/.test(codeStr)) return true;
  return false;
}

// Classifies a RECOVERABLE failure as a TRANSPORT / infrastructure-transient
// error: the write never reached a definitive server verdict (the server was
// unreachable, dropped the connection, or is temporarily overloaded). Repeated
// occurrences are therefore NOT evidence the entry is poison, so these must be
// retried indefinitely (with backoff) and NEVER counted toward the poison cap.
//
// This is the fix for a silent data-loss bug: an online device whose server is
// unreachable (outage, flaky link) fails recoverably on every pass; the poison
// cap (RECOVERABLE_ATTEMPT_CAP) then dropped the user's queued scores/finish
// after ~8 passes even though nothing was wrong with the write.
//
// Transport / infra-transient:
//   - no `.code` at all — a fetch/network error (offline, DNS, timeout, reset)
//   - SQLSTATE class 08 (connection_exception, e.g. 08006/08003)
//   - HTTP 5xx or 429, whether surfaced as `.status` or in the `.code` field
// An EXPIRED CREDENTIAL (PGRST301 / JWT expired, 401, 403) counts as transport
// too. This reverses an earlier call, which held those to the bounded poison
// cap on the reasoning that a permanently bad credential "shouldn't wedge an
// entry's tournament forever". Two things make that the wrong trade now:
//
//   - It is the live data-loss path. Lose coverage on the course for an hour,
//     the access token expires with no way to refresh; when signal flickers
//     back each attempt 401s until auth-js finally wins the refresh race.
//     Eight flickers is all it takes, and the queued mutation is DROPPED —
//     which is how a roster add is lost and a player's name disappears.
//   - The head-of-line blocking it was protecting against is now handled by
//     isolation, not by dropping: drainOnce wraps the library drain and each
//     tournament's drain in its own try/catch, so one wedged entry can no
//     longer starve the others.
//
// A credential that never recovers now leaves the queue visibly stuck
// ('error' status, captureException on every pass) instead of silently
// destroying the user's round. A visible stuck queue is recoverable; a
// dropped write is not.
export function isTransportError(error) {
  if (!error) return false;
  const status = Number(error.status);
  if (status >= 500 || status === 429) return true;
  if (status === 401 || status === 403) return true; // expired/refreshable credential
  const code = error.code;
  if (!code) return true; // network/transport error — server returned no verdict
  const codeStr = String(code);
  if (codeStr === 'PGRST301') return true; // PostgREST: JWT expired
  if (codeStr.length === 5 && codeStr.startsWith('08')) return true; // connection_exception
  if (/^(5\d\d|429|401|403)$/.test(codeStr)) return true; // surfaced as the code instead
  return false;
}

// A write was given up on (recordSyncFailure has logged it). Set by every drop
// site and read at the end of drainOnce: a queue that emptied because a write
// was DROPPED must not read 'idle' — that would tell the user it was saved.
let _droppedInPass = false;

function noteDropped() {
  _droppedInPass = true;
  _setSyncStatus('error');
}

// Exported for unit testing the mutation → upsertPlayer field mapping.
export async function drainLibrary(libraryMuts) {
  // Library mutations (player.upsertLibrary) drain independently; no merge.
  for (const entry of libraryMuts) {
    const m = entry.mutation;
    if (m.type === 'player.upsertLibrary') {
      await upsertPlayer({ id: m.playerId, name: m.name, handicap: m.handicap, gender: m.gender });
      await syncQueue.drop(entry.id);
    } else if (m.type === 'rpc.call') {
      // Generic RPC dispatch (e.g. official-tournament score writes).
      const { error } = await supabase.rpc(m.fn, m.args);
      if (error) {
        if (isPermanentSyncError(error)) {
          // Terminal failure: the RPC reached the database and the
          // function raised a genuinely un-retryable exception / hit a
          // constraint (SQLSTATE classes 22/23/42, PGRST1xx). Retrying
          // will never succeed, so drop the entry — but still flip the
          // sync indicator so the failure isn't invisible.
          captureException(error, { op: 'rpc.call', fn: m.fn, drop: 'permanent' });
          await recordSyncFailure(entry.tournamentId, { entry, error });
          await syncQueue.drop(entry.id);
          noteDropped();
          continue;
        }

        // Transport / infra-transient failure (server unreachable, connection
        // dropped, 5xx/429): the write never got a server verdict, so this is
        // not evidence of poison. Retry forever — never bump the counter, never
        // drop. Dropping here silently loses the user's queued write.
        if (isTransportError(error)) throw error;

        // Recoverable CODED failure the server actively returned that is not
        // transport (an expired session — PGRST301/JWT, 401/403 — is, and was
        // rethrown above to retry forever): any code this file does not
        // recognize. Bump the poison counter so an entry the server keeps
        // rejecting for a reason we cannot name is eventually dropped and
        // surfaced, rather than retried forever.
        const attempts = await syncQueue.incrementAttempts(entry.id);
        if (attempts >= RECOVERABLE_ATTEMPT_CAP) {
          captureException(error, {
            op: 'rpc.call', fn: m.fn, drop: 'poison-cap', attempts,
          });
          await recordSyncFailure(entry.tournamentId, { entry, error });
          await syncQueue.drop(entry.id);
          noteDropped();
          continue;
        }
        // Under the cap: leave the entry queued and let scheduleSync's
        // backoff retry it on the next pass.
        throw error;
      }
      await syncQueue.drop(entry.id);
    } else {
      // Unknown library-type mutation: drop so it can't sit in the queue
      // forever pinning the sync dot to orange.
      await syncQueue.drop(entry.id);
    }
  }
}

// Exported for unit testing the row-write drain + post-drain reconcile.
//
// Executes each queued mutation for one tournament, in order, via
// executeMutation (Task 8) — the row-write replacement for the old
// fetch→merge→push blob cycle. Local is re-read before every entry (cheap:
// readLocal is an in-memory cache) so entry N sees whatever entry N-1 (or a
// concurrent screen edit) just saved.
//
// Error heuristic: see isPermanentSyncError above for the full
// classification. A PERMANENT failure (genuinely un-retryable — SQLSTATE
// 22/23/42, PGRST1xx, or an unknown mutation type) drops the entry now,
// since retrying can never succeed, and flips the sync status to 'error' so
// the drop is visible rather than a console.warn nobody sees. A RECOVERABLE
// failure — no error.code (network/transport), OR a code that isn't
// genuinely terminal (expired session, 401/403, 429, 5xx, connection
// errors) — is rethrown, which leaves the entry (and any not-yet-attempted
// entries for this tournament) queued and aborts the reconcile below;
// drainOnce's caller (syncNow) catches it, flips status to 'error', and
// schedules a backoff retry.
//
// A recoverable entry's `attempts` counter (persisted via
// syncQueue.incrementAttempts) is a poison guard: if the SAME entry keeps
// failing recoverably past RECOVERABLE_ATTEMPT_CAP attempts, something is
// wrong beyond a one-off blip (e.g. a permanently expired credential that
// never refreshes) and we drop it rather than retry forever — surfaced via
// 'error' status, never silently.
export async function drainTournament(tournamentId, entries) {
  for (const entry of entries) {
    const local = await readLocal(tournamentId);
    if (!local) {
      // The tournament no longer exists locally (a server tombstone purged
      // it via _purgeLocalTournament, or this device deleted it) but its
      // queue entries survived — readLocal returning null makes
      // executeMutation throw a TypeError with no `.code` (e.g. reading
      // `localTournament.rounds`), which isTransportError treats as
      // retryable, wedging this entry forever and pinning the sync dot red.
      // These entries are for a game that no longer exists locally: drop
      // them all rather than retrying.
      captureMessage(`dropping queued entries for purged tournament ${tournamentId}`, {
        op: 'drainTournament', tournamentId, droppedCount: entries.length,
      });
      await syncQueue.dropForTournament(tournamentId);
      return;
    }
    try {
      await executeMutation(entry, local);
      await syncQueue.drop(entry.id);
    } catch (error) {
      if (isPermanentSyncError(error)) {
        captureException(error, {
          op: 'mutation', type: entry.mutation?.type, tournamentId, drop: 'permanent',
        });
        await recordSyncFailure(tournamentId, { entry, error });
        await syncQueue.drop(entry.id);
        noteDropped();
        continue;
      }

      // Transport / infra-transient failure (server unreachable, connection
      // dropped, 5xx/429): the write never got a server verdict, so it is not
      // poison. Retry forever — never bump the counter, never drop — or the
      // user's queued scores/finish silently vanish during a server outage.
      if (isTransportError(error)) throw error;

      const attempts = await syncQueue.incrementAttempts(entry.id);
      if (attempts >= RECOVERABLE_ATTEMPT_CAP) {
        captureException(error, {
          op: 'mutation', type: entry.mutation?.type, tournamentId, drop: 'poison-cap', attempts,
        });
        await recordSyncFailure(tournamentId, { entry, error });
        await syncQueue.drop(entry.id);
        noteDropped();
        continue;
      }

      // Recoverable and under the cap: leave this entry (and the rest of
      // this tournament's batch) queued and stop draining it.
      throw error;
    }
  }

  // Every entry for this tournament landed on the server. Pull the fresh row
  // state and overlay whatever queued for this tournament arrived while we
  // were draining (the read-path replacement for the old fetch/merge race
  // guard). Reconcile failures are logged and swallowed — the worker retries
  // on the next drain pass.
  //
  // The overlay snapshot races mutate(): mutate saves locally BEFORE it
  // enqueues, so a score entered right now can be present in local state but
  // absent from the queue snapshot — and a reconcile save computed from that
  // snapshot would erase the just-entered value until the next drain (the
  // "scores erased as entered" scar). Take the snapshot as late as possible
  // (after the fetch), and after each save re-read the queue: if it changed,
  // recompute the overlay from the SAME fresh base and save again. Bounded
  // to 3 passes — on hitting the bound, skip the further save and leave
  // local as-is (local wins; the still-queued mutations drain next pass and
  // re-reconcile anyway). This shrinks the exposure window from a full
  // network round-trip to a couple of JS ticks.
  try {
    // Per-tournament lock across the FETCH as well as the saves — the same
    // contract _fetchAndOverlay documents (tournamentStore.js): `fresh` is a
    // snapshot of server state at fetch time and the loop below replaces
    // local wholesale with it; unlocked, a snapshot taken before a realtime
    // row (or a setMe pick, which also holds this lock now) would land after
    // it and silently revert it.
    await runExclusiveForTournament(tournamentId, async () => {
      const fresh = await fetchTournament(tournamentId);
      if (fresh) {
        // Same tombstone rule _overlayAndSave applies on every other read
        // path (tournamentStore.js): a deleted-elsewhere game must never be
        // cached, or resurface as ACTIVE — this is a "some other device
        // deleted it" reconcile, not a fetch of a live game.
        if (fresh.deletedAt) {
          await _purgeLocalTournament(tournamentId);
          return;
        }
        const localBefore = await readLocal(tournamentId);
        const queuedForTournament = async () => (await syncQueue.all())
          .filter((e) => e.tournamentId === tournamentId);
        // Same partial-write guard as _overlayAndSave: createTournament
        // upserts the tournament row before its rounds (no transaction), so
        // a fetch landing in that window returns a round-less snapshot.
        // Replacing rounds wholesale with it would erase a just-created
        // game's rounds locally.
        const safeFresh = (localBefore?.rounds?.length && !fresh?.rounds?.length)
          ? { ...fresh, rounds: localBefore.rounds }
          : fresh;
        // Same roster rule the fetch path applies (tournamentStore's
        // _overlayAndSave): `fresh` replaces players wholesale, so a player
        // the server has never heard of has to be carried over rather than
        // erased. Tombstoned ids still drop — see unionLocalRoster.
        const rosterSafeFresh = unionLocalRoster({ ...safeFresh }, localBefore);
        let snapshot = await queuedForTournament();
        for (let pass = 0; pass < 3; pass++) {
          const merged = applyPendingMutations(rosterSafeFresh, snapshot);
          // meId is device-local and the server never returns it — without this
          // re-stamp every reconcile saved a blob with the key ABSENT, wiping
          // identity after each drained setup batch for any player whose roster
          // slot has no user_id link to re-derive it from ("Who are you?" mid
          // round). Same rule as _overlayAndSave (tournamentStore.js): local
          // wins, including an explicit null.
          if (localBefore && 'meId' in localBefore) {
            merged.meId = localBefore.meId;
          }
          // `_role` comes only from the list RPC; `fresh` has none. Without
          // this every drained setup batch wiped it, hiding owner-only actions
          // (Delete) until the next list fetch. Same rule as _overlayAndSave.
          if (!('_role' in merged) && localBefore?._role != null) {
            merged._role = localBefore._role;
          }
          // makeActive: false — this is a background drain of whatever
          // tournament happened to have queued mutations, not the user
          // opening it. Defaulting to true (the old bug) made draining game
          // A's queue while playing game B silently switch the ACTIVE
          // tournament to A.
          await saveLocal(merged, { makeActive: false });
          const latest = await queuedForTournament();
          const stable = latest.length === snapshot.length
            && latest.every((e, i) => e.id === snapshot[i].id);
          if (stable) break;
          snapshot = latest;
        }
      }
    });
  } catch (error) {
    // Swallow — worker retries next drain. Recorded (not silently dropped) so a
    // reconcile that never succeeds is visible rather than invisible.
    captureMessage(`post-drain reconcile failed for ${tournamentId}`, {
      op: 'reconcile', tournamentId, error: error?.message,
    });
  }
}

// The setup queue's status (tournamentStore's `_setSyncStatus`):
//
//   idle     queue empty, and the last pass dropped nothing
//   pending  entries queued and no drain running (offline, or left over)
//   syncing  a drain pass is running
//   error    a pass failed recoverably (entries stay queued, backoff retry
//            scheduled), or dropped a write as permanent / poison. A drop
//            stays 'error' until a later pass that drops nothing ends idle or
//            pending; the dropped write itself is in recordSyncFailure's log.
//
//   idle|pending|error -> syncing   a drain starts (non-empty queue)
//   any                -> idle      a drain finds the queue empty
//   syncing            -> idle      everything landed
//   syncing            -> pending   something queued mid-pass is left over
//   syncing            -> error     a recoverable failure, or a drop
//   any                -> pending|idle  connectivity lost (_markPendingOrIdle)
async function drainOnce() {
  _droppedInPass = false;
  const all = await syncQueue.all();
  if (all.length === 0) {
    _setSyncStatus('idle');
    return;
  }

  _setSyncStatus('syncing');

  const libraryMuts = all.filter((e) => !e.tournamentId);
  // Isolate the library drain: a single stuck library mutation (e.g. an
  // official-mode submit_score rejected by a business-rule raise, or a
  // recoverable error still under its retry cap) throws here, but it must
  // NEVER abort the per-tournament drains below — a wedged official-score
  // write must not block casual-tournament score/finish sync. The entry
  // stays queued (or was already dropped by drainLibrary); the worker
  // retries on the next pass.
  try {
    await drainLibrary(libraryMuts);
  } catch (error) {
    _setSyncStatus('error');
    console.warn(`library drain failed; continuing with tournament drains: ${error?.message}`);
  }

  const byTournament = new Map();
  for (const e of all) {
    if (!e.tournamentId) continue;
    if (!byTournament.has(e.tournamentId)) byTournament.set(e.tournamentId, []);
    byTournament.get(e.tournamentId).push(e);
  }
  // Isolate each tournament's drain, mirroring the library-drain try/catch
  // above: a mutation for tournament A that throws (recoverable, under its
  // retry cap) must not abort this for-loop and starve every tournament
  // after it in iteration order — that head-of-line blocking could stall a
  // sibling tournament's score/finish sync for up to RECOVERABLE_ATTEMPT_CAP
  // drain passes. Each failure is caught so siblings keep draining, but we
  // remember that one occurred and rethrow AFTER the loop (below) so the
  // failing entries (which stay queued) still trigger syncNow's backoff
  // retry — swallowing the throw entirely would let drainOnce resolve, reset
  // _attempt to 0, and never schedule the next pass.
  let drainFailure = null;
  for (const [tid, entries] of byTournament) {
    try {
      await drainTournament(tid, entries);
    } catch (error) {
      drainFailure = error;
      _setSyncStatus('error');
      console.warn(`tournament ${tid} drain failed; continuing with other tournaments: ${error?.message}`);
    }
  }

  // Every sibling has now had its chance to drain. If any tournament failed
  // recoverably, propagate so syncNow's .catch() schedules a backoff retry
  // for the still-queued entries. This runs after the loop, so isolation
  // (siblings drain independently) and durability (backoff still fires) both
  // hold.
  if (drainFailure) throw drainFailure;

  const remaining = await syncQueue.all();
  if (remaining.length === 0) await _setLastSyncAt(Date.now());
  if (_droppedInPass) _setSyncStatus('error');
  else _setSyncStatus(remaining.length === 0 ? 'idle' : 'pending');
}

// "pending" should only mean "there's something waiting to sync".
// Flipping the dot orange with an empty queue (because isOnline() lied
// for a frame or NetInfo's first fetch hadn't resolved) is what keeps
// users stuck in orange forever.
async function _markPendingOrIdle() {
  try {
    const all = await syncQueue.all();
    _setSyncStatus(all.length > 0 ? 'pending' : 'idle');
  } catch (_) {
    _setSyncStatus('idle');
  }
}

let _currentDrain = null;
const _drainedListeners = new Set();
// Called after every drain pass that completed without error, so work that
// depends on queued writes having reached the server (the League Final link)
// can run.
export function onSyncDrained(fn) {
  _drainedListeners.add(fn);
  return () => _drainedListeners.delete(fn);
}
// A kick that arrived while a drain was in flight. drainOnce snapshots the
// queue when it starts, so an entry enqueued mid-drain is not in that pass —
// and nothing else re-kicks the worker until the next mutation, reload or
// connectivity change. The Finish flow enqueues round.setFinished and
// tournament.setFinished back to back: the first kick started a drain, the
// second landed mid-drain, and the archive stamp sat queued for hours while
// the game stayed active (2026-09-07). Remembered here and honoured with one
// follow-up pass once the in-flight drain settles.
let _kickedMidDrain = false;

// Awaitable drain. Resolves when the current pass finishes (or immediately
// when offline). A call while a drain is in flight returns that drain's
// promise rather than starting a second pass — but marks the drain so a
// follow-up pass runs when it settles, covering entries the snapshot missed.
export function syncNow() {
  if (!isOnline()) { _markPendingOrIdle(); return Promise.resolve(); }
  if (_running) { _kickedMidDrain = true; return _currentDrain ?? Promise.resolve(); }
  if (_timer) { clearTimeout(_timer); _timer = null; }

  _running = true;
  _kickedMidDrain = false;
  _currentDrain = drainOnce()
    .then(() => {
      _attempt = 0;
      _drainedListeners.forEach((fn) => { try { fn(); } catch { /* never breaks the worker */ } });
    })
    .catch(() => {
      _setSyncStatus('error');
      const delay = BACKOFF_MS[Math.min(_attempt, BACKOFF_MS.length - 1)];
      _attempt++;
      _timer = setTimeout(() => { _timer = null; scheduleSync(); }, delay);
      // The backoff pass picks up whatever arrived mid-drain.
      _kickedMidDrain = false;
    })
    .finally(() => { _running = false; _currentDrain = null; })
    .then(() => (_kickedMidDrain ? syncNow() : undefined));
  return _currentDrain;
}

// Drain-and-settle for callers that need the queue empty before reading
// merged state (the finish-time conflict summary). syncNow() alone can
// return a drain that was already in flight and snapshotted the queue
// before the caller's latest enqueue; one follow-up pass covers entries
// that arrived mid-drain.
export async function syncSettled() {
  await syncNow();
  const remaining = await syncQueue.all();
  if (remaining.length > 0) await syncNow();
}

export function scheduleSync() { syncNow(); }

export function retrySync() {
  _attempt = 0;
  if (_timer) { clearTimeout(_timer); _timer = null; }
  scheduleSync();
}

// Auto-trigger on connectivity regain.
subscribeConnectivity((online) => {
  if (online) retrySync();
  else _markPendingOrIdle();
});
