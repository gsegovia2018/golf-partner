// OAuth `code`s already claimed for an exchange, app-wide. A code is one-time,
// and several listeners can see the same callback: the in-app browser result,
// the deep-link listener of a mounted sign-in form (useAuthSignIn), a guest
// linking Google (lib/guestAccount), and getInitialURL, which keeps returning
// the cold-start URL for the whole run. The first to claim a code exchanges it.
const claimed = new Set();

// true when this caller is the first to claim `code`.
export function claimOAuthCode(code) {
  if (!code || claimed.has(code)) return false;
  claimed.add(code);
  return true;
}

// Tests only.
export function resetOAuthCodes() {
  claimed.clear();
}
