import { expectedApproachBucket, holeLengthM, holeBriefing } from '../holeBriefing';

describe('expectedApproachBucket', () => {
  it('par 3: the bucket of the hole length', () => {
    expect(expectedApproachBucket({ par: 3, holeLength: 165 })).toBe('150-200');
    expect(expectedApproachBucket({ par: 3, holeLength: 49 })).toBe('0-50');
    expect(expectedApproachBucket({ par: 3, holeLength: 200 })).toBe('200+');
  });
  it('par 4/5: hole length minus the average drive', () => {
    expect(expectedApproachBucket({ par: 4, holeLength: 380, avgDrive: 240 })).toBe('100-150');
    expect(expectedApproachBucket({ par: 5, holeLength: 500, avgDrive: 220 })).toBe('200+');
  });
  it('clamps at zero', () => {
    expect(expectedApproachBucket({ par: 4, holeLength: 200, avgDrive: 240 })).toBe('0-50');
  });
  it('is null when the length (or the drive on a par 4/5) is missing', () => {
    expect(expectedApproachBucket({ par: 4, holeLength: 380 })).toBeNull();
    expect(expectedApproachBucket({ par: 4, avgDrive: 220 })).toBeNull();
    expect(expectedApproachBucket({ par: 3 })).toBeNull();
  });
});

const rate = (known, dir) => ({
  directionKnown: known,
  leftRate: Math.round(((dir.left ?? 0) / known) * 100),
  rightRate: Math.round(((dir.right ?? 0) / known) * 100),
  shortRate: 0,
  longRate: 0,
});
const rightApproach = { '100-150': rate(10, { right: 8, left: 2 }) };
const statsWith = ({ approach = true, tee = true, drive = 260 } = {}) => ({
  approachMissByDistance: { buckets: approach ? rightApproach : {} },
  approachTendency: { directionKnown: 0, byDirection: {} },
  driveImpact: { buckets: tee ? { left: { holes: 2 }, right: { holes: 12 } } : { left: { holes: 0 }, right: { holes: 0 } } },
  driveDistance: { drives: 20, avgDistance: drive },
});
// A hole 400 m long running north, with a bunker 17 m east of the green.
const geometry = {
  start: [40, -3],
  greenCenter: [40.0036, -3],
  hazards: [{ kind: 'bunker', poly: [[40.0035, -2.9998], [40.0036, -2.9998], [40.0036, -2.9997]] }],
};

describe('holeLengthM', () => {
  it('is the tee to green-centre line', () => {
    expect(Math.round(holeLengthM(geometry))).toBeGreaterThan(395);
    expect(Math.round(holeLengthM(geometry))).toBeLessThan(405);
  });
  it('is null without a tee or green', () => {
    expect(holeLengthM(null)).toBeNull();
    expect(holeLengthM({ greenCenter: [1, 1] })).toBeNull();
  });
});

// A bunker on the right of the fairway ~260 m out: in reach of a 260 m drive.
const teeBunker = { kind: 'bunker', poly: [[40.0023, -2.9997], [40.0024, -2.9997], [40.0024, -2.9996]] };
const withTeeBunker = { ...geometry, hazards: [...geometry.hazards, teeBunker] };
const bare = { ...geometry, hazards: [] };

describe('holeBriefing', () => {
  it('gives both lines when trouble is in play on each shot', () => {
    const b = holeBriefing({ par: 4, stats: statsWith(), geometry: withTeeBunker });
    expect(b.tee).toMatchObject({ shot: 'tee', hazard: { kind: 'bunker', side: 'right' } });
    expect(b.approach).toMatchObject({ shot: 'approach', miss: 'right' });
    expect(b.approach.detail.params.bucket).toBe('100-150');
    expect(b.approachMeters).toBe(140);
  });
  it('names the green bunker on the miss side on the approach line', () => {
    const b = holeBriefing({ par: 4, stats: statsWith(), geometry });
    expect(b.approach.hazard).toEqual({ kind: 'bunker', side: 'right' });
  });
  it('drops the tee line when nothing is in reach of the drive', () => {
    const b = holeBriefing({ par: 4, stats: statsWith(), geometry });
    expect(b.tee).toBeNull();
  });
  it('gives only the approach line on a par 3', () => {
    const g = { ...geometry, greenCenter: [40.0015, -3] }; // ~167 m
    const stats = statsWith();
    stats.approachMissByDistance.buckets = { '150-200': rate(10, { right: 8, left: 2 }) };
    const b = holeBriefing({ par: 3, stats, geometry: g });
    expect(b.tee).toBeNull();
    expect(b.approach.detail.params.bucket).toBe('150-200');
    expect(b.approachMeters).toBe(170);
  });
  it('gives only the tee line when the approach pattern is too thin', () => {
    const b = holeBriefing({ par: 4, stats: statsWith({ approach: false }), geometry: withTeeBunker });
    expect(b.tee).not.toBeNull();
    expect(b.approach).toBeNull();
  });
  it('gives no lines without a pattern', () => {
    const b = holeBriefing({ par: 4, stats: statsWith({ approach: false, tee: false }), geometry });
    expect(b).toEqual({ tee: null, approach: null, approachMeters: null });
  });
  it('keeps a trouble-free approach only when its distance differs from the usual pattern', () => {
    const stats = statsWith();
    stats.approachTendency = { directionKnown: 12, byDirection: { left: 10, right: 2 } };
    expect(holeBriefing({ par: 4, stats, geometry: bare }).approach).toMatchObject({ aim: 'left-half' });
    stats.approachTendency = { directionKnown: 12, byDirection: { left: 2, right: 10 } };
    expect(holeBriefing({ par: 4, stats, geometry: bare }).approach).toBeNull();
  });
  it('shows nothing on an unmapped hole: the bare pattern is the same everywhere', () => {
    const stats = statsWith();
    stats.approachTendency = { directionKnown: 12, byDirection: { left: 2, right: 10 } };
    expect(holeBriefing({ par: 4, stats, geometry: null })).toEqual({ tee: null, approach: null, approachMeters: null });
    expect(holeBriefing({ par: 4, stats: { ...stats, driveDistance: null }, geometry }).approach)
      .toMatchObject({ evidence: { scope: 'all' }, hazard: { side: 'right' } });
  });
  it('is empty without stats', () => {
    expect(holeBriefing({ par: 4, stats: null, geometry })).toEqual({ tee: null, approach: null, approachMeters: null });
  });
});
