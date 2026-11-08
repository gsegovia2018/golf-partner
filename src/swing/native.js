// The only importer of the GolfSwing native module (modules/golf-swing, plan 3).
// Everything else talks to this file, so Jest mocks one path (jest.config.js).
//
// OTA safety (plan S10, R8): a JS bundle can be newer than the installed APK. Before
// offering capture or analysis, call swingSupport(): it refuses a binary whose
// apiVersion is older than REQUIRED_API_VERSION, and the UI shows "Update the app"
// instead of calling a method the binary lacks. API_VERSION in GolfSwingModule.kt is bumped on
// every contract change; raise REQUIRED_API_VERSION (analysis) or CAPTURE_API_VERSION
// (recording, captureSupport()) to the version whose methods this bundle calls.
import { Platform } from 'react-native';
import { requireOptionalNativeModule, requireNativeView } from 'expo';
import { t } from '../i18n';

export const REQUIRED_API_VERSION = 2;

// Capture (N3) arrived in apiVersion 2 as a second native module, GolfSwingCamera. It is gated
// on its own so an APK with only the pose module keeps importing and analysing.
export const CAPTURE_API_VERSION = 2;

// Scrub proxies (D28) arrived in apiVersion 3: pass 2 writes a small JPEG of every 4th frame for
// the marking canvas's whole-clip track. Gated on its own, like capture: an apiVersion 2 binary
// keeps analysing and marking (the analysis contract did not change), and the track falls back to
// the last full-resolution still while dragging and fills in on release.
export const PROXY_API_VERSION = 3;

// The learned club detector (plan 2026-10-16) arrived in apiVersion 4: with `clubModel: true`, pass 2
// also proposes the clubhead at the other checkpoints (`source: 'model' | 'model-shaft'`). Gated on
// its own, like proxies: an apiVersion 2/3 binary keeps analysing, marking and scrubbing with
// today's address / impact proposals, and ignores the flag.
export const CLUB_MODEL_API_VERSION = 4;

// The club detector on demand (plan 2026-10-16-swing-club-on-demand) arrived in apiVersion 5:
// detectClub / releaseClub propose the clubhead on a frame the golfer chose, and pass 2 stores
// `club.scenery`. Gated on its own: an apiVersion 2-4 binary keeps everything it has, and the
// canvas never calls detectClub there (the head goes Missing on a frame other than the proposal's).
export const CLUB_ONDEMAND_API_VERSION = 5;

// apiVersion 6 (swing polish, native): the scrubber's decoder stays warm between extractFrames calls
// (releaseFrames closes it), and pass 2 writes denser, sharper proxies (frames.js asks for every 2nd
// frame; 240 px short side). Gated on its own: an apiVersion 2-5 binary keeps every 4th frame and has
// no releaseFrames. The same binary also detects impact (ballGoneFrame: the ball's own picture) and
// the address (addressFrame: the clubhead's track, timed by extractCheckpoints' `captureFps`) with
// new rules; their contract is unchanged, so nothing here gates on them.
export const SCRUB_API_VERSION = 6;

// apiVersion 7 (face-on speed, plan 2026-10-30 §5): extractCheckpoints takes `speedDir` (+1 / -1, the
// target's side of the picture) and returns `speed` (the ball at rest, its own diameter, its flight
// and the clubhead's px per frame). An older binary is not asked; the row says "Update the app".
export const SPEED_API_VERSION = 7;

// Finished text in the active language: call at the moment it is shown (docs/i18n.md).
export const updateAppMessage = () => t('misc.swing.updateApp');

export const updateCaptureMessage = () => t('misc.swing.updateCapture');

let cached;
let cachedCamera;
let cachedCameraView;

function nativeModule() {
  if (cached === undefined) {
    cached = Platform.OS === 'android' ? requireOptionalNativeModule('GolfSwing') : null;
  }
  return cached;
}

function cameraModule() {
  if (cachedCamera === undefined) {
    cachedCamera = Platform.OS === 'android' ? requireOptionalNativeModule('GolfSwingCamera') : null;
  }
  return cachedCamera;
}

/** The installed binary's contract version, or null without the module (read by availability.js). */
export function apiVersion() {
  const v = Platform.OS === 'android' ? nativeModule()?.apiVersion : null;
  return typeof v === 'number' ? v : null;
}

