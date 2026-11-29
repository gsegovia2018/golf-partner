import { useCallback, useEffect, useRef, useState } from 'react';
import { getLeagueByCode, getMyLeagueJoinRequest, cancelLeagueJoinRequest } from '../store/leagueStore';
import { getPendingLeagueBoard } from '../store/publicLeagueBoardStore';
import { publicBoardSnapshot } from '../store/leagueShare';
import { leagueGate } from '../store/leagueJoinRequest';
import { leagueErrorText } from '../lib/leagueErrorText';
import useAsyncAction from './useAsyncAction';
import { t } from '../i18n';

// The league board for someone who is not a member yet (D-5): their join
// request waits for an admin, or an admin turned it down. The board is the
// public payload (get_pending_league_board), read-only; the request takes
// the place of «Tu tarjeta». `code` null leaves the hook idle (a member's
// board uses useLeague instead). Loads on mount and on every focus:
//   - in the league now (approved): the member board replaces this one
//   - no request it can show (cancelled, none): back to the join screen to
//     pick again
// `cancel` withdraws a pending request, then reloads (and so leaves).
export default function useJoinRequestBoard(navigation, code) {
  const [data, setData] = useState(null);
  const [request, setRequest] = useState(null);
  const [league, setLeague] = useState(null); // { id, name, adminName }
  const [loading, setLoading] = useState(!!code);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState(null);
  const mountedRef = useRef(true);

  const load = useCallback(async () => {
    if (!code) return;
    try {
      const [summary, mine] = await Promise.all([getLeagueByCode(code), getMyLeagueJoinRequest(code)]);
      if (!mountedRef.current) return;
      if (summary?.isMember) {
        navigation.replace('LeagueBoard', { leagueId: summary.id });
        return;
      }
      if (!summary || !leagueGate({ isMember: false, request: mine }).canView) {
        navigation.replace('JoinLeague', { code, pick: true });
        return;
      }
      const payload = await getPendingLeagueBoard(code);
      if (!mountedRef.current) return;
      const snapshot = publicBoardSnapshot(payload);
      setLeague({ id: summary.id, name: summary.name, adminName: summary.adminName ?? null });
      setRequest(mine);
      setData(snapshot ? { ...snapshot, cards: [] } : null);
      setError(snapshot ? null : t('league.home.loadError'));
    } catch (e) {
      // A server without request boards yet: back to joining as before.
      if (e?.code === 'PGRST202') {
        navigation.replace('JoinLeague', { code, pick: true });
        return;
      }
      if (mountedRef.current) setError(leagueErrorText(e) || t('league.home.loadError'));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [code, navigation]);

  useEffect(() => {
    mountedRef.current = true;
    if (!code) return undefined;
    load();
    const unsubscribe = navigation?.addListener?.('focus', load);
    return () => {
      mountedRef.current = false;
      if (typeof unsubscribe === 'function') unsubscribe();
    };
  }, [navigation, load, code]);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    await load();
    if (mountedRef.current) setRefreshing(false);
  }, [load]);

  const cancelAction = useAsyncAction(async () => {
    if (!request?.id) return;
    await cancelLeagueJoinRequest(request.id);
    await load();
  });

  return {
    data,
    request,
    league,
    stale: false,
    loading,
    refreshing,
    error,
    reload: load,
    refresh,
    cancel: cancelAction.run,
    cancelBusy: cancelAction.busy,
    cancelError: cancelAction.error ? (leagueErrorText(cancelAction.error) || t('league.membersMisc.wrong')) : null,
  };
}
