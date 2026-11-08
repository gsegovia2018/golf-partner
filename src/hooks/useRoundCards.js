// The scorecard's single source of truth (plan §4, §7).
//
// One `useSyncExternalStore` over the card store's stable per-round snapshot.
// There is deliberately no React copy of the scores, no dirty set and no
// self-echo skipping: the store already returns a reference that changes only
// when the data changed, so React re-renders exactly when it should.

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react';

import {
  identify,
  publishHole,
  resolve,
  setDraftEntry,
  setDraftShot,
} from '../engine/store/actions';
import { getRoundState, loadRound, subscribeRound } from '../engine/store/roundState';
import { getSyncStatus, subscribeSyncStatus } from '../engine/store/replicator';
import { worstSyncStatus } from '../engine/store/syncStatus';
import { subscribeSyncStatus as subscribeSetupSyncStatus } from '../store/tournamentStore';

const NOOP_UNSUBSCRIBE = () => {};

/**
 * @returns {{ state, actions }} where `state` is
 *   `{ myAuthorId, cardsByAuthor, resolutions, draft, pending, lastPulledAt, loaded }`
 *   — feedable straight to `src/engine/cards.js` as its `ctx` — and `actions`
 *   are the write actions with `tid`/`roundId` already bound.
 */
export function useRoundCards(tid, roundId) {
  const subscribe = useCallback(
    (cb) => (tid && roundId ? subscribeRound(tid, roundId, cb) : NOOP_UNSUBSCRIBE),
    [tid, roundId],
  );
  const getSnapshot = useCallback(() => getRoundState(tid, roundId), [tid, roundId]);
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  useEffect(() => {
    if (tid && roundId) loadRound(tid, roundId);
  }, [tid, roundId]);

  const actions = useMemo(() => ({
    setDraftEntry: (hole, playerId, value) => setDraftEntry(tid, roundId, hole, playerId, value),
    setDraftShot: (hole, playerId, detail) => setDraftShot(tid, roundId, hole, playerId, detail),
    publishHole: (hole, now) => publishHole(tid, roundId, hole, now),
    resolve: (args) => resolve(tid, roundId, args),
    identify: (scorer) => identify(tid, scorer),
  }), [tid, roundId]);

  return { state, actions };
}

/**
 * 'idle' | 'pending' | 'syncing' | 'error' — for the sync sheet / header.
 * With a `tid`, that game's own status, so one stuck game does not show as
 * an error on every scorecard; without one, the app-wide status.
 */
export function useSyncStatus(tid = null) {
  const subscribe = useCallback((cb) => subscribeSyncStatus(cb, tid), [tid]);
  const getSnapshot = useCallback(() => getSyncStatus(tid), [tid]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * The scorecard header's dot: the worse of this game's cards and the setup
 * queue. The setup queue is one queue for every game, so a stuck setup write
 * holds this game up too — and the sheet the dot opens shows both, so the dot
 * must not read green while the sheet reads error.
 */
export function useGameSyncStatus(tid) {
  const cards = useSyncStatus(tid);
  const [setup, setSetup] = useState('idle');
  useEffect(() => subscribeSetupSyncStatus(setSetup), []);
  return worstSyncStatus(cards, setup);
}

export default useRoundCards;
