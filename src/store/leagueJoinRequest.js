// League join request lifecycle: pure (no I/O). The client's read of a
// league_join_requests row (20261126000000_league_join_requests.sql); the
// server's RPCs own every move and guard it themselves.
//
// A request asks to join a league: kind 'new' (no reserved spot) or
// 'reclaim' (take back a spot another account holds, usually your own lost
// one). An admin approves or rejects it.
//
// States:
//   none       - no request (yet) in this league
//   pending    - asked, waiting for an admin
//   approved   - an admin let them in (a reclaim moved the spot and its cards)
//   rejected   - an admin said no
//   cancelled  - the requester withdrew it
//
// Moves (event: from -> to; server function):
//   request: none | pending | approved | rejected | cancelled -> pending
//            league_open_join_request (from join_league). A pending request is
//            replaced; any other state opens a new one. The server refuses an
//            active member ('already_member'), which the screen reads from isMember.
//   approve: pending -> approved     decide_league_join_request(p_approve true)
//   reject:  pending -> rejected     decide_league_join_request(p_approve false)
//   cancel:  pending -> cancelled    cancel_league_join_request
// Any other event leaves the state as it is (the server answers 'not_pending').

export const JOIN_REQUEST_STATE = Object.freeze({
  NONE: 'none',
  PENDING: 'pending',
  APPROVED: 'approved',
  REJECTED: 'rejected',
  CANCELLED: 'cancelled',
});

export const JOIN_REQUEST_EVENT = Object.freeze({
  REQUEST: 'request',
  APPROVE: 'approve',
  REJECT: 'reject',
  CANCEL: 'cancel',
});

export const JOIN_REQUEST_KIND = Object.freeze({ NEW: 'new', RECLAIM: 'reclaim' });

const S = JOIN_REQUEST_STATE;
const E = JOIN_REQUEST_EVENT;

const FROM_PENDING = Object.freeze({
  [E.APPROVE]: S.APPROVED,
  [E.REJECT]: S.REJECTED,
  [E.CANCEL]: S.CANCELLED,
});

const STATES = Object.values(S);

// The state after `event`; a rejected event returns `state` unchanged.
export function transition(state, event) {
  if (!STATES.includes(state)) return state;
  if (event === E.REQUEST) return S.PENDING;
  if (state === S.PENDING && FROM_PENDING[event]) return FROM_PENDING[event];
  return state;
}

// A request's state; 'none' when there is no request.
export function joinRequestState(request) {
  const status = request?.status;
  return STATES.includes(status) && status !== S.NONE ? status : S.NONE;
}

// What the join screen shows, from { isMember, request }:
//   'member'   - already in the league (open the board)
//   'pending'  - waiting for an admin
//   'rejected' - an admin said no (they may ask again)
//   'open'     - can ask: no request, a cancelled one, or approved but no
//                longer a member
export function joinScreenState({ isMember = false, request = null } = {}) {
  if (isMember) return 'member';
  const state = joinRequestState(request);
  if (state === S.PENDING) return 'pending';
  if (state === S.REJECTED) return 'rejected';
  return 'open';
}

// What a league screen may do (20261126000001: D1 accounts only, D2 a guest
// member reads but starts no card, D5 a pending requester reads the board):
//   canView      - the board can be shown (a member's, or the read-only
//                  pending board while my request waits)
//   canStartCard - announce / add a card of my own (an account member)
//   needsAccount - a guest: saving the account unlocks joining or playing
//   pending      - my join request waits for an admin
export function leagueGate({ isGuest = false, isMember = false, request = null } = {}) {
  const pending = !isMember && joinRequestState(request) === S.PENDING;
  return {
    canView: !!isMember || pending,
    canStartCard: !!isMember && !isGuest,
    needsAccount: !!isGuest,
    pending,
  };
}

const num = (v) => (v == null ? null : Number(v));

// Row from get_league_join_requests (admins: pending only, so no status) or
// get_my_league_join_request (the requester's own, with status). snake_case
// in, camelCase out. `holder` is the account holding a reclaimed spot now.
export function rowToJoinRequest(r) {
  if (!r) return null;
  return {
    id: r.id,
    kind: r.kind,
    status: r.status ?? S.PENDING,
    userId: r.user_id ?? null,
    name: r.name ?? null,
    proposedHandicap: num(r.proposed_handicap),
    inviteeId: r.invitee_id ?? null,
    spotName: r.spot_name ?? null,
    spotHandicap: num(r.spot_handicap),
    createdAt: r.created_at ?? null,
    decidedAt: r.decided_at ?? null,
    holder: r.holder_user_id
      ? {
        userId: r.holder_user_id,
        name: r.holder_name ?? null,
        cards: r.holder_cards ?? 0,
        isGuest: !!r.holder_is_guest,
      }
      : null,
  };
}
