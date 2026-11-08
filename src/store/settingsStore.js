import AsyncStorage from '@react-native-async-storage/async-storage';
import { loadProfile, upsertProfile } from './profileStore';

// Per-user app settings (spec: docs/superpowers/specs/2026-07-20-user-settings-design.md).
// Synced via profiles.settings; mirrored to AsyncStorage so the app has them
// instantly offline. Defaults live here — a missing key always means default,
// so old blobs and old app versions never break.

export const SETTINGS_KEY = '@golf_settings';
export const SETTINGS_DIRTY_KEY = '@golf_settings_dirty';
export const SETTINGS_USER_KEY = '@golf_settings_user';
const LEGACY_RUNNING_SCORE_KEY = '@scorecard_show_running_score';

export const DEFAULT_APP_SETTINGS = {
  gpsEnabled: true,
  // Floating shot-measuring button on the scorecard ('on' | 'off'). Tapping
  // it GPS-tracks a shot; with no usable fix it opens the hole map instead.
  shotMeasuring: 'on',
  // Top-left card on the hole map: distance from your last shot to the green
  // plus a club recommendation (hidden once the ball is on the green).
  showLastShot: true,
  keepAwake: true,
  autoAdvanceHole: false,
  haptics: true,
  noSpoilers: false,
  showRunningScore: true,
  statGroups: { putting: true, teeShot: true, approach: true, shortGame: true, penalties: true },
  units: 'meters', // 'meters' | 'yards' — display-only, storage is always meters
  notifications: { scores: true, invites: true, media: true },
  // "Your bag": club keys (see src/lib/clubs.js) the player carries. Gates
  // the club picker when logging shots. null/missing → clubs.js DEFAULT_BAG.
  bag: null,
  // Playing-conditions adjustment (see src/lib/playConditions.js). When on,
  // club recommendations use a "plays like" distance from the cached forecast
  // (wind, temperature, ground elevation — else the month estimate). Set in
  // Settings. `courseAltitudes` (course name → metres) is legacy: no UI sets
  // it now; it is only the elevation fallback when there is no forecast.
  conditionsEnabled: false,
  courseAltitudes: {},
  // Manual per-club carry overrides (club key → metres). Editable in the Bag
  // screen and used by club recommendations when set, taking precedence over
  // the logged average (useful before any shots are logged). Merges key-wise
  // so editing one club keeps the rest; a 0/empty value clears the override.
  clubDistances: {},
  // Coach-marks tour: ISO timestamp when a chapter was completed/skipped,
  // null (or missing — same thing) means the chapter hasn't run yet.
  tour: { home: null, scorecard: null },
  // Rounds excluded from the My Stats Handicap tab's index calculation, by
  // MyRound `key` (e.g. "t-1:0"). Stays excluded until the user re-includes
  // it — an explicit choice, so it must survive unmount/app restart. Array
  // (not a Set — must be JSON-serializable); replaces wholesale on patch,
  // same as `bag`.
  handicapExcludedRounds: [],
  // Weekly practice time the Coach plan is sized to (coach v2 spec §4/§12).
  // One of PRACTICE_MINUTES_OPTIONS; anything else reads the default.
  practiceMinutesPerWeek: 60,
  // Miss reasons (spec §4.3): 'ask' = the Why? sheet opens on a tapped miss;
  // 'manual' = only from the Why? chip; 'off' = no chips or sheet.
  missReasons: 'ask',
  // Aim tips (aim-tips spec §2.3): an aim tip on the live hole when the hole
  // itself changes it (trouble in play, a distance with its own miss pattern).
  // Boolean; anything else reads the base value.
  aimTips: true,
  // GPS trail experiment (owner-only): saves this phone's own position
  // during live rounds to golf_gps_trail so automatic shot detection can be
  // evaluated offline (store/gpsTrailStore.js). Boolean, off by default.
  recordGpsTrail: false,
  // Shot listening experiment (owner-only): with the GPS trail on, the phone
  // listens for strikes and feels for its swing during live rounds, on the
  // phone only (lib/shotSense.js). Boolean, off by default; Android only.
  listenForShots: false,
  // Usage counts (lib/telemetry.js → app_events): which app
  // features get used. Boolean, on by default; off records and sends nothing.
  usageStats: true,
};

