import { VALIDATE_PHASE as P, leagueValidatePhase } from '../leagueValidatePhase';

const base = { loading: false, hasCard: true, result: null, pending: null, alreadySubmitted: false };
const phase = (over) => leagueValidatePhase({ ...base, ...over });

describe('leagueValidatePhase', () => {
  test('loading wins over everything', () => {
    expect(phase({ loading: true, hasCard: false, result: { confirmed: true } })).toBe(P.LOADING);
  });
  test('loaded without a card: loadFailed', () => {
    expect(phase({ hasCard: false })).toBe(P.LOAD_FAILED);
  });
  test('nothing sent: submit; reopened as submitted: check', () => {
    expect(phase({})).toBe(P.SUBMIT);
    expect(phase({ alreadySubmitted: true })).toBe(P.CHECK);
  });
  test('confirmed beats a pending marker', () => {
    expect(phase({ result: { confirmed: true }, pending: { userId: 'u' } })).toBe(P.CONFIRMED);
  });
  test('a pending marker: waiting, even reopened or after a refusal', () => {
    expect(phase({ pending: { userId: 'u' }, alreadySubmitted: true })).toBe(P.WAITING);
    expect(phase({ pending: { userId: 'u' }, result: { confirmed: false, reason: 'no_partner' } })).toBe(P.WAITING);
  });
  test('a late card (its month closed): late, whatever else happened', () => {
    expect(phase({ late: true })).toBe(P.LATE);
    expect(phase({ late: true, alreadySubmitted: true, pending: { userId: 'u' } })).toBe(P.LATE);
    expect(phase({ late: true, loading: true })).toBe(P.LOADING);
  });
  test('an approved late card is confirmed (no partner result), even reopened as submitted', () => {
    expect(phase({ lateApproved: true })).toBe(P.CONFIRMED);
    expect(phase({ lateApproved: true, alreadySubmitted: true })).toBe(P.CONFIRMED);
    expect(phase({ lateApproved: true, hasCard: false })).toBe(P.LOAD_FAILED);
  });
  test('refusals: not settled / changed → resubmit, others → notConfirmed', () => {
    expect(phase({ result: { confirmed: false, reason: 'not_settled' } })).toBe(P.RESUBMIT);
    expect(phase({ result: { confirmed: false, reason: 'snapshot_mismatch' } })).toBe(P.RESUBMIT);
    expect(phase({ result: { confirmed: false, reason: 'no_partner' } })).toBe(P.NOT_CONFIRMED);
    expect(phase({ result: { confirmed: false, reason: 'not_your_player' }, alreadySubmitted: true })).toBe(P.NOT_CONFIRMED);
  });
});
