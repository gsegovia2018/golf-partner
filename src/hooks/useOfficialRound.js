import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getRoundState, submitScore } from '../store/officialStore';
import { canScore as phaseCanScore, isClosedRoundRejection } from '../store/officialRoundPhase';

// Poll interval for re-fetching round state while the scorecard is open.
// Official rounds are multi-device: other players' marks need to surface
// without a manual refresh. 20s keeps it live without hammering the RPC.
const POLL_MS = 20000;

/**
 * Data source for an official-tournament round.
 *
 * `getRoundState(token, roundId)` returns the token holder's view of one
 * round:
 *   {
 *     party_id,
 *     party_locked,                              // the party is finalised
 *     my_roster_id,
 *     round,                                     // round row (course JSONB etc.)
 *     members:      [{ roster_id, seat, marks_roster_id, pair_id,
 *                      display_name, handicap, withdrawn }],
 *     scores:       [{ hole, subject_roster_id, source, strokes }],
 *     attestations: [...],
 *   }
 *
 * The hook keeps that shape mostly raw — ScorecardScreen maps it to the
 * casual render shapes — and adds the optimistic write path + the per-card
 * write-permission helper.
 */
export function useOfficialRound({ token, roundId }) {
  const [round, setRound] = useState(null);
  const [members, setMembers] = useState([]);
  const [scores, setScores] = useState([]);
  const [attestations, setAttestations] = useState([]);
  const [partyId, setPartyId] = useState(null);
  const [partyLocked, setPartyLocked] = useState(false);
  const [myRosterId, setMyRosterId] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Guards against a late poll/refresh response calling setState after the
  // component has unmounted (the classic "can't update unmounted" warning,
  // and worse, a stale overwrite of fresher local state).
  const mountedRef = useRef(true);

  // Optimistic writes that have not yet been confirmed by the server.
  // Keyed by `${hole}|${subjectRosterId}|${source}`, value = the strokes the
  // user wrote (may be null for a cleared cell). submitScore goes through an
  // offline queue, so a 20s poll can land before the write reaches the
  // server; these entries are re-applied on top of every poll result so an
  // optimistic write is never visibly reverted by stale server state.
  const pendingRef = useRef(new Map());

  const pendingKey = (hole, subjectRosterId, source) =>
    `${hole}|${subjectRosterId}|${source}`;

  // Apply one still-pending optimistic write on top of a score list, using
  // the same replace-or-append (and null-prunes-the-row) logic as setScore.
  const applyPendingRow = (list, hole, subjectRosterId, source, strokes) => {
    const idx = list.findIndex(
      (r) => r.hole === hole
        && r.subject_roster_id === subjectRosterId
        && r.source === source,
    );
    // A pending clear (strokes === null) means the row should not exist.
    if (strokes == null) {
      return idx === -1 ? list : list.filter((_, i) => i !== idx);
    }
    if (idx === -1) {
      return [...list, { hole, subject_roster_id: subjectRosterId, source, strokes }];
    }
    const next = list.slice();
    next[idx] = { ...next[idx], strokes };
    return next;
  };

  // Reconcile a freshly-fetched server score list against pending optimistic
  // writes: drop entries the server has now confirmed, and re-apply the rest
  // on top so a poll never reverts an unconfirmed local write.
  const reconcile = (serverScores) => {
    const server = Array.isArray(serverScores) ? serverScores : [];
    const pending = pendingRef.current;
    // Confirm + drop any pending write the server now agrees with.
    for (const [key, strokes] of [...pending.entries()]) {
      const [holeStr, subjectRosterId, source] = key.split('|');
      const hole = Number(holeStr);
      const row = server.find(
        (r) => r.hole === hole
          && String(r.subject_roster_id) === subjectRosterId
          && r.source === source,
      );
      if (strokes == null) {
        // Cleared cell: confirmed once the server also shows it absent/null.
        if (!row || row.strokes == null) pending.delete(key);
      } else if (row && row.strokes === strokes) {
        pending.delete(key);
      }
    }
    // Re-apply every still-pending write on top of the server snapshot.
    let merged = server;
    for (const [key, strokes] of pending.entries()) {
      const [holeStr, subjectRosterId, source] = key.split('|');
      merged = applyPendingRow(merged, Number(holeStr), subjectRosterId, source, strokes);
    }
    return merged;
  };

  // Apply one getRoundState payload to local state. Centralised so the
  // initial load, the poll, and refresh() all normalise identically.
  const applyState = useCallback((data) => {
    if (!mountedRef.current || !data) return;
    setRound(data.round ?? null);
    setMembers(Array.isArray(data.members) ? data.members : []);
    // Re-apply still-pending optimistic writes so a poll doesn't revert them.
    setScores(reconcile(data.scores));
    setAttestations(Array.isArray(data.attestations) ? data.attestations : []);
    setPartyId(data.party_id ?? null);
    setPartyLocked(data.party_locked === true);
    setMyRosterId(data.my_roster_id ?? null);
  }, []);

  // Re-fetch the full round state. Surfaces errors only on the very first
  // load; a transient poll/refresh failure must not blank a live round.
  const refresh = useCallback(async () => {
    if (!token || !roundId) {
      if (mountedRef.current) { setLoading(false); }
      return;
    }
    try {
      const data = await getRoundState(token, roundId);
      applyState(data);
      if (mountedRef.current) { setError(null); }
    } catch (e) {
      if (mountedRef.current) {
        // Only flip to a hard error if nothing is on screen yet.
        setError((prev) => prev ?? e);
      }
    } finally {
      if (mountedRef.current) { setLoading(false); }
    }
  }, [token, roundId, applyState]);

  // Initial load + 20s poll. The interval is cleared on unmount; mountedRef
  // blocks any in-flight response that resolves after unmount.
  useEffect(() => {
    mountedRef.current = true;
    // A different round must not inherit the previous round's pending writes.
    pendingRef.current = new Map();
    setLoading(true);
    refresh();
    const id = setInterval(refresh, POLL_MS);
    return () => {
      mountedRef.current = false;
      clearInterval(id);
    };
  }, [refresh]);

  // Whether THIS token holder has already attested their own card (Task 16).
  // `attestations` is a flat list of roster_ids; once it contains ours the
  // official branch goes read-only and shows the attested state.
  const hasAttested = myRosterId != null
    && attestations.some((id) => id === myRosterId);

  // Whether this device may write scores at all: a live round, an open party,
  // and not yet attested (src/store/officialRoundPhase.js). Mirrored in a ref
  // so setScore reads the latest value, not the one from its last render.
  const canScore = phaseCanScore(round?.status, partyLocked, hasAttested);
  const canScoreRef = useRef(canScore);
  canScoreRef.current = canScore;

  // A queued write the server refused because the round/party closed
  // ("party locked" / "round not live", P0001) is dropped by the sync worker
  // and logged as a sync failure. Drop its optimistic value and refetch, so
  // the card shows what the server holds instead of the rejected number.
  // Lazy require: tournamentStore pulls in the queue (and uuid), which a
  // null-token caller never needs.
  const handledFailuresRef = useRef(new Set());
  useEffect(() => {
    if (!token || !roundId) return undefined;
    const { subscribeSyncFailures } = require('../store/tournamentStore');
    return subscribeSyncFailures((all) => {
      let reverted = false;
      for (const list of Object.values(all ?? {})) {
        for (const f of list ?? []) {
          if (handledFailuresRef.current.has(f.id)) continue;
          const m = f.mutation;
          if (m?.type !== 'rpc.call' || m.fn !== 'submit_score') continue;
          if (m.args?.p_round_id !== roundId || m.args?.p_token !== token) continue;
          if (!isClosedRoundRejection(f.error)) continue;
          handledFailuresRef.current.add(f.id);
          if (pendingRef.current.delete(pendingKey(m.args.p_hole, m.args.p_subject, m.args.p_source))) {
            reverted = true;
          }
        }
      }
      if (reverted && mountedRef.current) refresh();
    });
  }, [token, roundId, refresh]);

  /**
   * The roster_id of the player THIS token holder marks. Round-robin marker
   * assignment (Task 3) gives each member exactly one markee. We find it by
   * locating our own member row and reading its `marks_roster_id`.
   */
  const myMarkeeRosterId = (() => {
    const me = members.find((m) => m.roster_id === myRosterId);
    return me?.marks_roster_id ?? null;
  })();

  /**
   * Which source THIS device may write for a given subject:
   *   - 'self'   for our own card,
   *   - 'marker' for the player we are assigned to mark,
   *   - null     for everyone else (read-only on this device).
   */
  const editableSource = useCallback((subjectRosterId) => {
    if (subjectRosterId == null) return null;
    if (subjectRosterId === myRosterId) return 'self';
    if (subjectRosterId === myMarkeeRosterId) return 'marker';
    return null;
  }, [myRosterId, myMarkeeRosterId]);

  /**
   * Write one score cell and optimistically reflect it locally so the UI
   * updates before the queued RPC drains. Replaces the matching
   * {hole, subject_roster_id, source} row or appends a new one.
   */
  const setScore = useCallback(async (subjectRosterId, hole, strokes, source) => {
    // The round/party closed (or I attested): the server would refuse it.
    if (!canScoreRef.current) return;
    // Track this write as pending so a poll landing before the offline queue
    // drains re-applies it instead of reverting to stale server state. A write
    // the server refuses for a closed round is reverted by the effect above.
    pendingRef.current.set(pendingKey(hole, subjectRosterId, source), strokes);
    // Optimistic local update — keep the screen responsive offline.
    setScores((prev) => {
      const idx = prev.findIndex(
        (r) => r.hole === hole
          && r.subject_roster_id === subjectRosterId
          && r.source === source,
      );
      // Cleared cell: drop the row entirely rather than storing strokes: null.
      if (strokes == null) {
        return idx === -1 ? prev : prev.filter((_, i) => i !== idx);
      }
      if (idx === -1) {
        return [...prev, { hole, subject_roster_id: subjectRosterId, source, strokes }];
      }
      const next = prev.slice();
      next[idx] = { ...next[idx], strokes };
      return next;
    });
    // submitScore enqueues through the offline sync queue, so this resolves
    // quickly even without signal; the sync worker drains it later.
    await submitScore({ token, roundId, hole, subjectRosterId, source, strokes });
  }, [token, roundId]);

  // Memoize the return so consumers get a STABLE reference when nothing
  // changed. ScorecardScreen builds several useCallbacks (editable,
  // officialWrite, stepScore, setScore) on top of this object; a fresh
  // object every render recreated all of them on every keystroke, which
  // defeated the scorecard's HolePage memoization. All deps below are
  // either useState values or useCallbacks, so this is stable at rest.
  return useMemo(() => ({
    members,
    scores,
    round,
    partyId,
    partyLocked,
    canScore,
    attestations,
    hasAttested,
    myRosterId,
    loading,
    error,
    setScore,
    refresh,
    editableSource,
  }), [
    members, scores, round, partyId, partyLocked, canScore, attestations, hasAttested,
    myRosterId, loading, error, setScore, refresh, editableSource,
  ]);
}
