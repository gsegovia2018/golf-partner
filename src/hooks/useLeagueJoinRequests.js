import { useCallback, useEffect, useRef, useState } from 'react';
import { listLeagueJoinRequests, decideLeagueJoinRequest } from '../store/leagueStore';
import { leagueErrorText } from '../lib/leagueErrorText';
import { t } from '../i18n';

// An admin's pending join requests for one league (Members, D-4), and the
// decision on each. Loads when `enabled` (the viewer is an admin) and again
// whenever `watch` changes (the members snapshot after a refresh).
//
//   idle ──decide(r)──▶ deciding r ──ok──▶ idle (r leaves the list)
//                                 ──error──▶ idle (errors[r.id] set; a
//                                            'not_pending' answer reloads)
//   deciding ──decide──▶ ignored (one decision at a time; the guard is a ref)
//
// `decide` resolves the server's answer ({ status, kind, ... }) or null.
export default function useLeagueJoinRequests(leagueId, { enabled = false, watch = null } = {}) {
  const [requests, setRequests] = useState([]);
  const [errors, setErrors] = useState({});
  const [busyId, setBusyId] = useState(null);
  const busyRef = useRef(null);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const load = useCallback(async () => {
    if (!enabled || !leagueId) {
      setRequests([]);
      return;
    }
    try {
      const list = await listLeagueJoinRequests(leagueId);
      if (mountedRef.current) setRequests(list);
    } catch {
      // An extra on Members: without it the screen is just the members.
    }
  }, [leagueId, enabled]);

  useEffect(() => { load(); }, [load, watch]);

  const decide = useCallback(async (request, approve, handicap = null) => {
    if (busyRef.current) return null;
    busyRef.current = request.id;
    setBusyId(request.id);
    setErrors((e) => ({ ...e, [request.id]: null }));
    try {
      const res = await decideLeagueJoinRequest(request.id, approve, handicap);
      if (mountedRef.current) setRequests((list) => list.filter((r) => r.id !== request.id));
      return res;
    } catch (e) {
      if (mountedRef.current) {
        setErrors((errs) => ({ ...errs, [request.id]: leagueErrorText(e) || t('league.membersMisc.wrong') }));
      }
      if (e?.hint === 'not_pending') load();
      return null;
    } finally {
      busyRef.current = null;
      if (mountedRef.current) setBusyId(null);
    }
  }, [load]);

  return { requests, decide, busyId, errors, reload: load };
}
