import { MEMBER_STATE, memberState } from './leagueMembership';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import * as ImageManipulator from 'expo-image-manipulator';
import { File as FsFile } from 'expo-file-system';
import { supabase } from '../lib/supabase';
import { authUserId } from '../lib/authUser';
import { takesMonth } from './leagueRules';
import { leagueErrorDescriptor } from './leagueErrors';
import { rowToJoinRequest } from './leagueJoinRequest';
import { track } from '../lib/telemetry';
import { isNetworkFailure } from '../lib/errorReporting';

// Client surface for the league tables and RPCs (see
// supabase/migrations/20261004000000_leagues.sql and
// docs/superpowers/plans/2026-10-04-league.md). Online-first: every write goes
// through an RPC (no direct table writes exist) and is never queued, because
// the server timestamp on announce is the point. Reads are live selects; the
// last league read is cached in AsyncStorage for display while offline only.
// The anon marker-page RPCs live in markerCardStore.js so the public page does
// not import this member store.

const CACHE_PREFIX = '@golf_league_cache:';
const PROOF_BUCKET = 'league-proofs';

/**
 * Thrown by every read and write here. `message` is the server's own English
 * text (postgres RAISE message); `descriptor` ({ key, params } or null) is the
 * same sentence as a catalogue key (leagueErrors.js). Show it with
 * lib/leagueErrorText.js, which falls back to `message`.
 */
export class LeagueError extends Error {
  constructor(message, { code = null, hint = null, offline = false } = {}) {
    super(message);
    this.name = 'LeagueError';
    this.code = code;
    this.hint = hint;
    this.offline = offline;
    this.descriptor = leagueErrorDescriptor(message, hint);
  }
}

export const OFFLINE_MESSAGE = 'You need a connection to do this.';
// A deleted league, or one I can no longer see (RLS hides it the same way).
export const LEAGUE_GONE_MESSAGE = 'This league no longer exists.';

function isOfflineNow() {
  return Platform.OS === 'web' && typeof navigator !== 'undefined' && navigator.onLine === false;
}

// Only a real network failure (lib/errorReporting isNetworkFailure) or an
// offline browser maps to the offline message. Anything else keeps its own message.
export { isNetworkFailure };

export function toLeagueError(error) {
  if (error instanceof LeagueError) return error;
  const code = error?.code ?? null;
  if (!code) {
    if (isOfflineNow() || isNetworkFailure(error)) return new LeagueError(OFFLINE_MESSAGE, { offline: true });
    return new LeagueError(error?.message || 'Request failed', { hint: error?.hint ?? null });
  }
  return new LeagueError(error.message ?? 'Request failed', { code, hint: error.hint ?? null });
}

async function rpc(fn, args) {
  if (isOfflineNow()) throw new LeagueError(OFFLINE_MESSAGE, { offline: true });
  let res;
  try {
    res = await supabase.rpc(fn, args);
  } catch (e) {
    throw toLeagueError(e);
  }
  if (res.error) throw toLeagueError(res.error);
  if (!fn.startsWith('get_')) track('league_action', { action: fn });
  return res.data;
}

// PostgREST's "no function with that name / those arguments" (PGRST202):
// a server without the newest migration. Callers fall back to the old call.
export function isMissingFunction(error) {
  return error?.code === 'PGRST202' || /Could not find the function/i.test(String(error?.message ?? ''));
}

async function selectRows(query) {
  if (isOfflineNow()) throw new LeagueError(OFFLINE_MESSAGE, { offline: true });
  let res;
  try {
    res = await query;
  } catch (e) {
    throw toLeagueError(e);
  }
  if (res.error) throw toLeagueError(res.error);
  return res.data;
}

async function currentUserId() {
  return authUserId();
}

const num = (v) => (v == null ? null : Number(v));

// ---- mappers (snake_case -> camelCase) ------------------------------------

export function rowToLeague(r) {
  return {
    id: r.id,
    name: r.name,
    seasonStart: r.season_start,
    seasonEnd: r.season_end,
    createdBy: r.created_by,
    pointsTable: r.points_table ?? [],
    handicapCap: r.handicap_cap == null ? 30 : Number(r.handicap_cap),
    entryFeeCents: r.entry_fee_cents ?? 0,
    inviteCode: r.invite_code,
    archivedAt: r.archived_at ?? null,
    // Season points every counting card earns at least (R2). A server without
    // the column (before 20261015000000) has no such rule: 0.
    participationPoints: r.participation_points == null ? 0 : Number(r.participation_points),
    // The public board link (/league-board/<token>) is on unless an admin
    // switched it off (20261017000000). The token comes from getLeagueShareLink.
    publicBoardEnabled: r.public_board_enabled !== false,
    // What a month ranks by (20261020000000): 'stableford' | 'medal_net' |
    // 'medal_gross'. A server without the column has only Stableford.
    format: r.format ?? 'stableford',
  };
}

// Row from get_league_invitees: an unclaimed reserved spot (admin and members).
export function rowToInvitee(r) {
  return { id: r.id, name: r.name, handicap: num(r.handicap), createdAt: r.created_at ?? null };
}

// Players who haven't joined yet, on the board (temporary, 20261025000000):
// an unclaimed spot becomes a member with userId 'spot:<invitee id>' and
// `spot: true`, and the cards an admin holds for it (get_league_spot_cards)
// become its confirmed cards. Screens that manage real members (Members,
// Settings) leave them out. Remove these and getLeague's spot lines to go
// back to members-only boards.
export const SPOT_PREFIX = 'spot:';
export const isSpotId = (userId) => typeof userId === 'string' && userId.startsWith(SPOT_PREFIX);

export function spotMember(invitee, leagueId = null) {
  return {
    leagueId,
    userId: `${SPOT_PREFIX}${invitee.id}`,
    role: 'member',
    leagueHandicap: invitee.handicap,
    feePaid: false,
    joinedAt: null,
    leftAt: null,
    username: null,
    displayName: invitee.name,
    avatarUrl: null,
    publicName: null,
    spot: true,
  };
}

