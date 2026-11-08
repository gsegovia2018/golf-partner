import React, { createContext, useCallback, useContext, useEffect, useReducer, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import * as Linking from 'expo-linking';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from '../lib/supabase';
import { setAuthUser } from '../lib/authUser';
import { subscribeConnectivity } from '../lib/connectivity';
import { parseRecoveryUrl, isResetPasswordUrl, isRecoveryRedirectType } from '../lib/passwordReset';
import { stripRecoveryMarker } from '../lib/oauth';
import { AUTH_PHASE, INITIAL_AUTH_STATE, authReducer } from './authSession';

const isWeb = Platform.OS === 'web';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  // One explicit state (authSession.js): restoring | signedOut | signedIn |
  // recovery. `recovery` is entered once a password-recovery link has been
  // opened (web query params or a native `golf://reset-password?code=...`
  // deep link) — App.js reads it to show SetNewPasswordScreen instead of the
  // normal signed-in/signed-out screens, regardless of whether a session
  // already existed on this device — and a sign-out ends it.
  const [auth, dispatch] = useReducer(authReducer, INITIAL_AUTH_STATE);
  const { session } = auth;
  const passwordRecovery = auth.phase === AUTH_PHASE.RECOVERY;
  // Seq of the last auth event; a restore that started before it is older
  // news (see authSession's ordering note).
  const authSeq = useRef(0);
  const restoreInFlight = useRef(null);

  // Session restore that survives being OFFLINE with an expired access
  // token. In this auth-js version, getSession() on an expired token
  // attempts a network refresh and, when that fails, resolves
  // `{ session: null, error: AuthRetryableFetchError }` — even though
  // _recoverAndRefresh deliberately KEPT the session (with its still-valid
  // refresh token) in AsyncStorage precisely because the failure was
  // retryable. Discarding that error treated "no signal" as "signed out"
  // and bounced a signed-in user to the auth wall — on a golf course
  // (backgrounded > 1h, token expired, no coverage) this was the NORMAL
  // resume case, and downstream every roster-identity derivation lost
  // `user.id` ("Who are you?"). On a retryable error, fall back to the
  // stored session auth-js left on disk; a genuinely revoked session is
  // REMOVED from storage by auth-js, so the fallback then correctly finds
  // nothing and resolves to signed out.
  // Single-flight: foreground + reconnect often fire together; they share the
  // restore already running instead of racing their own.
  const restoreSession = useCallback(() => {
    if (restoreInFlight.current) return restoreInFlight.current;
    const since = authSeq.current;
    const run = (async () => {
      const { data: { session: s }, error } = await supabase.auth.getSession();
      if (s || !error) { dispatch({ type: 'restored', session: s ?? null, since }); return; }
      try {
        const raw = await AsyncStorage.getItem(supabase.auth.storageKey);
        const stored = raw ? JSON.parse(raw) : null;
        // Never clobbers a real session that a concurrent auth event
        // (sign-in, refresh) established while we read storage.
        dispatch({ type: 'restoredFromDisk', session: stored?.user ? stored : null, since });
      } catch (_) {
        dispatch({ type: 'restoredFromDisk', session: null, since });
      }
    })().finally(() => { restoreInFlight.current = null; });
    restoreInFlight.current = run;
    return run;
  }, []);

  useEffect(() => {
    restoreSession();
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, s) => {
      // INITIAL_SESSION with no session is ignored by the reducer:
      // restoreSession owns that case — only real events (SIGNED_IN,
      // SIGNED_OUT, TOKEN_REFRESHED, ...) may drop the session to null.
      // PASSWORD_RECOVERY (a completed recovery-link exchange) is kept as a
      // defensive/secondary signal alongside the URL-based detection below —
      // see the deep-link effect for why the URL check is the reliable path
      // with the PKCE flow this app uses.
      if (!(event === 'INITIAL_SESSION' && !s)) authSeq.current += 1;
      dispatch({ type: 'authEvent', event, session: s ?? null, seq: authSeq.current });
    });
    return () => subscription.unsubscribe();
  }, [restoreSession]);

  // The fallback above can leave a stale (expired-token) session in state,
  // and auth-js on native never re-runs recovery on its own after a failed
  // start (the visibility-driven re-recovery is browser-only). Re-drive
  // getSession() — which refreshes when it can — whenever the app returns
  // to the foreground or connectivity comes back.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') restoreSession();
    });
    const unsubscribe = subscribeConnectivity((online) => {
      if (online) restoreSession();
    });
    return () => { sub.remove(); unsubscribe(); };
  }, [restoreSession]);

  // Guards so a recovery `code` is exchanged at most once — `getInitialURL`
  // and the `url` event can both deliver the same cold-start deep link.
  const recoveryBusy = useRef(false);
  const lastRecoveryCode = useRef(null);

  const handleRecoveryUrl = useCallback(async (url) => {
    // Ownership gate: only act on OUR reset-password redirect targets, so
    // this never fights AuthScreen's OAuth handler over a normal login
    // `?code=` link. AuthScreen mirrors this by ignoring reset-password URLs.
    if (!isResetPasswordUrl(url)) return;

    if (isWeb) {
      // Supabase's `detectSessionInUrl` exchanges a VALID recovery link's
      // `code` for a session during client init; `getSession()` awaits that
      // init, so if it still returns no session the link was expired/invalid.
      // Only enter recovery mode with an actually-established session —
      // otherwise `updateUser` could never succeed and, since the set-password
      // screen's only auto-exit is on success, we'd strand the user with no
      // escape. On a bad link we fall through to the normal auth screen.
      const { data: { session: s } } = await supabase.auth.getSession();
      if (s) dispatch({ type: 'recoveryEntered', session: s });
      // Strip our `type=recovery` marker either way so a reload (e.g. after a
      // successful reset) doesn't re-trigger recovery. detectSessionInUrl
      // already removed `code`.
      if (typeof window !== 'undefined' && window.history && window.location) {
        window.history.replaceState(
          window.history.state, '', stripRecoveryMarker(window.location.href),
        );
      }
      return;
    }

    const parsed = parseRecoveryUrl(url);
    const code = parsed?.code;
    if (!code) return;
    if (recoveryBusy.current || lastRecoveryCode.current === code) return;
    recoveryBusy.current = true;
    lastRecoveryCode.current = code;
    try {
      // Native has `detectSessionInUrl: false`, so we own the exchange. Its
      // `redirectType` is the authoritative recovery signal — a real reset
      // link is just `?code=...` with no `type=recovery` in the URL, so we
      // must NOT rely on the URL to confirm recovery. Only route to the
      // set-password screen when the exchange itself says it was a recovery;
      // otherwise this was a normal sign-in and we leave the user signed in.
      const { data, error } = await supabase.auth.exchangeCodeForSession(code);
      if (!error && isRecoveryRedirectType(data?.redirectType)) {
        dispatch({ type: 'recoveryEntered', session: data?.session ?? null });
      }
    } finally {
      recoveryBusy.current = false;
    }
  }, []);

  useEffect(() => {
    if (isWeb) {
      if (typeof window !== 'undefined' && window.location) {
        handleRecoveryUrl(window.location.href);
      }
      return undefined;
    }
    let active = true;
    Linking.getInitialURL().then((url) => {
      if (active && url) handleRecoveryUrl(url);
    });
    const sub = Linking.addEventListener('url', ({ url }) => {
      handleRecoveryUrl(url);
    });
    return () => { active = false; sub.remove(); };
  }, [handleRecoveryUrl]);

  // Called once `updateUser({ password })` succeeds — the recovery exchange
  // already left a real session in place, so clearing this just returns the
  // user to the normal signed-in app.
  const clearPasswordRecovery = useCallback(() => dispatch({ type: 'recoveryCleared' }), []);

  // The stores read who is signed in from lib/authUser instead of a getUser
  // round-trip. Set while rendering, not in an effect: children's effects run
  // before this provider's, and the screens' first loads would miss it.
  if (session !== undefined) setAuthUser(session?.user ?? null);

  return (
    <AuthContext.Provider
      value={{
        session,
        user: session?.user ?? null,
        loading: session === undefined,
        passwordRecovery,
        clearPasswordRecovery,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
