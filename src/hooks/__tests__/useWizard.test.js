import { renderHook, act } from '@testing-library/react-native';
import useWizard from '../useWizard';

function deferred() {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
}

const steps = ['a', 'b', 'review'];

test('next / back / goTo move through the steps; back on the first step exits', () => {
  const onExit = jest.fn();
  const { result } = renderHook(() => useWizard({ steps, onExit }));
  expect(result.current.stepKey).toBe('a');
  expect(result.current.isFirst).toBe(true);
  act(() => { result.current.next(); });
  expect(result.current.stepKey).toBe('b');
  act(() => { result.current.goTo('review'); });
  expect(result.current.isLast).toBe(true);
  act(() => { result.current.back(); });
  act(() => { result.current.back(); });
  expect(result.current.step).toBe(0);
  act(() => { result.current.back(); });
  expect(onExit).toHaveBeenCalledTimes(1);
});

test('the step is clamped when the list shrinks, and Back still works from there', () => {
  const { result, rerender } = renderHook(({ s }) => useWizard({ steps: s, initial: 2 }), {
    initialProps: { s: steps },
  });
  rerender({ s: ['a', 'review'] });
  expect(result.current.step).toBe(1);
  act(() => { result.current.back(); });
  expect(result.current.stepKey).toBe('a');
});

test('next on the last step finishes once; a double tap and Back are ignored while finishing', async () => {
  const d = deferred();
  const onFinish = jest.fn(() => d.promise);
  const onExit = jest.fn();
  const { result } = renderHook(() => useWizard({ steps, initial: 2, onFinish, onExit }));
  act(() => { result.current.next(); result.current.next(); });
  expect(onFinish).toHaveBeenCalledTimes(1);
  expect(result.current.finishing).toBe(true);
  act(() => { result.current.back(); result.current.goTo('a'); });
  expect(result.current.stepKey).toBe('review');
  await act(async () => { d.resolve(); await d.promise; });
  expect(result.current.finishing).toBe(false);
  act(() => { result.current.back(); });
  expect(result.current.stepKey).toBe('b');
});

test('a failed finish releases the guard', async () => {
  const onFinish = jest.fn().mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce();
  const { result } = renderHook(() => useWizard({ steps, initial: 2, onFinish }));
  await act(async () => { await result.current.next().catch(() => {}); });
  expect(result.current.finishing).toBe(false);
  await act(async () => { await result.current.next(); });
  expect(onFinish).toHaveBeenCalledTimes(2);
});