/**
 * @returns {{ supported: boolean, reason: null | 'platform' | 'update_app',
 *   apiVersion: number | null, message: string | null }}
 *   'platform' = web/iOS, or an Android binary built before the module existed;
 *   'update_app' = the binary has the module but an older contract.
 */
export function swingSupport() {
  if (Platform.OS !== 'android') {
    return { supported: false, reason: 'platform', apiVersion: null, message: null };
  }
  const version = apiVersion();
  if (version === null || version < REQUIRED_API_VERSION) {
    return { supported: false, reason: 'update_app', apiVersion: version, message: updateAppMessage() };
  }
  return { supported: true, reason: null, apiVersion: version, message: null };
}

function requireSupported() {
  const s = swingSupport();
  if (!s.supported) {
    const err = new Error(s.message ?? t('misc.swing.analyzerUnavailable'));
    err.code = s.reason === 'update_app' ? 'ERR_UPDATE_APP' : 'ERR_UNSUPPORTED';
    throw err;
  }
  return nativeModule();
}

/**
 * Can this binary record (plan S2, S10)? Same shape as swingSupport(); 'update_app' when the
 * binary analyses but predates capture (apiVersion < CAPTURE_API_VERSION or no camera module).
 */
export function captureSupport() {
  const s = swingSupport();
  if (!s.supported) return s;
  if (s.apiVersion < CAPTURE_API_VERSION || !cameraModule()) {
    return { supported: false, reason: 'update_app', apiVersion: s.apiVersion, message: updateCaptureMessage() };
  }
  return s;
}

/** Does this binary write scrub proxies in pass 2 (apiVersion >= PROXY_API_VERSION)? */
export function proxySupport() {
  const s = swingSupport();
  return s.supported && s.apiVersion >= PROXY_API_VERSION;
}

/** Does this binary run the learned club detector in pass 2 (apiVersion >= CLUB_MODEL_API_VERSION)? */
export function clubModelSupport() {
  const s = swingSupport();
  return s.supported && s.apiVersion >= CLUB_MODEL_API_VERSION;
}

/** Does this binary keep extractFrames' decoder warm and write dense proxies (apiVersion >= SCRUB_API_VERSION)? */
export function scrubSupport() {
  const s = swingSupport();
  return s.supported && s.apiVersion >= SCRUB_API_VERSION;
}

/** Does this binary measure face-on ball and clubhead speed in pass 2 (apiVersion >= SPEED_API_VERSION)? */
export function speedSupport() {
  const s = swingSupport();
  return s.supported && s.apiVersion >= SPEED_API_VERSION;
}

/** Can this binary propose a clubhead on a chosen frame (apiVersion >= CLUB_ONDEMAND_API_VERSION)? */
export function clubOnDemandSupport() {
  const s = swingSupport();
  return s.supported && s.apiVersion >= CLUB_ONDEMAND_API_VERSION;
}

function requireClubOnDemand() {
  if (!clubOnDemandSupport()) {
    const err = new Error(updateAppMessage());
    err.code = 'ERR_UPDATE_APP';
    throw err;
  }
  return nativeModule();
}

function requireCapture() {
  const s = captureSupport();
  if (!s.supported) {
    const err = new Error(s.message ?? t('misc.swing.recordingUnavailable'));
    err.code = s.reason === 'update_app' ? 'ERR_UPDATE_APP' : 'ERR_UNSUPPORTED';
    throw err;
  }
  return cameraModule();
}

/**
 * Back-camera recording modes, best first: 240 fps, then 120 (constrained high-speed
 * sessions), then the ordinary session's rate. Empty = no usable back camera.
 * @returns {Promise<Array<{ cameraId: string, width: number, height: number, fps: number, highSpeed: boolean }>>}
 */
export async function listRecordingModes() {
  return requireCapture().listRecordingModes();
}

/**
 * The native preview component, or null when captureSupport() says no. Props: `mode` (one
 * entry of listRecordingModes()), `onCameraReady({ nativeEvent: mode })`,
 * `onCameraError({ nativeEvent: { code, message } })`, `onRecordingInterrupted`. Ref methods:
 * `startRecording({ outPath })` and `stopRecording()` →
 * `{ path: 'file://…', fps, width, height, highSpeed, durationMs }`. The camera is open only
 * while the view is mounted and the app is in the foreground.
 */
export function getCameraView() {
  if (!captureSupport().supported) return null;
  if (cachedCameraView === undefined) cachedCameraView = requireNativeView('GolfSwingCamera');
  return cachedCameraView;
}

