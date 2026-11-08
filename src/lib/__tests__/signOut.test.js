// Signing out removes this device's push token (Marcos's decision): the row is
// deleted while the session can still pass RLS (push_tokens_all: owner only),
// and a failed or slow delete never holds the sign-out up.
import AsyncStorage from '@react-native-async-storage/async-storage';

const mockDeleteEqToken = jest.fn(() => Promise.resolve({ error: null }));
const mockDeleteEqUser = jest.fn(() => ({ eq: mockDeleteEqToken }));
const mockUpsert = jest.fn(() => Promise.resolve({ error: null }));
const mockSignOut = jest.fn(() => Promise.resolve({ error: null }));
const mockOrder = [];

jest.mock('../supabase', () => ({
  supabase: {
    from: () => ({
      upsert: (...a) => mockUpsert(...a),
      delete: () => { mockOrder.push('delete'); return { eq: mockDeleteEqUser }; },
    }),
    auth: { signOut: (...a) => { mockOrder.push('signOut'); return mockSignOut(...a); } },
  },
}));

jest.mock('../authUser', () => ({ authUserId: jest.fn(() => Promise.resolve('u1')) }));

jest.mock('expo-notifications', () => ({
  getPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'granted' })),
  requestPermissionsAsync: jest.fn(),
  getExpoPushTokenAsync: jest.fn(() => Promise.resolve({ data: 'ExponentPushToken[abc]' })),
  setNotificationHandler: jest.fn(),
}));

jest.mock('expo-constants', () => ({ expoConfig: { extra: { eas: { projectId: 'p1' } } } }));

const { registerPushToken } = require('../pushNotifications');
const { signOut } = require('../signOut');

describe('signOut', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    mockOrder.length = 0;
    await AsyncStorage.clear();
  });

  test("deletes this device's token row, then signs out", async () => {
    await registerPushToken();
    expect(mockUpsert).toHaveBeenCalled();

    await signOut();

    expect(mockDeleteEqUser).toHaveBeenCalledWith('user_id', 'u1');
    expect(mockDeleteEqToken).toHaveBeenCalledWith('token', 'ExponentPushToken[abc]');
    expect(mockOrder).toEqual(['delete', 'signOut']);
    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });

  test('no registered token: just signs out', async () => {
    await signOut();
    expect(mockOrder).toEqual(['signOut']);
  });

  test('a failing delete does not block the sign-out', async () => {
    await registerPushToken();
    mockDeleteEqToken.mockRejectedValueOnce(new Error('offline'));
    await signOut();
    expect(mockSignOut).toHaveBeenCalledTimes(1);
  });

  test('a hanging delete (no signal) gives up and signs out', async () => {
    await registerPushToken();
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      mockDeleteEqToken.mockReturnValueOnce(new Promise(() => {}));
      const done = signOut();
      for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
      jest.advanceTimersByTime(5_000);
      await done;
      expect(mockSignOut).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
});
