import { useSyncExternalStore } from 'react';

// In-memory handoff between the signed-out league invite screen
// (JoinLeagueLinkScreen), App.js's auth gate and the signed-in JoinLeagueScreen.
//
// * hold: the "I'm new" path signs in anonymously, attaches the email and
//   joins, in that order. The moment the anonymous session exists App.js would
//   swap the invite screen for the navigator and unmount it mid-flow, so the
//   screen holds the gate for the duration and App.js keeps rendering it.
// * justJoined: after a successful join the navigator opens on /league/CODE;
//   JoinLeagueScreen consumes this to go straight to the board instead of
//   showing "You're in" for a league the user joined a second ago.
// * loginCode: a guest on «Cuenta» whose email or Google account already has
//   an account chooses «Iniciar sesión»: the guest is signed out and App.js
//   opens that league's invite screen on "I have an account".

let held = false;
const listeners = new Set();
let justJoinedCode = null;
let loginCode = null;

function emit() { listeners.forEach((l) => l()); }

export function holdLeagueJoin() {
  if (held) return;
  held = true;
  emit();
}

export function releaseLeagueJoin() {
  if (!held) return;
  held = false;
  emit();
}

export function isLeagueJoinHeld() { return held; }

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useLeagueJoinHeld() {
  return useSyncExternalStore(subscribe, isLeagueJoinHeld, isLeagueJoinHeld);
}

const norm = (code) => String(code ?? '').trim().toUpperCase();

export function markJustJoined(code) { justJoinedCode = norm(code); }

// True once for the code just joined.
export function consumeJustJoined(code) {
  if (!justJoinedCode || justJoinedCode !== norm(code)) return false;
  justJoinedCode = null;
  return true;
}

// Open the invite screen of `code` on its log-in tab once signed out.
export function requestLeagueLogin(code) {
  loginCode = norm(code) || null;
  emit();
}

export function leagueLoginCode() { return loginCode; }

export function clearLeagueLogin() {
  if (!loginCode) return;
  loginCode = null;
  emit();
}

export function useLeagueLoginCode() {
  return useSyncExternalStore(subscribe, leagueLoginCode, leagueLoginCode);
}
