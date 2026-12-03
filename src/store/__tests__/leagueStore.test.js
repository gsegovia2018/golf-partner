import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  LeagueError, createLeague, getLeagueByCode, joinLeague, getLeagueInvitePreview, getLeagueInvitee, listLeagueInvitees, removeLeagueInvitee, setLeagueHandicap, setLeagueFeePaid,
  updateLeagueRules, leaveLeague, openHandicapVote, castHandicapBallot, announceLeagueCard,
  notifyLeagueTeeOff, submitLeagueCard, addUnannouncedLeagueCard, confirmLeagueCardByPartner,
  attachLeagueProof, createMarkerToken, voidLeagueCard, recordLeagueFinal, getMyLeagues, getMyCardsForMonth,
  getLeagueCard, setLeagueRole, archiveLeague, deleteLeague, getLeague, getLeagueCached, setLeagueCache, uploadLeagueProof, rowToCard, addLateAppLeagueCard,
  rowToLeague,
  rescheduleLeagueCard, reopenLeagueCard, approveLeagueCard,
  getLeagueMarkerCandidates, requestLeagueMarker, remindLeagueMarker, cancelLeagueMarkerRequest,
  withdrawLeagueCard, getLeagueCardEvents, getLeagueGameStatus, removeLeagueMember, rotateLeagueInviteCode,
  releaseLeagueInvitee, getLeagueMemberEvents, getMyLeagueCardsForRound,
  listLeagueJoinRequests, getMyLeagueJoinRequest, cancelLeagueJoinRequest, decideLeagueJoinRequest,
} from '../leagueStore';

// mockState is read inside the jest.mock factories; the `mock` prefix is what
// lets jest's hoisted factory reference it.
const mockState = {
  rpcCalls: [],
  rpcResult: { data: null, error: null },
  // Per-function results that win over rpcResult (getLeague calls several RPCs).
  rpcByFn: {},
  rpcThrows: null,
  tables: {},
  queries: [],
  upload: { error: null },
  uploads: [],
  proofList: { data: [], error: null },
  removed: [],
  user: { id: 'me' },
};

jest.mock('../../lib/supabase', () => {
  const builder = (table) => {
    const q = { table, ops: [] };
    mockState.queries.push(q);
    const b = new Proxy({}, {
      get: (_, op) => {
        if (op === 'then') {
          const res = mockState.tables[table] ?? { data: [], error: null };
          return (ok, ko) => Promise.resolve(res).then(ok, ko);
        }
        return (...args) => { q.ops.push([op, ...args]); return b; };
      },
    });
    return b;
  };
  return {
    supabase: {
      from: builder,
      rpc: (fn, args) => {
        mockState.rpcCalls.push([fn, args]);
        if (mockState.rpcThrows) return Promise.reject(mockState.rpcThrows);
        return Promise.resolve(mockState.rpcByFn[fn] ?? mockState.rpcResult);
      },
      auth: { getSession: () => Promise.resolve({ data: { session: mockState.user ? { user: mockState.user } : null } }) },
      storage: {
        from: (bucket) => ({
          upload: (path, body, opts) => {
            mockState.uploads.push({ bucket, path, body, opts });
            return Promise.resolve(mockState.upload);
          },
          list: () => {
            if (mockState.proofList instanceof Error) return Promise.reject(mockState.proofList);
            return Promise.resolve(mockState.proofList);
          },
          remove: (paths) => {
            mockState.removed.push({ bucket, paths });
            return Promise.resolve({ data: [], error: null });
          },
        }),
      },
    },
  };
});

jest.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map();
  return {
    getItem: jest.fn((k) => Promise.resolve(store.has(k) ? store.get(k) : null)),
    setItem: jest.fn((k, v) => { store.set(k, v); return Promise.resolve(); }),
    removeItem: jest.fn((k) => { store.delete(k); return Promise.resolve(); }),
    __store: store,
  };
});

jest.mock('expo-image-manipulator', () => ({
  manipulateAsync: jest.fn(() => Promise.resolve({ uri: 'file:///compressed.jpg' })),
  SaveFormat: { JPEG: 'jpeg' },
}));
jest.mock('expo-file-system', () => ({
  File: class { arrayBuffer() { return Promise.resolve(new ArrayBuffer(4)); } },
}));

const ImageManipulator = require('expo-image-manipulator');

const lastRpc = () => mockState.rpcCalls[mockState.rpcCalls.length - 1];
const ok = (data) => { mockState.rpcResult = { data, error: null }; };

beforeEach(() => {
  mockState.rpcCalls = [];
  mockState.rpcThrows = null;
  mockState.rpcResult = { data: null, error: null };
  mockState.rpcByFn = {};
  mockState.tables = {};
  mockState.queries = [];
  mockState.upload = { error: null };
  mockState.uploads = [];
  mockState.proofList = { data: [], error: null };
  mockState.removed = [];
  mockState.user = { id: 'me' };
  AsyncStorage.__store.clear();
  ImageManipulator.manipulateAsync.mockClear();
});

