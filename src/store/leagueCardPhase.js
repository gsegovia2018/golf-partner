// League card lifecycle: pure (no I/O). The one place the client reads a
// card's status. The server owns every move (each RPC guards itself); this is
// the client's read of the same machine, so screens never compare status
// strings themselves.
//
// States (league_cards.status, CHECK in 20261012000000):
//   announced  - Start pressed (app: 'playing' from Setup) or announced off the app
//   playing    - an app card being played
//   submitted  - holes posted, waiting for a marker / partner / proof
//   confirmed  - attested; scores unless it needs an admin's approval
//   missed     - not posted by post_by (league_sweep_cards; see effectiveStatus)
//   void       - withdrawn or voided (void_kind says which; terminal)
//
// Server moves (latest definitions; 20261016000000_league_integrity unless noted):
//   (new)                    -> announced | playing   announce_league_card(_for, 20261026000000)
//   (new)                    -> submitted             add_unannounced_league_card (20261020000000)
//   announced|playing        -> playing (stamps first_shot_at, post_by)  league_cards_first_shot_from_scorer
//   announced|playing|missed -> submitted             submit_league_card (20261020000000); in the
//                                                     late window a missed card goes in late (lateAt)
//   (new)                    -> submitted (late)      add_late_app_league_card, add_unannounced_league_card
//                                                     for the previous month (20261203000000)
//   submitted (late)         -> confirmed + approved_at   approve_league_card (the admin confirms it)
//   submitted                -> submitted             submit_league_card: a resubmission, one after a
//                                                     return (returned_resubmits), within 24 h of it
//   submitted                -> submitted + returned_at   confirm_marker_card(p_ok false): a return
//   submitted                -> confirmed             league_confirm_card (20261020000000) via
//                                                     confirm_marker_card / confirm_league_card_by_partner
//   submitted|confirmed      -> (same) + approved_at  approve_league_card (needsApproval clears)
//   announced|playing        -> missed                league_sweep_cards (past post_by)
//   missed | live past post_by -> playing (app) | announced (off-app)   reopen_league_card
//   announced|playing        -> void (withdrawn)      withdraw_league_card
//   announced|playing        -> void (auto_withdrawn) league_sweep_cards (app, no first shot, 24 h)
//   any but void             -> void (admin)          void_league_card
//   void (withdrawn)         -> void (withdrawn_after_play)  first-shot trigger: played anyway

export const CARD_STATUS = Object.freeze({
  ANNOUNCED: 'announced',
  PLAYING: 'playing',
  SUBMITTED: 'submitted',
  CONFIRMED: 'confirmed',
  MISSED: 'missed',
  VOID: 'void',
});

// Live: the round is still to be posted.
export const LIVE_STATUSES = Object.freeze([CARD_STATUS.ANNOUNCED, CARD_STATUS.PLAYING]);

export function isLive(card) {
  return LIVE_STATUSES.includes(card?.status);
}

export function isVoid(card) {
  return card?.status === CARD_STATUS.VOID;
}

// Holes posted: submitted or confirmed.
export function isPosted(card) {
  return card?.status === CARD_STATUS.SUBMITTED || card?.status === CARD_STATUS.CONFIRMED;
}

// Not posted in time: swept to 'missed', or still live past its deadline (the
// server sweep runs every 15 minutes, so the client doesn't wait for it).
export function isMissed(card, now = new Date()) {
  if (card?.status === CARD_STATUS.MISSED) return true;
  if (!isLive(card) || !card.postBy) return false;
  return new Date(now).getTime() >= new Date(card.postBy).getTime();
}

// An unannounced card, one whose tee was entered by hand (not found in the
// course library, teeVerified false), or a late card (lateAt: posted after its
// month closed, 20261203000000) scores nothing until an admin approves it.
export function needsApproval(card) {
  return (!!card?.notAnnounced || card?.teeVerified === false || !!card?.lateAt) && !card.approvedAt
    && isPosted(card);
}

// Posted after its month closed (20261203000000_league_late_cards).
export function isLate(card) {
  return !!card?.lateAt;
}

// Counts toward the standings: confirmed and not waiting on an admin.
export function countsTowardStandings(card) {
  return card?.status === CARD_STATUS.CONFIRMED && !needsApproval(card);
}

// The status as the client should treat it now: 'missed' for a live card past
// its deadline before the sweep has caught up, else the stored status.
export function effectiveStatus(card, now = new Date()) {
  if (!card) return null;
  return isMissed(card, now) ? CARD_STATUS.MISSED : card.status;
}
