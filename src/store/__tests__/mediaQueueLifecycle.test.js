import {
  QUEUE_STATUS, BACKOFF_MS, MAX_ATTEMPTS, newQueueEntry, isDue, transition, nextWakeAt,
} from '../mediaQueueLifecycle';

const NOW = 1_000_000;
const CAP = BACKOFF_MS[BACKOFF_MS.length - 1];

describe('media queue entry lifecycle', () => {
  test('a new entry is pending with no attempts', () => {
    expect(newQueueEntry({ id: 'm1' }, '2026-11-08T00:00:00.000Z')).toEqual({
      id: 'm1', status: 'pending', attempts: 0, lastError: null, enqueuedAt: '2026-11-08T00:00:00.000Z',
    });
  });

  test('start: pending, failed and a stale uploading entry start when due', () => {
    for (const status of ['pending', 'failed', 'uploading']) {
      const e = { id: 'm', status, attempts: 1, nextAttemptAt: NOW - 1 };
      expect(transition(e, { type: 'start', now: NOW }).status).toBe(QUEUE_STATUS.UPLOADING);
    }
    const fresh = { id: 'm', status: 'pending', attempts: 0 };
    expect(transition(fresh, { type: 'start', now: NOW }).status).toBe('uploading');
  });

  test('start is rejected (same object) before nextAttemptAt', () => {
    const e = { id: 'm', status: 'pending', attempts: 1, nextAttemptAt: NOW + 1 };
    expect(transition(e, { type: 'start', now: NOW })).toBe(e);
    const f = { id: 'm', status: 'failed', attempts: 5, nextAttemptAt: NOW + 1 };
    expect(transition(f, { type: 'start', now: NOW })).toBe(f);
  });

  test('fail below the cap goes back to pending with the backoff', () => {
    const e = { id: 'm', status: 'uploading', attempts: 0 };
    const next = transition(e, { type: 'fail', now: NOW, error: new Error('offline') });
    expect(next).toMatchObject({
      status: 'pending', attempts: 1, lastError: 'offline', nextAttemptAt: NOW + BACKOFF_MS[1],
    });
  });

  test('fail at the cap is failed, retried no sooner than the capped backoff', () => {
    const e = { id: 'm', status: 'uploading', attempts: MAX_ATTEMPTS - 1 };
    const next = transition(e, { type: 'fail', now: NOW, error: 'boom' });
    expect(next).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS, lastError: 'boom', nextAttemptAt: NOW + CAP });
    // A failed entry is retried again by the worker's triggers once due.
    expect(isDue(next, NOW + CAP - 1)).toBe(false);
    expect(transition(next, { type: 'start', now: NOW + CAP }).status).toBe('uploading');
  });

  test('fail is rejected unless uploading; unknown events are rejected', () => {
    const p = { id: 'm', status: 'pending', attempts: 0 };
    expect(transition(p, { type: 'fail', now: NOW, error: 'x' })).toBe(p);
    const f = { id: 'm', status: 'failed', attempts: 5 };
    expect(transition(f, { type: 'fail', now: NOW, error: 'x' })).toBe(f);
    expect(transition(p, { type: 'nope' })).toBe(p);
  });

  test('nextWakeAt is the earliest pending retry, ignoring failed and undated entries', () => {
    expect(nextWakeAt([])).toBeNull();
    expect(nextWakeAt([
      { status: 'pending', nextAttemptAt: NOW + 300_000 },
      { status: 'pending', nextAttemptAt: NOW + 1_000 },
      { status: 'failed', nextAttemptAt: NOW + 10 },
      { status: 'pending' },
      { status: 'uploading', nextAttemptAt: NOW + 5 },
    ])).toBe(NOW + 1_000);
  });
});
