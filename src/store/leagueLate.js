// Late cards for the league home (20261203000000_league_late_cards.sql): pure,
// no I/O. After a month closes (day 4, Madrid) a member may still post that
// month's card until the end of the current month; it counts once an admin
// approves it. The window itself is leagueRules.lateMonthKey / lateWindowOpen.
//
// lateCardState(snapshot, now, meId) — what the home shows under my card:
//   null       nothing: outside the window, archived league, not an active
//              member, joined after that month (the server refuses:
//              'joined_after_month'), the month outside the season, or my card
//              there already counts / is decided (approved, confirmed, an admin's void)
//   'owed'     I have no card that counts for that month: none at all, or my
//              card there was not posted in time ('missed', or live past its
//              post_by). `resubmit` is that missed card (posted again through
//              submit_league_card), null when there is none (a new card)
//   'waiting'  my late card is in and waits for an admin; `needsPhoto` while
//              an off-app one still lacks its photo
// Every state carries monthKey and `approver`: the one admin who would approve
// it (not me), or null for "an admin" (several, or only me).
import { isOnBoard, isActiveAdmin } from './leagueMembership';
import { isLate, isPosted, isVoid, isMissed } from './leagueCardPhase';
import { cardMonth, lateMonthKey, lateWindowLastDay, takesMonth } from './leagueRules';
import { roundCanCount } from './leagueGameCards';
import { isLeagueRated, leagueCourse } from './leagueSetup';
import { isFinished, roundPhase } from './gamePhase';
import { parseFinishedAt, roundEndedAt } from './finishStamp';

export const LATE_KIND = Object.freeze({ OWED: 'owed', WAITING: 'waiting' });

const monthOf = (c) => c?.monthKey ?? String(c?.month ?? '').slice(0, 7);

function approverOf(members, meId) {
  const others = (members ?? []).filter((m) => isActiveAdmin(m) && m.userId !== meId);
  if (others.length !== 1) return null;
  return others[0].displayName || others[0].username || null;
}

function inSeason(league, monthKey) {
  const from = String(league?.seasonStart ?? '').slice(0, 7);
  const to = String(league?.seasonEnd ?? '').slice(0, 7);
  return (!from || monthKey >= from) && (!to || monthKey <= to);
}

export function lateCardState(snapshot, now = new Date(), meId = null) {
  if (!snapshot || !meId || snapshot.league?.archivedAt) return null;
  const monthKey = lateMonthKey(now);
  if (!monthKey || !inSeason(snapshot.league, monthKey)) return null;
  const members = snapshot.members ?? [];
  const me = members.find((m) => m.userId === meId);
  if (!me || !isOnBoard(me) || me.spot) return null;
  // Joined after the month ended (Madrid): no late card for it (L8).
  if (me.joinedAt && cardMonth(me.joinedAt) > monthKey) return null;

  const base = { monthKey, lastDay: lateWindowLastDay(now), approver: approverOf(members, meId) };
  const mine = (snapshot.cards ?? [])
    .filter((c) => c.userId === meId && monthOf(c) === monthKey && takesMonth(c));
  const late = mine.find((c) => isLate(c) && !isVoid(c));
  if (late) {
    if (late.approvedAt || !isPosted(late)) return null;
    return {
      ...base,
      kind: LATE_KIND.WAITING,
      card: late,
      needsPhoto: late.source === 'offapp' && late.status === 'submitted' && !late.proofPath,
    };
  }
  if (mine.length === 0) return { ...base, kind: LATE_KIND.OWED, resubmit: null };
  const missed = mine.find((c) => isMissed(c, now));
  if (missed && mine.length === 1) return { ...base, kind: LATE_KIND.OWED, resubmit: missed };
  return null;
}

// The ways in the "Post your <month> card" sheet offers, from a 'owed' state:
//   app     'games'    my finished app rounds of that month (add_late_app_league_card)
//           'resubmit' my missed app card, through Validate (submit_league_card)
//           null       not offered (a missed off-app card takes the month)
//   offApp  'new'      LeagueAddScore for that month (add_unannounced_league_card)
//           'resubmit' my missed off-app card, through LeagueAddScore
//           null       not offered (a missed app card takes the month)
export function lateOptions(state) {
  if (state?.kind !== LATE_KIND.OWED) return { app: null, offApp: null };
  const r = state.resubmit;
  if (!r) return { app: 'games', offApp: 'new' };
  return r.source === 'offapp' ? { app: null, offApp: 'resubmit' } : { app: 'resubmit', offApp: null };
}

// The instant a round was played, as the server dates it: startedAt, else
// when it ended (ms), null when neither is known.
function roundInstant(tournament, round) {
  return parseFinishedAt(round?.startedAt) ?? roundEndedAt(tournament, round) ?? null;
}

// My finished app rounds of `monthKey` that can become a late card: a game or
// tournament round (never official, never a scramble, 18 holes) that ended,
// where my player (user_id = me) has a score on every hole, my tee is rated
// (isLeagueRated) and named when the course is a library course (what Setup
// sends before announcing an app card), and that is not already a league
// card. Newest first:
//   [{ tournamentId, roundId, playerId, name (the game's), courseName, playedAt (ms) }]
export function lateAppRounds(tournaments, { meId, monthKey, cards = [] } = {}) {
  if (!meId || !monthKey) return [];
  const taken = new Set((cards ?? []).filter((c) => c.tournamentId && takesMonth(c))
    .map((c) => `${c.tournamentId}|${c.roundId}|${c.playerId}`));
  const out = [];
  for (const t of tournaments ?? []) {
    if (!t?.id) continue;
    const me = (t.players ?? []).find((p) => p.user_id && p.user_id === meId);
    if (!me) continue;
    for (const round of t.rounds ?? []) {
      if (!roundCanCount(t, round) || !isFinished(roundPhase(t, round))) continue;
      const mine = round.scores?.[me.id] ?? {};
      if (!round.holes.every((h) => mine[h.number] != null && mine[h.number] !== '')) continue;
      if (!isLeagueRated(round, me.id)) continue;
      const snap = leagueCourse(round, me.id);
      if (snap.course_id && !snap.tee) continue;
      const at = roundInstant(t, round);
      if (at == null || cardMonth(new Date(at)) !== monthKey) continue;
      if (taken.has(`${t.id}|${round.id}|${me.id}`)) continue;
      out.push({
        tournamentId: t.id, roundId: round.id, playerId: me.id, name: t.name ?? null,
        courseName: round.courseName ?? null, playedAt: at,
      });
    }
  }
  return out.sort((a, b) => b.playedAt - a.playedAt);
}