describe('RPC params', () => {
  test('createLeague', async () => {
    ok({ id: 'L1', invite_code: 'ABC123' });
    const res = await createLeague({
      name: 'Tour', seasonStart: '2026-01-01', seasonEnd: '2026-12-31', cap: 30, feeCents: 2000,
      members: [{ userId: 'u2', handicap: 18 }, { userId: 'u3' }],
    });
    expect(res).toEqual({ id: 'L1', inviteCode: 'ABC123' });
    expect(lastRpc()).toEqual(['create_league', {
      p_name: 'Tour', p_season_start: '2026-01-01', p_season_end: '2026-12-31',
      p_points_table: null, p_cap: 30, p_fee_cents: 2000,
      p_members: [{ user_id: 'u2', handicap: 18 }, { user_id: 'u3', handicap: null }],
    }]);
  });

  test('createLeague sends participation points only when given', async () => {
    ok({ id: 'L1', invite_code: 'ABC123' });
    await createLeague({ name: 'Tour', seasonStart: '2026-01-01', seasonEnd: '2026-12-31', participationPoints: 0 });
    expect(lastRpc()[1]).toMatchObject({ p_participation_points: 0 });
    ok({ id: 'L1', invite_code: 'ABC123' });
    await createLeague({ name: 'Tour', seasonStart: '2026-01-01', seasonEnd: '2026-12-31' });
    expect(lastRpc()[1]).not.toHaveProperty('p_participation_points');
  });

  test('createLeague / updateLeagueRules send the format only when given', async () => {
    ok({ id: 'L1', invite_code: 'ABC123' });
    await createLeague({ name: 'Tour', seasonStart: '2026-01-01', seasonEnd: '2026-12-31', format: 'medal_net' });
    expect(lastRpc()[1]).toMatchObject({ p_format: 'medal_net' });
    ok({ id: 'L1', invite_code: 'ABC123' });
    await createLeague({ name: 'Tour', seasonStart: '2026-01-01', seasonEnd: '2026-12-31' });
    expect(lastRpc()[1]).not.toHaveProperty('p_format');
    await updateLeagueRules('L1', { format: 'medal_gross' });
    expect(lastRpc()).toEqual(['update_league_rules', {
      p_league: 'L1', p_name: null, p_season_start: null, p_season_end: null, p_points_table: null,
      p_cap: null, p_fee_cents: null, p_format: 'medal_gross',
    }]);
    await updateLeagueRules('L1', { name: 'New' });
    expect(lastRpc()[1]).not.toHaveProperty('p_format');
    // Going back to Stableford must be sent: NULL means "keep the current one".
    await updateLeagueRules('L1', { format: 'stableford' });
    expect(lastRpc()[1]).toMatchObject({ p_format: 'stableford' });
  });

  test('summary, preview and card results carry the format and toPar', async () => {
    ok({ id: 'L1', name: 'Tour', format: 'medal_net' });
    expect(await getLeagueByCode('abc')).toMatchObject({ format: 'medal_net' });
    ok({ name: 'Tour', format: 'medal_gross' });
    expect(await getLeagueInvitePreview('abc')).toMatchObject({ format: 'medal_gross' });
    ok({ name: 'Tour' });
    expect(await getLeagueInvitePreview('abc')).toMatchObject({ format: 'stableford' });
    ok({ id: 'C1', status: 'submitted', points: 36, to_par: -2 });
    expect(await submitLeagueCard({ cardId: 'C1', holes: {}, gross: 0, points: 0, playingHandicap: 0 }))
      .toMatchObject({ points: 36, toPar: -2 });
    ok({ id: 'C2', month: '2026-10-01', status: 'submitted', not_announced: true, to_par: 4 });
    expect(await addUnannouncedLeagueCard({ leagueId: 'L1', course: { name: 'X' }, holes: {} }))
      .toMatchObject({ id: 'C2', toPar: 4 });
  });

  test('getLeagueByCode maps the summary, null for unknown code', async () => {
    ok({
      id: 'L1', name: 'Tour', season_start: '2026-01-01', season_end: '2026-12-31',
      points_table: [500, 300], handicap_cap: '30.0', entry_fee_cents: 0, archived: false,
      admin_name: 'Marcos', member_count: 7, proposed_handicap: '18.0', is_member: false,
    });
    expect(await getLeagueByCode('abc')).toEqual({
      id: 'L1', name: 'Tour', seasonStart: '2026-01-01', seasonEnd: '2026-12-31',
      pointsTable: [500, 300], handicapCap: 30, entryFeeCents: 0, format: 'stableford', archived: false,
      adminName: 'Marcos', memberCount: 7, proposedHandicap: 18, isMember: false, invitees: [], myRequest: null,
    });
    expect(lastRpc()).toEqual(['get_league_by_code', { p_code: 'abc' }]);
    ok(null);
    expect(await getLeagueByCode('zzz')).toBeNull();
  });

  test('joinLeague', async () => {
    ok({ league_id: 'L1', pending: false });
    expect(await joinLeague('ABC', 20)).toEqual({ leagueId: 'L1', pending: false, requestId: null, kind: null });
    expect(lastRpc()).toEqual(['join_league', { p_code: 'ABC', p_proposed_handicap: 20, p_client: 2 }]);
    // A server before 20261126000001 sends league_id only: joined.
    ok({ league_id: 'L1' });
    expect(await joinLeague('ABC', 20)).toMatchObject({ leagueId: 'L1', pending: false });
  });

  test('joinLeague on a server without p_client calls again without it', async () => {
    const { supabase } = require('../../lib/supabase');
    const spy = jest.spyOn(supabase, 'rpc').mockResolvedValueOnce({
      data: null, error: { code: 'PGRST202', message: 'Could not find the function public.join_league(p_client, p_code)' },
    });
    ok({ league_id: 'L1' });
    expect(await joinLeague('ABC', 20)).toMatchObject({ leagueId: 'L1', pending: false });
    expect(spy.mock.calls.map((c) => c[1].p_client)).toEqual([2, undefined]);
    spy.mockRestore();
  });

  test('join request reads on a server without them: none', async () => {
    const { supabase } = require('../../lib/supabase');
    const missing = { data: null, error: { code: 'PGRST202', message: 'Could not find the function' } };
    const spy = jest.spyOn(supabase, 'rpc').mockResolvedValue(missing);
    expect(await listLeagueJoinRequests('L1')).toEqual([]);
    expect(await getMyLeagueJoinRequest('ABC')).toBeNull();
    spy.mockRestore();
  });

  test('joinLeague can answer with a join request', async () => {
    ok({ league_id: 'L1', pending: true, request_id: 'R1', kind: 'reclaim' });
    expect(await joinLeague('ABC', null, null, 'I1'))
      .toEqual({ leagueId: 'L1', pending: true, requestId: 'R1', kind: 'reclaim' });
  });

  test('the summary carries my latest join request and flags claimed spots', async () => {
    ok({
      id: 'L1', name: 'Tour',
      invitees: [{ id: 'I1', name: 'Javi Ortega', claimed: true }, { id: 'I2', name: 'Pilar Sanz', claimed: false }],
      my_request: { id: 'R1', kind: 'new', status: 'pending', spot_name: null },
    });
    const s = await getLeagueByCode('abc');
    expect(s.invitees).toEqual([
      { id: 'I1', name: 'Javi Ortega', claimed: true }, { id: 'I2', name: 'Pilar Sanz', claimed: false },
    ]);
    expect(s.myRequest).toEqual({ id: 'R1', kind: 'new', status: 'pending', spotName: null });
    ok({ name: 'Tour', invitees: [{ id: 'I1', name: 'Javi Ortega', claimed: true }] });
    expect((await getLeagueInvitePreview('abc')).invitees).toEqual([{ id: 'I1', name: 'Javi Ortega', claimed: true }]);
  });

  test('joinLeague sends p_invitee only when a spot was picked', async () => {
    ok({ league_id: 'L1' });
    await joinLeague('ABC', 18.4, 'Javi Ortega', 'I1');
    expect(lastRpc()).toEqual(['join_league', {
      p_code: 'ABC', p_proposed_handicap: 18.4, p_display_name: 'Javi Ortega', p_invitee: 'I1', p_client: 2,
    }]);
  });

  test('createLeague sends a reserved spot as { name, handicap }', async () => {
    ok({ id: 'L1', invite_code: 'ABC123' });
    await createLeague({
      name: 'Tour', seasonStart: '2026-01-01', seasonEnd: '2026-12-31',
      members: [{ userId: 'u2', handicap: 18 }, { name: 'Javi Ortega', handicap: 18.4 }, { name: 'Pilar Sanz' }],
    });
    expect(lastRpc()[1].p_members).toEqual([
      { user_id: 'u2', handicap: 18 },
      { name: 'Javi Ortega', handicap: 18.4 },
      { name: 'Pilar Sanz', handicap: null },
    ]);
  });

  test('invitees ride along on the summary and the invite preview (id, name, claimed; no handicap)', async () => {
    ok({ id: 'L1', name: 'Tour', invitees: [{ id: 'I1', name: 'Javi Ortega', handicap: 18.4 }] });
    expect((await getLeagueByCode('abc')).invitees).toEqual([{ id: 'I1', name: 'Javi Ortega', claimed: false }]);
    ok({ name: 'Tour', invitees: [{ id: 'I1', name: 'Javi Ortega' }] });
    expect((await getLeagueInvitePreview('abc')).invitees).toEqual([{ id: 'I1', name: 'Javi Ortega', claimed: false }]);
    ok({ name: 'Tour' });
    expect((await getLeagueInvitePreview('abc')).invitees).toEqual([]);
  });

  test('getLeagueInvitee maps the spot, null when gone', async () => {
    ok({ id: 'I1', name: 'Javi Ortega', handicap: '18.4', claimed: false });
    expect(await getLeagueInvitee('ABC', 'I1')).toEqual({
      id: 'I1', name: 'Javi Ortega', handicap: 18.4, claimed: false, claimedAt: null, holderHandicap: null, holderCards: null,
    });
    expect(lastRpc()).toEqual(['get_league_invitee', { p_code: 'ABC', p_invitee: 'I1' }]);
    ok({ id: 'I1', name: 'Javi Ortega', handicap: null, claimed: true });
    expect(await getLeagueInvitee('ABC', 'I1')).toMatchObject({ handicap: null, claimed: true });
    // A claimed spot: what reclaiming it brings.
    ok({ id: 'I1', name: 'Javi Ortega', handicap: '18.0', claimed: true, claimed_at: 't1', holder_handicap: '14.2', holder_cards: 2 });
    expect(await getLeagueInvitee('ABC', 'I1')).toMatchObject({ claimedAt: 't1', holderHandicap: 14.2, holderCards: 2 });
    ok(null);
    expect(await getLeagueInvitee('ABC', 'I1')).toBeNull();
  });

  test('listLeagueInvitees, removeLeagueInvitee', async () => {
    ok([{ id: 'I1', name: 'Javi Ortega', handicap: '18.4', created_at: 't' }]);
    expect(await listLeagueInvitees('L1')).toEqual([{ id: 'I1', name: 'Javi Ortega', handicap: 18.4, createdAt: 't' }]);
    expect(lastRpc()).toEqual(['get_league_invitees', { p_league: 'L1' }]);
    await removeLeagueInvitee('L1', 'I1');
    expect(lastRpc()).toEqual(['remove_league_invitee', { p_league: 'L1', p_invitee: 'I1' }]);
  });

  test('listLeagueJoinRequests maps the pending requests and the spot holder', async () => {
    ok([{
      id: 'R1', kind: 'reclaim', user_id: 'u2', name: 'Pablo', proposed_handicap: null,
      invitee_id: 'I1', spot_name: 'Pablo Spot', spot_handicap: '18.0', created_at: 't',
      holder_user_id: 'u1', holder_name: 'Pablo Old', holder_cards: 2, holder_is_guest: true,
      holder_handicap: '14.2',
    }]);
    expect(await listLeagueJoinRequests('L1')).toEqual([{
      id: 'R1', kind: 'reclaim', status: 'pending', userId: 'u2', name: 'Pablo', proposedHandicap: null,
      inviteeId: 'I1', spotName: 'Pablo Spot', spotHandicap: 18, createdAt: 't', decidedAt: null,
      decidedByName: null,
      holder: { userId: 'u1', name: 'Pablo Old', cards: 2, isGuest: true, handicap: 14.2 },
    }]);
    expect(lastRpc()).toEqual(['get_league_join_requests', { p_league: 'L1' }]);
    ok(null);
    expect(await listLeagueJoinRequests('L1')).toEqual([]);
  });

  test('getMyLeagueJoinRequest maps my request, null when none', async () => {
    ok({
      id: 'R1', kind: 'new', status: 'rejected', spot_name: null, created_at: 't1', decided_at: 't2', decided_by_name: 'Ana',
    });
    expect(await getMyLeagueJoinRequest('ABC')).toMatchObject({
      id: 'R1', kind: 'new', status: 'rejected', spotName: null, createdAt: 't1', decidedAt: 't2', decidedByName: 'Ana', holder: null,
    });
    expect(lastRpc()).toEqual(['get_my_league_join_request', { p_code: 'ABC' }]);
    ok(null);
    expect(await getMyLeagueJoinRequest('ABC')).toBeNull();
  });

  test('cancelLeagueJoinRequest, decideLeagueJoinRequest', async () => {
    await cancelLeagueJoinRequest('R1');
    expect(lastRpc()).toEqual(['cancel_league_join_request', { p_id: 'R1' }]);
    ok({ id: 'R1', status: 'approved', kind: 'reclaim', user_id: 'u2', league_handicap: '18.0', cards: 2 });
    expect(await decideLeagueJoinRequest('R1', true)).toEqual({
      id: 'R1', status: 'approved', kind: 'reclaim', userId: 'u2', leagueHandicap: 18, cards: 2,
    });
    expect(lastRpc()).toEqual(['decide_league_join_request', { p_id: 'R1', p_approve: true, p_handicap: null }]);
    ok({ id: 'R2', status: 'approved', kind: 'new', user_id: 'u3', league_handicap: '28.0', cards: null });
    await decideLeagueJoinRequest('R2', true, 35);
    expect(lastRpc()).toEqual(['decide_league_join_request', { p_id: 'R2', p_approve: true, p_handicap: 35 }]);
    ok({ id: 'R3', status: 'rejected', kind: 'new', user_id: 'u4', league_handicap: null, cards: null });
    expect(await decideLeagueJoinRequest('R3', false)).toMatchObject({ status: 'rejected', leagueHandicap: null });
    expect(lastRpc()[1]).toEqual({ p_id: 'R3', p_approve: false, p_handicap: null });
  });

  test('a reclaim refusal keeps its hint', async () => {
    mockState.rpcResult = {
      data: null,
      error: { code: 'P0001', message: 'Both accounts have a card for October 2026. Void one of them first.', hint: 'card_conflict' },
    };
    await expect(decideLeagueJoinRequest('R1', true)).rejects.toMatchObject({ hint: 'card_conflict', code: 'P0001' });
  });

  test('setLeagueHandicap returns the clamped number', async () => {
    ok('30.0');
    expect(await setLeagueHandicap('L1', 'u2', 36)).toBe(30);
    expect(lastRpc()).toEqual(['set_league_handicap', { p_league: 'L1', p_user: 'u2', p_value: 36 }]);
  });

  test('setLeagueFeePaid, leaveLeague', async () => {
    await setLeagueFeePaid('L1', 'u2', true);
    expect(lastRpc()).toEqual(['set_league_fee_paid', { p_league: 'L1', p_user: 'u2', p_paid: true }]);
    await leaveLeague('L1');
    expect(lastRpc()).toEqual(['leave_league', { p_league: 'L1' }]);
  });

  test('setLeagueRole, archiveLeague', async () => {
    await setLeagueRole('L1', 'u2', 'admin');
    expect(lastRpc()).toEqual(['set_league_role', { p_league: 'L1', p_user: 'u2', p_role: 'admin' }]);
    await archiveLeague('L1');
    expect(lastRpc()).toEqual(['archive_league', { p_league: 'L1' }]);
  });

  test('deleteLeague removes the proof photos, then the league, then the cache', async () => {
    AsyncStorage.__store.set('@golf_league_cache:L1', '{}');
    mockState.proofList = { data: [{ name: 'C1.jpg' }, { name: 'C2.jpg' }], error: null };
    await deleteLeague('L1');
    expect(mockState.removed).toEqual([{ bucket: 'league-proofs', paths: ['L1/C1.jpg', 'L1/C2.jpg'] }]);
    expect(lastRpc()).toEqual(['delete_league', { p_league: 'L1' }]);
    expect(AsyncStorage.__store.has('@golf_league_cache:L1')).toBe(false);
  });

  test('deleteLeague still deletes when listing the photos fails, and keeps the cache on RPC error', async () => {
    mockState.proofList = new Error('network');
    await deleteLeague('L1');
    expect(lastRpc()).toEqual(['delete_league', { p_league: 'L1' }]);

    AsyncStorage.__store.set('@golf_league_cache:L2', '{}');
    mockState.rpcResult = { data: null, error: { code: '42501', message: 'Only the league admin can do that.' } };
    await expect(deleteLeague('L2')).rejects.toMatchObject({ message: 'Only the league admin can do that.' });
    expect(AsyncStorage.__store.has('@golf_league_cache:L2')).toBe(true);
  });

  test('updateLeagueRules sends null for omitted fields', async () => {
    await updateLeagueRules('L1', { name: 'New', cap: 28 });
    expect(lastRpc()).toEqual(['update_league_rules', {
      p_league: 'L1', p_name: 'New', p_season_start: null, p_season_end: null,
      p_points_table: null, p_cap: 28, p_fee_cents: null,
    }]);
  });

  test('updateLeagueRules sends participation points only when given', async () => {
    await updateLeagueRules('L1', { participationPoints: 15 });
    expect(lastRpc()[1]).toMatchObject({ p_league: 'L1', p_participation_points: 15, p_name: null });
    await updateLeagueRules('L1', { name: 'New' });
    expect(lastRpc()[1]).not.toHaveProperty('p_participation_points');
  });

  test('handicap votes', async () => {
    ok('V1');
    expect(await openHandicapVote('L1', 'u2', 27)).toBe('V1');
    expect(lastRpc()).toEqual(['open_handicap_vote', { p_league: 'L1', p_subject: 'u2', p_proposed: 27 }]);
    ok({ status: 'passed', yes: 5, no: 1, threshold: 5 });
    expect(await castHandicapBallot('V1', true)).toEqual({ status: 'passed', yes: 5, no: 1, threshold: 5 });
    expect(lastRpc()).toEqual(['cast_handicap_ballot', { p_vote: 'V1', p_yes: true }]);
  });

  test('announceLeagueCard (app) sends game ids and maps the result', async () => {
    ok({ id: 'C1', month: '2026-10-01', announced_at: '2026-10-04T10:00:00Z', league_handicap: '18.0' });
    const res = await announceLeagueCard({
      leagueId: 'L1', source: 'app', course: { name: 'El Saler', tee: 'Yellow' },
      teeTime: '2026-10-04T11:00:00Z', tournamentId: 't1', roundId: 'r1', playerId: 'p1',
    });
    expect(res).toEqual({
      id: 'C1', month: '2026-10-01', announcedAt: '2026-10-04T10:00:00Z', leagueHandicap: 18,
      postBy: null, status: null, existing: false,
    });
    expect(lastRpc()).toEqual(['announce_league_card', {
      p_league: 'L1', p_source: 'app', p_course: { name: 'El Saler', tee: 'Yellow' },
      p_tee_time: '2026-10-04T11:00:00Z', p_tournament_id: 't1', p_round_id: 'r1', p_player_id: 'p1',
    }]);
  });

  test('announceLeagueCard maps post_by, status and an existing card (R16)', async () => {
    ok({
      id: 'C1', month: '2026-10-01', announced_at: 'x', league_handicap: null,
      post_by: null, status: 'playing', existing: true,
    });
    const res = await announceLeagueCard({
      leagueId: 'L1', source: 'app', course: { name: 'X' }, tournamentId: 't1', roundId: 'r1', playerId: 'p1',
    });
    expect(res).toMatchObject({ postBy: null, status: 'playing', existing: true });
  });

  test('announceLeagueCard sends the scoring mode only when given', async () => {
    ok({ id: 'C1', month: '2026-10-01', announced_at: 'x', league_handicap: null });
    await announceLeagueCard({
      leagueId: 'L1', source: 'app', course: { name: 'X' }, tournamentId: 't1', roundId: 'r1', playerId: 'p1',
      scoringMode: 'stableford',
    });
    expect(lastRpc()[1]).toMatchObject({ p_scoring_mode: 'stableford' });
  });

  test('announceLeagueCard (offapp) defaults game ids to null', async () => {
    ok({ id: 'C1', month: '2026-10-01', announced_at: 'x', league_handicap: null });
    const res = await announceLeagueCard({ leagueId: 'L1', source: 'offapp', course: { name: 'X' } });
    expect(res.leagueHandicap).toBeNull();
    expect(lastRpc()[1]).toMatchObject({
      p_tee_time: null, p_tournament_id: null, p_round_id: null, p_player_id: null,
    });
  });

  test('notifyLeagueTeeOff', async () => {
    await notifyLeagueTeeOff('C1');
    expect(lastRpc()).toEqual(['notify_league_tee_off', { p_card: 'C1' }]);
  });

  test('submitLeagueCard', async () => {
    ok({ id: 'C1', status: 'submitted', not_announced: true, first_shot_at: '2026-10-04T09:00:00Z' });
    const res = await submitLeagueCard({
      cardId: 'C1', holes: { 1: 5 }, gross: 5, points: 1, playingHandicap: 20, playedOn: '2026-10-04',
    });
    // An older server returns no score: the new fields read null.
    expect(res).toEqual({
      id: 'C1', status: 'submitted', notAnnounced: true, firstShotAt: '2026-10-04T09:00:00Z',
      points: null, toPar: null, gross: null, netDifferential: null, playingHandicap: null, teeVerified: null,
      lateAt: null,
    });
    expect(lastRpc()).toEqual(['submit_league_card', {
      p_card: 'C1', p_holes: { 1: 5 }, p_gross: 5, p_points: 1, p_playing_handicap: 20,
      p_played_on: '2026-10-04',
    }]);
  });

  test('submitLeagueCard returns the server-scored values', async () => {
    ok({
      id: 'C1', status: 'submitted', not_announced: false, points: 36, gross: 88, playing_handicap: 16,
      tee_verified: true, differential: 14.2, net_differential: '-1.8',
    });
    const res = await submitLeagueCard({ cardId: 'C1', holes: {}, gross: 0, points: 0, playingHandicap: 0 });
    expect(res).toMatchObject({ points: 36, gross: 88, netDifferential: -1.8, playingHandicap: 16, teeVerified: true });
  });

  test('addUnannouncedLeagueCard', async () => {
    ok({ id: 'C2', month: '2026-10-01', status: 'submitted', not_announced: true });
    const res = await addUnannouncedLeagueCard({
      leagueId: 'L1', course: { name: 'X' }, playedOn: '2026-10-03', holes: { 1: 4 },
      gross: 4, points: 2, playingHandicap: 18,
    });
    expect(res).toEqual({
      id: 'C2', month: '2026-10-01', status: 'submitted', notAnnounced: true, toPar: null, lateAt: null,
    });
    expect(lastRpc()).toEqual(['add_unannounced_league_card', {
      p_league: 'L1', p_course: { name: 'X' }, p_tee_time: null, p_played_on: '2026-10-03',
      p_holes: { 1: 4 }, p_gross: 4, p_points: 2, p_playing_handicap: 18,
    }]);
  });

  test('addLateAppLeagueCard', async () => {
    ok({
      id: 'C3', month: '2026-11-01', status: 'submitted', late_at: '2026-12-04T10:00:00Z', points: 34, to_par: null,
    });
    const res = await addLateAppLeagueCard({
      leagueId: 'L1', tournamentId: 't1', roundId: 'r1', playerId: 'p1',
    });
    expect(res).toEqual({
      id: 'C3', month: '2026-11-01', status: 'submitted', lateAt: '2026-12-04T10:00:00Z', points: 34, toPar: null,
    });
    expect(lastRpc()).toEqual(['add_late_app_league_card', {
      p_league: 'L1', p_tournament_id: 't1', p_round_id: 'r1', p_player_id: 'p1',
    }]);
  });

  test('confirmLeagueCardByPartner: success and a non-error failure', async () => {
    ok({ confirmed: true, settled: 18, matches: 18, marked: 18, partner_user_id: 'u9', partner_name: 'Javi' });
    expect(await confirmLeagueCardByPartner('C1')).toEqual({
      confirmed: true, reason: null, settled: 18, matches: 18, marked: 18,
      partnerUserId: 'u9', partnerName: 'Javi',
    });
    expect(lastRpc()).toEqual(['confirm_league_card_by_partner', { p_card: 'C1' }]);
    ok({ confirmed: false, reason: 'not_settled', settled: 17, matches: 17, marked: 17 });
    const fail = await confirmLeagueCardByPartner('C1');
    expect(fail).toMatchObject({ confirmed: false, reason: 'not_settled', settled: 17, partnerName: null });
  });

  test('getLeagueMarkerCandidates maps the pending request and the candidates', async () => {
    ok({
      pending: {
        user_id: 'u2', name: 'Javi Ortega', requested_at: '2026-10-13T09:00:00Z', reminded_at: null, expires_at: '2026-10-19T09:00:00Z',
      },
      candidates: [{ user_id: 'u2', name: 'Javi Ortega', in_league: true, marked: 12 }, { user_id: 'u3', name: 'Ana', in_league: false }],
    });
    expect(await getLeagueMarkerCandidates('C1')).toEqual({
      pending: {
        userId: 'u2', name: 'Javi Ortega', requestedAt: '2026-10-13T09:00:00Z', remindedAt: null, expiresAt: '2026-10-19T09:00:00Z',
      },
      candidates: [
        { userId: 'u2', name: 'Javi Ortega', inLeague: true, marked: 12 },
        { userId: 'u3', name: 'Ana', inLeague: false, marked: 0 },
      ],
    });
    expect(lastRpc()).toEqual(['get_league_marker_candidates', { p_card: 'C1' }]);
    ok({ pending: null, candidates: [] });
    expect(await getLeagueMarkerCandidates('C1')).toEqual({ pending: null, candidates: [] });
  });

  test('requestLeagueMarker, remindLeagueMarker, cancelLeagueMarkerRequest', async () => {
    ok({ marker_user_id: 'u2', marker_name: 'Javi Ortega', expires_at: '2026-10-19T09:00:00Z' });
    expect(await requestLeagueMarker('C1', 'u2')).toEqual({
      markerUserId: 'u2', markerName: 'Javi Ortega', expiresAt: '2026-10-19T09:00:00Z',
    });
    expect(lastRpc()).toEqual(['request_league_marker', { p_card: 'C1', p_user: 'u2' }]);
    ok({ reminded_at: '2026-10-14T09:00:00Z' });
    expect(await remindLeagueMarker('C1')).toEqual({ remindedAt: '2026-10-14T09:00:00Z' });
    expect(lastRpc()).toEqual(['remind_league_marker', { p_card: 'C1' }]);
    ok(null);
    await cancelLeagueMarkerRequest('C1');
    expect(lastRpc()).toEqual(['cancel_league_marker_request', { p_card: 'C1' }]);
    mockState.rpcResult = { data: null, error: { code: 'P0001', message: 'You can remind once a day.' } };
    await expect(remindLeagueMarker('C1')).rejects.toThrow('You can remind once a day.');
  });

  test('attachLeagueProof, createMarkerToken, voidLeagueCard, recordLeagueFinal', async () => {
    await attachLeagueProof('C1', 'L1/C1.jpg', 'photo', 'Pepe');
    expect(lastRpc()).toEqual(['attach_league_proof', {
      p_card: 'C1', p_path: 'L1/C1.jpg', p_kind: 'photo', p_marker_name: 'Pepe',
    }]);
    ok({ token: 'tok', expires_at: '2026-10-04T12:00:00Z' });
    expect(await createMarkerToken('C1')).toEqual({ token: 'tok', expiresAt: '2026-10-04T12:00:00Z' });
    expect(lastRpc()).toEqual(['create_marker_token', { p_card: 'C1' }]);
    await voidLeagueCard('C1', 'duplicate');
    expect(lastRpc()).toEqual(['void_league_card', { p_card: 'C1', p_reason: 'duplicate' }]);
    await recordLeagueFinal('L1', 't9', { u1: 2 });
    expect(lastRpc()).toEqual(['record_league_final', {
      p_league: 'L1', p_tournament_id: 't9', p_strokes: { u1: 2 },
    }]);
  });
});

