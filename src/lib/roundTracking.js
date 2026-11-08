import { AppState, Platform } from 'react-native';
import * as Location from 'expo-location';
import * as TaskManager from 'expo-task-manager';
import { recordTrailFixes } from '../store/gpsTrailStore';
import { feedShotDetection } from '../store/shotProposalStore';
import { SERVICE, SERVICE_EVENT, serviceTransition } from '../store/trackingSession';

// Keeps GPS alive while a live round's scorecard is open, screen off or not.
//
// Android stops delivering location to an app that is not visible, so every
// time the phone came out of a pocket the header and the map sat on a fix
// seconds behind the player until the watch re-locked. The only sanctioned way
// to keep the GPS engine running is a foreground service with a persistent
// notification, which is what expo-location's task API runs under the hood.
// Fixes it delivers are published here; useGpsDistances seeds from and
// subscribes to this feed, so they pass through the same quality gate as the
// foreground watch's own.
//
// Design: docs/superpowers/specs/2026-09-11-background-gps-tracking-design.md
//
// This module is imported from index.js: expo-task-manager needs the task
// defined before the app renders. Android only — web cannot run location
// while hidden and iOS is not shipped.

export const ROUND_LOCATION_TASK = 'golf-round-location';
// A text change re-posts the notification; the shade re-renders it silently
// (the channel is low importance) but there is no reason to do that faster
// than a walking player can read it.
export const NOTIFICATION_UPDATE_MIN_MS = 3000;
const NOTIFICATION_COLOR = '#006747';

export const isRoundTrackingSupported = () => Platform.OS === 'android';

let latest = null;
const listeners = new Set();

export const getLiveFix = () => latest;

export function subscribeLiveFix(fn) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

function publish(loc) {
  latest = loc;
  listeners.forEach((fn) => fn(loc));
}

if (isRoundTrackingSupported()) {
  TaskManager.defineTask(ROUND_LOCATION_TASK, ({ data, error }) => {
    if (error) return;
    const locs = data?.locations;
    if (!locs?.length) return;
    publish(locs[locs.length - 1]);
    // GPS trail experiment: every fix of the batch, not just the newest. A
    // no-op unless the setting is on and a live round is active; never throws.
    recordTrailFixes(locs);
    // Automatic shot detection, same gate as the trail; never throws.
    feedShotDetection(locs);
  });
}

let desired = null; // { title, body } the caller wants on screen; null = stop
// The service's run state (store/trackingSession SERVICE). `failed` (a start
// refused, or a service found killed) is what the next text or the next
// return to the foreground retries.
let phase = SERVICE.STOPPED;
const move = (event) => { phase = serviceTransition(phase, event); };
let posted = null; // text the running service was last given
let postedAt = 0;
let timer = null;
let queue = Promise.resolve(); // start/update/stop never overlap
let wakeSub = null;

const enqueue = (job) => {
  queue = queue.then(job, job);
  return queue;
};

async function post(text) {
  // Calling start again on a running task updates its options — expo-location
  // re-posts the notification with the new text rather than restarting the
  // service.
  await Location.startLocationUpdatesAsync(ROUND_LOCATION_TASK, {
    accuracy: Location.Accuracy.High,
    timeInterval: 2000,
    distanceInterval: 2,
    foregroundService: {
      notificationTitle: text.title,
      notificationBody: text.body,
      notificationColor: NOTIFICATION_COLOR,
      killServiceOnDestroy: true,
    },
  });
  // A stop that landed while the call was in flight has already cleared
  // `desired`; recording this text as posted would make the next identical
  // request dedupe against a service that is no longer running.
  if (desired === text) {
    posted = text;
    postedAt = Date.now();
    move(SERVICE_EVENT.STARTED);
  }
}

function flush() {
  timer = null;
  const text = desired;
  if (!text) return;
  if (posted && posted.title === text.title && posted.body === text.body) return;
  const wait = NOTIFICATION_UPDATE_MIN_MS - (Date.now() - postedAt);
  if (posted && wait > 0) {
    timer = setTimeout(flush, wait);
    return;
  }
  enqueue(async () => {
    if (desired !== text) return; // superseded while queued
    move(SERVICE_EVENT.START);
    try {
      await post(text);
    } catch {
      // Not foregrounded yet, or permission still pending: the next text
      // change or the next return to the foreground retries. The foreground
      // watch keeps the header alive meanwhile.
      if (desired === text) move(SERVICE_EVENT.FAILED);
    }
  });
}

// Asks the OS whether the service believed running still is: Android may
// kill it while the app is away, and `posted` would then dedupe every later
// text against a service that is gone.
function checkAlive() {
  enqueue(async () => {
    if (!desired || phase !== SERVICE.RUNNING) return;
    let alive = true;
    try {
      alive = await Location.hasStartedLocationUpdatesAsync(ROUND_LOCATION_TASK);
    } catch { /* cannot tell: leave it be */ }
    if (alive || !desired || phase !== SERVICE.RUNNING) return;
    move(SERVICE_EVENT.LOST);
    posted = null;
    postedAt = 0;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    flush();
  });
}

// Starting is only allowed while the app is visible. On every return to the
// foreground: retry a start that failed (it raced a screen lock), and check
// that a running service was not killed meanwhile.
function ensureWakeRetry() {
  if (wakeSub) return;
  wakeSub = AppState.addEventListener('change', (state) => {
    if (state !== 'active' || !desired) return;
    if (phase === SERVICE.FAILED && !timer) flush();
    else if (phase === SERVICE.RUNNING) checkAlive();
  });
}

function stop() {
  desired = null;
  move(SERVICE_EVENT.STOP);
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  posted = null;
  postedAt = 0;
  latest = null;
  enqueue(async () => {
    try {
      if (await Location.hasStartedLocationUpdatesAsync(ROUND_LOCATION_TASK)) {
        await Location.stopLocationUpdatesAsync(ROUND_LOCATION_TASK);
      }
    } catch {
      // Nothing to stop, or the task manager is unavailable — either way the
      // service is not running.
    }
  });
}

// The single control surface. `{ title, body }` starts the service if it is
// not running and updates the notification text; identical text is a no-op
// and changes are posted at most once per NOTIFICATION_UPDATE_MIN_MS. `null`
// stops the service and drops the live fix.
export function setRoundTracking(text) {
  if (!isRoundTrackingSupported()) return;
  if (!text) {
    stop();
    return;
  }
  desired = text;
  ensureWakeRetry();
  if (!timer) flush();
}

export function __resetRoundTrackingForTests() {
  desired = null;
  phase = SERVICE.STOPPED;
  posted = null;
  postedAt = 0;
  if (timer) clearTimeout(timer);
  timer = null;
  queue = Promise.resolve();
  wakeSub?.remove?.();
  wakeSub = null;
  latest = null;
  listeners.clear();
}
