import { renderHook, act } from '@testing-library/react-native';
import useAsyncAction from '../useAsyncAction';

function deferred() {
  let resolve; let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

test('a second run while the first is in flight is ignored and shares its promise', async () => {
  const d = deferred();
  const fn = jest.fn(() => d.promise);
  const { result } = renderHook(() => useAsyncAction(fn));
  let p1; let p2;
  act(() => { p1 = result.current.run('x'); p2 = result.current.run('y'); });
  expect(p2).toBe(p1);
  expect(fn).toHaveBeenCalledTimes(1);
  expect(fn).toHaveBeenCalledWith('x');
  expect(result.current.busy).toBe(true);
  await act(async () => { d.resolve(7); await p1; });
  expect(await p1).toEqual({ ok: true, value: 7 });
  expect(result.current.busy).toBe(false);
});

test('runs again once settled', async () => {
  const fn = jest.fn(() => Promise.resolve(1));
  const { result } = renderHook(() => useAsyncAction(fn));
  await act(async () => { await result.current.run(); });
  await act(async () => { await result.current.run(); });
  expect(fn).toHaveBeenCalledTimes(2);
});

test('a throw resolves { ok: false } and sets error; reset and the next run clear it', async () => {
  const boom = new Error('boom');
  const fn = jest.fn().mockRejectedValueOnce(boom).mockResolvedValueOnce('fine');
  const { result } = renderHook(() => useAsyncAction(fn));
  let out;
  await act(async () => { out = await result.current.run(); });
  expect(out).toEqual({ ok: false, error: boom });
  expect(result.current.error).toBe(boom);
  act(() => result.current.reset());
  expect(result.current.error).toBe(null);
  await act(async () => { out = await result.current.run(); });
  expect(out).toEqual({ ok: true, value: 'fine' });
});

test('nothing is set after unmount', async () => {
  const d = deferred();
  const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
  const { result, unmount } = renderHook(() => useAsyncAction(() => d.promise));
  let p;
  act(() => { p = result.current.run(); });
  unmount();
  d.reject(new Error('late'));
  expect(await p).toMatchObject({ ok: false });
  expect(spy).not.toHaveBeenCalled();
  spy.mockRestore();
});
