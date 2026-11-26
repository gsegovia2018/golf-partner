import { renderHook, act } from '@testing-library/react-native';
import useLeagueJoin, { leagueJoinFailure } from '../useLeagueJoin';

jest.mock('../../store/leagueStore', () => ({ joinLeague: jest.fn() }));
jest.mock('../../lib/guestAccount', () => {
  const actual = jest.requireActual('../../lib/guestAccount');
  return { ...actual, attachEmailToGuest: jest.fn() };
});

const { joinLeague } = require('../../store/leagueStore');
const { attachEmailToGuest } = require('../../lib/guestAccount');

beforeEach(() => {
  jest.clearAllMocks();
  joinLeague.mockResolvedValue({ leagueId: 'L1' });
  attachEmailToGuest.mockResolvedValue('sent');
});

describe('leagueJoinFailure', () => {
  test('names a spot someone else claimed', () => {
    expect(leagueJoinFailure(new Error('Someone already joined as Ana.')).takenSpot).toBe('Ana');
  });
  test('other errors have no spot', () => {
    expect(leagueJoinFailure(new Error('boom')).takenSpot).toBeNull();
  });
});

test('prepare, email, then join; joined keeps the guard', async () => {
  const order = [];
  const { result } = renderHook(() => useLeagueJoin('CODE'));
  let res;
  await act(async () => {
    res = await result.current.join({
      prepare: async () => { order.push('prepare'); },
      email: 'a@b.c',
      name: 'Ana',
      onEmailAttached: () => order.push('email'),
      handicap: 12,
      extra: ['Ana'],
    });
  });
  expect(order).toEqual(['prepare', 'email']);
  expect(joinLeague).toHaveBeenCalledWith('CODE', 12, 'Ana');
  expect(res).toEqual({ status: 'joined', leagueId: 'L1' });
  expect(result.current.isJoining()).toBe(true);
  let again;
  await act(async () => { again = await result.current.join({ handicap: 1 }); });
  expect(again).toEqual({ status: 'busy' });
});

test('a pending answer is "requested", not joined, and releases the guard', async () => {
  joinLeague.mockResolvedValueOnce({ leagueId: 'L1', pending: true, requestId: 'R1', kind: 'reclaim' });
  const { result } = renderHook(() => useLeagueJoin('CODE'));
  let res;
  await act(async () => { res = await result.current.join({ handicap: 12, extra: [null, 'I1'] }); });
  expect(res).toEqual({ status: 'requested', leagueId: 'L1', requestId: 'R1', kind: 'reclaim' });
  expect(result.current.isJoining()).toBe(false);
  joinLeague.mockResolvedValueOnce({ leagueId: 'L1', pending: false, requestId: null, kind: null });
  await act(async () => { res = await result.current.join({ handicap: 12 }); });
  expect(res).toEqual({ status: 'joined', leagueId: 'L1' });
});

test('a second join while one runs is ignored', async () => {
  let finish;
  joinLeague.mockReturnValueOnce(new Promise((r) => { finish = r; }));
  const { result } = renderHook(() => useLeagueJoin('CODE'));
  let first; let second;
  act(() => { first = result.current.join({ handicap: 1 }); });
  await act(async () => { second = await result.current.join({ handicap: 1 }); });
  expect(second).toEqual({ status: 'busy' });
  await act(async () => { finish({ leagueId: 'L1' }); await first; });
  expect(joinLeague).toHaveBeenCalledTimes(1);
});

test('email taken and failures release the guard', async () => {
  attachEmailToGuest.mockRejectedValueOnce(Object.assign(new Error('taken'), { code: 'email_exists', status: 422 }));
  joinLeague.mockRejectedValueOnce(new Error('Someone already joined as Ana.'));
  const { result } = renderHook(() => useLeagueJoin('CODE'));
  let res;
  await act(async () => { res = await result.current.join({ email: 'a@b.c', handicap: 1 }); });
  expect(res).toEqual({ status: 'emailTaken' });
  expect(joinLeague).not.toHaveBeenCalled();
  await act(async () => { res = await result.current.join({ handicap: 1 }); });
  expect(res).toMatchObject({ status: 'failed', takenSpot: 'Ana' });
  expect(result.current.isJoining()).toBe(false);
});
