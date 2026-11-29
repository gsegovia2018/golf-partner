import {
  JOIN_REQUEST_STATE, JOIN_REQUEST_EVENT, JOIN_REQUEST_KIND,
  transition, joinRequestState, joinScreenState, rowToJoinRequest, leagueGate, joinAction,
  spotsForPicking, joinRequestTitle,
} from '../leagueJoinRequest';

const S = JOIN_REQUEST_STATE;
const E = JOIN_REQUEST_EVENT;
const ALL_STATES = Object.values(S);
const ALL_EVENTS = Object.values(E);

describe('leagueJoinRequest', () => {
  it('states, events and kinds are frozen', () => {
    expect(Object.isFrozen(S)).toBe(true);
    expect(Object.isFrozen(E)).toBe(true);
    expect(Object.isFrozen(JOIN_REQUEST_KIND)).toBe(true);
    expect(ALL_STATES).toEqual(['none', 'pending', 'approved', 'rejected', 'cancelled']);
    expect(ALL_EVENTS).toEqual(['request', 'approve', 'reject', 'cancel']);
  });

  describe('transition, move by move', () => {
    it('none: request -> pending; approve / reject / cancel rejected', () => {
      expect(transition(S.NONE, E.REQUEST)).toBe(S.PENDING);
      expect(transition(S.NONE, E.APPROVE)).toBe(S.NONE);
      expect(transition(S.NONE, E.REJECT)).toBe(S.NONE);
      expect(transition(S.NONE, E.CANCEL)).toBe(S.NONE);
    });

    it('pending: request replaces it; approve / reject / cancel decide it', () => {
      expect(transition(S.PENDING, E.REQUEST)).toBe(S.PENDING);
      expect(transition(S.PENDING, E.APPROVE)).toBe(S.APPROVED);
      expect(transition(S.PENDING, E.REJECT)).toBe(S.REJECTED);
      expect(transition(S.PENDING, E.CANCEL)).toBe(S.CANCELLED);
    });

    it('approved: only a new request moves it (after leaving the league)', () => {
      expect(transition(S.APPROVED, E.REQUEST)).toBe(S.PENDING);
      expect(transition(S.APPROVED, E.APPROVE)).toBe(S.APPROVED);
      expect(transition(S.APPROVED, E.REJECT)).toBe(S.APPROVED);
      expect(transition(S.APPROVED, E.CANCEL)).toBe(S.APPROVED);
    });

    it('rejected: asking again -> pending; nothing else', () => {
      expect(transition(S.REJECTED, E.REQUEST)).toBe(S.PENDING);
      expect(transition(S.REJECTED, E.APPROVE)).toBe(S.REJECTED);
      expect(transition(S.REJECTED, E.REJECT)).toBe(S.REJECTED);
      expect(transition(S.REJECTED, E.CANCEL)).toBe(S.REJECTED);
    });

    it('cancelled: asking again -> pending; nothing else', () => {
      expect(transition(S.CANCELLED, E.REQUEST)).toBe(S.PENDING);
      expect(transition(S.CANCELLED, E.APPROVE)).toBe(S.CANCELLED);
      expect(transition(S.CANCELLED, E.REJECT)).toBe(S.CANCELLED);
      expect(transition(S.CANCELLED, E.CANCEL)).toBe(S.CANCELLED);
    });

    it('an unknown event or state returns the state unchanged', () => {
      for (const s of ALL_STATES) expect(transition(s, 'leave')).toBe(s);
      expect(transition('weird', E.REQUEST)).toBe('weird');
      expect(transition(undefined, E.APPROVE)).toBe(undefined);
    });
  });

  it('joinRequestState reads a row, none without one', () => {
    expect(joinRequestState(null)).toBe(S.NONE);
    expect(joinRequestState({})).toBe(S.NONE);
    expect(joinRequestState({ status: 'gone' })).toBe(S.NONE);
    for (const s of ['pending', 'approved', 'rejected', 'cancelled']) {
      expect(joinRequestState({ status: s })).toBe(s);
    }
  });

  it('joinScreenState: member wins; pending and rejected show; else open', () => {
    expect(joinScreenState()).toBe('open');
    expect(joinScreenState({ isMember: true, request: { status: 'pending' } })).toBe('member');
    expect(joinScreenState({ isMember: true })).toBe('member');
    expect(joinScreenState({ request: { status: 'pending' } })).toBe('pending');
    expect(joinScreenState({ request: { status: 'rejected' } })).toBe('rejected');
    expect(joinScreenState({ request: { status: 'cancelled' } })).toBe('open');
    expect(joinScreenState({ request: { status: 'approved' } })).toBe('open');
    expect(joinScreenState({ isMember: false, request: null })).toBe('open');
  });

  describe('leagueGate', () => {
    it('an account member views and starts cards', () => {
      expect(leagueGate({ isMember: true })).toEqual({
        canView: true, canStartCard: true, needsAccount: false, pending: false, rejected: false,
      });
    });
    it('a guest member views but needs an account to start a card (D2)', () => {
      expect(leagueGate({ isGuest: true, isMember: true })).toEqual({
        canView: true, canStartCard: false, needsAccount: true, pending: false, rejected: false,
      });
    });
    it('a pending requester reads the board and starts nothing (D5)', () => {
      expect(leagueGate({ request: { status: 'pending' } })).toEqual({
        canView: true, canStartCard: false, needsAccount: false, pending: true, rejected: false,
      });
    });
    it('a rejected requester still reads the board, with the answer (D5)', () => {
      expect(leagueGate({ request: { status: 'rejected' } })).toEqual({
        canView: true, canStartCard: false, needsAccount: false, pending: false, rejected: true,
      });
    });
    it('a member is never pending, whatever an old request says', () => {
      expect(leagueGate({ isMember: true, request: { status: 'pending' } }).pending).toBe(false);
      expect(leagueGate({ isMember: true, request: { status: 'rejected' } }).rejected).toBe(false);
    });
    it('an outsider sees nothing; a guest outsider needs an account (D1)', () => {
      expect(leagueGate()).toEqual({
        canView: false, canStartCard: false, needsAccount: false, pending: false, rejected: false,
      });
      expect(leagueGate({ isGuest: true })).toEqual({
        canView: false, canStartCard: false, needsAccount: true, pending: false, rejected: false,
      });
      expect(leagueGate({ request: { status: 'cancelled' } }).canView).toBe(false);
      expect(leagueGate({ request: { status: 'approved' } }).canView).toBe(false);
    });
  });

  it('spotsForPicking puts the claimed spots last, keeping each group in order', () => {
    const list = [
      { id: 'a', claimed: true }, { id: 'b' }, { id: 'c', claimed: true }, { id: 'd', claimed: false },
    ];
    expect(spotsForPicking(list).map((i) => i.id)).toEqual(['b', 'd', 'a', 'c']);
    expect(spotsForPicking(null)).toEqual([]);
  });

  it('joinRequestTitle names the spot of a reclaim, else the plain join', () => {
    expect(joinRequestTitle({ kind: 'reclaim', spotName: 'Pablo Serrano' }))
      .toEqual({ key: 'league.home.requestSpot', params: { name: 'Pablo Serrano' } });
    expect(joinRequestTitle({ kind: 'new', spotName: null })).toEqual({ key: 'league.home.requestNew' });
    expect(joinRequestTitle(null)).toEqual({ key: 'league.home.requestNew' });
  });

  describe('joinAction', () => {
    it('a free spot joins at once; a claimed one asks', () => {
      expect(joinAction({ spot: { claimed: false }, hasSpots: true })).toBe('join');
      expect(joinAction({ spot: { claimed: true }, hasSpots: true })).toBe('request');
    });
    it('no spot asks in a league with spots, joins in one without', () => {
      expect(joinAction({ spot: null, hasSpots: true })).toBe('request');
      expect(joinAction({ spot: null, hasSpots: false })).toBe('join');
      expect(joinAction()).toBe('join');
    });
  });

  it('rowToJoinRequest maps an admin row with the spot holder', () => {
    expect(rowToJoinRequest({
      id: 'R1', kind: 'reclaim', user_id: 'u2', name: 'Pablo', proposed_handicap: null,
      invitee_id: 'I1', spot_name: 'Pablo Spot', spot_handicap: '18.0', created_at: 't1',
      holder_user_id: 'u1', holder_name: 'Pablo (old)', holder_cards: 2, holder_is_guest: true,
      holder_handicap: '14.2',
    })).toEqual({
      id: 'R1', kind: 'reclaim', status: 'pending', userId: 'u2', name: 'Pablo', proposedHandicap: null,
      inviteeId: 'I1', spotName: 'Pablo Spot', spotHandicap: 18, createdAt: 't1', decidedAt: null,
      decidedByName: null,
      holder: { userId: 'u1', name: 'Pablo (old)', cards: 2, isGuest: true, handicap: 14.2 },
    });
  });

  it('rowToJoinRequest maps my own row (status, no holder), null for none', () => {
    expect(rowToJoinRequest({
      id: 'R2', kind: 'new', status: 'rejected', spot_name: null, created_at: 't1', decided_at: 't2',
      decided_by_name: 'Marta Ruiz',
    })).toEqual({
      id: 'R2', kind: 'new', status: 'rejected', userId: null, name: null, proposedHandicap: null,
      inviteeId: null, spotName: null, spotHandicap: null, createdAt: 't1', decidedAt: 't2',
      decidedByName: 'Marta Ruiz', holder: null,
    });
    expect(rowToJoinRequest({ id: 'R3', kind: 'new', proposed_handicap: '22.5' }).proposedHandicap).toBe(22.5);
    expect(rowToJoinRequest(null)).toBeNull();
  });
});
