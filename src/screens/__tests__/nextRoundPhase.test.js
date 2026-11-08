import { NEXT_ROUND_PHASE as P, nextRoundTransition } from '../nextRoundPhase';

describe('nextRoundTransition', () => {
  test.each([
    [P.INITIAL, 'start', P.COUNTDOWN],
    [P.INITIAL, 'skip', P.REVEAL],
    [P.COUNTDOWN, 'countdownDone', P.REVEAL],
    [P.COUNTDOWN, 'skip', P.REVEAL],
  ])('%s --%s--> %s', (from, event, to) => {
    expect(nextRoundTransition(from, event)).toBe(to);
  });

  test.each([
    [P.INITIAL, 'countdownDone'],
    [P.COUNTDOWN, 'start'],
    [P.REVEAL, 'start'],
    [P.REVEAL, 'skip'],
    [P.REVEAL, 'countdownDone'],
    [P.INITIAL, 'bogus'],
  ])('%s rejects %s', (from, event) => {
    expect(nextRoundTransition(from, event)).toBe(from);
  });
});
