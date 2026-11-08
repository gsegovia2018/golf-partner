import React from 'react';
import { Text } from 'react-native';
import { render, screen, waitFor, act } from '@testing-library/react-native';
import * as Location from 'expo-location';
import { useGpsDistances } from '../useGpsDistances';
import { updateAppSettings, __resetAppSettingsForTests } from '../../store/settingsStore';
import { resolveScorecardDistances } from '../../lib/flyoverModel';

jest.mock('expo-location', () => ({
  requestForegroundPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
  getForegroundPermissionsAsync: jest.fn().mockResolvedValue({ status: 'granted' }),
  getCurrentPositionAsync: jest.fn().mockResolvedValue(null),
  watchPositionAsync: jest.fn().mockResolvedValue({ remove: jest.fn() }),
  Accuracy: { High: 4 },
}));
jest.mock('../../lib/geo', () => ({
  findCourseGeometry: jest.fn(() => ({ holes: {} })),
  holeFeatures: jest.fn(() => null),
  haversineMeters: jest.fn(() => 0),
  subscribeCourseGeometry: jest.fn(() => () => {}),
  getCourseGeometryVersion: jest.fn(() => 1),
  hasCourseDetails: jest.fn(() => true),
}));
jest.mock('../../store/courseGeometryStore', () => ({ ensureCourseGeometry: jest.fn() }));
const defaultResolveScorecardDistances = ({ fix }) => (fix
  ? { distances: { center: 120 }, source: 'gps' }
  : { distances: { center: 340, front: 330, back: 350 }, source: 'tee' });
jest.mock('../../lib/flyoverModel', () => ({
  resolveScorecardDistances: jest.fn((...args) => defaultResolveScorecardDistances(...args)),
}));
jest.mock('../../store/profileStore', () => ({
  loadProfile: jest.fn().mockResolvedValue(null),
  upsertProfile: jest.fn().mockResolvedValue(),
}));

function Probe({ course = 'C', hole = 1 }) {
  const gps = useGpsDistances(course, hole);
  return <Text testID="out">{JSON.stringify({ a: gps.available, s: gps.source, p: gps.position, o: gps.offTee, f: gps.fixState })}</Text>;
}

beforeEach(() => {
  jest.clearAllMocks();
  __resetAppSettingsForTests();
  // clearAllMocks resets calls but NOT implementations — restore the default
  // resolutions so a test that overrode them (e.g. a persistent 'denied')
  // can't leak into the tests that follow.
  Location.requestForegroundPermissionsAsync.mockResolvedValue({ status: 'granted' });
  Location.getForegroundPermissionsAsync.mockResolvedValue({ status: 'granted' });
  Location.getCurrentPositionAsync.mockResolvedValue(null);
});

test('gpsEnabled=false: no permission request, tee source, null position', async () => {
  await updateAppSettings({ gpsEnabled: false });
  render(<Probe />);
  await waitFor(() => {
    expect(JSON.parse(screen.getByTestId('out').props.children))
      .toEqual({ a: true, s: 'tee', p: null, o: false, f: 'disabled' });
  });
  expect(Location.requestForegroundPermissionsAsync).not.toHaveBeenCalled();
  expect(Location.watchPositionAsync).not.toHaveBeenCalled();
});

test('granted but no fix yet: fixState is acquiring', async () => {
  render(<Probe />);
  await waitFor(() => {
    expect(JSON.parse(screen.getByTestId('out').props.children).f).toBe('acquiring');
  });
});

test('a held fix reports fixState ok', async () => {
  // Once, so the shared default (resolves null) is restored for later tests.
  Location.getCurrentPositionAsync.mockResolvedValueOnce({ coords: { latitude: 38.5, longitude: -0.15, accuracy: 6 } });
  render(<Probe />);
  await waitFor(() => {
    expect(JSON.parse(screen.getByTestId('out').props.children).f).toBe('ok');
  });
});

test('denied permission reports fixState denied', async () => {
  // Once, so the shared default (resolves granted) is restored for later tests.
  Location.requestForegroundPermissionsAsync.mockResolvedValueOnce({ status: 'denied' });
  render(<Probe />);
  await waitFor(() => {
    expect(JSON.parse(screen.getByTestId('out').props.children).f).toBe('denied');
  });
});

