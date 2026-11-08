import { renderHook, act } from '@testing-library/react-native';
import { useGameSyncStatus } from '../useRoundCards';

jest.mock('../../engine/store/replicator', () => ({
  getSyncStatus: jest.fn(() => 'idle'),
  subscribeSyncStatus: jest.fn(() => () => {}),
}));
jest.mock('../../engine/store/actions', () => ({}));
jest.mock('../../engine/store/roundState', () => ({}));
jest.mock('../../store/tournamentStore', () => {
  const subs = new Set();
  let status = 'idle';
  return {
    subscribeSyncStatus: jest.fn((fn) => { subs.add(fn); fn(status); return () => subs.delete(fn); }),
    __setSetup(next) { status = next; subs.forEach((fn) => fn(next)); },
  };
});

const { __setSetup } = require('../../store/tournamentStore');
const { getSyncStatus } = require('../../engine/store/replicator');

afterEach(() => act(() => __setSetup('idle')));

test('a stuck setup write shows on the dot even when the cards are settled', () => {
  const { result } = renderHook(() => useGameSyncStatus('tA'));
  expect(result.current).toBe('idle');
  act(() => __setSetup('error'));
  expect(result.current).toBe('error');
});

test("the game's own card status wins when it is worse", () => {
  getSyncStatus.mockReturnValue('error');
  const { result } = renderHook(() => useGameSyncStatus('tA'));
  expect(result.current).toBe('error');
  act(() => __setSetup('syncing'));
  expect(result.current).toBe('error');
});
