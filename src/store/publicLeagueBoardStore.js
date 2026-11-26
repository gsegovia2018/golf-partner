import { supabase } from '../lib/supabase';

// The public league board (/league-board/:token). Deliberately separate from
// leagueStore so the signed-out page never imports the member store. Only the
// anon-granted RPC lives here (supabase/migrations/20261017000000_league_public_board.sql),
// plus the same board for someone whose join request is waiting for an admin
// or was turned down (get_pending_league_board, 20261126000001): one payload
// builder serves both.

export class PublicBoardError extends Error {
  constructor(message, { offline = false, code = null } = {}) {
    super(message);
    this.name = 'PublicBoardError';
    this.offline = offline;
    this.code = code;
  }
}

// One board RPC: its payload ({ league, members, cards }) or null.
async function boardRpc(fn, args) {
  let res;
  try {
    res = await supabase.rpc(fn, args);
  } catch (e) {
    throw new PublicBoardError(e?.message || 'Request failed', { offline: true });
  }
  if (res.error) {
    throw new PublicBoardError(res.error.message || 'Request failed',
      { offline: !res.error.code, code: res.error.code ?? null });
  }
  return res.data ?? null;
}

// The whitelisted payload ({ league, members, cards }), or null for an
// unknown or switched-off link. Throws PublicBoardError on a failed request.
export async function getPublicLeagueBoard(token) {
  if (!token) return null;
  return boardRpc('get_public_league_board', { p_token: token });
}

// The same payload for the league of this invite code, read-only, while my
// latest join request there waits for an admin or was rejected (I am not on
// it). Throws PublicBoardError with code '42501' otherwise, and 'PGRST202'
// on a server without it.
export async function getPendingLeagueBoard(code) {
  if (!code) return null;
  return boardRpc('get_pending_league_board', { p_code: code });
}