test('gpsEnabled=true keeps requesting permission (default path)', async () => {
  render(<Probe />);
  await waitFor(() => expect(Location.requestForegroundPermissionsAsync).toHaveBeenCalled());
});

test('denied resets to false once permission is later granted', async () => {
  // Force a 'gps'-sourced (non-tee) result even without a fix, so `denied`
  // is the only thing gating `available` here — the tee fallback would
  // otherwise mask a stuck `denied` flag.
  resolveScorecardDistances.mockImplementation(() => ({ distances: { center: 120 }, source: 'gps' }));
  Location.requestForegroundPermissionsAsync
    .mockResolvedValueOnce({ status: 'denied' })
    .mockResolvedValueOnce({ status: 'granted' });

  try {
    render(<Probe />);
    await waitFor(() => {
      expect(JSON.parse(screen.getByTestId('out').props.children).a).toBe(false);
    });

    // Re-run the permission effect (its deps are [hasGeometry, gpsEnabled])
    // via the GPS toggle, simulating the user re-granting permission and
    // flipping the setting back on.
    await act(async () => { await updateAppSettings({ gpsEnabled: false }); });
    await act(async () => { await updateAppSettings({ gpsEnabled: true }); });

    await waitFor(() => {
      expect(JSON.parse(screen.getByTestId('out').props.children).a).toBe(true);
    });
  } finally {
    resolveScorecardDistances.mockImplementation((...args) => defaultResolveScorecardDistances(...args));
  }
});

test('denied recovers automatically once permission is granted in system settings', async () => {
  jest.useFakeTimers();
  resolveScorecardDistances.mockImplementation(() => ({ distances: { center: 120 }, source: 'gps' }));
  // First request: denied. The recovery poll then sees granted and re-runs
  // the effect, whose second request succeeds.
  Location.requestForegroundPermissionsAsync.mockResolvedValueOnce({ status: 'denied' });
  try {
    render(<Probe />);
    await act(async () => {});
    expect(JSON.parse(screen.getByTestId('out').props.children).a).toBe(false);

    await act(async () => { jest.advanceTimersByTime(5001); });
    await act(async () => {}); // flush the status check + effect re-run
    await act(async () => {});
    expect(JSON.parse(screen.getByTestId('out').props.children).a).toBe(true);
  } finally {
    jest.useRealTimers();
    resolveScorecardDistances.mockImplementation((...args) => defaultResolveScorecardDistances(...args));
  }
});

test('web drives navigator.geolocation directly with high-accuracy uncached options', async () => {
  // expo-location's web wrappers cache fixes (maximumAge: Infinity) and never
  // set enableHighAccuracy on the watch — the hook must bypass them on web.
  const { Platform } = require('react-native');
  const osDesc = Object.getOwnPropertyDescriptor(Platform, 'OS');
  Object.defineProperty(Platform, 'OS', { configurable: true, get: () => 'web' });
  const geolocation = {
    getCurrentPosition: jest.fn((onOk) => onOk({ coords: { latitude: 38.5, longitude: -0.15, accuracy: 5 }, timestamp: 0 })),
    watchPosition: jest.fn(() => 7),
    clearWatch: jest.fn(),
  };
  const navDesc = Object.getOwnPropertyDescriptor(global, 'navigator');
  Object.defineProperty(global, 'navigator', { configurable: true, value: { geolocation } });
  try {
    const view = render(<Probe />);
    await waitFor(() => expect(geolocation.watchPosition).toHaveBeenCalled());
    const expectedOpts = { enableHighAccuracy: true, maximumAge: 0, timeout: 15000 };
    expect(geolocation.watchPosition.mock.calls[0][2]).toEqual(expectedOpts);
    expect(geolocation.getCurrentPosition.mock.calls[0][2]).toEqual(expectedOpts);
    expect(Location.watchPositionAsync).not.toHaveBeenCalled();
    expect(Location.getCurrentPositionAsync).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(JSON.parse(screen.getByTestId('out').props.children).f).toBe('ok');
    });
    view.unmount();
    expect(geolocation.clearWatch).toHaveBeenCalledWith(7);
  } finally {
    Object.defineProperty(Platform, 'OS', osDesc);
    if (navDesc) Object.defineProperty(global, 'navigator', navDesc);
    else delete global.navigator;
  }
});

