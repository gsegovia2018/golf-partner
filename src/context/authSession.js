// Who is signed in on this device, as one explicit state. Pure: AuthContext
// feeds it supabase's auth events and its own session restores.
//
//   restoring ──restored(session)──────▶ signedIn
//   restoring ──restored(null)─────────▶ signedOut
//   any       ──authEvent(SIGNED_OUT)──▶ signedOut        (also leaves recovery)
//   any       ──authEvent(PASSWORD_RECOVERY)─▶ recovery
//   any       ──authEvent(other, session)─▶ signedIn       (recovery stays recovery)
//   any       ──authEvent(other, null)───▶ signedOut       (INITIAL_SESSION null: ignored)
//   any       ──recoveryEntered──────────▶ recovery        (a reset link was opened)
//   recovery  ──recoveryCleared──────────▶ signedIn | signedOut
//   restored / restoredFromDisk from any phase re-derive signedIn | signedOut
//   (recovery keeps recovery while a session remains).
//
// Ordering: every auth event carries an increasing `seq`, and a restore
// carries the `since` seq it started at. A restore that started before the
// last applied auth event is older news and is rejected, so a slow
// getSession() never puts back a session a newer SIGNED_OUT / SIGNED_IN
// replaced. `restoredFromDisk` (the offline fallback) only fills an empty
// session — it never replaces one.
// Rejected events return the SAME state object.

export const AUTH_PHASE = Object.freeze({
  RESTORING: 'restoring',
  SIGNED_OUT: 'signedOut',
  SIGNED_IN: 'signedIn',
  RECOVERY: 'recovery',
});

export const INITIAL_AUTH_STATE = Object.freeze({
  phase: AUTH_PHASE.RESTORING,
  session: undefined,
  seq: 0,
});

function settle(state, session) {
  if (!session) return { ...state, phase: AUTH_PHASE.SIGNED_OUT, session: null };
  const phase = state.phase === AUTH_PHASE.RECOVERY ? AUTH_PHASE.RECOVERY : AUTH_PHASE.SIGNED_IN;
  return { ...state, phase, session };
}

export function authReducer(state, event) {
  switch (event.type) {
    case 'restored':
      if (event.since < state.seq) return state;
      return settle(state, event.session ?? null);
    case 'restoredFromDisk':
      if (event.since < state.seq || state.session) return state;
      return settle(state, event.session ?? null);
    case 'authEvent': {
      const s = event.session ?? null;
      // INITIAL_SESSION runs the same failable load as getSession(): offline
      // with an expired token it reports null although the session survives
      // on disk. Restores own that case.
      if (event.event === 'INITIAL_SESSION' && !s) return state;
      const next = { ...state, seq: event.seq };
      if (event.event === 'SIGNED_OUT') return { ...next, phase: AUTH_PHASE.SIGNED_OUT, session: null };
      if (event.event === 'PASSWORD_RECOVERY') return { ...next, phase: AUTH_PHASE.RECOVERY, session: s };
      return settle(next, s);
    }
    case 'recoveryEntered':
      return {
        ...state,
        phase: AUTH_PHASE.RECOVERY,
        session: event.session ?? state.session ?? null,
      };
    case 'recoveryCleared':
      if (state.phase !== AUTH_PHASE.RECOVERY) return state;
      return state.session
        ? { ...state, phase: AUTH_PHASE.SIGNED_IN }
        : { ...state, phase: AUTH_PHASE.SIGNED_OUT, session: null };
    default:
      return state;
  }
}
