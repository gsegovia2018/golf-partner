import {
  BLOCKED_GRACE_MS, deriveSyncStatus, SYNC_STATUS, tidSyncStatus,
} from '../syncStatus';

const NOW = 10_000_000;
const rec = (over = {}) => ({
  failed: false, remaining: false, blockedSince: null, pullFailed: false, ...over,
});

describe('tidSyncStatus', () => {
  it('idle with no record, or a settled one', () => {
    expect(tidSyncStatus(undefined)).toBe(SYNC_STATUS.IDLE);
    expect(tidSyncStatus(rec())).toBe(SYNC_STATUS.IDLE);
  });

  it('idle -> pending: something unsent and no push on it', () => {
    expect(tidSyncStatus(rec({ remaining: true }))).toBe(SYNC_STATUS.PENDING);
  });

  it('pending -> syncing: a push in flight', () => {
    expect(tidSyncStatus(rec({ remaining: true }), { inFlight: true })).toBe(SYNC_STATUS.SYNCING);
    expect(tidSyncStatus(undefined, { inFlight: true })).toBe(SYNC_STATUS.SYNCING);
  });

  it('syncing -> error: a failed push, even while its retry is in flight', () => {
    const failed = rec({ failed: true, remaining: true });
    expect(tidSyncStatus(failed)).toBe(SYNC_STATUS.ERROR);
    expect(tidSyncStatus(failed, { inFlight: true })).toBe(SYNC_STATUS.ERROR);
  });

  it('blocked by setup reads syncing inside the grace window, error after it', () => {
    const blocked = (since) => rec({ failed: true, remaining: true, blockedSince: since });
    expect(tidSyncStatus(blocked(NOW - BLOCKED_GRACE_MS + 1), { now: NOW })).toBe(SYNC_STATUS.SYNCING);
    expect(tidSyncStatus(blocked(NOW - BLOCKED_GRACE_MS), { now: NOW })).toBe(SYNC_STATUS.ERROR);
  });

  it('a failed pull is an error on its own, and outranks a push in flight', () => {
    expect(tidSyncStatus(rec({ pullFailed: true }))).toBe(SYNC_STATUS.ERROR);
    expect(tidSyncStatus(rec({ pullFailed: true }), { inFlight: true })).toBe(SYNC_STATUS.ERROR);
  });

  it('offline: anything unsettled is pending, a settled game stays idle', () => {
    const offline = { online: false };
    expect(tidSyncStatus(rec({ failed: true, remaining: true }), offline)).toBe(SYNC_STATUS.PENDING);
    expect(tidSyncStatus(rec({ pullFailed: true }), offline)).toBe(SYNC_STATUS.PENDING);
    expect(tidSyncStatus(rec({ remaining: true }), { ...offline, inFlight: true })).toBe(SYNC_STATUS.PENDING);
    expect(tidSyncStatus(rec(), offline)).toBe(SYNC_STATUS.IDLE);
  });
});

describe('deriveSyncStatus', () => {
  it('idle with nothing to say', () => {
    const { status, byTid } = deriveSyncStatus({ records: new Map() });
    expect(status).toBe(SYNC_STATUS.IDLE);
    expect(byTid.size).toBe(0);
  });

  it('the app-wide status is the worst game: error > syncing > pending > idle', () => {
    const records = new Map([
      ['a', rec({ remaining: true })],
      ['b', rec()],
    ]);
    expect(deriveSyncStatus({ records }).status).toBe(SYNC_STATUS.PENDING);
    expect(deriveSyncStatus({ records, inFlight: ['c'] }).status).toBe(SYNC_STATUS.SYNCING);
    records.set('d', rec({ failed: true, remaining: true }));
    expect(deriveSyncStatus({ records, inFlight: ['c'] }).status).toBe(SYNC_STATUS.ERROR);
  });

  it('keeps each game to itself: one stuck game does not speak for another', () => {
    const records = new Map([
      ['stuck', rec({ failed: true, remaining: true })],
      ['fine', rec()],
    ]);
    const { byTid } = deriveSyncStatus({ records, inFlight: ['busy'] });
    expect(byTid.get('stuck')).toBe(SYNC_STATUS.ERROR);
    expect(byTid.get('busy')).toBe(SYNC_STATUS.SYNCING);
    expect(byTid.has('fine')).toBe(false); // idle games are left out
  });

  it('exports frozen states', () => {
    expect(Object.isFrozen(SYNC_STATUS)).toBe(true);
  });
});