describe('post deadline RPCs', () => {
  test('rescheduleLeagueCard, reopenLeagueCard, approveLeagueCard', async () => {
    ok({ id: 'C1', tee_time: '2026-10-12T08:00:00Z', post_by: '2026-10-12T16:00:00Z' });
    // reschedulesLeft is null from a server before 20261016000000.
    expect(await rescheduleLeagueCard('C1', '2026-10-12T08:00:00Z'))
      .toEqual({ id: 'C1', teeTime: '2026-10-12T08:00:00Z', postBy: '2026-10-12T16:00:00Z', reschedulesLeft: null });
    expect(lastRpc()).toEqual(['reschedule_league_card', { p_card: 'C1', p_tee_time: '2026-10-12T08:00:00Z' }]);
    ok({ id: 'C1', status: 'announced', post_by: '2026-10-12T16:00:00Z' });
    expect(await reopenLeagueCard('C1')).toEqual({ id: 'C1', status: 'announced', postBy: '2026-10-12T16:00:00Z' });
    expect(lastRpc()).toEqual(['reopen_league_card', { p_card: 'C1' }]);
    ok({ id: 'C1', approved_at: '2026-10-12T09:00:00Z' });
    expect(await approveLeagueCard('C1')).toEqual({ id: 'C1', approvedAt: '2026-10-12T09:00:00Z' });
    expect(lastRpc()).toEqual(['approve_league_card', { p_card: 'C1' }]);
  });

  test('a refusal keeps its hint for the screen', async () => {
    mockState.rpcResult = { data: null, error: { code: 'P0001', message: 'Too late to move it.', hint: 'tee_time_passed' } };
    const err = await rescheduleLeagueCard('C1', 'x').catch((e) => e);
    expect(err).toBeInstanceOf(LeagueError);
    expect(err.hint).toBe('tee_time_passed');
  });
});

