// Official tournament round + party lifecycle. Pure: no I/O, no language.
// The server enforces the same rules (migration 20261108100000_official_round_lifecycle);
// this module is the client's copy, so screens can disable what the server
// would reject.
//
// Round:  setup ──start──▶ live ──lockAll──▶ locked
//   setup   parties and markers can be edited; nobody scores yet
//   live    players score and attest; parties are frozen (an admin may only
//           re-point a marker in an open party, to heal a withdrawal)
//   locked  every party is locked; terminal
//   start   needs at least one party; lockAll needs every party locked
//
// Party:  open ──finalize──▶ locked      (only while the round is live; never back)
//   finalize = every active member attested, a withdrawal leaving no one
//   open, or the admin's force-finalize.

export const ROUND = Object.freeze({ SETUP: 'setup', LIVE: 'live', LOCKED: 'locked' });
export const PARTY = Object.freeze({ OPEN: 'open', LOCKED: 'locked' });

// roundTransition(status, event, { partyCount, openParties }) → status.
// A rejected event returns the SAME status.
export function roundTransition(status, event, { partyCount = 0, openParties = 0 } = {}) {
  if (event === 'start' && status === ROUND.SETUP && partyCount > 0) return ROUND.LIVE;
  if (event === 'lockAll' && status === ROUND.LIVE && partyCount > 0 && openParties === 0) {
    return ROUND.LOCKED;
  }
  return status;
}

// partyTransition(state, event, roundStatus) → state. Rejected → same state.
export function partyTransition(state, event, roundStatus) {
  if (event === 'finalize' && state === PARTY.OPEN && roundStatus === ROUND.LIVE) return PARTY.LOCKED;
  return state;
}

export const partyPhase = (locked) => (locked ? PARTY.LOCKED : PARTY.OPEN);

// Admin: rebuild parties / members (saveParties, moves, auto-fill).
export const canEditParties = (roundStatus) => roundStatus === ROUND.SETUP;

// Admin: setup → live. `partyCount` is the number of non-empty parties.
export const canStart = (roundStatus, partyCount) =>
  roundStatus === ROUND.SETUP && roundTransition(roundStatus, 'start', { partyCount }) === ROUND.LIVE;

// Admin: re-point who a player marks. Free in setup; in a live round only
// inside a party that is still open (the withdraw flow heals the chain).
export const canReassignMarker = (roundStatus, partyLocked) =>
  roundStatus === ROUND.SETUP || (roundStatus === ROUND.LIVE && !partyLocked);

// Admin: force-finalize a party.
export const canFinalizeParty = (roundStatus, partyLocked) =>
  !partyLocked && partyTransition(PARTY.OPEN, 'finalize', roundStatus) === PARTY.LOCKED;

// Player: write a score / attest. Only in a live round, an open party, and
// before this player has attested.
export const canScore = (roundStatus, partyLocked, attested) =>
  roundStatus === ROUND.LIVE && !partyLocked && !attested;

// Server messages that mean "this round/party no longer takes scores".
// submit_score / attest_card raise them as plain P0001 exceptions.
const CLOSED_MESSAGES = ['party locked', 'round not live'];
export function isClosedRoundRejection(error) {
  const msg = typeof error?.message === 'string' ? error.message : '';
  return CLOSED_MESSAGES.some((m) => msg.includes(m));
}

// Thrown by the admin store before it calls the server for a move the
// machine rejects. `status` is the round status it saw.
export class RoundPhaseError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'RoundPhaseError';
    this.code = 'ROUND_PHASE';
    this.status = status;
  }
}
