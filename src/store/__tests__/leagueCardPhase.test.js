import {
  CARD_STATUS, LIVE_STATUSES, isLive, isVoid, isPosted, isMissed, needsApproval,
  countsTowardStandings, effectiveStatus, isLate,
} from '../leagueCardPhase';
import * as rules from '../leagueRules';

const ALL = Object.values(CARD_STATUS);
const NOW = new Date('2026-11-09T12:00:00Z');
const PAST = '2026-11-09T11:00:00Z';
const LATER = '2026-11-09T13:00:00Z';

// The inline checks the helpers replace, kept here to prove equivalence.
const old = {
  live: (c) => c?.status === 'announced' || c?.status === 'playing',
  posted: (c) => c?.status === 'confirmed' || c?.status === 'submitted',
  counts: (c) => c?.status === 'confirmed' && !needsApproval(c),
};

const variants = [];
for (const status of ALL) {
  for (const postBy of [null, PAST, LATER]) {
    for (const notAnnounced of [false, true]) {
      for (const teeVerified of [undefined, false]) {
        for (const approvedAt of [null, PAST]) {
          variants.push({ status, postBy, notAnnounced, teeVerified, approvedAt });
        }
      }
    }
  }
}

describe('leagueCardPhase', () => {
  it('states are frozen and the live list is announced + playing', () => {
    expect(Object.isFrozen(CARD_STATUS)).toBe(true);
    expect(LIVE_STATUSES).toEqual(['announced', 'playing']);
  });

  it('helpers match the inline checks they replace, for every state', () => {
    for (const c of variants) {
      expect(isLive(c)).toBe(old.live(c));
      expect(isPosted(c)).toBe(old.posted(c));
      expect(isVoid(c)).toBe(c.status === 'void');
      expect(countsTowardStandings(c)).toBe(old.counts(c));
    }
    for (const fn of [isLive, isVoid, isPosted, countsTowardStandings]) {
      expect(fn(null)).toBe(false);
      expect(fn(undefined)).toBe(false);
    }
  });

  it('leagueRules re-exports the same isMissed / needsApproval', () => {
    expect(rules.isMissed).toBe(isMissed);
    expect(rules.needsApproval).toBe(needsApproval);
  });

  it('needsApproval only for a posted, unapproved, flagged card', () => {
    expect(needsApproval({ status: 'confirmed', notAnnounced: true })).toBe(true);
    expect(needsApproval({ status: 'submitted', teeVerified: false })).toBe(true);
    expect(needsApproval({ status: 'confirmed', notAnnounced: true, approvedAt: PAST })).toBe(false);
    expect(needsApproval({ status: 'playing', notAnnounced: true })).toBe(false);
    expect(countsTowardStandings({ status: 'confirmed', notAnnounced: true })).toBe(false);
    expect(countsTowardStandings({ status: 'confirmed' })).toBe(true);
  });

  it('a late card needs an approval until an admin gives it', () => {
    expect(needsApproval({ status: 'submitted', lateAt: PAST })).toBe(true);
    expect(needsApproval({ status: 'confirmed', lateAt: PAST })).toBe(true);
    expect(needsApproval({ status: 'confirmed', lateAt: PAST, approvedAt: PAST })).toBe(false);
    expect(needsApproval({ status: 'void', lateAt: PAST })).toBe(false);
    expect(countsTowardStandings({ status: 'confirmed', lateAt: PAST })).toBe(false);
    expect(countsTowardStandings({ status: 'confirmed', lateAt: PAST, approvedAt: PAST })).toBe(true);
    expect(isLate({ lateAt: PAST })).toBe(true);
    expect(isLate({ lateAt: null })).toBe(false);
    expect(isLate(null)).toBe(false);
  });

  it('effectiveStatus derives missed from the clock before the sweep', () => {
    expect(effectiveStatus(null)).toBe(null);
    expect(effectiveStatus({ status: 'missed' }, NOW)).toBe('missed');
    expect(effectiveStatus({ status: 'playing', postBy: PAST }, NOW)).toBe('missed');
    expect(effectiveStatus({ status: 'announced', postBy: PAST }, NOW)).toBe('missed');
    expect(effectiveStatus({ status: 'playing', postBy: LATER }, NOW)).toBe('playing');
    expect(effectiveStatus({ status: 'playing', postBy: null }, NOW)).toBe('playing');
    expect(effectiveStatus({ status: 'submitted', postBy: PAST }, NOW)).toBe('submitted');
    expect(effectiveStatus({ status: 'void', postBy: PAST }, NOW)).toBe('void');
  });
});