describe('integrity RPCs (20261016000000)', () => {
  test('withdrawLeagueCard sends the card and maps the result', async () => {
    ok({ id: 'C1', status: 'void', void_kind: 'withdrawn' });
    expect(await withdrawLeagueCard('C1')).toEqual({ id: 'C1', status: 'void', voidKind: 'withdrawn' });
    expect(lastRpc()).toEqual(['withdraw_league_card', { p_card: 'C1' }]);
  });

  test('getLeagueCardEvents maps the timeline; [] for no data', async () => {
    ok([{
      id: 7, card_id: 'C1', kind: 'confirmed', actor_user_id: null, actor_name: 'Lucía', how: 'qr',
      note: null, data: { proof: false }, created_at: '2026-10-13T12:00:00Z',
    }, {
      id: 8, card_id: 'C1', kind: 'missed', actor_user_id: null, actor_name: null, how: null,
      note: null, data: null, created_at: '2026-10-13T13:00:00Z',
    }]);
    expect(await getLeagueCardEvents('C1')).toEqual([
      {
        id: 7, cardId: 'C1', kind: 'confirmed', actorUserId: null, actorName: 'Lucía', how: 'qr',
        note: null, data: { proof: false }, at: '2026-10-13T12:00:00Z',
      },
      {
        id: 8, cardId: 'C1', kind: 'missed', actorUserId: null, actorName: null, how: null,
        note: null, data: {}, at: '2026-10-13T13:00:00Z',
      },
    ]);
    expect(lastRpc()).toEqual(['get_league_card_events', { p_card: 'C1' }]);
    ok(null);
    expect(await getLeagueCardEvents('C1')).toEqual([]);
  });

  test('getLeagueGameStatus sends the game round and maps each member', async () => {
    ok([{
      player_id: 'pA', user_id: 'u1', name: 'Ana', is_me: true, league_handicap: '18.0', month: '2026-10-01',
      has_card: true, card_id: 'C1', card_status: 'playing', card_source: 'app', this_round: true,
    }, {
      player_id: 'pB', user_id: 'u2', name: 'Bea', is_me: false, league_handicap: null, month: '2026-10-01',
      has_card: false, card_id: null, card_status: null, card_source: null, this_round: false,
    }]);
    expect(await getLeagueGameStatus('L1', 't1', 'r1')).toEqual([
      {
        playerId: 'pA', userId: 'u1', name: 'Ana', isMe: true, leagueHandicap: 18, month: '2026-10-01',
        hasCard: true, cardId: 'C1', cardStatus: 'playing', cardSource: 'app', thisRound: true,
      },
      {
        playerId: 'pB', userId: 'u2', name: 'Bea', isMe: false, leagueHandicap: null, month: '2026-10-01',
        hasCard: false, cardId: null, cardStatus: null, cardSource: null, thisRound: false,
      },
    ]);
    expect(lastRpc()).toEqual(['get_league_game_status', { p_league: 'L1', p_tournament: 't1', p_round: 'r1' }]);
  });

  test('member admin RPCs send their arguments', async () => {
    await removeLeagueMember('L1', 'u2');
    expect(lastRpc()).toEqual(['remove_league_member', { p_league: 'L1', p_user: 'u2' }]);
    ok({ invite_code: 'NEWCODE2' });
    expect(await rotateLeagueInviteCode('L1')).toEqual({ inviteCode: 'NEWCODE2' });
    expect(lastRpc()).toEqual(['rotate_league_invite_code', { p_league: 'L1' }]);
    ok(null);
    await releaseLeagueInvitee('L1', 'i1');
    expect(lastRpc()).toEqual(['release_league_invitee', { p_league: 'L1', p_invitee: 'i1' }]);
  });

  test('the server hints come through on the error', async () => {
    mockState.rpcResult = {
      data: null,
      error: { code: 'P0001', message: 'October is closed: its cards can\'t change any more.', hint: 'month_closed' },
    };
    await expect(withdrawLeagueCard('C1')).rejects.toMatchObject({ hint: 'month_closed', offline: false });
  });
});

