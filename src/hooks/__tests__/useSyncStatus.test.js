import { renderHook, act } from '@testing-library/react-native';
import { useSyncStatus } from '../useRoundCards';
import { getSyncStatus, subscribeSyncStatus } from '../../engine/store/replicator';

jest.mock('../../engine/store/replicator', () => {
  const status = { all: 'idle', byTid: {} };
  const subs = new Set();
  return {
    getSyncStatus: jest.fn((tid) => (tid == null ? status.all : status.byTid[tid] ?? 'idle')),
    subscribeSyncStatus: jest.fn((cb, tid) => {
      const entry = { cb, tid };
      subs.add(entry);
      return () => subs.delete(entry);
    }),
    __set(all, byTid) {
      status.all = all;
      status.byTid = byTid;
      for (const { cb, tid } of subs) cb(tid == null ? all : byTid[tid] ?? 'idle');
    },
  };
});
jest.mock('../../engine/store/actions', () => ({}));
jest.mock('../../engine/store/roundState', () => ({}));

const { __set } = require('../../engine/store/replicator');

afterEach(() => act(() => __set('idle', {})));

test('without a tid it follows the app-wide status', () => {
  const { result } = renderHook(() => useSyncStatus());
  act(() => __set('error', { tA: 'error' }));
  expect(result.current).toBe('error');
  expect(subscribeSyncStatus).toHaveBeenCalledWith(expect.any(Function), null);
});

test("with a tid it shows that game's status, not another game's failure", () => {
  const { result } = renderHook(() => useSyncStatus('tB'));
  act(() => __set('error', { tA: 'error' }));
  expect(result.current).toBe('idle');
  act(() => __set('error', { tA: 'error', tB: 'pending' }));
  expect(result.current).toBe('pending');
  expect(getSyncStatus).toHaveBeenCalledWith('tB');
});
