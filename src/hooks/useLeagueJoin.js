import { useCallback, useEffect, useRef, useState } from 'react';
import { joinLeague } from '../store/leagueStore';
import { leagueErrorText } from '../lib/leagueErrorText';

// Joining a league from an invite, signed in (JoinLeagueScreen; the
// signed-out link screen only makes the account).
//
//   idle ──join──▶ joining ──▶ joined      (the guard stays held: the screen leaves)
//                          ──▶ requested   (an admin decides: a join request was
//                                           opened instead, back to idle)
//                          ──▶ failed      (back to idle, retry allowed)
//   joining ──join──▶ { status: 'busy' }   (ignored: a double tap, or a tap
//                                           before the busy re-render)

// What a failed join says, in the viewer's language. (A spot someone else
// holds no longer fails: since 20261126000001 it opens a reclaim request.)
export function leagueJoinFailure(error) {
  return { text: leagueErrorText(error) || '' };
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
    onStart, handicap, extra = [],
  }) => {
    if (joiningRef.current) return { status: 'busy' };
    joiningRef.current = true;
    setBusy(true);
    let outcome;
    try {
      onStart?.();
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
