import { useEffect, useRef, useState } from 'react';
import { clampStepIndex, wizardMove } from '../screens/setupWizard';

// Step navigation for the setup wizards (New game / League / Official).
//
//   step i ──next──▶ step i+1          (last step: next ──▶ finishing)
//   step i ──back──▶ step i-1          (first step: back ──▶ onExit)
//   step i ──goTo(key)──▶ that step
//   finishing ──onFinish settles──▶ the step it started from
//   finishing ──back / next / goTo / a second finish──▶ ignored
//
// The moves are the pure wizardMove (setupWizard.js); the step is clamped
// to the active list on every render. `finishing` is guarded by a ref, so a
// double tap on Create can't start onFinish twice, and Back is dead while it
// runs (the screen must not move away from the Review it is creating from).
export default function useWizard({ steps, initial = 0, onFinish, onExit }) {
  const [rawStep, setRawStep] = useState(initial);
  const [finishing, setFinishing] = useState(false);
  const finishingRef = useRef(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const step = clampStepIndex(rawStep, steps.length);
  const stepKey = steps[step];

  async function finish() {
    if (finishingRef.current) return;
    finishingRef.current = true;
    setFinishing(true);
    try {
      await onFinish?.();
    } finally {
      finishingRef.current = false;
      if (mountedRef.current) setFinishing(false);
    }
  }

  function move(m) {
    if (finishingRef.current) return undefined;
    const result = wizardMove(rawStep, steps, m);
    if (result.exit) { onExit?.(); return undefined; }
    if (result.finish) return finish();
    setRawStep(result.index);
    return undefined;
  }

  return {
    step,
    stepKey,
    isFirst: step === 0,
    isLast: step === steps.length - 1,
    finishing,
    back: () => move({ type: 'back' }),
    next: () => move({ type: 'next' }),
    goTo: (key) => move({ type: 'goTo', key }),
  };
}
