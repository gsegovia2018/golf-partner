import {
  SESSION_IDLE, acquire, release, mayDrive, isTracked,
  acquireTracking, releaseTracking, mayDriveTracking, __resetTrackingSessionForTests,
  SERVICE, SERVICE_EVENT, serviceTransition,
} from '../trackingSession';

describe('session', () => {
  test('acquire from idle owns it with a fresh token', () => {
    const { state, token } = acquire(SESSION_IDLE);
    expect(isTracked(state)).toBe(true);
    expect(mayDrive(state, token)).toBe(true);
  });

  test('a newer acquire takes over; the old token may no longer drive', () => {
    const a = acquire(SESSION_IDLE);
    const b = acquire(a.state);
    expect(b.token).not.toBe(a.token);
    expect(mayDrive(b.state, a.token)).toBe(false);
    expect(mayDrive(b.state, b.token)).toBe(true);
  });

  test('the owner releases to idle and may still finish its own stops', () => {
    const a = acquire(SESSION_IDLE);
    const s = release(a.state, a.token);
    expect(isTracked(s)).toBe(false);
    expect(mayDrive(s, a.token)).toBe(true);
  });

  test('a stale or missing token releases nothing (same object)', () => {
    const a = acquire(SESSION_IDLE);
    const b = acquire(a.state);
    expect(release(b.state, a.token)).toBe(b.state);
    expect(release(b.state, null)).toBe(b.state);
    expect(release(SESSION_IDLE, 1)).toBe(SESSION_IDLE);
    expect(mayDrive(b.state, null)).toBe(false);
  });

  test('two overlapping holders: mount B, then unmount A ⇒ still tracked for B', () => {
    __resetTrackingSessionForTests();
    const a = acquireTracking();
    const b = acquireTracking();
    expect(releaseTracking(a)).toBe(false);
    expect(mayDriveTracking(a)).toBe(false);
    expect(mayDriveTracking(b)).toBe(true);
    expect(releaseTracking(b)).toBe(true);
    expect(releaseTracking(b)).toBe(false);
    expect(mayDriveTracking(b)).toBe(true); // its unmount's own stops still run
  });
});

describe('service', () => {
  const S = SERVICE;
  const E = SERVICE_EVENT;

  test.each([
    [S.STOPPED, E.START, S.STARTING],
    [S.STARTING, E.STARTED, S.RUNNING],
    [S.STARTING, E.FAILED, S.FAILED],
    [S.STARTING, E.STOP, S.STOPPED],
    [S.RUNNING, E.START, S.STARTING],
    [S.RUNNING, E.LOST, S.FAILED],
    [S.RUNNING, E.STOP, S.STOPPED],
    [S.FAILED, E.START, S.STARTING],
    [S.FAILED, E.STOP, S.STOPPED],
  ])('%s --%s--> %s', (from, event, to) => {
    expect(serviceTransition(from, event)).toBe(to);
  });

  test.each([
    [S.STOPPED, E.STARTED],
    [S.STOPPED, E.FAILED],
    [S.STOPPED, E.LOST],
    [S.STOPPED, E.STOP],
    [S.STARTING, E.START],
    [S.STARTING, E.LOST],
    [S.RUNNING, E.STARTED],
    [S.RUNNING, E.FAILED],
    [S.FAILED, E.STARTED],
    [S.FAILED, E.FAILED],
    [S.FAILED, E.LOST],
  ])('%s rejects %s', (from, event) => {
    expect(serviceTransition(from, event)).toBe(from);
  });
});
