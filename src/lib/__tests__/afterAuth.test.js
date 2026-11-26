import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  setAfterAuth, takeAfterAuth, afterAuthRoutes, AFTER_AUTH_TTL_MS,
} from '../afterAuth';

beforeEach(() => AsyncStorage.clear());

describe('afterAuth', () => {
  test('a stored target is read once', async () => {
    await setAfterAuth('swing', 1000);
    expect(await takeAfterAuth(2000)).toBe('swing');
    expect(await takeAfterAuth(2000)).toBeNull();
  });

  test('an old target is dropped', async () => {
    await setAfterAuth('swing', 0);
    expect(await takeAfterAuth(AFTER_AUTH_TTL_MS + 1)).toBeNull();
    expect(await takeAfterAuth(0)).toBeNull();
  });

  test('nothing stored, or junk, reads as null', async () => {
    expect(await takeAfterAuth()).toBeNull();
    await AsyncStorage.setItem('golf_after_auth.v1', '{oops');
    expect(await takeAfterAuth()).toBeNull();
  });
});

describe('afterAuthRoutes', () => {
  test('swing, a screen, nothing', () => {
    expect(afterAuthRoutes('swing')).toEqual([{ name: 'Main' }, { name: 'SwingHome' }]);
    expect(afterAuthRoutes({ screen: 'JoinLeague', params: { code: 'C', spot: 'I1' } }))
      .toEqual([{ name: 'Main' }, { name: 'JoinLeague', params: { code: 'C', spot: 'I1' } }]);
    expect(afterAuthRoutes(null)).toBeNull();
    expect(afterAuthRoutes({})).toBeNull();
  });

  test('a Google link from «Cuenta»: back saved, or back to «Cuenta» with the error', () => {
    const target = { screen: 'LeagueBoard', params: { leagueId: 'L1' }, linkFrom: 'account', code: 'C' };
    expect(afterAuthRoutes(target, { now: 5 }))
      .toEqual([{ name: 'Main' }, { name: 'LeagueBoard', params: { leagueId: 'L1', accountSaved: 5 } }]);
    expect(afterAuthRoutes(target, { oauthError: 'identity_already_exists' })).toEqual([
      { name: 'Main' }, { name: 'LeagueBoard', params: { leagueId: 'L1' } },
      { name: 'Account', params: { code: 'C', linkError: 'identity_already_exists' } },
    ]);
  });
});
