// GPS health of the live scorecard (hooks/useGpsDistances), one state derived
// from what the hook knows. Pure: no React, no I/O.
//
//   off       the gpsEnabled setting is off: no permission asked, no fix shown
//   checking  permission not answered yet
//   denied    permission refused, or the location provider failed to start
//   waiting   permission held, no fix yet
//   fix       permission held and a fix on screen
//
// gpsPhase({ enabled, permission, hasFix }), `permission` being one of
// PERMISSION. A fix only counts in `waiting`'s place: off, checking and
// denied never show one, so a fix left over from before GPS was turned off or
// permission was lost cannot reach the screen.

export const GPS_PHASE = Object.freeze({
  OFF: 'off',
  CHECKING: 'checking',
  DENIED: 'denied',
  WAITING: 'waiting',
  FIX: 'fix',
});

export const PERMISSION = Object.freeze({
  UNKNOWN: 'unknown',
  GRANTED: 'granted',
  DENIED: 'denied',
});

export function gpsPhase({ enabled, permission, hasFix }) {
  if (!enabled) return GPS_PHASE.OFF;
  if (permission === PERMISSION.DENIED) return GPS_PHASE.DENIED;
  if (permission !== PERMISSION.GRANTED) return GPS_PHASE.CHECKING;
  return hasFix ? GPS_PHASE.FIX : GPS_PHASE.WAITING;
}

// The header's status line reads these: 'ok' | 'acquiring' | 'denied' | 'disabled'.
const FIX_STATE = {
  [GPS_PHASE.OFF]: 'disabled',
  [GPS_PHASE.CHECKING]: 'acquiring',
  [GPS_PHASE.DENIED]: 'denied',
  [GPS_PHASE.WAITING]: 'acquiring',
  [GPS_PHASE.FIX]: 'ok',
};
export const fixStateOf = (phase) => FIX_STATE[phase];

// The round tracker's foreground service may only start with the when-in-use
// permission held.
export const isPermissionHeld = (phase) => phase === GPS_PHASE.WAITING || phase === GPS_PHASE.FIX;

// Whether a fix may be shown.
export const showsFix = (phase) => phase === GPS_PHASE.FIX;
