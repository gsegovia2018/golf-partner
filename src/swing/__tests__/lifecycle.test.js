import {
  RECORD, RECORD_EVENTS, recordTransition, recordAllows, needsMarking, recordPhase, ROW_PHASE,
  RUN, runTransition, runStopped,
} from '../lifecycle';

describe('the swing record (index row status)', () => {
  const allowed = [
    ['pending', 'partial', 'pending'], ['error', 'partial', 'pending'],
    ['pending', 'save', 'ready'], ['ready', 'save', 'ready'], ['error', 'save', 'ready'],
    ['pending', 'upgrade', 'pending'], ['ready', 'upgrade', 'ready'], ['error', 'upgrade', 'ready'],
    ['pending', 'fail', 'error'], ['error', 'fail', 'error'],
    ['pending', 'cancel', 'error'],
  ];
  test.each(allowed)('%s --%s--> %s', (from, event, to) => {
    expect(recordTransition(from, event)).toBe(to);
    expect(recordAllows(from, event)).toBe(true);
  });

  test('every other move is rejected: the status stays', () => {
    const ok = new Set(allowed.map(([f, e]) => `${f}:${e}`));
    Object.values(RECORD).forEach((from) => RECORD_EVENTS.forEach((event) => {
      if (ok.has(`${from}:${event}`)) return;
      expect(recordAllows(from, event)).toBe(false);
      expect(recordTransition(from, event)).toBe(from);
    }));
    // a ready swing is never downgraded by a late failure or cancel
    expect(recordTransition('ready', 'fail')).toBe('ready');
    expect(recordTransition('ready', 'cancel')).toBe('ready');
    expect(recordTransition('ready', 'partial')).toBe('ready');
    expect(recordTransition('pending', 'leave')).toBe('pending');
  });
});

describe('needsMarking (D26)', () => {
  const done = { state: 'done', count: 7 };
  test('a ready row whose pass is unfinished', () => {
    expect(needsMarking({ status: 'ready', marked: { state: 'partial', count: 3 } })).toBe(true);
    expect(needsMarking({ status: 'ready', marked: { state: 'none', count: 0 } })).toBe(true);
    expect(needsMarking({ status: 'ready', marked: done })).toBe(false);
  });
  test('only a ready row', () => {
    expect(needsMarking({ status: 'pending', marked: { state: 'none', count: 0 } })).toBe(false);
    expect(needsMarking({ status: 'error' })).toBe(false);
    expect(needsMarking(null)).toBe(false);
  });
  test('a row without `marked` reads marks.json when given, else is unknown (false)', () => {
    expect(needsMarking({ status: 'ready' })).toBe(false);
    expect(needsMarking({ status: 'ready' }, { pass: { state: 'partial', skipped: [] }, frames: [] })).toBe(true);
    expect(needsMarking({ status: 'ready' }, { pass: { state: 'done', skipped: [] }, frames: [] })).toBe(false);
    expect(needsMarking({ status: 'ready', marked: done }, { pass: { state: 'none', skipped: [] } })).toBe(false); // the row wins
  });
});

describe('recordPhase: what the list shows', () => {
  test('pending is analysing only while a run is going on here; otherwise stopped', () => {
    expect(recordPhase({ status: 'pending' }, true)).toBe(ROW_PHASE.ANALYSING);
    expect(recordPhase({ status: 'pending' }, false)).toBe(ROW_PHASE.STOPPED);
    expect(recordPhase({ status: 'pending' })).toBe(ROW_PHASE.STOPPED);
  });
  test('error, marking, done', () => {
    expect(recordPhase({ status: 'error' }, true)).toBe(ROW_PHASE.ERROR);
    expect(recordPhase({ status: 'ready', marked: { state: 'partial', count: 1 } })).toBe(ROW_PHASE.MARKING);
    expect(recordPhase({ status: 'ready', marked: { state: 'done', count: 7 } })).toBe(ROW_PHASE.DONE);
    expect(recordPhase({ status: 'ready' })).toBe(ROW_PHASE.DONE);
  });
});

describe('the Results run phase', () => {
  const allowed = [
    ['loading', 'start', 'processing'], ['loading', 'loaded', 'ready'], ['loading', 'failed', 'error'],
    ['processing', 'done', 'ready'], ['processing', 'failed', 'error'], ['processing', 'cancel', 'cancelled'],
    ['error', 'start', 'processing'], ['cancelled', 'start', 'processing'], ['ready', 'loaded', 'ready'],
  ];
  test.each(allowed)('%s --%s--> %s', (from, event, to) => expect(runTransition(from, event)).toBe(to));

  test('every other move is rejected: the same phase back', () => {
    const ok = new Set(allowed.map(([f, e]) => `${f}:${e}`));
    Object.values(RUN).forEach((from) => ['start', 'loaded', 'done', 'failed', 'cancel', 'nope'].forEach((event) => {
      if (!ok.has(`${from}:${event}`)) expect(runTransition(from, event)).toBe(from);
    }));
    expect(runTransition('processing', 'start')).toBe('processing'); // one run at a time
    expect(runTransition('ready', 'cancel')).toBe('ready');
  });

  test('error and cancelled show the error slot', () => {
    expect(runStopped('error')).toBe(true);
    expect(runStopped('cancelled')).toBe(true);
    expect(['loading', 'processing', 'ready'].some(runStopped)).toBe(false);
  });
});