/**
 * Container facts (plan 3), read without decoding. width/height are in display orientation
 * (rotation applied). hdr = PQ/HLG transfer or a 10-bit profile (frames are analysed from
 * their top 8 bits). duplicateFrameRatio is always null here: the check needs decoded frames,
 * so analyzePose reports it.
 * @returns {Promise<{ width, height, durationMs, frameCount, containerFps,
 *   captureFps: number | null, rotationDeg, hdr: boolean, duplicateFrameRatio: null }>}
 */
export async function probeVideo(path) {
  return requireSupported().probeVideo(path);
}

/**
 * Pass 1 (plan 3, 4.1-4.3). Coordinates are normalised to the display-oriented frame
 * (video.width × video.height); ball.r is a fraction of the frame WIDTH; tMs is container
 * time (multiply by the slow-mo factor for captured time).
 * @param {string} path  file path, file:// or content:// URI
 * @param {{ model?: 'full'|'lite', sampling?: { sparseEvery?, midEvery?, followEvery? },
 *   handedness?: 'right'|'left', heightCm?: number, captureFps?: number }} [opts]
 *   handedness and heightCm only steer the native ball search (lead foot side, expected
 *   size; height clamped to 120-230 cm, default 176). captureFps is the sampling policy's
 *   time base (default: the file's capture-rate tag, else 240).
 * @returns {Promise<{ video: { width, height, containerFps, frameCount },
 *   frames: Array<{ i, tMs, lm: Array<[x, y, vis]> }>,
 *   ball: { x, y, r, conf, frame } | null, ballGoneFrame: number | null,
 *   duplicateFrameRatio: number,
 *   timings: { decodeMs, inferMs, totalMs, inferences, delegate: 'gpu'|'cpu', createMs, stagesMs } }>}
 *   Rejects with ERR_UNSUPPORTED_VIDEO when the phone can't read the clip's frames,
 *   ERR_CANCELLED after cancelAnalysis(), ERR_BUSY while another analysis runs.
 */
export async function analyzePose(path, opts = {}) {
  return requireSupported().analyzePose(path, opts);
}

/**
 * Pass 2 (plan 3, D16): one sequential decode of the checkpoint span.
 * - stills: every checkpoint ± neighbours (JPEG q85, display orientation, `<outDir>/<frame>.jpg`);
 *   `address` lists the stills around the final address frame.
 * - addressFrame: the image-based P1 (the last frame before the clubhead starts moving back), from
 *   `addressSearch` (phases.js); null without a ball, a window or a still stretch. apiVersion 6
 *   tracks the clubhead itself from 0.5 s before `addressSearch.run` to the lead arm (`quiet[0]`),
 *   its speed timed by `captureFps` (one container frame step; default 240); older binaries
 *   looked for motion in a patch around the ball inside `run`.
 * - shaft: the clubhead proposal at address (at addressFrame when found) and impact only,
 *   from a radial search seeded hands -> ball; head in display px, `source: 'edge'`. Every other
 *   requested checkpoint frame is `{ head: null, hidden: false, conf: 0.1, source: 'prior' }`
 *   (no shaft tracking in v1). No ball or expectedShaftPx: priors everywhere.
 * - proxies (apiVersion 3, D28): with `proxyEvery` > 0 and `proxyDir`, every proxyEvery-th frame of
 *   `proxyRange` as a small JPEG (short side 160 px, 240 from apiVersion 6, q70),
 *   `<proxyDir>/<frame>.jpg`; an older binary ignores both fields and returns no `proxies`.
 * - clubModel (apiVersion 4): with `clubModel: true` the learned detector also proposes the clubhead at the
 *   other checkpoints: `source: 'model'` (head box) or `'model-shaft'` (shaft-box corner), `conf` = the
 *   detector's score (0.03-0.95, not the edge ratio), `hidden` always false, plus `boxes` (display px).
 *   An older binary ignores the flag and returns no `club`.
 * - timings: { totalMs, decodeMs, addressDecodeMs, jpegWaitMs, onsetMs, shaftMs, decoded, stills, proxies, proxyMs,
 *   clubMs, clubFrames, clubFailures, clubDelegate }  (club* only from apiVersion 4).
 * @param {{ frames: Array<{ key, i, hands?: [x, y], neighbours?: number }>, ball?: { x, y, r } | null,
 *   expectedShaftPx?: number, addressSearch?: { run: [a, b], latest, quiet: [a, b], minRun } | null,
 *   outDir: string, proxyEvery?: number, proxyDir?: string, proxyRange?: [a, b], clubModel?: boolean,
 *   captureFps?: number }} opts  hands and ball normalised; expectedShaftPx in display px
 * @returns {Promise<{ stills: { [key]: { [frame]: string } },
 *   shaft: { [frame]: { head: [x, y] | null, hidden, conf, source: 'model'|'model-shaft'|'edge'|'prior',
 *     boxes?: Array<{ cls: 'shaft'|'head'|'hands', score, box: [x1, y1, x2, y2] }>, angleDeg?, lengthPx? } },
 *   addressFrame: number | null, proxies: { every, count } | null, timings: object,
 *   club?: { model, input, conf, nms, scenery?: Array<{ cls, score, box }> } | null }>}
 *   club.scenery (apiVersion 5): the boxes the static-scenery vote removed, display px, clustered;
 *   detectClub drops its own boxes that match them. Absent on swings analysed before.
 */