export function rowToSpotCard(r, leagueId = null) {
  return {
    ...rowToCard({
      ...r,
      league_id: leagueId,
      user_id: `${SPOT_PREFIX}${r.invitee_id}`,
      source: 'offapp',
      status: 'confirmed',
      not_announced: true,
      tee_verified: true,
      confirmation: 'photo',
      confirmed_by_user: r.added_by ?? null,
      confirmed_by_name: r.added_by_name ?? null,
      confirmed_at: r.created_at ?? null,
      approved_by: r.added_by ?? null,
      approved_at: r.created_at ?? null,
    }),
    spot: true,
  };
}

// Row from the get_league_members RPC (names come from profiles, server side).
export function rowToMember(r, leagueId = null) {
  return {
    leagueId,
    userId: r.user_id,
    role: r.role,
    leagueHandicap: num(r.league_handicap),
    feePaid: !!r.fee_paid,
    joinedAt: r.joined_at ?? null,
    leftAt: r.left_at ?? null,
    username: r.username ?? null,
    displayName: r.display_name ?? r.username ?? null,
    avatarUrl: r.avatar_url ?? null,
    // The server-made public name (first name + initial; null when the
    // display name is missing, the username or the email prefix). Shared
    // messages use only this. A server before 20261018000000 sends none: null.
    publicName: r.public_name ?? null,
  };
}

// Shape consumed by leagueStandings.js / leagueRules.js: `userId`, `status`,
// `points` (the ranking value, scored by the server), `netDifferential`
// (secondary), `teeVerified` (the tee came from the course library; false =
// entered by hand, null = not scored yet), `month` ('YYYY-MM-01'), `announcedAt`, `firstShotAt`,
// `postBy` (post deadline, null on cards from before it existed), `approvedBy` /
// `approvedAt` (an admin's approval of a not-announced card). `monthKey`
// ('YYYY-MM') is the key for seasonTable's cardsByMonth.
export function rowToCard(r) {
  const month = r.month ?? null;
  return {
    id: r.id,
    leagueId: r.league_id,
    userId: r.user_id,
    month,
    monthKey: month ? String(month).slice(0, 7) : null,
    source: r.source,
    status: r.status,
    tournamentId: r.tournament_id ?? null,
    roundId: r.round_id ?? null,
    playerId: r.player_id ?? null,
    course: r.course ?? null,
    teeTime: r.tee_time ?? null,
    playedOn: r.played_on ?? null,
    announcedAt: r.announced_at ?? null,
    firstShotAt: r.first_shot_at ?? null,
    notAnnounced: !!r.not_announced,
    postBy: r.post_by ?? null,
    approvedBy: r.approved_by ?? null,
    approvedAt: r.approved_at ?? null,
    // Posted after its month closed (a late card, 20261203000000): it counts
    // once an admin approves it. null on every other card and older servers.
    lateAt: r.late_at ?? null,
    leagueHandicap: num(r.league_handicap),
    playingHandicap: r.playing_handicap ?? null,
    holes: r.holes ?? null,
    gross: r.gross ?? null,
    // Ranking value of a Stableford league (more is better): Stableford
    // points, computed by the server for every card.
    points: r.points ?? null,
    // Ranking value of a medal league (fewer is better): strokes to par, net
    // or gross by the league's format, computed by the server. null for a
    // Stableford league, a card not scored yet, or a server before 20261020000000.
    toPar: r.to_par ?? null,
    // Secondary information, also computed by the server. null = the card's
    // tee had no slope/rating (cards from before rated tees were required).
    differential: num(r.differential),
    netDifferential: num(r.net_differential),
    teeVerified: r.tee_verified ?? null,
    confirmation: r.confirmation ?? null,
    confirmedByUser: r.confirmed_by_user ?? null,
    confirmedByName: r.confirmed_by_name ?? null,
    confirmedAt: r.confirmed_at ?? null,
    proofPath: r.proof_path ?? null,
    markerNote: r.marker_note ?? null,
    returnedAt: r.returned_at ?? null,
    // "Pick your marker": who I asked to confirm this card (markerName is null
    // once the request is cancelled or answered).
    markerUserId: r.marker_user_id ?? null,
    markerName: r.marker_name ?? null,
    markerRequestedAt: r.marker_requested_at ?? null,
    markerRemindedAt: r.marker_reminded_at ?? null,
    voidedReason: r.voided_reason ?? null,
    // Why a void card is void (20261016000000): 'admin' and
    // 'withdrawn_after_play' (scored after a withdrawal) keep the month taken;
    // 'withdrawn' / 'auto_withdrawn' free it; null on voids from before it
    // (they freed the month too).
    voidKind: r.void_kind ?? null,
    // R11 / R7 counters: resubmissions after a marker's return, reschedules.
    returnedResubmits: r.returned_resubmits ?? 0,
    reschedules: r.reschedules ?? 0,
  };
}

// One entry of a card's timeline (get_league_card_events / league_card_events).
// kind: 'announced' | 'rescheduled' | 'first_shot' | 'submitted' | 'added' |
// 'sent_to_marker' | 'returned' | 'confirmed' | 'approved' | 'reopened' |
// 'missed' | 'withdrawn' | 'auto_withdrawn' | 'played_after_withdraw' |
// 'voided'. actorName is set
// even without an account (a QR marker); how: 'partner' | 'qr' | 'photo' |
// 'official' | 'marker_request' (confirmed, returned, sent_to_marker) |
// 'admin_approval' (confirmed: a late card confirmed by its approval).
// data is kind-specific ({ from, to } for rescheduled, { points, gross,
// tee_verified, ... } for submitted, { post_by } for reopened; backfill: true
// on entries rebuilt from an older card's timestamps), as the server sends it.
export function rowToCardEvent(r) {
  return {
    id: r.id,
    cardId: r.card_id ?? null,
    kind: r.kind,
    actorUserId: r.actor_user_id ?? null,
    actorName: r.actor_name || null,
    how: r.how ?? null,
    note: r.note ?? null,
    data: r.data ?? {},
    at: r.created_at,
  };
}