export const MISS_REASONS_MODES = ['ask', 'manual', 'off'];

export const PRACTICE_MINUTES_OPTIONS = [30, 60, 90, 120];

// One level deep: object-valued keys (statGroups, notifications) merge
// key-wise; everything else replaces. Arrays always replace wholesale, but
// handicapExcludedRounds is sanitized to an array of strings first — guards
// against a corrupted local mirror or a foreign server blob handing a
// non-array/non-string value to consumers that build a Set straight from it.
export function mergeAppSettings(base, patch) {
  const out = { ...base };
  for (const [k, v] of Object.entries(patch ?? {})) {
    if (k === 'handicapExcludedRounds') {
      out[k] = sanitizeHandicapExcludedRounds(v, base[k]);
      continue;
    }
    if (k === 'practiceMinutesPerWeek') {
      out[k] = PRACTICE_MINUTES_OPTIONS.includes(v) ? v : base[k];
      continue;
    }
    if (k === 'missReasons') {
      out[k] = MISS_REASONS_MODES.includes(v) ? v : base[k];
      continue;
    }
    if (k === 'aimTips' || k === 'recordGpsTrail' || k === 'listenForShots' || k === 'usageStats') {
      out[k] = typeof v === 'boolean' ? v : base[k];
      continue;
    }
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...base[k], ...v } : v;
  }
  return out;
}

function sanitizeHandicapExcludedRounds(value, fallback) {
  if (!Array.isArray(value)) return Array.isArray(fallback) ? fallback : [];
  return value.filter((k) => typeof k === 'string');
}

let current = DEFAULT_APP_SETTINGS;
const listeners = new Set();
// Bumped by every updateAppSettings call so hydrateAppSettings can detect a
// concurrent local write racing its in-flight loadProfile() and avoid
// clobbering it with a stale server copy.
let mutationSeq = 0;
// The userId hydrateAppSettings last stamped SETTINGS_USER_KEY with (or null
// if no hydrate has stamped one yet, or the last hydrate signed out). Lets
// updateAppSettings re-stamp the owner on every write, so a mirror written
// after hydrate is always owned even if something else clears the key.
let hydratedUserId = null;

// True once hydrateAppSettings has completed at least once this app run with
// a *trustworthy* outcome (server-adopted, first-ever signed-out reset, or
// offline fallback) — false again in the window between a signed-out reset
// that invalidates a real prior session and the next hydrate resolving.
// Consumers that must not act on stale-or-mid-transition state (the tour)
// wait on this. See the `if (!profile)` branch of hydrateAppSettings for why
// a signed-out reset can close the gate instead of opening it.
let settingsHydrated = false;
const hydrationListeners = new Set();
export function isSettingsHydrated() { return settingsHydrated; }
export function subscribeSettingsHydration(cb) {
  hydrationListeners.add(cb);
  return () => hydrationListeners.delete(cb);
}
function setSettingsHydrated(value) {
  if (settingsHydrated === value) return;
  settingsHydrated = value;
  hydrationListeners.forEach((cb) => cb());
}

export function getAppSettings() { return current; }
export function subscribeAppSettings(cb) { listeners.add(cb); return () => listeners.delete(cb); }
function set(next) { current = next; listeners.forEach((cb) => cb()); }

export function __resetAppSettingsForTests() {
  current = DEFAULT_APP_SETTINGS;
  listeners.clear();
  mutationSeq = 0;
  hydratedUserId = null;
  settingsHydrated = false;
  hydrationListeners.clear();
  pushChain = Promise.resolve();
  pushesSettled = 0;
}

