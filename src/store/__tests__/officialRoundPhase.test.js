import {
  ROUND, PARTY, roundTransition, partyTransition, partyPhase,
  canEditParties, canStart, canReassignMarker, canFinalizeParty, canScore,
  isClosedRoundRejection, RoundPhaseError,
} from '../officialRoundPhase';

describe('roundTransition', () => {
  test('setup → live on start with parties', () => {
    expect(roundTransition(ROUND.SETUP, 'start', { partyCount: 2 })).toBe(ROUND.LIVE);
  });
  test('start without parties is rejected', () => {
    expect(roundTransition(ROUND.SETUP, 'start', { partyCount: 0 })).toBe(ROUND.SETUP);
  });
  test('live → locked when every party is locked', () => {
    expect(roundTransition(ROUND.LIVE, 'lockAll', { partyCount: 2, openParties: 0 })).toBe(ROUND.LOCKED);
  });
  test('lockAll with an open party is rejected', () => {
    expect(roundTransition(ROUND.LIVE, 'lockAll', { partyCount: 2, openParties: 1 })).toBe(ROUND.LIVE);
  });
  test.each([
    [ROUND.LIVE, 'start'], [ROUND.LOCKED, 'start'],
    [ROUND.SETUP, 'lockAll'], [ROUND.LOCKED, 'lockAll'],
    [ROUND.LIVE, 'restart'],
  ])('%s + %s is rejected', (status, event) => {
    expect(roundTransition(status, event, { partyCount: 2, openParties: 0 })).toBe(status);
  });
});

describe('partyTransition', () => {
  test('open → locked on finalize while live', () => {
    expect(partyTransition(PARTY.OPEN, 'finalize', ROUND.LIVE)).toBe(PARTY.LOCKED);
  });
  test.each([ROUND.SETUP, ROUND.LOCKED])('finalize in a %s round is rejected', (rs) => {
    expect(partyTransition(PARTY.OPEN, 'finalize', rs)).toBe(PARTY.OPEN);
  });
  test('a locked party never reopens', () => {
    expect(partyTransition(PARTY.LOCKED, 'reopen', ROUND.LIVE)).toBe(PARTY.LOCKED);
    expect(partyTransition(PARTY.LOCKED, 'finalize', ROUND.LIVE)).toBe(PARTY.LOCKED);
  });
  test('partyPhase reads the locked flag', () => {
    expect(partyPhase(false)).toBe(PARTY.OPEN);
    expect(partyPhase(true)).toBe(PARTY.LOCKED);
  });
});

describe('guards', () => {
  test('parties are editable only in setup', () => {
    expect(canEditParties(ROUND.SETUP)).toBe(true);
    expect(canEditParties(ROUND.LIVE)).toBe(false);
    expect(canEditParties(ROUND.LOCKED)).toBe(false);
  });
  test('a round starts only from setup, with parties', () => {
    expect(canStart(ROUND.SETUP, 1)).toBe(true);
    expect(canStart(ROUND.SETUP, 0)).toBe(false);
    expect(canStart(ROUND.LIVE, 1)).toBe(false);
    expect(canStart(ROUND.LOCKED, 1)).toBe(false);
  });
  test('markers move in setup, or in an open party of a live round', () => {
    expect(canReassignMarker(ROUND.SETUP, false)).toBe(true);
    expect(canReassignMarker(ROUND.LIVE, false)).toBe(true);
    expect(canReassignMarker(ROUND.LIVE, true)).toBe(false);
    expect(canReassignMarker(ROUND.LOCKED, true)).toBe(false);
  });
  test('force-finalize needs a live round and an open party', () => {
    expect(canFinalizeParty(ROUND.LIVE, false)).toBe(true);
    expect(canFinalizeParty(ROUND.LIVE, true)).toBe(false);
    expect(canFinalizeParty(ROUND.SETUP, false)).toBe(false);
  });
  test('scoring needs live, an open party and no attestation yet', () => {
    expect(canScore(ROUND.LIVE, false, false)).toBe(true);
    expect(canScore(ROUND.SETUP, false, false)).toBe(false);
    expect(canScore(ROUND.LOCKED, false, false)).toBe(false);
    expect(canScore(ROUND.LIVE, true, false)).toBe(false);
    expect(canScore(ROUND.LIVE, false, true)).toBe(false);
    expect(canScore(undefined, false, false)).toBe(false);
  });
});

describe('isClosedRoundRejection', () => {
  test('matches the server raises', () => {
    expect(isClosedRoundRejection({ code: 'P0001', message: 'party locked' })).toBe(true);
    expect(isClosedRoundRejection({ code: 'P0001', message: 'round not live' })).toBe(true);
  });
  test('ignores everything else', () => {
    expect(isClosedRoundRejection({ code: 'P0001', message: 'invalid token' })).toBe(false);
    expect(isClosedRoundRejection(null)).toBe(false);
  });
});

test('RoundPhaseError carries a code and the status it saw', () => {
  const e = new RoundPhaseError('nope', ROUND.LIVE);
  expect(e).toBeInstanceOf(Error);
  expect(e.code).toBe('ROUND_PHASE');
  expect(e.status).toBe('live');
});
