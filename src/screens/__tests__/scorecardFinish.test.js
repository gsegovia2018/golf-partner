import {
  FINISH, finishTransition, isFinishBusy, finishOwnsNavigation, isFinishActive, scorecardOverlay,
} from '../scorecardFinish';

const ALL = Object.values(FINISH);
const EVENTS = [
  { type: 'start' }, { type: 'start', confirmed: true }, { type: 'confirm' }, { type: 'cancel' },
  { type: 'blocked' }, { type: 'resume' }, { type: 'dismiss' }, { type: 'published' },
  { type: 'written' }, { type: 'navigated' }, { type: 'fail' }, { type: 'bogus' }, null,
];

// Every allowed move: [from, event, to].
const ALLOWED = [
  [FINISH.IDLE, { type: 'start' }, FINISH.CONFIRMING],
  [FINISH.IDLE, { type: 'start', confirmed: true }, FINISH.PUBLISHING],
  [FINISH.FAILED, { type: 'start' }, FINISH.CONFIRMING],
  [FINISH.FAILED, { type: 'start', confirmed: true }, FINISH.PUBLISHING],
  [FINISH.DONE, { type: 'start' }, FINISH.CONFIRMING],
  [FINISH.DONE, { type: 'start', confirmed: true }, FINISH.PUBLISHING],
  [FINISH.CONFIRMING, { type: 'confirm' }, FINISH.PUBLISHING],
  [FINISH.CONFIRMING, { type: 'cancel' }, FINISH.IDLE],
  [FINISH.PUBLISHING, { type: 'blocked' }, FINISH.CONFLICTS],
  [FINISH.PUBLISHING, { type: 'published' }, FINISH.WRITING],
  [FINISH.PUBLISHING, { type: 'fail' }, FINISH.FAILED],
  [FINISH.CONFLICTS, { type: 'resume' }, FINISH.PUBLISHING],
  [FINISH.CONFLICTS, { type: 'dismiss' }, FINISH.IDLE],
  [FINISH.WRITING, { type: 'written' }, FINISH.CELEBRATING],
  [FINISH.WRITING, { type: 'fail' }, FINISH.FAILED],
  [FINISH.CELEBRATING, { type: 'navigated' }, FINISH.DONE],
];

describe('finishTransition', () => {
  test.each(ALLOWED)('%s --%j--> %s', (from, event, to) => {
    expect(finishTransition(from, event)).toBe(to);
  });

  test('every other event leaves the state as it is', () => {
    for (const from of ALL) {
      for (const event of EVENTS) {
        const allowed = ALLOWED.some(([f, e]) => f === from && JSON.stringify(e) === JSON.stringify(event));
        if (!allowed) expect(finishTransition(from, event)).toBe(from);
      }
    }
  });

  test('a second run started from the same render is turned away', () => {
    // Both the conflicts sheet's primary and its auto-resume send `resume`.
    let s = finishTransition(FINISH.CONFLICTS, { type: 'resume' });
    expect(finishTransition(s, { type: 'resume' })).toBe(s);
    // A second confirmed start while the first publishes or writes.
    expect(finishTransition(s, { type: 'start', confirmed: true })).toBe(s);
    s = finishTransition(s, { type: 'published' });
    expect(finishTransition(s, { type: 'start', confirmed: true })).toBe(s);
    expect(finishTransition(FINISH.CONFIRMING, { type: 'start' })).toBe(FINISH.CONFIRMING);
    expect(finishTransition(FINISH.CELEBRATING, { type: 'start' })).toBe(FINISH.CELEBRATING);
  });
});

describe('derived flags', () => {
  test('busy while something is written, until the navigation', () => {
    expect(ALL.filter(isFinishBusy).sort()).toEqual([FINISH.CELEBRATING, FINISH.PUBLISHING, FINISH.WRITING].sort());
  });

  test('the finish owns navigation from its first publish on', () => {
    expect(ALL.filter(finishOwnsNavigation).sort())
      .toEqual([FINISH.CELEBRATING, FINISH.DONE, FINISH.PUBLISHING, FINISH.WRITING].sort());
  });

  test('active unless idle or failed', () => {
    expect(ALL.filter((s) => !isFinishActive(s)).sort()).toEqual([FINISH.FAILED, FINISH.IDLE].sort());
  });
});

describe('scorecardOverlay', () => {
  test("the finish's own sheets", () => {
    expect(scorecardOverlay({ finish: FINISH.CONFIRMING, holeConflict: false })).toBe('finishConfirm');
    expect(scorecardOverlay({ finish: FINISH.CONFLICTS, holeConflict: false })).toBe('finishConflicts');
    expect(scorecardOverlay({ finish: FINISH.CELEBRATING, holeConflict: false })).toBe('roundComplete');
  });

  test('a conflict prompt never shows over a finish under way', () => {
    for (const finish of [FINISH.CONFIRMING, FINISH.PUBLISHING, FINISH.CONFLICTS, FINISH.WRITING, FINISH.CELEBRATING, FINISH.DONE]) {
      expect(scorecardOverlay({ finish, holeConflict: true })).not.toBe('holeConflict');
    }
  });

  test('the conflict prompt shows when no finish holds the screen', () => {
    expect(scorecardOverlay({ finish: FINISH.IDLE, holeConflict: true })).toBe('holeConflict');
    expect(scorecardOverlay({ finish: FINISH.FAILED, holeConflict: true })).toBe('holeConflict');
    expect(scorecardOverlay({ finish: FINISH.IDLE, holeConflict: false })).toBeNull();
  });
});
