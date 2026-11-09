import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  feedShotDetection, getRoundStops, loadShotProposals, dismissProposal, confirmProposals,
  setDetectionHole, PROPOSALS_PREFIX, __resetShotProposalsForTests,
  getRoundWalk, closeHoleOnGreen, markProposalAdded, WALK_PREFIX,
  getDetectionHealth, storedShotProposalSizes,
} from '../shotProposalStore';
import { shotsForHole, pruneShotsToRounds, logShot } from '../shotStore';
import { getActiveTrailRound, isTrailRecordingEnabled } from '../gpsTrailStore';

jest.mock('../gpsTrailStore', () => ({
  ...jest.requireActual('../gpsTrailStore'),
  getActiveTrailRound: jest.fn(),
  isTrailRecordingEnabled: jest.fn(),
}));
// No signed-in user: shotStore stays local-only.
jest.mock('../../lib/supabase', () => ({
  supabase: { from: jest.fn(), auth: { getUser: jest.fn().mockResolvedValue({ data: { user: null } }) } },
}));

const M = 1 / 111195;
// An expo-location fix `north` metres up a line, at second `t`.
const fix = (t, north) => ({ timestamp: t * 1000, coords: { latitude: 40 + north * M, longitude: -3.7, accuracy: 4 } });
// Stand 20 s at 0 m, then walk 2 m every 2 s to 40 m.
const standThenWalk = () => {
  const out = [fix(0, 0)];
  let t = 20;
  for (let d = 2; d <= 40; d += 2) { out.push(fix(t, d)); t += 2; }
  return out;
};
const ROUND = { userId: 'u1', tournamentId: 't1', roundId: 't1-r0', roundIndex: 0 };

beforeEach(async () => {
  await AsyncStorage.clear();
  await pruneShotsToRounds(new Set());
  __resetShotProposalsForTests();
  getActiveTrailRound.mockResolvedValue(ROUND);
  isTrailRecordingEnabled.mockResolvedValue(true);
});

test('fixes become a stored proposal stamped with the hole on screen', async () => {
  setDetectionHole(4);
  expect(await feedShotDetection(standThenWalk())).toBe(1);
  const [p] = getRoundStops('t1-r0', 0);
  expect(p).toMatchObject({ hole: 4, status: 'open' });
  expect(JSON.parse(await AsyncStorage.getItem(`${PROPOSALS_PREFIX}t1-r0|0`))).toHaveLength(1);
});

test('nothing is detected with the setting off or no live round', async () => {
  isTrailRecordingEnabled.mockResolvedValue(false);
  expect(await feedShotDetection(standThenWalk())).toBe(0);
  isTrailRecordingEnabled.mockResolvedValue(true);
  getActiveTrailRound.mockResolvedValue(null);
  expect(await feedShotDetection(standThenWalk())).toBe(0);
  expect(getRoundStops('t1-r0', 0)).toEqual([]);
});

test('stored proposals load back; confirm writes a shot in order; dismiss', async () => {
  const stops = [
    { id: 'a', start: 1, end: 2, lat: 40, lng: -3.7, hole: 1, status: 'open' },
    { id: 'b', start: 3, end: 4, lat: 40 + 200 * M, lng: -3.7, hole: 1, status: 'open' },
  ];
  await AsyncStorage.setItem(`${PROPOSALS_PREFIX}t1-r0|0`, JSON.stringify(stops));
  await loadShotProposals('t1-r0', 0);
  expect(getRoundStops('t1-r0', 0)).toHaveLength(2);

  // A shot marked by hand at 300 m: the 200 m proposal goes before it.
  await logShot({ roundId: 't1-r0', roundIndex: 0, holeNumber: 1, pos: [40 + 300 * M, -3.7], club: '9i' });
  const created = await confirmProposals({
    roundId: 't1-r0', roundIndex: 0, holeNumber: 1, proposals: [stops[1]], green: [40 + 360 * M, -3.7], clubFor: () => '7i',
  });
  expect(created.map((s) => s.club)).toEqual(['7i']);
  expect(shotsForHole('t1-r0', 0, 1).map((s) => s.club)).toEqual(['7i', '9i']);
  expect(getRoundStops('t1-r0', 0)[1]).toMatchObject({ status: 'added' });

  // Confirming again (a second tap queued behind the first) adds nothing.
  await confirmProposals({ roundId: 't1-r0', roundIndex: 0, holeNumber: 1, proposals: [stops[1]] });
  expect(shotsForHole('t1-r0', 0, 1)).toHaveLength(2);

  await dismissProposal('t1-r0', 0, 'a');
  expect(getRoundStops('t1-r0', 0)[0].status).toBe('dismissed');
});

describe('walk and green landing', () => {
  test('fixes also build the walk, thinned to one point every 5 m', async () => {
    await feedShotDetection(standThenWalk());
    const walk = getRoundWalk('t1-r0', 0);
    expect(walk.length).toBe(7); // fixes every 2 m: kept at 0, 6, 12 … 36 m
    expect(JSON.parse(await AsyncStorage.getItem(`${WALK_PREFIX}t1-r0|0`))).toHaveLength(walk.length);
  });

  test('each walk point carries the hole on the scorecard when it was walked', async () => {
    setDetectionHole(14);
    await feedShotDetection([fix(0, 0), fix(2, 6)]);
    setDetectionHole(15);
    await feedShotDetection([fix(4, 12)]);
    expect(getRoundWalk('t1-r0', 0).map((p) => p[2])).toEqual([14, 14, 15]);
  });

  test('closeHoleOnGreen adds the landing once and marks the stop used', async () => {
    await feedShotDetection(standThenWalk());
    const [stop] = getRoundStops('t1-r0', 0);
    const args = { roundId: 't1-r0', roundIndex: 0, holeNumber: 4, stop };
    const [a, b] = await Promise.all([closeHoleOnGreen(args), closeHoleOnGreen(args)]);
    expect(a).toMatchObject({ club: null });
    expect(b).toBeNull();
    expect(shotsForHole('t1-r0', 0, 4)).toHaveLength(1);
    expect(getRoundStops('t1-r0', 0)[0]).toMatchObject({ status: 'added', shotId: a.id });
  });

  test('markProposalAdded takes a stop out of the open list', async () => {
    await feedShotDetection(standThenWalk());
    const [stop] = getRoundStops('t1-r0', 0);
    await markProposalAdded('t1-r0', 0, stop.id, 's1');
    expect(getRoundStops('t1-r0', 0)[0]).toMatchObject({ status: 'added', shotId: 's1' });
  });
});

test('detection health counts the feeds this context ran, and storage sizes can be compared', async () => {
  expect(getDetectionHealth()).toMatchObject({ feeds: 0, lastFeedAt: null, pending: 0 });
  await feedShotDetection(standThenWalk());
  const h = getDetectionHealth();
  expect(h.feeds).toBe(1);
  expect(h.lastFeedAt).toBeGreaterThan(0);
  expect(h.pending).toBe(0);
  // Another context's writes show up in storage, not in this context's memory.
  await AsyncStorage.setItem(`${WALK_PREFIX}t1-r0|0`, JSON.stringify([[40, -3.7], [40.001, -3.7], [40.002, -3.7]]));
  expect(await storedShotProposalSizes('t1-r0', 0)).toEqual({ stops: 1, walk: 3 });
  expect(getRoundWalk('t1-r0', 0).length).not.toBe(3);
});