// One player of a game from get_league_game_status: an active league member
// playing that game, with their card this month (the one that takes it).
export function rowToGameStatus(r) {
  return {
    playerId: r.player_id,
    userId: r.user_id,
    name: r.name ?? null,
    isMe: !!r.is_me,
    leagueHandicap: num(r.league_handicap),
    month: r.month ?? null,
    hasCard: !!r.has_card,
    cardId: r.card_id ?? null,
    cardStatus: r.card_status ?? null,
    cardSource: r.card_source ?? null,
    thisRound: !!r.this_round,
  };
}

// One entry of the membership log (league_member_events, members read it).
// kind: 'removed' | 'spot_claimed' | 'spot_released' | 'invite_code_rotated' |
// 'promoted' | 'demoted'.
export function rowToMemberEvent(r) {
  return {
    id: r.id,
    leagueId: r.league_id,
    kind: r.kind,
    userId: r.user_id ?? null,
    inviteeId: r.invitee_id ?? null,
    actorUserId: r.actor_user_id ?? null,
    data: r.data ?? {},
    at: r.created_at,
  };
}

export function rowToHandicapEvent(r) {
  return {
    id: r.id,
    leagueId: r.league_id,
    userId: r.user_id,
    old: num(r.old),
    new: num(r.new),
    reason: r.reason,
    byUser: r.by_user ?? null,
    at: r.at,
  };
}

export function rowToVote(r, ballots = []) {
  return {
    id: r.id,
    leagueId: r.league_id,
    subjectUser: r.subject_user,
    proposed: Number(r.proposed),
    openedBy: r.opened_by ?? null,
    openedAt: r.opened_at,
    closesAt: r.closes_at,
    status: r.status,
    ballots: ballots.map((b) => ({ voteId: b.vote_id, voter: b.voter, yes: !!b.yes, at: b.at })),
  };
}

function summaryToCamel(s) {
  if (!s) return null;
  return {
    id: s.id,
    name: s.name,
    seasonStart: s.season_start,
    seasonEnd: s.season_end,
    pointsTable: s.points_table ?? [],
    handicapCap: s.handicap_cap == null ? 30 : Number(s.handicap_cap),
    entryFeeCents: s.entry_fee_cents ?? 0,
    format: s.format ?? 'stableford',
    archived: !!s.archived,
    adminName: s.admin_name ?? null,
    memberCount: s.member_count ?? 0,
    proposedHandicap: num(s.proposed_handicap),
    isMember: !!s.is_member,
    invitees: inviteesToCamel(s.invitees),
    // My latest join request here (20261126000001), or null.
    myRequest: s.my_request
      ? { id: s.my_request.id, kind: s.my_request.kind, status: s.my_request.status, spotName: s.my_request.spot_name ?? null }
      : null,
  };
}

// Reserved spots as the invite screens see them: id, name and whether someone
// holds it already (20261126000001 lists claimed spots too; a server before it
// sends open ones only, so a missing flag means open). The handicap stays
// hidden until a spot is picked (getLeagueInvitee).
function inviteesToCamel(list) {
  return (list ?? []).map((i) => ({ id: i.id, name: i.name, claimed: !!i.claimed }));
}

// ---- cache (display only, while offline) ----------------------------------

export async function setLeagueCache(leagueId, snapshot) {
  try {
    await AsyncStorage.setItem(CACHE_PREFIX + leagueId, JSON.stringify({ at: Date.now(), snapshot }));
  } catch {
    // Cache is best-effort.
  }
}

