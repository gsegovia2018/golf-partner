import { useCallback, useEffect, useRef, useState } from 'react';
import { joinLeague } from '../store/leagueStore';
import { leagueErrorText } from '../lib/leagueErrorText';

// Joining a league from an invite: the signed-out link screen
// (JoinLeagueLinkScreen) and the signed-in one (JoinLeagueScreen).
//
//   idle ──join──▶ joining ──▶ joined      (the guard stays held: the screen leaves)
//                          ──▶ requested   (an admin decides: a join request was
//                                           opened instead, back to idle)
//                          ──▶ <stop>      (`prepare` stopped it, e.g. the link
//                                           screen's 'emailTaken': back to idle)
//                          ──▶ failed      (back to idle, retry allowed)
//   joining ──join──▶ { status: 'busy' }   (ignored: a double tap, or a tap
//                                           before the busy re-render)
//
// One join runs: `prepare` (the link screen's sign-up), then join_league.
// `prepare` may resolve { stop: 'status' } to end the join there with that
// status and without calling join_league.

// What a failed join says: the server's text, and the spot's name when
// someone else claimed the reserved spot meanwhile.
export function leagueJoinFailure(error) {
  const gone = /^Someone already joined as (.+?)\.?$/.exec(error?.message ?? '');
  return { takenSpot: gone ? gone[1] : null, text: leagueErrorText(error) || '' };
}

export default function useLeagueJoin(code) {
  const joiningRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const [busy, setBusy] = useState(false);

  const join = useCallback(async ({
    onStart, prepare, handicap, extra = [],
  }) => {
    if (joiningRef.current) return { status: 'busy' };
    joiningRef.current = true;
    setBusy(true);
    let outcome;
    try {
      onStart?.();
      const prepared = prepare ? await prepare() : null;
      if (prepared?.stop) {
        outcome = { status: prepared.stop };
        return outcome;
      }
      const res = await joinLeague(code, handicap, ...extra);
      outcome = res?.pending
        ? { status: 'requested', leagueId: res.leagueId ?? null, requestId: res.requestId ?? null, kind: res.kind ?? null }
        : { status: 'joined', leagueId: res?.leagueId ?? null };
      return outcome;
    } catch (error) {
      outcome = { status: 'failed', error, ...leagueJoinFailure(error) };
      return outcome;
    } finally {
      // A joined screen is on its way out: keep the guard so nothing joins twice.
      if (outcome?.status !== 'joined') joiningRef.current = false;
      if (mountedRef.current) setBusy(false);
    }
  }, [code]);

  const isJoining = useCallback(() => joiningRef.current, []);

  return { join, busy, isJoining };
}