// Pushes are chained so server writes land in write order — two quick edits
// racing each other could otherwise commit out of order and leave the server
// holding the older blob (which a later hydrate would then adopt, silently
// undoing the newer edit). The inner catch swallows, so the chain never
// rejects.
let pushChain = Promise.resolve();
// Bumped when a push finishes (either way). hydrateAppSettings compares it
// across its own run: a push settling mid-hydrate may have cleared the dirty
// flag after hydrate's loadProfile() already read a pre-push server blob —
// adopting that blob would undo the pushed write.
let pushesSettled = 0;
function pushToServer(snapshot) {
  const run = pushChain.then(async () => {
    try {
      await upsertProfile({ settings: snapshot });
      // Only the push whose snapshot is still the latest clears the dirty
      // flag — a newer local write is still awaiting its own (queued) push.
      if (snapshot === current) await AsyncStorage.removeItem(SETTINGS_DIRTY_KEY);
    } catch {
      await AsyncStorage.setItem(SETTINGS_DIRTY_KEY, '1');
    } finally {
      pushesSettled += 1;
    }
  });
  pushChain = run;
  return run;
}

// Write-through: UI state and the local mirror update immediately; the
// server write is best-effort with a dirty flag replayed on next hydrate.
export async function updateAppSettings(patch) {
  mutationSeq += 1;
  set(mergeAppSettings(current, patch));
  const snapshot = current;
  await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(snapshot));
  // Dirty from the moment of the local write, not only after a *failed* push:
  // while the push is in flight the server copy is stale, and a hydrate that
  // runs in that window (auth token refresh, tab refocus) — or a push killed
  // outright by a reload/app kill — would otherwise see a clean flag and
  // adopt the stale server blob over this write. pushToServer clears it once
  // the latest snapshot has actually landed.
  await AsyncStorage.setItem(SETTINGS_DIRTY_KEY, '1');
  // Cheap idempotent re-stamp: if hydrate has ever established an owner for
  // this mirror, keep it owned on every write, even if the key was somehow
  // cleared — an unowned mirror can't be detected as foreign on a later
  // user-switch hydrate.
  if (hydratedUserId) await AsyncStorage.setItem(SETTINGS_USER_KEY, hydratedUserId);
  await pushToServer(snapshot);
}

