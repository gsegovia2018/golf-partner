import { getPublicLeagueBoard, getPendingLeagueBoard, PublicBoardError } from '../publicLeagueBoardStore';
import { supabase } from '../../lib/supabase';

jest.mock('../../lib/supabase', () => ({ supabase: { rpc: jest.fn() } }));

const BOARD = { league: { name: 'Mulligan' }, members: [], cards: [] };

beforeEach(() => jest.clearAllMocks());

describe('publicLeagueBoardStore', () => {
  test('the public board by token; null without one', async () => {
    supabase.rpc.mockResolvedValue({ data: BOARD, error: null });
    await expect(getPublicLeagueBoard('tok')).resolves.toBe(BOARD);
    expect(supabase.rpc).toHaveBeenCalledWith('get_public_league_board', { p_token: 'tok' });
    await expect(getPublicLeagueBoard('')).resolves.toBeNull();
  });

  test('the pending board by invite code, same payload', async () => {
    supabase.rpc.mockResolvedValue({ data: BOARD, error: null });
    await expect(getPendingLeagueBoard('ABCD2345')).resolves.toBe(BOARD);
    expect(supabase.rpc).toHaveBeenCalledWith('get_pending_league_board', { p_code: 'ABCD2345' });
    await expect(getPendingLeagueBoard(null)).resolves.toBeNull();
  });

  test('no pending request is a 42501 PublicBoardError; a network failure is offline', async () => {
    supabase.rpc.mockResolvedValueOnce({ data: null, error: { code: '42501', message: 'You are not in this league.' } });
    const err = await getPendingLeagueBoard('ABCD2345').catch((e) => e);
    expect(err).toBeInstanceOf(PublicBoardError);
    expect(err).toMatchObject({ code: '42501', offline: false, message: 'You are not in this league.' });
    supabase.rpc.mockRejectedValueOnce(new Error('Failed to fetch'));
    await expect(getPendingLeagueBoard('ABCD2345')).rejects.toMatchObject({ offline: true });
  });
});