describe('errors', () => {
  test('a server refusal keeps the postgres message, code and hint', async () => {
    mockState.rpcResult = {
      data: null,
      error: { code: 'P0001', message: 'You already have your October card.', hint: 'card_exists' },
    };
    const err = await announceLeagueCard({ leagueId: 'L1', source: 'offapp', course: { name: 'X' } })
      .catch((e) => e);
    expect(err).toBeInstanceOf(LeagueError);
    expect(err.message).toBe('You already have your October card.');
    expect(err.code).toBe('P0001');
    expect(err.hint).toBe('card_exists');
    expect(err.offline).toBe(false);
  });

  test('an error without a code is a network failure: offline', async () => {
    mockState.rpcResult = { data: null, error: { message: 'TypeError: Failed to fetch' } };
    const err = await submitLeagueCard({ cardId: 'C1', holes: {}, gross: 0, points: 0, playingHandicap: 0 })
      .catch((e) => e);
    expect(err).toBeInstanceOf(LeagueError);
    expect(err.offline).toBe(true);
  });

  test('a rejected fetch is offline too', async () => {
    mockState.rpcThrows = new TypeError('Network request failed');
    const err = await announceLeagueCard({ leagueId: 'L1', source: 'offapp', course: { name: 'X' } })
      .catch((e) => e);
    expect(err.offline).toBe(true);
  });

  test('a league that no longer exists reads as league_gone', async () => {
    mockState.tables.leagues = { data: null, error: null };
    await expect(getLeague('L1')).rejects.toMatchObject({
      name: 'LeagueError', code: 'league_gone', message: 'This league no longer exists.',
    });
  });

  test('read errors propagate as LeagueError', async () => {
    mockState.tables.leagues = { data: null, error: { code: '42501', message: 'permission denied' } };
    await expect(getLeague('L1')).rejects.toMatchObject({ name: 'LeagueError', message: 'permission denied' });
  });
});

