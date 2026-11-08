// The web bridge's cancel (finding 2026-11: Results' Cancel also killed the scrubber's still
// extraction, and a cancelled pose pass still holding the lane made the next analysis ERR_BUSY).
jest.mock('../web/source', () => ({ openClip: jest.fn() }));
jest.mock('../web/analyzePose', () => ({ analyzePoseWeb: jest.fn() }));
jest.mock('../web/checkpoints', () => ({ extractCheckpointsWeb: jest.fn() }));
jest.mock('../web/club', () => ({ openClubDetector: jest.fn() }));
jest.mock('../web/webFrame', () => ({ WebFrame: class {}, makeCanvas: jest.fn(), canvasJpeg: jest.fn() }));
jest.mock('../web/support', () => ({ browserCanAnalyse: () => true }));
jest.mock('../fs', () => ({ File: class {}, blobOf: jest.fn(async () => ({})) }));

const { openClip } = require('../web/source');
const { analyzePoseWeb } = require('../web/analyzePose');
const web = require('../native.web');

// a clip whose frames() yields one frame per release() call, checking the job's cancel flag
function slowClip() {
  const gates = [];
  const clip = {
    track: { ptsUs: [0, 1, 2, 3], dispW: 2, dispH: 2 },
    close: jest.fn(),
    frames: async function* frames(lo, hi, { cancelled }) {
      for (let f = lo; f <= hi; f += 1) {
        await new Promise((r) => gates.push(r));
        if (cancelled()) { const e = new Error('cancelled'); e.code = 'ERR_CANCELLED'; throw e; }
        yield { frame: f };
      }
    },
  };
  return { clip, release: () => gates.splice(0).forEach((r) => r()) };
}

test('cancelling the analysis leaves the scrubber\'s frames alone; a plain cancel stops both', async () => {
  const { clip, release } = slowClip();
  openClip.mockResolvedValue(clip);
  let poseCancelled;
  analyzePoseWeb.mockImplementation((_c, _o, { cancelled }) => new Promise((resolve, reject) => {
    poseCancelled = () => { if (cancelled()) { const e = new Error('c'); e.code = 'ERR_CANCELLED'; reject(e); } };
  }));
  const pose = web.analyzePose('blob:clip', {});
  await new Promise((r) => setTimeout(r, 0));
  const frames = web.extractFrames('blob:clip', { frames: [], outDir: 'x' }); // queued behind the pose pass
  web.cancelAnalysis('analysis');
  poseCancelled();
  await expect(pose).rejects.toMatchObject({ code: 'ERR_CANCELLED' });
  await expect(frames).resolves.toEqual({}); // the queued extraction still ran
  release();

  // the contract's plain call (Android ignores the scope) still stops every job
  const again = web.extractFrames('blob:clip', { frames: [1], outDir: 'x' });
  await new Promise((r) => setTimeout(r, 0));
  web.cancelAnalysis();
  release();
  await expect(again).rejects.toMatchObject({ code: 'ERR_CANCELLED' });
});
