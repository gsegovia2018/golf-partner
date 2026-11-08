import { MEMBER_STATE, memberState, isOnBoard, isActiveAdmin } from '../leagueMembership';

describe('leagueMembership', () => {
  it('derives invited / active / left', () => {
    expect(memberState(null)).toBe(null);
    expect(memberState({ joinedAt: null, leftAt: null })).toBe(MEMBER_STATE.INVITED);
    expect(memberState({ joinedAt: '2026-10-01', leftAt: null })).toBe(MEMBER_STATE.ACTIVE);
    expect(memberState({ joinedAt: '2026-10-01', leftAt: '2026-10-05' })).toBe(MEMBER_STATE.LEFT);
  });

  it('isOnBoard matches the old !m.leftAt (a held spot counts)', () => {
    for (const m of [{ leftAt: null }, { leftAt: 'x' }, { joinedAt: null }, {}]) {
      expect(isOnBoard(m)).toBe(!m.leftAt);
    }
    expect(isOnBoard(null)).toBe(false);
  });

  it('isActiveAdmin needs the admin role and not having left', () => {
    expect(isActiveAdmin({ role: 'admin', leftAt: null })).toBe(true);
    expect(isActiveAdmin({ role: 'admin', leftAt: 'x' })).toBe(false);
    expect(isActiveAdmin({ role: 'member', leftAt: null })).toBe(false);
  });
});
