import { gpsPhase, GPS_PHASE, PERMISSION, fixStateOf, isPermissionHeld, showsFix } from '../gpsPhase';

const P = PERMISSION;

describe('gpsPhase', () => {
  test.each([
    // enabled, permission, hasFix → phase
    [false, P.GRANTED, true, GPS_PHASE.OFF],
    [false, P.DENIED, false, GPS_PHASE.OFF],
    [false, P.UNKNOWN, false, GPS_PHASE.OFF],
    [true, P.UNKNOWN, false, GPS_PHASE.CHECKING],
    [true, P.UNKNOWN, true, GPS_PHASE.CHECKING],
    [true, P.DENIED, false, GPS_PHASE.DENIED],
    [true, P.DENIED, true, GPS_PHASE.DENIED], // a stale fix never outranks a denial
    [true, P.GRANTED, false, GPS_PHASE.WAITING],
    [true, P.GRANTED, true, GPS_PHASE.FIX],
  ])('enabled=%s permission=%s fix=%s → %s', (enabled, permission, hasFix, phase) => {
    expect(gpsPhase({ enabled, permission, hasFix })).toBe(phase);
  });

  test('status line, permission and fix visibility agree in every phase', () => {
    expect(Object.values(GPS_PHASE).map((p) => [p, fixStateOf(p), isPermissionHeld(p), showsFix(p)])).toEqual([
      ['off', 'disabled', false, false],
      ['checking', 'acquiring', false, false],
      ['denied', 'denied', false, false],
      ['waiting', 'acquiring', true, false],
      ['fix', 'ok', true, true],
    ]);
  });

  test('constants are frozen', () => {
    expect(Object.isFrozen(GPS_PHASE)).toBe(true);
    expect(Object.isFrozen(PERMISSION)).toBe(true);
  });
});
