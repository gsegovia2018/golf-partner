import { useSyncExternalStore } from 'react';

// In-memory handoff between «Cuenta» (AccountScreen) and App.js's auth gate.
// (The signed-out invite screen only makes the account; the join happens
// signed in on JoinLeagueScreen, so nothing holds the gate mid-join.)
//
// * loginCode: a guest on «Cuenta» whose email or Google account already has
//   an account chooses «Iniciar sesión»: the guest is signed out and App.js
//   opens that league's invite screen on its log-in form.

const listeners = new Set();
let loginCode = null;

function emit() { listeners.forEach((l) => l()); }

function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const norm = (code) => String(code ?? '').trim().toUpperCase();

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
