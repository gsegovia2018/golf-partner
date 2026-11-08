import { renderHook, act } from '@testing-library/react-native';
import useAutosave from '../useAutosave';

function deferred() {
  let resolve; let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

const flush = () => act(async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); });

test('debounces: only the last scheduled save runs', async () => {
  const { result } = renderHook(() => useAutosave({ delay: 400 }));
  const a = jest.fn(() => Promise.resolve());
  const b = jest.fn(() => Promise.resolve());
  act(() => { result.current.schedule(a); });
  expect(result.current.status).toBe('saving');
  act(() => { jest.advanceTimersByTime(200); result.current.schedule(b); });
  act(() => { jest.advanceTimersByTime(400); });
  await flush();
  expect(a).not.toHaveBeenCalled();
  expect(b).toHaveBeenCalledTimes(1);
  expect(result.current.status).toBe('saved');
});

test('saves are serialized: a later save starts only after the earlier one settles', async () => {
  const { result } = renderHook(() => useAutosave({ delay: 10 }));
  const first = deferred();
  const a = jest.fn(() => first.promise);
  const b = jest.fn(() => Promise.resolve());
  act(() => { result.current.schedule(a); jest.advanceTimersByTime(10); });
  await flush();
  expect(a).toHaveBeenCalled();
  act(() => { result.current.schedule(b); jest.advanceTimersByTime(10); });
  await flush();
  expect(b).not.toHaveBeenCalled();
  await act(async () => { first.resolve(); });
  await flush();
  expect(b).toHaveBeenCalled();
  expect(result.current.status).toBe('saved');
});

test('an older save failing after a newer one was scheduled does not set error', async () => {
  const { result } = renderHook(() => useAutosave({ delay: 10 }));
  const first = deferred();
  const second = deferred();
  const onError = jest.fn();
  act(() => { result.current.schedule(() => first.promise, { onError }); jest.advanceTimersByTime(10); });
  await flush();
  act(() => { result.current.schedule(() => second.promise, { onError }); jest.advanceTimersByTime(10); });
  await act(async () => { first.reject(new Error('old')); });
  await flush();
  expect(result.current.status).toBe('saving');
  expect(onError).not.toHaveBeenCalled();
  await act(async () => { second.resolve(); });
  await flush();
  expect(result.current.status).toBe('saved');
});

test('an older save finishing last does not flip a newer error to saved', async () => {
  const { result } = renderHook(() => useAutosave({ delay: 10 }));
  const first = deferred();
  act(() => { result.current.schedule(() => first.promise); jest.advanceTimersByTime(10); });
  await flush();
  act(() => { result.current.schedule(() => false); });
  await act(async () => { first.resolve(); });
  await flush();
  expect(result.current.status).toBe('saving');
  act(() => { jest.advanceTimersByTime(10); });
  await flush();
  expect(result.current.status).toBe('error');
});

test('the latest save failing sets error and reports it', async () => {
  const { result } = renderHook(() => useAutosave({ delay: 10 }));
  const onError = jest.fn();
  const err = new Error('nope');
  act(() => { result.current.schedule(() => Promise.reject(err), { onError }); jest.advanceTimersByTime(10); });
  await flush();
  expect(result.current.status).toBe('error');
  expect(onError).toHaveBeenCalledWith(err);
});

test('a save returning false is an error without onError', async () => {
  const { result } = renderHook(() => useAutosave({ delay: 10 }));
  const onError = jest.fn();
  act(() => { result.current.schedule(() => false, { onError }); jest.advanceTimersByTime(10); });
  await flush();
  expect(result.current.status).toBe('error');
  expect(onError).not.toHaveBeenCalled();
});

test('unmount drops a pending save by default', async () => {
  const { result, unmount } = renderHook(() => useAutosave({ delay: 10 }));
  const save = jest.fn(() => Promise.resolve());
  act(() => { result.current.schedule(save); });
  unmount();
  jest.advanceTimersByTime(50);
  await Promise.resolve();
  expect(save).not.toHaveBeenCalled();
});

test('flushOnUnmount sends a pending save at once', async () => {
  const { result, unmount } = renderHook(() => useAutosave({ delay: 10, flushOnUnmount: true }));
  const save = jest.fn(() => Promise.resolve());
  act(() => { result.current.schedule(save); });
  unmount();
  for (let i = 0; i < 5; i++) await Promise.resolve();
  expect(save).toHaveBeenCalledTimes(1);
});