// Returns { at, snapshot } or null.
export async function getLeagueCached(leagueId) {
  try {
    const raw = await AsyncStorage.getItem(CACHE_PREFIX + leagueId);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

// ---- reads ----------------------------------------------------------------

// Leagues where I'm an active member, each with my `role` and `leagueHandicap`.
export async function getMyLeagues() {
  const me = await currentUserId();
  if (!me) return [];
  const rows = await selectRows(
    supabase
      .from('league_members')
      .select('role, league_handicap, leagues(*)')
      .eq('user_id', me)
      .not('joined_at', 'is', null)
      .is('left_at', null),
  );
  return (rows ?? [])
    .filter((r) => r.leagues)
    .map((r) => ({
      ...rowToLeague(r.leagues),
      role: r.role,
      leagueHandicap: num(r.league_handicap),
    }));
}

// My cards for one month across every league that take the month (not void,
// or voided by an admin: R15b), for the Setup switch. monthKey: 'YYYY-MM'.
// Filtered here, not in the query, so it reads the same from a server without
// void_kind.
export async function getMyCardsForMonth(monthKey) {
  const me = await currentUserId();
  if (!me || !monthKey) return [];
  const rows = await selectRows(
    supabase.from('league_cards').select('*')
      .eq('user_id', me)
      .eq('month', `${monthKey}-01`),
  );
  return (rows ?? []).map(rowToCard).filter(takesMonth);
}

// My cards (any league) for one game round that take the month (R16: each
// member's phone announces its own). A phone without the tournament's league
// link finds its card again here.
export async function getMyLeagueCardsForRound(tournamentId, roundId) {
  const me = await currentUserId();
  if (!me || !tournamentId || !roundId) return [];
  const rows = await selectRows(
    supabase.from('league_cards').select('*')
      .eq('user_id', me)
      .eq('tournament_id', tournamentId)
      .eq('round_id', roundId),
  );
  return (rows ?? []).map(rowToCard).filter(takesMonth);
}

// Setup's league cards list (D5) before the game exists on the server: the
// league's active members and every card of theirs this month that takes it.
// Returns { members: rowToMember[], cards: rowToCard[] }. monthKey: 'YYYY-MM'.
export async function getLeagueMonthMembers(leagueId, monthKey) {
  if (!leagueId || !monthKey) return { members: [], cards: [] };
  const [memberRows, cardRows] = await Promise.all([
    rpc('get_league_members', { p_league: leagueId }),
    selectRows(
      supabase.from('league_cards').select('*')
        .eq('league_id', leagueId)
        .eq('month', `${monthKey}-01`),
    ),
  ]);
  return {
    members: (memberRows ?? []).map((m) => rowToMember(m, leagueId)).filter((m) => memberState(m) === MEMBER_STATE.ACTIVE),
    cards: (cardRows ?? []).map(rowToCard).filter(takesMonth),
  };
}

// One card, live. The marker QR screen polls it to notice the confirmation.
export async function getLeagueCard(cardId) {
  if (!cardId) return null;
  const row = await selectRows(
    supabase.from('league_cards').select('*').eq('id', cardId).maybeSingle(),
  );
  return row ? rowToCard(row) : null;
}

// Everything the League screens need, read live and written to the cache.
// `cardsByMonth` ({ 'YYYY-MM': cards[] }, void excluded) feeds seasonTable.
export async function getLeague(leagueId) {
  const leagueRow = await selectRows(
    supabase.from('leagues').select('*').eq('id', leagueId).maybeSingle(),
  );
  if (!leagueRow) throw new LeagueError(LEAGUE_GONE_MESSAGE, { code: 'league_gone' });
  const league = rowToLeague(leagueRow);

  const [memberRows, inviteeRows, spotCardRows, cardRows, voteRows, eventRows, finalRow] = await Promise.all([
    rpc('get_league_members', { p_league: leagueId }),
    // An older server has no invitees yet; the members list still loads.
    rpc('get_league_invitees', { p_league: leagueId }).catch(() => []),
    rpc('get_league_spot_cards', { p_league: leagueId }).catch(() => []),
    selectRows(
      supabase.from('league_cards').select('*')
        .eq('league_id', leagueId)
        .gte('month', `${String(league.seasonStart).slice(0, 7)}-01`)
        .lte('month', league.seasonEnd)
        .order('month', { ascending: true }),
    ),
    selectRows(supabase.from('league_handicap_votes').select('*')
      .eq('league_id', leagueId).eq('status', 'open')),
    selectRows(supabase.from('league_handicap_events').select('*')
      .eq('league_id', leagueId).order('at', { ascending: true })),
    selectRows(supabase.from('league_finals').select('*').eq('league_id', leagueId).maybeSingle()),
  ]);

  const voteIds = (voteRows ?? []).map((v) => v.id);
  const ballotRows = voteIds.length
    ? await selectRows(supabase.from('league_handicap_ballots').select('*').in('vote_id', voteIds))
    : [];

  const invitees = (inviteeRows ?? []).map(rowToInvitee);
  const cards = [
    ...(cardRows ?? []).map(rowToCard),
    ...(spotCardRows ?? []).map((r) => rowToSpotCard(r, leagueId)),
  ];
  const cardsByMonth = {};
  for (const c of cards) {
    if (c.status === 'void') continue;
    (cardsByMonth[c.monthKey] ??= []).push(c);
  }

  const result = {
    league,
    members: [
      ...(memberRows ?? []).map((m) => rowToMember(m, leagueId)),
      ...invitees.map((i) => spotMember(i, leagueId)),
    ],
    invitees,
    cards,
    cardsByMonth,
    votes: (voteRows ?? []).map((v) => rowToVote(v, (ballotRows ?? []).filter((b) => b.vote_id === v.id))),
    handicapEvents: (eventRows ?? []).map(rowToHandicapEvent),
    final: finalRow
      ? { tournamentId: finalRow.tournament_id, strokes: finalRow.strokes ?? {}, createdAt: finalRow.created_at ?? null }
      : null,
  };
  await setLeagueCache(leagueId, result);
  return result;
}

// ---- RPC wrappers: leagues and membership ---------------------------------

// members: [{ userId, handicap }] or, for someone not in the app yet,
// [{ name, handicap }] (a reserved spot they claim from the invite link).
// participationPoints: season points every counting card earns at least;
// omitted = the server default (10). format: 'stableford' | 'medal_net' |
// 'medal_gross'; omitted = the server default ('stableford'). An unknown
// format is refused (hint 'bad_format'). Returns { id, inviteCode }.
export async function createLeague({
  name, seasonStart, seasonEnd, pointsTable = null, cap = null, feeCents = 0, members = [],
  participationPoints = null, format = null,
}) {
  // Sent only when set (and the format only when it isn't the default), so a
  // Stableford create still matches a server without the argument.
  const extra = {
    ...(participationPoints == null ? {} : { p_participation_points: participationPoints }),
    ...(format == null || format === 'stableford' ? {} : { p_format: format }),
  };
  const d = await rpc('create_league', {
    ...extra,
    p_name: name,
    p_season_start: seasonStart,
    p_season_end: seasonEnd,
    p_points_table: pointsTable,
    p_cap: cap,
    p_fee_cents: feeCents,
    p_members: members.map((m) => (m.userId
      ? { user_id: m.userId, handicap: m.handicap ?? null }
      : { name: m.name, handicap: m.handicap ?? null })),
  });
  return { id: d.id, inviteCode: d.invite_code };
}

// Join-screen summary; null for an unknown code.
export async function getLeagueByCode(code) {
  return summaryToCamel(await rpc('get_league_by_code', { p_code: code }));
}

// Does this code belong to a league? "Join with code" asks after the
// tournament lookup found nothing. Any failure reads as "no", so the
// tournament's own error stays the one the person sees.
export async function leagueCodeExists(code) {
  try {
    return !!(await getLeagueByCode(String(code ?? '').toUpperCase().trim()));
  } catch {
    return false;
  }
}

// Signed-out invite screen: league-level facts only (anon-callable). null for
// an unknown code. No id, no member names — see 20261005000000.
export async function getLeagueInvitePreview(code) {
  const p = await rpc('get_league_invite_preview', { p_code: code });
  if (!p) return null;
  return {
    name: p.name,
    adminFirstName: p.admin_first_name || null,
    memberCount: p.member_count ?? 0,
    entryFeeCents: p.entry_fee_cents ?? 0,
    handicapCap: p.handicap_cap == null ? 30 : Number(p.handicap_cap),
    format: p.format ?? 'stableford',
    archived: !!p.archived,
    invitees: inviteesToCamel(p.invitees),
  };
}

// One reserved spot with the handicap the admin set (anon-callable). null when
// the spot is gone; `claimed` when an account holds it. A claimed spot also
// carries what reclaiming it brings (20261126000001): the holder's league
// handicap and card count, and when it was claimed (null on an older server).
export async function getLeagueInvitee(code, inviteeId) {
  const i = await rpc('get_league_invitee', { p_code: code, p_invitee: inviteeId });
  if (!i) return null;
  return {
    id: i.id,
    name: i.name,
    handicap: num(i.handicap),
    claimed: !!i.claimed,
    claimedAt: i.claimed_at ?? null,
    holderHandicap: num(i.holder_handicap),
    holderCards: i.holder_cards ?? null,
  };
}

// Unclaimed spots of a league (members only), by name as the server sends.
export async function listLeagueInvitees(leagueId) {
  return ((await rpc('get_league_invitees', { p_league: leagueId })) ?? []).map(rowToInvitee);
}

// Admin: drop a spot nobody has taken.
export async function removeLeagueInvitee(leagueId, inviteeId) {
  await rpc('remove_league_invitee', { p_league: leagueId, p_invitee: inviteeId });
}

// Admin: pending join requests, oldest first (rowToJoinRequest). A reclaim
// carries `holder`, the account holding the spot now. 42501 for a non-admin.
// A server without join requests yet has none: [].
export async function listLeagueJoinRequests(leagueId) {
  try {
    return ((await rpc('get_league_join_requests', { p_league: leagueId })) ?? []).map(rowToJoinRequest);
  } catch (e) {
    if (isMissingFunction(e)) return [];
    throw e;
  }
}

// My latest join request in the league of this invite code, or null (also
// on a server without join requests yet).
export async function getMyLeagueJoinRequest(code) {
  try {
    return rowToJoinRequest(await rpc('get_my_league_join_request', { p_code: code }));
  } catch (e) {
    if (isMissingFunction(e)) return null;
    throw e;
  }
}

// The requester withdraws a pending request. Hint 'not_pending' once decided.
export async function cancelLeagueJoinRequest(requestId) {
  await rpc('cancel_league_join_request', { p_id: requestId });
}

// Admin: approve or reject. `handicap` (approve 'new' only) overrides the
// proposed one; the server caps it. Hints: 'not_pending', 'already_member',
// and for a reclaim 'card_conflict', 'spot_changed', 'last_admin', 'has_spot'.
// Returns { id, status, kind, userId, leagueHandicap, cards }.
export async function decideLeagueJoinRequest(requestId, approve, handicap = null) {
  const d = await rpc('decide_league_join_request', {
    p_id: requestId, p_approve: !!approve, p_handicap: handicap ?? null,
  });
  return {
    id: d?.id ?? requestId,
    status: d?.status ?? null,
    kind: d?.kind ?? null,
    userId: d?.user_id ?? null,
    leagueHandicap: num(d?.league_handicap),
    cards: d?.cards ?? null,
  };
}

// Returns { leagueId, pending, requestId, kind }. `displayName` is saved to
// the profile when it has no name. `inviteeId` claims a reserved spot the
// admin saved for this person. Since 20261126000001 a guest who isn't a member
// is refused (hint 'account_required'), and the server may answer with a join
// request instead of a membership (`pending` true, `kind` 'new' | 'reclaim'):
// a spot someone else holds, or no spot in a league that has spots.
// `p_client: 2` says this app reads those answers (an older one is told to
// update); a server from before the gate has no p_client, so the call is
// made again without it, and its answer (no `pending`) reads as joined.
export async function joinLeague(code, proposedHandicap = null, displayName = null, inviteeId = null) {
  const args = { p_code: code, p_proposed_handicap: proposedHandicap };
  if (displayName) args.p_display_name = displayName;
  if (inviteeId) args.p_invitee = inviteeId;
  let d;
  try {
    d = await rpc('join_league', { ...args, p_client: JOIN_CLIENT_VERSION });
  } catch (e) {
    if (!isMissingFunction(e)) throw e;
    d = await rpc('join_league', args);
  }
  return {
    leagueId: d.league_id,
    pending: d.pending === true,
    requestId: d.request_id ?? null,
    kind: d.kind ?? null,
  };
}

// Admin; their own handicap only when no other admin exists (hint
// 'own_handicap'). The members are told. Returns the value stored (clamped to
// the league cap).
export const JOIN_CLIENT_VERSION = 2;

export async function setLeagueHandicap(leagueId, userId, value) {
  return Number(await rpc('set_league_handicap', { p_league: leagueId, p_user: userId, p_value: value }));
}

// Admin.
export async function setLeagueFeePaid(leagueId, userId, paid) {
  await rpc('set_league_fee_paid', { p_league: leagueId, p_user: userId, p_paid: paid });
}

// Admin. Omitted fields keep their current value. `format` can't change once
// the league has a card that isn't void (hint 'format_locked'; the same
// format again is fine).
export async function updateLeagueRules(leagueId, {
  name, seasonStart, seasonEnd, pointsTable, cap, feeCents, participationPoints, format,
} = {}) {
  // Sent only when set, so an edit that leaves them alone still matches a
  // server without the arguments. An update sends any format given (NULL keeps
  // it, so going back to Stableford must be sent); a create omits Stableford,
  // the default.
  const extra = {
    ...(participationPoints == null ? {} : { p_participation_points: participationPoints }),
    ...(format == null ? {} : { p_format: format }),
  };
  await rpc('update_league_rules', {
    ...extra,
    p_league: leagueId,
    p_name: name ?? null,
    p_season_start: seasonStart ?? null,
    p_season_end: seasonEnd ?? null,
    p_points_table: pointsTable ?? null,
    p_cap: cap ?? null,
    p_fee_cents: feeCents ?? null,
  });
}

export async function leaveLeague(leagueId) {
  await rpc('leave_league', { p_league: leagueId });
}

// Admin. role: 'admin' | 'member'. The last admin cannot be demoted.
export async function setLeagueRole(leagueId, userId, role) {
  await rpc('set_league_role', { p_league: leagueId, p_user: userId, p_role: role });
}

// Admin. An archived league refuses announces, joins and other writes.
export async function archiveLeague(leagueId) {
  await rpc('archive_league', { p_league: leagueId });
}

// Admin. The member leaves like leave_league (their cards stay) and is told.
// Server hints: 'use_leave' (yourself), 'last_admin' (the only other admin),
// 'not_member'; 42501 for a non-admin.
export async function removeLeagueMember(leagueId, userId) {
  await rpc('remove_league_member', { p_league: leagueId, p_user: userId });
}

// Admin. A new invite code; the old one and every link with it stop working.
// Returns { inviteCode }.
export async function rotateLeagueInviteCode(leagueId) {
  const d = await rpc('rotate_league_invite_code', { p_league: leagueId });
  return { inviteCode: d.invite_code };
}

// Admin. Undo a claim: the account that took the spot leaves the league
// (cards stay) and the spot is open again with its name and handicap.
// Hints: 'not_claimed', 'use_leave' (your own spot), 'last_admin'.
export async function releaseLeagueInvitee(leagueId, inviteeId) {
  await rpc('release_league_invitee', { p_league: leagueId, p_invitee: inviteeId });
}

// Members. The public board's token (created on first ask), or null while an
// admin has the public board switched off. Build the link with
// leagueShare.publicBoardUrl.
export async function getLeagueShareLink(leagueId) {
  return (await rpc('get_league_share_link', { p_league: leagueId })) ?? null;
}

// Admin. Switch the public board on or off; switching it back on revives the
// same link. Returns { enabled, token } (token null while off).
export async function setLeaguePublicBoard(leagueId, enabled) {
  const d = await rpc('set_league_public_board', { p_league: leagueId, p_enabled: !!enabled });
  return { enabled: !!d?.enabled, token: d?.token ?? null };
}

// Admin. A new public board link; the old one stops working. Returns
// { enabled, token } (token null while off).
export async function rotateLeaguePublicBoard(leagueId) {
  const d = await rpc('rotate_league_public_board', { p_league: leagueId });
  return { enabled: !!d?.enabled, token: d?.token ?? null };
}

// Members. The membership log, oldest first (removed / spot claimed /
// released / new invite code).
export async function getLeagueMemberEvents(leagueId) {
  const rows = await selectRows(
    supabase.from('league_member_events').select('*')
      .eq('league_id', leagueId)
      .order('created_at', { ascending: true }),
  );
  return (rows ?? []).map(rowToMemberEvent);
}

// Admin. Deletes the league for everyone; every league row cascades from it.
// Proof photos go first, through the Storage API (an admin may delete them,
// see `league-proofs admin delete`): once the league is gone nobody can.
// Removing them is best effort — a leftover photo is private and unreachable.
export async function deleteLeague(leagueId) {
  if (isOfflineNow()) throw new LeagueError(OFFLINE_MESSAGE, { offline: true });
  try {
    const bucket = supabase.storage.from(PROOF_BUCKET);
    const { data } = await bucket.list(leagueId, { limit: 1000 });
    const paths = (data ?? []).map((f) => `${leagueId}/${f.name}`);
    if (paths.length) await bucket.remove(paths);
  } catch {
    // Best effort, see above.
  }
  await rpc('delete_league', { p_league: leagueId });
  try {
    await AsyncStorage.removeItem(CACHE_PREFIX + leagueId);
  } catch {
    // Cache is best-effort.
  }
}

// ---- handicap votes -------------------------------------------------------

// Returns the new vote id.
export async function openHandicapVote(leagueId, subjectUserId, proposed) {
  return rpc('open_handicap_vote', { p_league: leagueId, p_subject: subjectUserId, p_proposed: proposed });
}

// Returns { status: 'open'|'passed'|'failed', yes, no, threshold }.
export async function castHandicapBallot(voteId, yes) {
  const d = await rpc('cast_handicap_ballot', { p_vote: voteId, p_yes: yes });
  return { status: d.status, yes: d.yes, no: d.no, threshold: d.threshold };
}

// ---- cards ----------------------------------------------------------------

// Needs a connection: the server stamps `announced_at`. Throws LeagueError
// with the server message (e.g. "You already have your October card.", hint
// 'card_exists'). source: 'app' (needs tournamentId/roundId/playerId) | 'offapp'.
// scoringMode: the app round's mode; the server refuses a scramble
// ('scramble_round'). An off-app tee time needs 2 hours' notice
// ('short_notice'; past: 'tee_time_passed'). An app card is announced by each
// member for their own player ('not_your_player'), before their first shot
// ('round_started'), never on an official round ('official_round');
// announcing the same round and player again returns that card with
// `existing` true. Returns { id, month, announcedAt, leagueHandicap, postBy,
// status, existing }: postBy is null on an app card until its first shot.
export async function announceLeagueCard({
  leagueId, source, course, teeTime = null, tournamentId = null, roundId = null, playerId = null,
  scoringMode = null,
}) {
  // Sent only when set, so the call still matches a server without the argument.
  const extra = scoringMode == null ? {} : { p_scoring_mode: scoringMode };
  const d = await rpc('announce_league_card', {
    ...extra,
    p_league: leagueId,
    p_source: source,
    p_course: course,
    p_tee_time: teeTime,
    p_tournament_id: tournamentId,
    p_round_id: roundId,
    p_player_id: playerId,
  });
  return {
    id: d.id,
    month: d.month,
    announcedAt: d.announced_at,
    leagueHandicap: num(d.league_handicap),
    postBy: d.post_by ?? null,
    status: d.status ?? null,
    existing: !!d.existing,
  };
}

// The game's creator announces another member's app card for the game about
// to start (Setup's Start). The card is that member's (userId): they validate
// and submit it from their own phone. Server hints add 'not_creator' and
// 'not_member' to announceLeagueCard's. Same return shape.
export async function announceLeagueCardFor({
  leagueId, userId, course, tournamentId, roundId, playerId, scoringMode = null,
}) {
  const d = await rpc('announce_league_card_for', {
    p_league: leagueId,
    p_user: userId,
    p_course: course,
    p_tournament_id: tournamentId,
    p_round_id: roundId,
    p_player_id: playerId,
    p_scoring_mode: scoringMode,
  });
  return {
    id: d.id,
    month: d.month,
    announcedAt: d.announced_at,
    leagueHandicap: num(d.league_handicap),
    postBy: d.post_by ?? null,
    status: d.status ?? null,
    existing: !!d.existing,
  };
}

export async function notifyLeagueTeeOff(cardId) {
  await rpc('notify_league_tee_off', { p_card: cardId });
}

// Freezes the snapshot of an announced/playing card. `holes` = { '1': 5, ... }.
// The server scores the card itself: gross, points and playingHandicap are
// still sent for older servers but ignored (20261015000000). Server hints
// include 'incomplete_card', 'holes_mismatch' (an app card that differs from
// the game) and 'unrated_tee'. Returns { id, status, notAnnounced, firstShotAt,
// points, toPar, gross, netDifferential, playingHandicap, teeVerified } (the
// scores null from an older server; toPar null in a Stableford league).
export async function submitLeagueCard({
  cardId, holes, gross, points, playingHandicap, playedOn = null,
}) {
  const d = await rpc('submit_league_card', {
    p_card: cardId,
    p_holes: holes,
    p_gross: gross,
    p_points: points,
    p_playing_handicap: playingHandicap,
    p_played_on: playedOn,
  });
  return {
    id: d.id,
    status: d.status,
    notAnnounced: !!d.not_announced,
    firstShotAt: d.first_shot_at ?? null,
    points: d.points ?? null,
    toPar: d.to_par ?? null,
    gross: d.gross ?? null,
    netDifferential: num(d.net_differential),
    playingHandicap: d.playing_handicap ?? null,
    teeVerified: d.tee_verified ?? null,
    // Set when the card went in late (its month closed): an admin approves it.
    lateAt: d.late_at ?? null,
  };
}

// Off-app card with no announcement: created already submitted and labelled
// "Not announced in the app". Scored by the server like submitLeagueCard.
// Returns { id, month, status, notAnnounced, toPar } (toPar null in a
// Stableford league or from an older server).
export async function addUnannouncedLeagueCard({
  leagueId, course, teeTime = null, playedOn = null, holes, gross, points, playingHandicap,
}) {
  const d = await rpc('add_unannounced_league_card', {
    p_league: leagueId,
    p_course: course,
    p_tee_time: teeTime,
    p_played_on: playedOn,
    p_holes: holes,
    p_gross: gross,
    p_points: points,
    p_playing_handicap: playingHandicap,
  });
  return {
    id: d.id, month: d.month, status: d.status, notAnnounced: !!d.not_announced, toPar: d.to_par ?? null,
    lateAt: d.late_at ?? null,
  };
}

// A finished round of a game I played in the app, never a league card,
// becomes my late card for the previous month (20261203000000, L3b): only in
// that month's late window ('month_open' for a round of this month,
// 'month_closed' for older ones). The server takes my settled scores and the
// round's course, scores it off my league handicap and tells the admins; it
// counts once one approves it. Other hints: 'card_exists', 'no_round_date',
// 'no_course', 'incomplete_card', 'unrated_tee', 'unknown_tee',
// 'outside_season', 'scramble_round', 'official_round', 'not_your_player'.
// Returns { id, month, status, lateAt, points, toPar }.
export async function addLateAppLeagueCard({
  leagueId, tournamentId, roundId, playerId,
}) {
  const d = await rpc('add_late_app_league_card', {
    p_league: leagueId,
    p_tournament_id: tournamentId,
    p_round_id: roundId,
    p_player_id: playerId,
  });
  return {
    id: d.id,
    month: d.month,
    status: d.status,
    lateAt: d.late_at ?? null,
    points: d.points ?? null,
    toPar: d.to_par ?? null,
  };
}

// Owner. An off-app card's tee time can move while it is at least 2 hours
// away ('reschedule_closed'), to a time at least 2 hours away ('short_notice'),
// within the same month and season, at most twice ('reschedule_limit'); the
// post deadline moves with it and the members are told. Other hints:
// 'tee_time_passed', 'month_change', 'outside_season', 'not_offapp',
// 'not_open', 'month_closed'. Returns { id, teeTime, postBy, reschedulesLeft }
// (reschedulesLeft null from an older server).
export async function rescheduleLeagueCard(cardId, teeTime) {
  const d = await rpc('reschedule_league_card', { p_card: cardId, p_tee_time: teeTime });
  return {
    id: d.id, teeTime: d.tee_time, postBy: d.post_by ?? null, reschedulesLeft: d.reschedules_left ?? null,
  };
}

// Owner. Takes a card back before it is played: before the tee time
// (off-app) or the first shot (app); later 'withdraw_closed', or
// 'round_started' once the server holds a score of the player (only an admin
// can void it then). The card becomes void (voidKind 'withdrawn'), the month
// is free again and the members are told. Returns { id, status, voidKind }.
export async function withdrawLeagueCard(cardId) {
  const d = await rpc('withdraw_league_card', { p_card: cardId });
  return { id: d.id, status: d.status, voidKind: d.void_kind ?? null };
}

// Any member. The card's timeline, oldest first (see rowToCardEvent).
export async function getLeagueCardEvents(cardId) {
  return ((await rpc('get_league_card_events', { p_card: cardId })) ?? []).map(rowToCardEvent);
}

// Setup's league list (D5): every player of a game who is in the league, with
// their card this month and whether it is this round's. [] when I don't play
// the game (or it isn't saved yet). See rowToGameStatus.
export async function getLeagueGameStatus(leagueId, tournamentId, roundId) {
  return ((await rpc('get_league_game_status', {
    p_league: leagueId, p_tournament: tournamentId, p_round: roundId,
  })) ?? []).map(rowToGameStatus);
}

// Admin; their own card only when no other admin exists (hint 'own_card').
// A missed card goes back to announced/playing with a fresh 8 hours (hint
// 'not_missed'); the members are told. Returns { id, status, postBy }.
export async function reopenLeagueCard(cardId) {
  const d = await rpc('reopen_league_card', { p_card: cardId });
  return { id: d.id, status: d.status, postBy: d.post_by ?? null };
}

// Admin; their own card only when no other admin exists (hint 'own_card').
// Lets a not-announced or hand-entered-tee card score (hint 'not_needed' when
// it doesn't need it); the members are told. Returns { id, approvedAt }.
export async function approveLeagueCard(cardId) {
  const d = await rpc('approve_league_card', { p_card: cardId });
  return { id: d.id, approvedAt: d.approved_at };
}

// Partner check, server side. A failed check is not an error: `confirmed` is
// false with a `reason` ('not_settled' | 'snapshot_mismatch' | 'not_your_player'
// | ...) so Validate can offer the QR fallback.
export async function confirmLeagueCardByPartner(cardId) {
  const d = await rpc('confirm_league_card_by_partner', { p_card: cardId });
  return {
    confirmed: !!d.confirmed,
    reason: d.reason ?? null,
    settled: d.settled ?? 0,
    matches: d.matches ?? null,
    marked: d.marked ?? 0,
    partnerUserId: d.partner_user_id ?? null,
    partnerName: d.partner_name ?? null,
  };
}

// Who can mark this card: { pending, candidates }. `pending` is my open
// request ({ userId, name, requestedAt, remindedAt, expiresAt }) or null;
// `candidates` are other signed-in players of the game who kept a card
// ({ userId, name, inLeague, marked }), `marked` = holes they scored for me.
export async function getLeagueMarkerCandidates(cardId) {
  const d = await rpc('get_league_marker_candidates', { p_card: cardId });
  const p = d?.pending;
  return {
    pending: p ? {
      userId: p.user_id,
      name: p.name ?? null,
      requestedAt: p.requested_at ?? null,
      remindedAt: p.reminded_at ?? null,
      expiresAt: p.expires_at ?? null,
    } : null,
    candidates: (d?.candidates ?? []).map((c) => ({
      userId: c.user_id, name: c.name, inLeague: !!c.in_league, marked: c.marked ?? 0,
    })),
  };
}

// Asks a signed-in member to confirm the submitted card. Notifies them.
export async function requestLeagueMarker(cardId, userId) {
  const d = await rpc('request_league_marker', { p_card: cardId, p_user: userId });
  return { markerUserId: d.marker_user_id, markerName: d.marker_name ?? null, expiresAt: d.expires_at };
}

// Nudges the marker again; the server allows once a day ('You can remind once a day.').
export async function remindLeagueMarker(cardId) {
  const d = await rpc('remind_league_marker', { p_card: cardId });
  return { remindedAt: d.reminded_at };
}

export async function cancelLeagueMarkerRequest(cardId) {
  await rpc('cancel_league_marker_request', { p_card: cardId });
}

// kind: 'photo' | 'official'.
export async function attachLeagueProof(cardId, path, kind, markerName = null) {
  await rpc('attach_league_proof', { p_card: cardId, p_path: path, p_kind: kind, p_marker_name: markerName });
}

// The card must be submitted. Returns { token, expiresAt }.
export async function createMarkerToken(cardId) {
  const d = await rpc('create_marker_token', { p_card: cardId });
  return { token: d.token, expiresAt: d.expires_at };
}

// Admin; their own card only when no other admin exists (hint 'own_card').
// Mistakes and duplicates. The month stays taken (R15b: the member can't play
// another card that month; a withdrawal is what frees it). Hints
// 'already_void', 'month_closed'. The members are told.
export async function voidLeagueCard(cardId, reason = null) {
  await rpc('void_league_card', { p_card: cardId, p_reason: reason });
}

// Admin. strokes = extra strokes keyed by user id.
export async function recordLeagueFinal(leagueId, tournamentId, strokes) {
  await rpc('record_league_final', { p_league: leagueId, p_tournament_id: tournamentId, p_strokes: strokes });
}

// ---- proof upload ---------------------------------------------------------

async function uriToBody(uri) {
  if (Platform.OS === 'web') {
    const res = await fetch(uri);
    if (!res.ok) throw new Error(`Failed to read photo (${res.status})`);
    return res.blob();
  }
  return new FsFile(uri).arrayBuffer();
}

// Compresses like lib/mediaUpload.js (1920px, JPEG 0.8), uploads to the
// private `league-proofs` bucket at `<league_id>/<card_id>.jpg` (upsert, so a
// retake overwrites) and returns the path for attachLeagueProof.
export async function uploadLeagueProof(leagueId, cardId, localUri) {
  if (isOfflineNow()) throw new LeagueError(OFFLINE_MESSAGE, { offline: true });
  const path = `${leagueId}/${cardId}.jpg`;
  try {
    const compressed = await ImageManipulator.manipulateAsync(
      localUri,
      [{ resize: { width: 1920 } }],
      { compress: 0.8, format: ImageManipulator.SaveFormat.JPEG },
    );
    const body = await uriToBody(compressed.uri);
    const { error } = await supabase.storage
      .from(PROOF_BUCKET)
      .upload(path, body, { contentType: 'image/jpeg', upsert: true });
    if (error) throw toLeagueError(error);
  } catch (e) {
    throw e instanceof LeagueError ? e : toLeagueError(e);
  }
  return path;
}

// A short-lived URL for a card's proof photo (private bucket; any league member
// can read it, see `league-proofs member read`).
export async function getLeagueProofUrl(path) {
  if (isOfflineNow()) throw new LeagueError(OFFLINE_MESSAGE, { offline: true });
  const { data, error } = await supabase.storage.from(PROOF_BUCKET).createSignedUrl(path, 3600);
  if (error || !data?.signedUrl) throw toLeagueError(error ?? { message: 'Could not load the photo.' });
  return data.signedUrl;
}
