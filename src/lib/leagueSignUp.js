import { supabase } from './supabase';
import { isEmailTakenError, isEmailThrottledError } from './guestAccount';

// A new account from the league invite link (D-2): email + password, no
// guest first. The project auto-confirms emails (mailer_autoconfirm), so
// sign-up returns a session at once and the join can follow. Resolves:
//   'session'      - signed in; join_league runs next
//   'confirmEmail' - the project still asks for a confirmed email: no session
//                    until the link in the email is opened
//   'emailTaken'   - that address already has an account (log in instead)
//   'throttled'    - the confirmation email could not be sent right now
// Throws the AuthError otherwise ('weak_password' under the project minimum).
export async function signUpForLeague({ email, password, name }) {
  const fullName = String(name ?? '').trim();
  const { data, error } = await supabase.auth.signUp({
    email: String(email ?? '').trim(),
    password: String(password ?? ''),
    options: fullName ? { data: { full_name: fullName, display_name: fullName } } : undefined,
  });
  if (error) {
    if (isEmailTakenError(error)) return 'emailTaken';
    if (isEmailThrottledError(error)) return 'throttled';
    throw error;
  }
  if (data?.session) return 'session';
  // With confirmation on, an address already registered comes back as a user
  // with no identities (GoTrue hides that it exists).
  if (Array.isArray(data?.user?.identities) && data.user.identities.length === 0) return 'emailTaken';
  return 'confirmEmail';
}
