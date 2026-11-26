import { Platform } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import {
  attachEmailToGuest, isEmailTakenError, isEmailThrottledError,
  saveGuestWithPassword, linkGuestToGoogle, isIdentityTakenError,
} from '../guestAccount';
import { supabase } from '../supabase';
import { claimOAuthCode, resetOAuthCodes } from '../oauthCodes';

jest.mock('../supabase', () => ({
  supabase: {
    auth: {
      updateUser: jest.fn(), refreshSession: jest.fn(), linkIdentity: jest.fn(), exchangeCodeForSession: jest.fn(),
    },
  },
}));
jest.mock('expo-web-browser', () => ({ openAuthSessionAsync: jest.fn() }));
jest.mock('expo-auth-session', () => ({ makeRedirectUri: jest.fn(() => 'golf://auth') }));
jest.mock('expo-linking', () => ({ addEventListener: jest.fn(() => ({ remove: jest.fn() })) }));
jest.mock('../oauth', () => ({ getWebRedirectTo: jest.fn(() => 'https://app.example/league/ABC') }));

const realOS = Platform.OS;
afterEach(() => { Platform.OS = realOS; });

describe('guestAccount', () => {
  beforeEach(() => { jest.clearAllMocks(); resetOAuthCodes(); });

  test('attaches the trimmed email and the name as metadata', async () => {
    supabase.auth.updateUser.mockResolvedValue({ data: {}, error: null });
    await expect(attachEmailToGuest({ email: ' lucia@example.com ', name: ' Lucía ' })).resolves.toBe('sent');
    expect(supabase.auth.updateUser).toHaveBeenCalledWith({
      email: 'lucia@example.com', data: { full_name: 'Lucía', display_name: 'Lucía' },
    });
  });

  test('a rate-limited confirmation email resolves "throttled" instead of failing', async () => {
    supabase.auth.updateUser.mockResolvedValue({
      error: { code: 'over_email_send_rate_limit', status: 429, message: 'email rate limit exceeded' },
    });
    await expect(attachEmailToGuest({ email: 'a@b.co', name: 'A' })).resolves.toBe('throttled');
  });

  test('any other error is thrown, and an existing email is recognisable', async () => {
    const err = { code: 'email_exists', status: 422, message: 'A user with this email address has already been registered' };
    supabase.auth.updateUser.mockResolvedValue({ error: err });
    await expect(attachEmailToGuest({ email: 'a@b.co', name: 'A' })).rejects.toBe(err);
    expect(isEmailTakenError(err)).toBe(true);
    expect(isEmailTakenError({ message: 'A user with this email address has already been registered' })).toBe(true);
    expect(isEmailTakenError({ code: 'validation_failed', message: 'bad email' })).toBe(false);
    expect(isEmailThrottledError(err)).toBe(false);
  });
});

describe('saveGuestWithPassword', () => {
  beforeEach(() => jest.clearAllMocks());

  test('email, password and name in one updateUser; still a guest until the email is confirmed', async () => {
    supabase.auth.updateUser.mockResolvedValue({ data: { user: { id: 'u1', is_anonymous: true } }, error: null });
    await expect(saveGuestWithPassword({ email: ' ana@b.co ', password: 'secret1', name: ' Ana ' }))
      .resolves.toBe('confirmEmail');
    expect(supabase.auth.updateUser).toHaveBeenCalledWith({
      email: 'ana@b.co', password: 'secret1', data: { full_name: 'Ana', display_name: 'Ana' },
    });
    expect(supabase.auth.refreshSession).not.toHaveBeenCalled();
  });

  test('a project that auto-confirms emails makes the same user permanent at once; the JWT is refreshed', async () => {
    supabase.auth.updateUser.mockResolvedValue({ data: { user: { id: 'u1', is_anonymous: false } }, error: null });
    supabase.auth.refreshSession.mockResolvedValue({ data: {}, error: null });
    await expect(saveGuestWithPassword({ email: 'ana@b.co', password: 'secret1', name: 'Ana' })).resolves.toBe('saved');
    expect(supabase.auth.refreshSession).toHaveBeenCalledTimes(1);
  });

  test('throttled resolves; a taken email throws', async () => {
    supabase.auth.updateUser.mockResolvedValueOnce({ data: {}, error: { status: 429, message: 'email rate limit exceeded' } });
    await expect(saveGuestWithPassword({ email: 'a@b.co', password: 'secret1' })).resolves.toBe('throttled');
    const taken = { code: 'email_exists', status: 422, message: 'already been registered' };
    supabase.auth.updateUser.mockResolvedValueOnce({ data: {}, error: taken });
    await expect(saveGuestWithPassword({ email: 'a@b.co', password: 'secret1' })).rejects.toBe(taken);
  });
});

