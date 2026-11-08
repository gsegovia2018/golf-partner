// Where a casual game / tournament, and each of its rounds, is in its life:
// the ONE definition of "finished" that Home, History, the game menu, the
// scorecard, the round editor and the stats read. Pure: no I/O, no React.
//
//   notStarted ──first score or tee time──▶ inPlay ──an end signal──▶ finished
//   finished ──Reopen (reopenGame: stamps cleared, reopenedAt set)──▶ inPlay
//   inPlay (reopened) ──Finish / archive again (a stamp)──▶ finished
//
// Every phase carries the `signal` that decided it and, when one is known,
// the instant `at` (ms) it ended. What ends a ROUND, first match wins:
//   roundStamp        round.finishedAt — Finish stamped it (first write wins)
//   everyoneFinished  round.finishedBy holds every account player's tap
//   archived          tournament.finishedAt — for a game, its one round; for a
//                     tournament every round of the archived event (no instant)
//   allScored         every player has a score on every hole — except in a
//                     game reopened since (signal `reopened`, still inPlay)
// A GAME is its one round: finished exactly when that round is. A TOURNAMENT
// is finished when archived, or when every round is fully scored and it was
// not reopened. Reopening a tournament leaves its played rounds finished.
//
// Resolved 2026-11-09 — round.finishedAt with some account player's Finish
// tap still missing ENDS a game. Since per-player Finish (fde0fc80) the round
// stamp is written only once everyone finished or every hole is scored, and
// older builds wrote it on any Finish while ending the game with it; Home and
// the game menu (roundEndedAt) already read it as ended. isTournamentFinished
// was the odd one out and kept such a game on the Home list.
//
// The reopen stamp: `tournament.reopenedAt` (ISO), written with the null
// archive stamp by `tournament.setFinished` (mutate.js) and synced through
// patch_game_tournament's props merge like any other key. It only overrides
// "fully scored ⇒ finished"; any stamp written after it ends the game again.
// Legacy games finished by their scores alone carry no reopenedAt, so they
// stay finished.
import { parseFinishedAt, roundEndStamp } from './finishStamp';

export const PHASE = Object.freeze({
  NOT_STARTED: 'notStarted',
  IN_PLAY: 'inPlay',
  FINISHED: 'finished',
});

export const SIGNAL = Object.freeze({
  ROUND_STAMP: 'roundStamp',
  EVERYONE_FINISHED: 'everyoneFinished',
  ARCHIVED: 'archived',
  ALL_SCORED: 'allScored',
  REOPENED: 'reopened',
  STARTED: 'started',
  NONE: 'none',
});

const phaseOf = (phase, signal, at = null) => ({ phase, signal, at });

// A round is "complete" when every player has a score recorded for every
// hole.
export function isRoundComplete(round, players) {
  if (!round || !round.scores || !round.holes?.length) return false;
  if (!players?.length) return false;
  return players.every((p) => {
    const perPlayer = round.scores[p.id];
    if (!perPlayer) return false;
    return round.holes.every((h) => perPlayer[h.number] != null);
  });
}

// Reopened and not archived again since.
export function isReopened(tournament) {
  return !!tournament?.reopenedAt && !tournament?.finishedAt;
}

const anyScore = (round) => Object.values(round?.scores ?? {})
  .some((byHole) => Object.values(byHole ?? {}).some((v) => v != null));

// `scores` / `players` override the round's own: the scorecard judges on the
// card engine's scores and its own roster, not on the setup blob.
export function roundPhase(tournament, round, { scores, players } = {}) {
  const end = roundEndStamp(tournament, round);
  if (end) return phaseOf(PHASE.FINISHED, end.signal, end.at);
  if (tournament?.finishedAt) return phaseOf(PHASE.FINISHED, SIGNAL.ARCHIVED);
  const live = scores && round ? { ...round, scores } : round;
  if (isRoundComplete(live, players ?? tournament?.players)) {
    return tournament?.kind === 'game' && isReopened(tournament)
      ? phaseOf(PHASE.IN_PLAY, SIGNAL.REOPENED)
      : phaseOf(PHASE.FINISHED, SIGNAL.ALL_SCORED);
  }
  if (round?.startedAt || anyScore(live)) return phaseOf(PHASE.IN_PLAY, SIGNAL.STARTED);
  return phaseOf(PHASE.NOT_STARTED, SIGNAL.NONE);
}

export function gamePhase(tournament) {
  if (!tournament) return phaseOf(PHASE.NOT_STARTED, SIGNAL.NONE);
  if (tournament.finishedAt) {
    return phaseOf(PHASE.FINISHED, SIGNAL.ARCHIVED, parseFinishedAt(tournament.finishedAt));
  }
  const rounds = tournament.rounds ?? [];
  if (tournament.kind === 'game') return roundPhase(tournament, rounds[0]);
  const players = tournament.players ?? [];
  if (rounds.length > 0 && players.length > 0 && rounds.every((r) => isRoundComplete(r, players))) {
    return isReopened(tournament)
      ? phaseOf(PHASE.IN_PLAY, SIGNAL.REOPENED)
      : phaseOf(PHASE.FINISHED, SIGNAL.ALL_SCORED);
  }
  if (rounds.some((r) => roundPhase(tournament, r).phase !== PHASE.NOT_STARTED)) {
    return phaseOf(PHASE.IN_PLAY, SIGNAL.STARTED);
  }
  return phaseOf(PHASE.NOT_STARTED, SIGNAL.NONE);
}

export const isFinished = (p) => p?.phase === PHASE.FINISHED;

// Finished by a stamp someone wrote (Finish, everyone's taps, the archive),
// not inferred from a full card. What turns the live-round services off (GPS
// tracking, the league refresh, the pace estimate): the last score of the
// round going in is not the end of the round, its Finish is.
export const isStampedEnd = (p) => isFinished(p) && p.signal !== SIGNAL.ALL_SCORED;
