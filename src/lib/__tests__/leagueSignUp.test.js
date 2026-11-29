import { signUpForLeague } from '../leagueSignUp';
import { supabase } from '../supabase';

jest.mock('../supabase', () => ({ supabase: { auth: { signUp: jest.fn() } } }));

describe('signUpForLeague', () => {
  beforeEach(() => jest.clearAllMocks());

  test('auto-confirmed: a session at once, with the name as metadata', async () => {
    supabase.auth.signUp.mockResolvedValue({ data: { session: { access_token: 'x' }, user: { id: 'u1' } }, error: null });
    await expect(signUpForLeague({ email: ' ana@b.co ', password: 'secret1', name: ' Ana ' })).resolves.toBe('session');
    expect(supabase.auth.signUp).toHaveBeenCalledWith({
      email: 'ana@b.co', password: 'secret1', options: { data: { full_name: 'Ana', display_name: 'Ana' } },
    });
  });

  test('confirmation still on: no session means check the email', async () => {
    supabase.auth.signUp.mockResolvedValue({ data: { session: null, user: { id: 'u1', identities: [{ id: 'i' }] } }, error: null });
    await expect(signUpForLeague({ email: 'ana@b.co', password: 'secret1' })).resolves.toBe('confirmEmail');
    expect(supabase.auth.signUp.mock.calls[0][0].options).toBeUndefined();
  });

  test('an address in use is emailTaken, as an error or as a user with no identities', async () => {
    supabase.auth.signUp.mockResolvedValueOnce({ data: {}, error: { code: 'user_already_exists', status: 422, message: 'User already registered' } });
    await expect(signUpForLeague({ email: 'a@b.co', password: 'secret1' })).resolves.toBe('emailTaken');
    supabase.auth.signUp.mockResolvedValueOnce({ data: { session: null, user: { id: 'u1', identities: [] } }, error: null });
    await expect(signUpForLeague({ email: 'a@b.co', password: 'secret1' })).resolves.toBe('emailTaken');
  });

  test('throttled resolves; anything else throws', async () => {
    supabase.auth.signUp.mockResolvedValueOnce({ data: {}, error: { status: 429, message: 'email rate limit exceeded' } });
    await expect(signUpForLeague({ email: 'a@b.co', password: 'secret1' })).resolves.toBe('throttled');
    const weak = { code: 'weak_password', status: 422, message: 'Password should be at least 6 characters' };
    supabase.auth.signUp.mockResolvedValueOnce({ data: {}, error: weak });
    await expect(signUpForLeague({ email: 'a@b.co', password: '123' })).rejects.toBe(weak);
  });
});
