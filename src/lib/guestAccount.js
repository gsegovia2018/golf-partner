import { Platform } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { makeRedirectUri } from 'expo-auth-session';
import * as QueryParams from 'expo-auth-session/build/QueryParams';
import * as Linking from 'expo-linking';
import { supabase } from './supabase';
import { getWebRedirectTo } from './oauth';
import { claimOAuthCode } from './oauthCodes';

// Turning a guest (anonymous) session into a keepable account, keeping the
// SAME user id (and with it every game, swing and league row the guest has):
//   - attachEmailToGuest: email only; confirming the link makes it permanent.
//   - saveGuestWithPassword: email + password in one updateUser call. Supabase
//     Auth stores the password at once and sends the email-change link; the
//     user stops being anonymous when the email is confirmed, or at once when
//     the project auto-confirms emails (mailer_autoconfirm).
//   - linkGuestToGoogle: linkIdentity (needs manual linking enabled on the
//     project); the Google identity joins this same user.
// https://supabase.com/docs/guides/auth/auth-anonymous#convert-an-anonymous-user-to-a-permanent-user

export const EMAIL_TAKEN_MESSAGE = 'That email already has a Golf Partner account.';

// GoTrue answers 422 `email_exists` when the address belongs to another user.
export function isEmailTakenError(error) {
  if (!error) return false;
  if (error.code === 'email_exists' || error.code === 'user_already_exists') return true;
  return /already (been )?registered|already exists/i.test(String(error.message ?? ''));
}

// The built-in SMTP is heavily rate-limited on the free tier.
export function isEmailThrottledError(error) {
  if (!error) return false;
  if (error.code === 'over_email_send_rate_limit' || error.status === 429) return true;
  return /rate limit/i.test(String(error.message ?? ''));
}

// Attach `email` (and the name, as user metadata) to the current guest.
// Resolves 'sent', or 'throttled' when the confirmation email could not be
// sent right now (the guest can still join; the email is not attached).
// Throws the AuthError otherwise — check it with isEmailTakenError().
export async function attachEmailToGuest({ email, name }) {
  const fullName = String(name ?? '').trim();
  const { error } = await supabase.auth.updateUser({
    email: String(email ?? '').trim(),
    data: { full_name: fullName, display_name: fullName },
  });
  if (!error) return 'sent';
  if (isEmailThrottledError(error)) return 'throttled';
  throw error;
}

// Save the current guest with an email and a password (D2, D3). Resolves:
//   'saved'        - the user is permanent now (the project auto-confirms
//                    emails); the session is refreshed so its JWT says so
//   'confirmEmail' - the password is set and the confirmation link was sent;
//                    the user stays a guest until they open it
//   'throttled'    - the email could not be sent right now; nothing changed
// Throws the AuthError otherwise (isEmailTakenError for an address in use,
// 'weak_password' under the project's minimum length).
export async function saveGuestWithPassword({ email, password, name }) {
  const fullName = String(name ?? '').trim();
  const { data, error } = await supabase.auth.updateUser({
    email: String(email ?? '').trim(),
    password: String(password ?? ''),
    data: { full_name: fullName, display_name: fullName },
  });
  if (error) {
    if (isEmailThrottledError(error)) return 'throttled';
    throw error;
  }
  if (data?.user && data.user.is_anonymous === false) {
    // The access token still carries is_anonymous: true until it is reissued.
    await supabase.auth.refreshSession();
    return 'saved';
  }
  return 'confirmEmail';
}

// An identity linked to someone else already, or Google answering an error.
export function isIdentityTakenError(error) {
  if (!error) return false;
  if (error.code === 'identity_already_exists') return true;
  return /already (linked|exists)/i.test(String(error.message ?? ''));
}

const LINK_DEEP_LINK_WAIT_MS = 2000;

// Exchange a linking callback URL (…?code=…) for the new session, once.
async function completeLink(url) {
  const { params, errorCode } = QueryParams.getQueryParams(url);
  if (errorCode || params.error) {
    const err = new Error(params.error_description || errorCode || params.error);
    err.code = params.error_code || errorCode || params.error;
    throw err;
  }
  if (!params.code) return 'cancelled';
  // Another listener (a mounted sign-in form) took it: the session follows.
  if (!claimOAuthCode(params.code)) return 'linked';
  const { error } = await supabase.auth.exchangeCodeForSession(params.code);
  if (error) throw error;
  return 'linked';
}

// Link Google to the current guest (D2, D3): same user id, Google identity
// added, no longer anonymous. Web leaves the page for Google and comes back to
// the same URL (the client exchanges the code on load, detectSessionInUrl);
// resolves 'redirecting'. Native opens the in-app browser like
// useAuthSignIn's signInWithProvider and exchanges the returned code; resolves
// 'linked' or 'cancelled'. Throws an AuthError (isIdentityTakenError when the
// Google account belongs to another user).
export async function linkGuestToGoogle() {
  if (Platform.OS === 'web') {
    const { error } = await supabase.auth.linkIdentity({
      provider: 'google',
      options: { redirectTo: getWebRedirectTo() },
    });
    if (error) throw error;
    return 'redirecting';
  }

  const redirectTo = makeRedirectUri();
  const { data, error } = await supabase.auth.linkIdentity({
    provider: 'google',
    options: { redirectTo, skipBrowserRedirect: true },
  });
  if (error) throw error;

  // iOS hands the redirect back as the browser result; Android usually
  // delivers it to the app as a deep link instead, so listen for that too.
  let sub;
  const viaDeepLink = new Promise((resolve) => {
    sub = Linking.addEventListener('url', ({ url }) => resolve(url));
  });
  try {
    const result = await WebBrowser.openAuthSessionAsync(data.url, redirectTo);
    let url = result?.type === 'success' ? result.url : null;
    if (!url) {
      let timer;
      url = await Promise.race([
        viaDeepLink,
        new Promise((resolve) => { timer = setTimeout(() => resolve(null), LINK_DEEP_LINK_WAIT_MS); }),
      ]);
      clearTimeout(timer);
    }
    if (!url) return 'cancelled';
    return await completeLink(url);
  } finally {
    sub?.remove();
  }
}