describe('linkGuestToGoogle', () => {
  beforeEach(() => { jest.clearAllMocks(); resetOAuthCodes(); });

  test('web: links with a redirect back to the same page', async () => {
    Platform.OS = 'web';
    supabase.auth.linkIdentity.mockResolvedValue({ data: { url: 'https://g' }, error: null });
    await expect(linkGuestToGoogle()).resolves.toBe('redirecting');
    expect(supabase.auth.linkIdentity).toHaveBeenCalledWith({
      provider: 'google', options: { redirectTo: 'https://app.example/league/ABC' },
    });
    expect(WebBrowser.openAuthSessionAsync).not.toHaveBeenCalled();
  });

  test('native: in-app browser, then the code is exchanged once', async () => {
    Platform.OS = 'android';
    supabase.auth.linkIdentity.mockResolvedValue({ data: { url: 'https://g' }, error: null });
    WebBrowser.openAuthSessionAsync.mockResolvedValue({ type: 'success', url: 'golf://auth?code=C1' });
    supabase.auth.exchangeCodeForSession.mockResolvedValue({ data: {}, error: null });
    await expect(linkGuestToGoogle()).resolves.toBe('linked');
    expect(supabase.auth.linkIdentity).toHaveBeenCalledWith({
      provider: 'google', options: { redirectTo: 'golf://auth', skipBrowserRedirect: true },
    });
    expect(WebBrowser.openAuthSessionAsync).toHaveBeenCalledWith('https://g', 'golf://auth');
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledWith('C1');
    expect(claimOAuthCode('C1')).toBe(false);
  });

  test('native: the Android deep link delivers the code when the browser is dismissed', async () => {
    Platform.OS = 'android';
    supabase.auth.linkIdentity.mockResolvedValue({ data: { url: 'https://g' }, error: null });
    const remove = jest.fn();
    Linking.addEventListener.mockImplementation((_, cb) => {
      setTimeout(() => cb({ url: 'golf://auth?code=C2' }), 0);
      return { remove };
    });
    WebBrowser.openAuthSessionAsync.mockResolvedValue({ type: 'dismiss' });
    supabase.auth.exchangeCodeForSession.mockResolvedValue({ data: {}, error: null });
    await expect(linkGuestToGoogle()).resolves.toBe('linked');
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledWith('C2');
    expect(remove).toHaveBeenCalled();
  });

  test('native: a code another listener already took is not exchanged again', async () => {
    Platform.OS = 'ios';
    claimOAuthCode('C3');
    supabase.auth.linkIdentity.mockResolvedValue({ data: { url: 'https://g' }, error: null });
    WebBrowser.openAuthSessionAsync.mockResolvedValue({ type: 'success', url: 'golf://auth?code=C3' });
    await expect(linkGuestToGoogle()).resolves.toBe('linked');
    expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
  });

  test('native: cancelled, and a Google account of another user throws', async () => {
    jest.useFakeTimers();
    Platform.OS = 'ios';
    Linking.addEventListener.mockImplementation(() => ({ remove: jest.fn() }));
    supabase.auth.linkIdentity.mockResolvedValue({ data: { url: 'https://g' }, error: null });
    WebBrowser.openAuthSessionAsync.mockResolvedValue({ type: 'cancel' });
    const p = linkGuestToGoogle();
    await jest.advanceTimersByTimeAsync(2000);
    await expect(p).resolves.toBe('cancelled');
    jest.useRealTimers();

    WebBrowser.openAuthSessionAsync.mockResolvedValue({
      type: 'success',
      url: 'golf://auth?error=server_error&error_code=identity_already_exists&error_description=Identity+is+already+linked+to+another+user',
    });
    const err = await linkGuestToGoogle().catch((e) => e);
    expect(isIdentityTakenError(err)).toBe(true);
    expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
  });

  test('a refused link (manual linking off) throws its AuthError', async () => {
    Platform.OS = 'android';
    const off = { code: 'manual_linking_disabled', message: 'Manual linking is disabled' };
    supabase.auth.linkIdentity.mockResolvedValue({ data: { url: null }, error: off });
    await expect(linkGuestToGoogle()).rejects.toBe(off);
    expect(WebBrowser.openAuthSessionAsync).not.toHaveBeenCalled();
  });
});