export async function extractCheckpoints(path, opts) {
  return requireSupported().extractCheckpoints(path, opts);
}

/**
 * JPEGs of arbitrary frames for the Edit-marks scrubber: `<outDir>/<frame>.jpg`, decode
 * resolution (halved when the long side is over 1920), display orientation. From apiVersion 6 the
 * decoder stays warm for a few seconds, so a request at or after the last one decodes on without
 * a seek; releaseFrames() closes it.
 * @param {{ frames: number[], outDir: string }} opts
 * @returns {Promise<{ [frame]: string }>}  file:// URIs
 */
export async function extractFrames(path, opts) {
  return requireSupported().extractFrames(path, opts);
}

/** Closes extractFrames' warm decoder now (the canvas unmounts). A no-op below SCRUB_API_VERSION. */
export async function releaseFrames() {
  if (scrubSupport()) await nativeModule().releaseFrames();
}

/**
 * The learned club detector on the still JPEGs of chosen frames (apiVersion 5; plan 2026-10-16). A
 * warm detector on its own thread, so a stills prefetch never delays it. `frames: []` only warms it.
 * - frames: `still` is the file:// URI of `<swing>/frames/N.jpg`; `grip` the smoothed grip at that
 *   frame, normalised, or null.
 * - video: display size; boxes and heads come back in this px space, like pass 2.
 * - pxPerCm: analysis.scale.pxPerCm (150 cm rule), or null.
 * - scenery: pose.pass2.club.scenery ([] = none, the swing was analysed before apiVersion 5).
 * @param {{ frames: Array<{ frame: number, still: string, grip: [number, number] | null }>,
 *   video: { width: number, height: number }, pxPerCm: number | null,
 *   scenery: Array<{ cls: string, box: [number, number, number, number] }> }} opts
 * @returns {Promise<{ frames: { [frame]: { head: [x, y] | null, hidden: false, conf, source: 'model'|'model-shaft'|null,
 *     boxes: Array<{ cls, score, box }>, error?: string } },
 *   timings: { openMs, inferMs, delegate: 'gpu'|'cpu', warm: boolean } }>}
 *   Rejects with ERR_UPDATE_APP below the gate, ERR_CLUB when the runtime or model is unavailable.
 */
export async function detectClub(opts) {
  return requireClubOnDemand().detectClub(opts);
}

/** Closes the warm club detector now (the canvas unmounts). A no-op below the gate. */
export async function releaseClub() {
  if (clubOnDemandSupport()) await nativeModule().releaseClub();
}

/**
 * Stops every analyzePose / extraction running or queued at the time of the call; their
 * promises reject with code ERR_CANCELLED. Calls made afterwards are not affected.
 * Callers may name a scope ('analysis' | 'frames'): the web honours it, the module ignores it.
 */
export function cancelAnalysis() {
  if (swingSupport().supported) nativeModule().cancelAnalysis();
}

/**
 * Module events. 'progress' (analyzePose): { stage: 'decode'|'pose', done, total } in
 * frames; both stages advance together (decoding overlaps inference). Returns a
 * subscription with remove().
 */
export function addListener(eventName, listener) {
  const mod = nativeModule();
  if (!mod || !swingSupport().supported) return { remove() {} };
  return mod.addListener(eventName, listener);
}

export function addProgressListener(listener) {
  return addListener('progress', listener);
}
