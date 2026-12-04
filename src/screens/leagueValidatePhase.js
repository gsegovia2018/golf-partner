// Where the league card's validation stands, pure (LeagueValidateScreen).
//
//   loading       the round is being read
//   loadFailed    read, but there is no card to show            ──Try again──▶ loading
//   submit        nothing sent yet (or Check again)              ──Submit──▶ confirmed | waiting | notConfirmed | resubmit
//   check         reopened for a card the server holds as submitted ──Check with my partner──▶ (as submit)
//   confirmed     the partner check passed                       (final)
//   waiting       a marker is asked (or the ask failed)          ──Ask someone else──▶ notConfirmed
//   notConfirmed  not confirmed: pick a marker or a fallback     ──Ask──▶ waiting
//   resubmit      not settled / changed since submit             ──Check again──▶ submit
//   late          the server holds it as a late card (its month closed,
//                 20261203000000) waiting for an admin: no partner or marker (final)
//
// A late card an admin has approved is 'confirmed' (lateApproved): the
// approval confirmed it, there is no partner result to show.
//
// Derived, not stored: the inputs are the screen's loaded data and the
// server's answers, so one call says which footer and status card show.
export const VALIDATE_PHASE = Object.freeze({
  LOADING: 'loading',
  LOAD_FAILED: 'loadFailed',
  SUBMIT: 'submit',
  CHECK: 'check',
  CONFIRMED: 'confirmed',
  WAITING: 'waiting',
  NOT_CONFIRMED: 'notConfirmed',
  RESUBMIT: 'resubmit',
  LATE: 'late',
});

// A refusal that sends the player to Check again instead of asking a marker.
export const RESUBMIT_REASONS = ['not_settled', 'snapshot_mismatch'];

/**
 * @param {{ loading: boolean, hasCard: boolean, result: { confirmed?: boolean, reason?: string } | null,
 *   pending: object | null, alreadySubmitted: boolean, late?: boolean, lateApproved?: boolean }} inputs
 * @returns {string} one of VALIDATE_PHASE
 */
export function leagueValidatePhase({
  loading, hasCard, result, pending, alreadySubmitted, late = false, lateApproved = false,
}) {
  if (loading) return VALIDATE_PHASE.LOADING;
  if (!hasCard) return VALIDATE_PHASE.LOAD_FAILED;
  if (late) return VALIDATE_PHASE.LATE;
  if (result?.confirmed || lateApproved) return VALIDATE_PHASE.CONFIRMED;
  if (pending) return VALIDATE_PHASE.WAITING;
  if (result) {
    return RESUBMIT_REASONS.includes(result.reason) ? VALIDATE_PHASE.RESUBMIT : VALIDATE_PHASE.NOT_CONFIRMED;
  }
  return alreadySubmitted ? VALIDATE_PHASE.CHECK : VALIDATE_PHASE.SUBMIT;
}