test('offTee flips true once a live fix is >50 m from the mapped tee', async () => {
  const geo = require('../../lib/geo');
  geo.holeFeatures.mockReturnValue({ start: [38.55, -0.14] });
  geo.haversineMeters.mockReturnValue(120);
  Location.getCurrentPositionAsync.mockResolvedValue({ coords: { latitude: 38.551, longitude: -0.141, accuracy: 5 } });
  try {
    render(<Probe />);
    await waitFor(() => {
      expect(JSON.parse(screen.getByTestId('out').props.children).o).toBe(true);
    });
  } finally {
    geo.holeFeatures.mockImplementation(() => null);
    geo.haversineMeters.mockImplementation(() => 0);
    Location.getCurrentPositionAsync.mockResolvedValue(null);
  }
});

// The one-shot requests (fast first fix, quiet poll, wake probe) are answered
// with whatever the fused provider has: before GPS locks that is a network or
// cell guess hundreds of metres out. Without a gate the header and the map
// followed it — the marker started somewhere the player had never been and
// walked to the real spot once the watch's fix landed — on every unlock.
describe('fix quality gate', () => {
  const GOOD = { coords: { latitude: 38.5, longitude: -0.15, accuracy: 6 }, timestamp: 5000 };
  const COARSE = { coords: { latitude: 38.502, longitude: -0.152, accuracy: 480 }, timestamp: 6000 };
  let watchCb;
  const out = () => JSON.parse(screen.getByTestId('out').props.children);

  beforeEach(() => {
    watchCb = null;
    Location.watchPositionAsync.mockImplementation(async (opts, cb) => {
      watchCb = cb;
      return { remove: jest.fn() };
    });
  });
  afterEach(() => {
    Location.watchPositionAsync.mockResolvedValue({ remove: jest.fn() });
  });

  test('a coarse fix does not replace a good one', async () => {
    render(<Probe />);
    await waitFor(() => expect(watchCb).toBeTruthy());
    act(() => watchCb(GOOD));
    expect(out().p).toEqual([38.5, -0.15]);
    act(() => watchCb(COARSE));
    expect(out().p).toEqual([38.5, -0.15]);
  });

  test('a coarse first fix is held back while a GPS lock is still likely', async () => {
    render(<Probe />);
    await waitFor(() => expect(watchCb).toBeTruthy());
    act(() => watchCb(COARSE));
    expect(out().f).toBe('acquiring'); // the guess is not painted
    // Nothing better for the whole grace window — a coarse fix is now the best
    // this device does, and it is shown rather than spinning forever.
    const base = Date.now();
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => base + 15000 + 1);
    try {
      act(() => watchCb({ ...COARSE, timestamp: 7000 }));
      expect(out().p).toEqual([38.502, -0.152]);
    } finally {
      clock.mockRestore();
    }
  });

  test('a fix older than the shown one is ignored', async () => {
    render(<Probe />);
    await waitFor(() => expect(watchCb).toBeTruthy());
    act(() => watchCb(GOOD));
    // The wake probe accepts 5 s of cache and a slow one-shot can resolve
    // after the watch has moved on — either would step the marker backwards.
    act(() => watchCb({ coords: { latitude: 38.49, longitude: -0.16, accuracy: 5 }, timestamp: 4000 }));
    expect(out().p).toEqual([38.5, -0.15]);
  });
});

// Turning GPS off and on again used to bring the fix from before back as
// 'ok' until the new watch delivered — the player could have walked a hole.
test('a fix from before GPS was turned off does not come back with it', async () => {
  Location.getCurrentPositionAsync.mockResolvedValueOnce({ coords: { latitude: 38.5, longitude: -0.15, accuracy: 6 } });
  render(<Probe />);
  await waitFor(() => {
    expect(JSON.parse(screen.getByTestId('out').props.children).f).toBe('ok');
  });
  await act(async () => { await updateAppSettings({ gpsEnabled: false }); });
  await act(async () => { await updateAppSettings({ gpsEnabled: true }); });
  await waitFor(() => {
    expect(JSON.parse(screen.getByTestId('out').props.children)).toMatchObject({ f: 'acquiring', p: null });
  });
});
