import { AUTH_PHASE, INITIAL_AUTH_STATE, authReducer } from '../authSession';

const A = { user: { id: 'a' } };
const B = { user: { id: 'b' } };
const at = (phase, session, seq = 0) => ({ phase, session, seq });

describe('authReducer', () => {
  test('starts restoring with an unknown session', () => {
    expect(INITIAL_AUTH_STATE).toEqual({ phase: 'restoring', session: undefined, seq: 0 });
  });

  test('restored: a session signs in, null signs out', () => {
    expect(authReducer(INITIAL_AUTH_STATE, { type: 'restored', session: A, since: 0 }))
      .toEqual(at(AUTH_PHASE.SIGNED_IN, A));
    expect(authReducer(INITIAL_AUTH_STATE, { type: 'restored', session: null, since: 0 }))
      .toEqual(at(AUTH_PHASE.SIGNED_OUT, null));
  });

  test('a restore that started before the last auth event is rejected', () => {
    const s = at(AUTH_PHASE.SIGNED_OUT, null, 3);
    expect(authReducer(s, { type: 'restored', session: A, since: 2 })).toBe(s);
    expect(authReducer(s, { type: 'restoredFromDisk', session: A, since: 2 })).toBe(s);
    expect(authReducer(s, { type: 'restored', session: A, since: 3 })).toEqual(at('signedIn', A, 3));
  });

  test('restoredFromDisk fills an empty session but never replaces one', () => {
    const s = at(AUTH_PHASE.SIGNED_IN, A);
    expect(authReducer(s, { type: 'restoredFromDisk', session: B, since: 0 })).toBe(s);
    expect(authReducer(INITIAL_AUTH_STATE, { type: 'restoredFromDisk', session: B, since: 0 }))
      .toEqual(at('signedIn', B));
    expect(authReducer(INITIAL_AUTH_STATE, { type: 'restoredFromDisk', session: null, since: 0 }))
      .toEqual(at('signedOut', null));
  });

  test('auth events: sign in, refresh, sign out, and their seq', () => {
    let s = authReducer(INITIAL_AUTH_STATE, { type: 'authEvent', event: 'SIGNED_IN', session: A, seq: 1 });
    expect(s).toEqual(at('signedIn', A, 1));
    s = authReducer(s, { type: 'authEvent', event: 'TOKEN_REFRESHED', session: B, seq: 2 });
    expect(s).toEqual(at('signedIn', B, 2));
    s = authReducer(s, { type: 'authEvent', event: 'SIGNED_OUT', session: null, seq: 3 });
    expect(s).toEqual(at('signedOut', null, 3));
  });

  test('INITIAL_SESSION with no session is ignored; with one it signs in', () => {
    const s = at(AUTH_PHASE.SIGNED_IN, A, 1);
    expect(authReducer(s, { type: 'authEvent', event: 'INITIAL_SESSION', session: null, seq: 2 })).toBe(s);
    expect(authReducer(INITIAL_AUTH_STATE, { type: 'authEvent', event: 'INITIAL_SESSION', session: A, seq: 1 }))
      .toEqual(at('signedIn', A, 1));
  });

  test('PASSWORD_RECOVERY enters recovery; refreshes stay in recovery', () => {
    let s = authReducer(at('signedIn', A, 1), { type: 'authEvent', event: 'PASSWORD_RECOVERY', session: B, seq: 2 });
    expect(s).toEqual(at('recovery', B, 2));
    s = authReducer(s, { type: 'authEvent', event: 'USER_UPDATED', session: B, seq: 3 });
    expect(s.phase).toBe('recovery');
    s = authReducer(s, { type: 'restored', session: B, since: 3 });
    expect(s.phase).toBe('recovery');
  });

  test('SIGNED_OUT clears recovery (the bug: the flag outlived the session)', () => {
    const s = authReducer(at('recovery', A, 1), { type: 'authEvent', event: 'SIGNED_OUT', session: null, seq: 2 });
    expect(s).toEqual(at('signedOut', null, 2));
  });

  test('recoveryEntered from any phase, keeping the session it knows', () => {
    expect(authReducer(INITIAL_AUTH_STATE, { type: 'recoveryEntered', session: A }))
      .toEqual(at('recovery', A));
    expect(authReducer(at('signedIn', A), { type: 'recoveryEntered' })).toEqual(at('recovery', A));
    expect(authReducer(INITIAL_AUTH_STATE, { type: 'recoveryEntered' })).toEqual(at('recovery', null));
  });

  test('recoveryCleared: back to the session, or signed out without one; rejected outside recovery', () => {
    expect(authReducer(at('recovery', A), { type: 'recoveryCleared' })).toEqual(at('signedIn', A));
    expect(authReducer(at('recovery', null), { type: 'recoveryCleared' })).toEqual(at('signedOut', null));
    const s = at('signedIn', A);
    expect(authReducer(s, { type: 'recoveryCleared' })).toBe(s);
  });

  test('unknown events are rejected', () => {
    expect(authReducer(INITIAL_AUTH_STATE, { type: 'nope' })).toBe(INITIAL_AUTH_STATE);
  });
});
