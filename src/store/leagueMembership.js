// League membership: pure (no I/O). The client's read of a league_members row
// (the server's RPCs own every move: join_league, leave_league,
// remove_league_member, release_league_invitee; a league's archived_at is
// terminal for all of them).
//
// States:
//   invited  - joined_at NULL (also a spot held for a player who hasn't joined)
//   active   - joined_at set, left_at NULL
//   left     - left_at set (left or removed)
//
// Moves: invited -> active (join) | active -> left (leave / remove).

export const MEMBER_STATE = Object.freeze({ INVITED: 'invited', ACTIVE: 'active', LEFT: 'left' });

export function memberState(m) {
  if (!m) return null;
  if (m.leftAt) return MEMBER_STATE.LEFT;
  return m.joinedAt ? MEMBER_STATE.ACTIVE : MEMBER_STATE.INVITED;
}

// On the board: everyone who hasn't left (a spot held for an invitee counts).
export function isOnBoard(m) {
  return !!m && !m.leftAt;
}

// An admin who hasn't left.
export function isActiveAdmin(m) {
  return isOnBoard(m) && m.role === 'admin';
}