describe('reads and cache', () => {
  const leagueRow = {
    id: 'L1', name: 'Tour', season_start: '2026-01-01', season_end: '2026-12-31', created_by: 'me',
    points_table: [500, 300], handicap_cap: '30.0', entry_fee_cents: 1000, invite_code: 'ABC',
    archived_at: null,
  };
  const cardRow = (over) => ({
    id: 'C1', league_id: 'L1', user_id: 'me', month: '2026-10-01', source: 'app', status: 'confirmed',
    announced_at: '2026-10-04T09:00:00Z', first_shot_at: '2026-10-04T10:00:00Z', not_announced: false,
    league_handicap: '18.0', playing_handicap: 20, holes: { 1: 4 }, gross: 80, points: 36,
    confirmation: 'partner', confirmed_by_name: 'Javi', ...over,
  });

  test('getMyLeagues returns active memberships with my role', async () => {
    mockState.tables.league_members = {
      data: [
        { role: 'admin', league_handicap: '18.0', leagues: leagueRow },
        { role: 'member', league_handicap: null, leagues: null },
      ],
      error: null,
    };
    const res = await getMyLeagues();
    expect(res).toHaveLength(1);
    expect(res[0]).toMatchObject({ id: 'L1', name: 'Tour', role: 'admin', leagueHandicap: 18, handicapCap: 30 });
    const ops = mockState.queries[0].ops;
    expect(ops).toContainEqual(['eq', 'user_id', 'me']);
    expect(ops).toContainEqual(['is', 'left_at', null]);
  });

  test('getMyLeagues is empty when signed out', async () => {
    mockState.user = null;
    expect(await getMyLeagues()).toEqual([]);
  });

  test('getMyCardsForMonth reads my cards for that month that take it (an admin void does, R15b)', async () => {
    mockState.tables.league_cards = {
      data: [
        { id: 'c1', league_id: 'L1', user_id: 'me', month: '2026-10-01', status: 'playing' },
        { id: 'c2', league_id: 'L2', user_id: 'me', month: '2026-10-01', status: 'void', void_kind: 'admin' },
        { id: 'c3', league_id: 'L3', user_id: 'me', month: '2026-10-01', status: 'void', void_kind: 'withdrawn' },
        { id: 'c4', league_id: 'L4', user_id: 'me', month: '2026-10-01', status: 'void' },
      ],
      error: null,
    };
    const res = await getMyCardsForMonth('2026-10');
    expect(res.map((c) => c.id)).toEqual(['c1', 'c2']);
    expect(res[0]).toEqual(expect.objectContaining({ id: 'c1', leagueId: 'L1', monthKey: '2026-10' }));
    const ops = mockState.queries[0].ops;
    expect(ops).toContainEqual(['eq', 'user_id', 'me']);
    expect(ops).toContainEqual(['eq', 'month', '2026-10-01']);
  });

  test('getMyLeagueCardsForRound reads my cards of that game round that take the month', async () => {
    mockState.tables.league_cards = {
      data: [
        { id: 'c1', league_id: 'L1', user_id: 'me', month: '2026-10-01', status: 'playing', tournament_id: 't1', round_id: 'r1' },
        { id: 'c2', league_id: 'L2', user_id: 'me', month: '2026-10-01', status: 'void', void_kind: 'withdrawn' },
      ],
      error: null,
    };
    const res = await getMyLeagueCardsForRound('t1', 'r1');
    expect(res.map((c) => c.id)).toEqual(['c1']);
    const ops = mockState.queries[0].ops;
    expect(ops).toContainEqual(['eq', 'user_id', 'me']);
    expect(ops).toContainEqual(['eq', 'tournament_id', 't1']);
    expect(ops).toContainEqual(['eq', 'round_id', 'r1']);
    expect(await getMyLeagueCardsForRound(null, 'r1')).toEqual([]);
  });

  test('rowToCard maps late_at (null when absent)', () => {
    expect(rowToCard({ id: 'c', status: 'submitted', late_at: '2026-12-04T10:00:00Z' }).lateAt).toBe('2026-12-04T10:00:00Z');
    expect(rowToCard({ id: 'c', status: 'submitted' }).lateAt).toBeNull();
  });

  test('rowToCard maps void_kind and the R11/R7 counters, defaults when absent', () => {
    expect(rowToCard({ id: 'c', status: 'void', void_kind: 'admin' }).voidKind).toBe('admin');
    expect(rowToCard({ id: 'c', status: 'void' })).toMatchObject({ voidKind: null, returnedResubmits: 0, reschedules: 0 });
    expect(rowToCard({ id: 'c', status: 'announced', returned_resubmits: 1, reschedules: 2 }))
      .toMatchObject({ returnedResubmits: 1, reschedules: 2 });
  });

  test('getMyCardsForMonth keeps a withdrawn card that was played after all', async () => {
    mockState.tables.league_cards = {
      data: [{ id: 'c5', league_id: 'L1', user_id: 'me', month: '2026-10-01', status: 'void', void_kind: 'withdrawn_after_play' }],
      error: null,
    };
    expect((await getMyCardsForMonth('2026-10')).map((c) => c.id)).toEqual(['c5']);
  });

  test('getLeagueMemberEvents reads the membership log, oldest first', async () => {
    mockState.tables.league_member_events = {
      data: [{
        id: 1, league_id: 'L1', kind: 'removed', user_id: 'u2', invitee_id: null, actor_user_id: 'u1',
        data: { name: 'Pablo' }, created_at: '2026-10-13T10:00:00Z',
      }],
      error: null,
    };
    expect(await getLeagueMemberEvents('L1')).toEqual([{
      id: 1, leagueId: 'L1', kind: 'removed', userId: 'u2', inviteeId: null, actorUserId: 'u1',
      data: { name: 'Pablo' }, at: '2026-10-13T10:00:00Z',
    }]);
    const ops = mockState.queries[0].ops;
    expect(ops).toContainEqual(['eq', 'league_id', 'L1']);
    expect(ops).toContainEqual(['order', 'created_at', { ascending: true }]);
  });

  test('getLeagueCard reads one card by id', async () => {
    mockState.tables.league_cards = {
      data: { id: 'c1', league_id: 'L1', user_id: 'me', month: '2026-10-01', status: 'confirmed' },
      error: null,
    };
    const res = await getLeagueCard('c1');
    expect(res).toMatchObject({ id: 'c1', status: 'confirmed', monthKey: '2026-10' });
    const ops = mockState.queries[0].ops;
    expect(ops).toContainEqual(['eq', 'id', 'c1']);
    expect(ops).toContainEqual(['maybeSingle']);
  });

  test('getLeagueCard returns null for a card the select does not return', async () => {
    mockState.tables.league_cards = { data: null, error: null };
    expect(await getLeagueCard('gone')).toBeNull();
    expect(await getLeagueCard(null)).toBeNull();
  });

  test('rowToCard matches the fields leagueRules/leagueStandings read', () => {
    const c = rowToCard(cardRow());
    expect(c).toMatchObject({
      userId: 'me', status: 'confirmed', points: 36, month: '2026-10-01', monthKey: '2026-10',
      announcedAt: '2026-10-04T09:00:00Z', firstShotAt: '2026-10-04T10:00:00Z', notAnnounced: false,
      leagueHandicap: 18, playingHandicap: 20, confirmation: 'partner', confirmedByName: 'Javi',
    });
  });

  test('rowToCard maps the deadline and approval columns, null when absent', () => {
    expect(rowToCard({ ...cardRow(), post_by: '2026-10-04T18:00:00Z', approved_by: 'u9', approved_at: '2026-10-05T00:00:00Z' }))
      .toMatchObject({ postBy: '2026-10-04T18:00:00Z', approvedBy: 'u9', approvedAt: '2026-10-05T00:00:00Z' });
    expect(rowToCard(cardRow())).toMatchObject({ postBy: null, approvedBy: null, approvedAt: null });
  });

  test('rowToCard maps the marker request columns, null when absent', () => {
    expect(rowToCard({
      ...cardRow(), marker_user_id: 'u2', marker_name: 'Javi Ortega', marker_requested_at: '2026-10-13T09:00:00Z', marker_reminded_at: '2026-10-14T09:00:00Z',
    })).toMatchObject({
      markerUserId: 'u2', markerName: 'Javi Ortega', markerRequestedAt: '2026-10-13T09:00:00Z', markerRemindedAt: '2026-10-14T09:00:00Z',
    });
    expect(rowToCard(cardRow())).toMatchObject({
      markerUserId: null, markerName: null, markerRequestedAt: null, markerRemindedAt: null,
    });
  });

  test('rowToCard maps tee_verified, null when absent', () => {
    expect(rowToCard({ ...cardRow(), tee_verified: true })).toMatchObject({ teeVerified: true });
    expect(rowToCard({ ...cardRow(), tee_verified: false })).toMatchObject({ teeVerified: false });
    expect(rowToCard(cardRow())).toMatchObject({ teeVerified: null });
  });

  test('rowToLeague maps the format, Stableford from a server without it; rowToCard maps to_par', () => {
    expect(rowToLeague({ id: 'L1', format: 'medal_net' })).toMatchObject({ format: 'medal_net' });
    expect(rowToLeague({ id: 'L1' })).toMatchObject({ format: 'stableford' });
    expect(rowToCard({ ...cardRow(), to_par: -3 })).toMatchObject({ toPar: -3 });
    expect(rowToCard({ ...cardRow(), to_par: 0 })).toMatchObject({ toPar: 0 });
    expect(rowToCard(cardRow())).toMatchObject({ toPar: null });
  });

  test('rowToLeague maps participation points; a server without the column means 0', () => {
    expect(rowToLeague({ id: 'L1', participation_points: 10 })).toMatchObject({ participationPoints: 10 });
    expect(rowToLeague({ id: 'L1', participation_points: 0 })).toMatchObject({ participationPoints: 0 });
    expect(rowToLeague({ id: 'L1' })).toMatchObject({ participationPoints: 0 });
  });

  test('rowToCard maps the server net differential (numeric comes back as a string) and keeps null', () => {
    expect(rowToCard({ ...cardRow(), differential: '11.8', net_differential: '-2.4' }))
      .toMatchObject({ differential: 11.8, netDifferential: -2.4 });
    expect(rowToCard({ ...cardRow(), net_differential: null }))
      .toMatchObject({ differential: null, netDifferential: null });
  });

  test('getLeague maps everything, groups cards by month, drops void, attaches ballots', async () => {
    mockState.tables = {
      leagues: { data: leagueRow, error: null },
      league_cards: {
        data: [cardRow(), cardRow({ id: 'C0', user_id: 'u2', status: 'void', month: '2026-09-01' })],
        error: null,
      },
      league_handicap_votes: {
        data: [{ id: 'V1', league_id: 'L1', subject_user: 'u2', proposed: '27.0', opened_by: 'me', opened_at: 'a', closes_at: 'b', status: 'open' }],
        error: null,
      },
      league_handicap_ballots: { data: [{ vote_id: 'V1', voter: 'me', yes: true, at: 't' }], error: null },
      league_handicap_events: {
        data: [{ id: 'E1', league_id: 'L1', user_id: 'u2', old: '30.0', new: '27.0', reason: 'vote', by_user: 'me', at: 't' }],
        error: null,
      },
      league_finals: { data: null, error: null },
    };
    ok([{
      user_id: 'me', display_name: 'Marcos', username: 'marcos', avatar_url: null, role: 'admin',
      league_handicap: '18.0', fee_paid: true, joined_at: 'x', left_at: null,
    }]);
    mockState.rpcByFn.get_league_invitees = { data: [], error: null };
    mockState.rpcByFn.get_league_spot_cards = { data: [], error: null };
    const res = await getLeague('L1');
    expect(mockState.rpcCalls).toContainEqual(['get_league_members', { p_league: 'L1' }]);
    expect(res.league).toMatchObject({ id: 'L1', inviteCode: 'ABC', entryFeeCents: 1000 });
    expect(res.members[0]).toMatchObject({
      leagueId: 'L1', userId: 'me', role: 'admin', leagueHandicap: 18, feePaid: true,
      displayName: 'Marcos', username: 'marcos',
    });
    expect(res.cards).toHaveLength(2);
    expect(Object.keys(res.cardsByMonth)).toEqual(['2026-10']);
    expect(res.votes[0]).toMatchObject({ id: 'V1', subjectUser: 'u2', proposed: 27 });
    expect(res.votes[0].ballots).toEqual([{ voteId: 'V1', voter: 'me', yes: true, at: 't' }]);
    expect(res.handicapEvents[0]).toMatchObject({ old: 30, new: 27, reason: 'vote' });
    expect(res.final).toBeNull();
  });

  test('getLeague lists unclaimed spots as members and their held cards as confirmed cards', async () => {
    mockState.tables = { leagues: { data: leagueRow, error: null }, league_cards: { data: [cardRow()], error: null } };
    ok([{ user_id: 'me', display_name: 'Marcos', role: 'admin', league_handicap: '14.0', joined_at: 'x', left_at: null }]);
    mockState.rpcByFn.get_league_invitees = { data: [{ id: 'I1', name: 'José María Peláez', handicap: '18.0' }], error: null };
    mockState.rpcByFn.get_league_spot_cards = {
      data: [{
        id: 'S1', invitee_id: 'I1', month: '2026-10-01', played_on: '2026-10-02', course: { name: 'Centro Nacional de Golf' },
        holes: { 1: 6 }, league_handicap: 18, playing_handicap: 17, gross: 89, points: 36, differential: '17.6',
        net_differential: '-0.4', to_par: null, proof_path: 'L1/S1.jpg', added_by: 'me', added_by_name: 'Marcos', created_at: 't',
      }],
      error: null,
    };
    const res = await getLeague('L1');
    expect(mockState.rpcCalls).toContainEqual(['get_league_spot_cards', { p_league: 'L1' }]);
    expect(res.members.filter((m) => m.spot)).toEqual([expect.objectContaining({
      userId: 'spot:I1', displayName: 'José María Peláez', leagueHandicap: 18, role: 'member', leftAt: null, spot: true,
    })]);
    expect(res.invitees).toHaveLength(1);
    const held = res.cards.find((c) => c.spot);
    expect(held).toMatchObject({
      id: 'S1', leagueId: 'L1', userId: 'spot:I1', monthKey: '2026-10', status: 'confirmed', source: 'offapp',
      points: 36, gross: 89, playingHandicap: 17, notAnnounced: true, teeVerified: true, confirmation: 'photo',
      approvedBy: 'me', approvedAt: 't', confirmedByName: 'Marcos', proofPath: 'L1/S1.jpg', netDifferential: -0.4,
    });
    expect(res.cardsByMonth['2026-10'].map((c) => c.userId)).toEqual(expect.arrayContaining(['spot:I1']));
  });

  test('getLeague still loads when the server has no spot cards read', async () => {
    mockState.tables = { leagues: { data: leagueRow, error: null } };
    ok([]);
    mockState.rpcByFn.get_league_spot_cards = { data: null, error: { message: 'function get_league_spot_cards does not exist' } };
    const res = await getLeague('L1');
    expect(res.cards.filter((c) => c.spot)).toEqual([]);
  });

  test('getLeague writes the cache; getLeagueCached reads it back', async () => {
    mockState.tables = { leagues: { data: leagueRow, error: null } };
    const live = await getLeague('L1');
    const cached = await getLeagueCached('L1');
    expect(AsyncStorage.setItem).toHaveBeenCalledWith('@golf_league_cache:L1', expect.any(String));
    expect(cached.snapshot.league.name).toBe('Tour');
    expect(cached.snapshot).toEqual(JSON.parse(JSON.stringify(live)));
    expect(typeof cached.at).toBe('number');
  });

  test('getLeagueCached is null when empty or corrupt', async () => {
    expect(await getLeagueCached('nope')).toBeNull();
    AsyncStorage.__store.set('@golf_league_cache:bad', '{not json');
    expect(await getLeagueCached('bad')).toBeNull();
  });

  test('setLeagueCache swallows storage failures', async () => {
    AsyncStorage.setItem.mockImplementationOnce(() => Promise.reject(new Error('full')));
    await expect(setLeagueCache('L1', {})).resolves.toBeUndefined();
  });

  test('a failed live read does not touch the cache', async () => {
    await setLeagueCache('L1', { league: { name: 'Old' } });
    mockState.tables.leagues = { data: null, error: { message: 'TypeError: Failed to fetch' } };
    const err = await getLeague('L1').catch((e) => e);
    expect(err.offline).toBe(true);
    expect((await getLeagueCached('L1')).snapshot.league.name).toBe('Old');
  });
});

describe('uploadLeagueProof', () => {
  test('compresses, uploads to league-proofs at <league>/<card>.jpg and returns the path', async () => {
    const path = await uploadLeagueProof('L1', 'C1', 'file:///photo.heic');
    expect(path).toBe('L1/C1.jpg');
    expect(ImageManipulator.manipulateAsync).toHaveBeenCalledWith(
      'file:///photo.heic', [{ resize: { width: 1920 } }], { compress: 0.8, format: 'jpeg' },
    );
    expect(mockState.uploads).toHaveLength(1);
    expect(mockState.uploads[0]).toMatchObject({
      bucket: 'league-proofs', path: 'L1/C1.jpg', opts: { contentType: 'image/jpeg', upsert: true },
    });
  });

  test('storage errors keep the server message', async () => {
    mockState.upload = { error: { code: '403', message: 'new row violates row-level security policy' } };
    await expect(uploadLeagueProof('L1', 'C1', 'file:///p.jpg')).rejects.toMatchObject({
      name: 'LeagueError', message: 'new row violates row-level security policy',
    });
  });
});
