import {
  PHASE, SIGNAL, gamePhase, roundPhase, isRoundComplete, isReopened, isFinished, isStampedEnd,
} from '../gamePhase';

const T0 = Date.parse('2026-11-01T10:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const holes = Array.from({ length: 9 }, (_, i) => ({ number: i + 1, par: 4, strokeIndex: i + 1 }));
const card = (n) => Object.fromEntries(Array.from({ length: n }, (_, i) => [i + 1, 4]));
const players = [
  { id: 'p1', user_id: 'u1' },
  { id: 'p2', user_id: 'u2' },
  { id: 'p3' }, // guest
];
const full = { p1: card(9), p2: card(9), p3: card(9) };

function game(round = {}, extra = {}) {
  return { id: 'g', kind: 'game', players, rounds: [{ id: 'r1', holes, scores: {}, ...round }], ...extra };
}
function tournament(rounds, extra = {}) {
  return { id: 't', kind: 'tournament', players, rounds: rounds.map((r, i) => ({ id: `r${i}`, holes, scores: {}, ...r })), ...extra };
}
const at = (phase, signal, ms = null) => ({ phase, signal, at: ms });

describe('roundPhase', () => {
  test('nothing played: notStarted', () => {
    const t = game();
    expect(roundPhase(t, t.rounds[0])).toEqual(at(PHASE.NOT_STARTED, SIGNAL.NONE));
  });

  test('a score or the tee-time stamp: inPlay', () => {
    const t = game({ scores: { p1: { 1: 5 } } });
    expect(roundPhase(t, t.rounds[0])).toEqual(at(PHASE.IN_PLAY, SIGNAL.STARTED));
    const u = game({ startedAt: iso(T0) });
    expect(roundPhase(u, u.rounds[0])).toEqual(at(PHASE.IN_PLAY, SIGNAL.STARTED));
  });

  test('the round stamp wins over everything else', () => {
    const t = game({ finishedAt: iso(T0), finishedBy: { p1: iso(T0 + 5) } }, { finishedAt: iso(T0 + 9) });
    expect(roundPhase(t, t.rounds[0])).toEqual(at(PHASE.FINISHED, SIGNAL.ROUND_STAMP, T0));
  });

  test("every account player's tap ends it; guests are not waited for", () => {
    const t = game({ finishedBy: { p1: iso(T0), p2: iso(T0 + 7) } });
    expect(roundPhase(t, t.rounds[0])).toEqual(at(PHASE.FINISHED, SIGNAL.EVERYONE_FINISHED, T0 + 7));
    const one = game({ scores: { p1: { 1: 4 } }, finishedBy: { p1: iso(T0) } });
    expect(roundPhase(one, one.rounds[0]).phase).toBe(PHASE.IN_PLAY);
  });

  test("a game's archive stamp is its round's end; a tournament's has no instant", () => {
    const g = game({}, { finishedAt: iso(T0) });
    expect(roundPhase(g, g.rounds[0])).toEqual(at(PHASE.FINISHED, SIGNAL.ARCHIVED, T0));
    const t = tournament([{}], { finishedAt: iso(T0) });
    expect(roundPhase(t, t.rounds[0])).toEqual(at(PHASE.FINISHED, SIGNAL.ARCHIVED));
  });

  test('every hole scored finishes it, unless the game was reopened', () => {
    const t = game({ scores: full });
    expect(roundPhase(t, t.rounds[0])).toEqual(at(PHASE.FINISHED, SIGNAL.ALL_SCORED));
    const r = game({ scores: full }, { reopenedAt: iso(T0) });
    expect(roundPhase(r, r.rounds[0])).toEqual(at(PHASE.IN_PLAY, SIGNAL.REOPENED));
  });

  test("a reopened tournament keeps its rounds' scores-finished state", () => {
    const t = tournament([{ scores: full }], { reopenedAt: iso(T0) });
    expect(roundPhase(t, t.rounds[0]).signal).toBe(SIGNAL.ALL_SCORED);
  });

  test('scores and players can be overridden by the caller', () => {
    const t = game();
    expect(roundPhase(t, t.rounds[0], { scores: full }).signal).toBe(SIGNAL.ALL_SCORED);
    expect(roundPhase(t, t.rounds[0], { scores: { p1: card(9) }, players: [players[0]] }).signal).toBe(SIGNAL.ALL_SCORED);
  });
});

describe('gamePhase', () => {
  test('null: notStarted', () => {
    expect(gamePhase(null)).toEqual(at(PHASE.NOT_STARTED, SIGNAL.NONE));
  });

  test('the archive stamp finishes any kind, ISO or legacy ms', () => {
    expect(gamePhase(tournament([{}], { finishedAt: T0 }))).toEqual(at(PHASE.FINISHED, SIGNAL.ARCHIVED, T0));
    expect(gamePhase(game({}, { finishedAt: iso(T0) }))).toEqual(at(PHASE.FINISHED, SIGNAL.ARCHIVED, T0));
  });

  test('a game is its round: a round stamp with a tap still missing ends it', () => {
    const t = game({ finishedAt: iso(T0), finishedBy: { p1: iso(T0) } });
    expect(gamePhase(t)).toEqual(at(PHASE.FINISHED, SIGNAL.ROUND_STAMP, T0));
  });

  test('a game ended by every tap', () => {
    expect(gamePhase(game({ finishedBy: { p1: iso(T0), p2: iso(T0) } })).signal).toBe(SIGNAL.EVERYONE_FINISHED);
  });

  test('a tournament finishes when every round is fully scored, not before', () => {
    expect(gamePhase(tournament([{ scores: full }, { scores: { p1: { 1: 4 } } }]))).toEqual(at(PHASE.IN_PLAY, SIGNAL.STARTED));
    expect(gamePhase(tournament([{ scores: full }, { scores: full }]))).toEqual(at(PHASE.FINISHED, SIGNAL.ALL_SCORED));
    expect(gamePhase(tournament([{}, {}]))).toEqual(at(PHASE.NOT_STARTED, SIGNAL.NONE));
  });

  test('a played round with a stamp but no scores still means the tournament is in play', () => {
    expect(gamePhase(tournament([{ finishedAt: iso(T0) }, {}])).phase).toBe(PHASE.IN_PLAY);
  });

  test('reopened: a fully scored game / tournament is back in play', () => {
    expect(gamePhase(game({ scores: full }, { reopenedAt: iso(T0) }))).toEqual(at(PHASE.IN_PLAY, SIGNAL.REOPENED));
    expect(gamePhase(tournament([{ scores: full }], { reopenedAt: iso(T0) }))).toEqual(at(PHASE.IN_PLAY, SIGNAL.REOPENED));
  });

  test('finished again after a reopen: any stamp wins over reopenedAt', () => {
    expect(gamePhase(game({ scores: full }, { reopenedAt: iso(T0), finishedAt: iso(T0 + 1) })).phase).toBe(PHASE.FINISHED);
    expect(gamePhase(game({ scores: full, finishedAt: iso(T0 + 1) }, { reopenedAt: iso(T0) })).phase).toBe(PHASE.FINISHED);
    expect(gamePhase(game({ scores: full, finishedBy: { p1: iso(T0 + 1), p2: iso(T0 + 2) } }, { reopenedAt: iso(T0) })).phase)
      .toBe(PHASE.FINISHED);
  });

  test('a legacy game finished by its scores alone (no stamps, no reopen) stays finished', () => {
    expect(gamePhase(game({ scores: full }))).toEqual(at(PHASE.FINISHED, SIGNAL.ALL_SCORED));
  });

  test('no players or no rounds is never finished by scores', () => {
    expect(gamePhase({ kind: 'tournament', players: [], rounds: [{ holes, scores: {} }] }).phase).toBe(PHASE.NOT_STARTED);
    expect(gamePhase({ kind: 'tournament', players, rounds: [] }).phase).toBe(PHASE.NOT_STARTED);
  });
});

describe('helpers', () => {
  test('isRoundComplete', () => {
    expect(isRoundComplete({ holes, scores: full }, players)).toBe(true);
    expect(isRoundComplete({ holes, scores: { p1: card(9) } }, players)).toBe(false);
    expect(isRoundComplete({ holes: [], scores: full }, players)).toBe(false);
    expect(isRoundComplete({ holes, scores: full }, [])).toBe(false);
    expect(isRoundComplete(null, players)).toBe(false);
  });

  test('isReopened only while not archived again', () => {
    expect(isReopened({ reopenedAt: iso(T0) })).toBe(true);
    expect(isReopened({ reopenedAt: iso(T0), finishedAt: iso(T0 + 1) })).toBe(false);
    expect(isReopened({})).toBe(false);
  });

  test('isStampedEnd: a full card alone is not a stamped end', () => {
    expect(isFinished(at(PHASE.FINISHED, SIGNAL.ALL_SCORED))).toBe(true);
    expect(isStampedEnd(at(PHASE.FINISHED, SIGNAL.ALL_SCORED))).toBe(false);
    expect(isStampedEnd(at(PHASE.FINISHED, SIGNAL.EVERYONE_FINISHED, T0))).toBe(true);
    expect(isStampedEnd(at(PHASE.FINISHED, SIGNAL.ARCHIVED))).toBe(true);
    expect(isStampedEnd(at(PHASE.IN_PLAY, SIGNAL.REOPENED))).toBe(false);
  });
});