// Call at app start and whenever the auth session appears. Local mirror
// first (instant), then reconcile with the server: dirty or first-ever blob
// pushes local up, otherwise the server copy wins.
export async function hydrateAppSettings() {
  // Captured synchronously, before any awaits below, so a concurrent
  // updateAppSettings() anywhere during this hydrate — including while the
  // local-mirror read (AsyncStorage.getItem below) or the loadProfile()
  // network call further down is still pending — is reliably detected. In
  // both windows, a local write that lands mid-await is fresher than
  // anything hydrate read and must not be clobbered by it.
  // Every exit path ends the gate open (hydrated=true) *except* a signed-out
  // reset that invalidates a previously-hydrated real session — see the
  // `if (!profile)` branch below for why that one closes it instead.
  let gateOpensOnExit = true;
  try {
    const seqBefore = mutationSeq;
    const pushesSettledBefore = pushesSettled;
    try {
      const raw = await AsyncStorage.getItem(SETTINGS_KEY);
      if (mutationSeq === seqBefore) {
        if (raw != null) {
          set(mergeAppSettings(DEFAULT_APP_SETTINGS, JSON.parse(raw)));
        } else {
          // First run of the settings system on this device: import the one
          // legacy pref that predates it.
          const legacy = await AsyncStorage.getItem(LEGACY_RUNNING_SCORE_KEY);
          if (mutationSeq === seqBefore && legacy != null) {
            set(mergeAppSettings(current, { showRunningScore: legacy === '1' }));
          }
        }
      }
    } catch { /* corrupted mirror — stay on defaults */ }

    try {
      const profile = await loadProfile();
      if (!profile) {
        // Signed out: the app is auth-gated, so a signed-out device should
        // not carry the previous user's synced prefs around.
        //
        // Whether this reset should *open* the hydration gate depends on
        // what it's resetting away from. If a real user was hydrated before
        // (hydratedUserId set), these defaults — tour flags included — are
        // not that fact a mounted consumer (TourOverlay) can safely see:
        // signing out just made "flags=null" true only because we wiped
        // them, not because whoever signs in next has never run the tour.
        // Close the gate so it stays hidden until the next hydrate (that
        // user's sign-in) actually resolves and re-opens it with real data.
        // If nobody was ever signed in (fresh install, gate never opened),
        // this reset *is* the real, final state — leave the gate open.
        const wasSignedIn = hydratedUserId != null;
        set(DEFAULT_APP_SETTINGS);
        await AsyncStorage.removeItem(SETTINGS_KEY);
        await AsyncStorage.removeItem(SETTINGS_DIRTY_KEY);
        await AsyncStorage.removeItem(SETTINGS_USER_KEY);
        hydratedUserId = null;
        gateOpensOnExit = !wasSignedIn;
        return;
      }

      const storedOwner = await AsyncStorage.getItem(SETTINGS_USER_KEY);
      const server = profile.settings ?? {};

      // A different user just signed in on this shared device — whatever is
      // in memory (and mirrored) belongs to whoever was here before. Never
      // treat it as this user's dirty local state or push it into their
      // profile; only adopt what the server already has for them.
      if (storedOwner != null && storedOwner !== profile.userId) {
        // Same staleness guard as the same-user branch below: a concurrent
        // updateAppSettings() that landed while loadProfile() was in flight is
        // by definition the new user's own action (nothing else could have
        // written between the switch starting and hydrate finishing) — it
        // wins over both the reset-to-default and the server adopt.
        const staleWrite = mutationSeq !== seqBefore;
        await AsyncStorage.removeItem(SETTINGS_KEY);
        await AsyncStorage.removeItem(SETTINGS_DIRTY_KEY);
        if (staleWrite) {
          // The old mirror we just cleared held the winning write's snapshot
          // too — re-persist `current` (untouched above) so it isn't lost.
          await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(current));
        } else {
          set(DEFAULT_APP_SETTINGS);
          if (Object.keys(server).length > 0) {
            set(mergeAppSettings(DEFAULT_APP_SETTINGS, server));
            await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(current));
          }
        }
        // Empty server blob: stay on defaults without pushing anything up —
        // the caller (fix scenario) must never push a foreign/default blob.
        hydratedUserId = profile.userId;
        await AsyncStorage.setItem(SETTINGS_USER_KEY, profile.userId);
        return;
      }

      const dirty = await AsyncStorage.getItem(SETTINGS_DIRTY_KEY);
      // A concurrent updateAppSettings() while loadProfile() was in flight
      // means the server copy we just fetched is now stale — treat it like
      // the dirty path and push the newer local state up instead of adopting.
      // Same for a push that settled mid-hydrate: it cleared the dirty flag
      // for a write our loadProfile() read may well predate.
      const staleServer = mutationSeq !== seqBefore || pushesSettled !== pushesSettledBefore;
      if (dirty === '1' || Object.keys(server).length === 0 || staleServer) {
        const snapshot = current;
        await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(snapshot));
        await pushToServer(snapshot);
      } else {
        set(mergeAppSettings(DEFAULT_APP_SETTINGS, server));
        await AsyncStorage.setItem(SETTINGS_KEY, JSON.stringify(current));
      }
      hydratedUserId = profile.userId;
      await AsyncStorage.setItem(SETTINGS_USER_KEY, profile.userId);
    } catch { /* offline — local copy stands */ }
  } finally { setSettingsHydrated(gateOpensOnExit); }
}
