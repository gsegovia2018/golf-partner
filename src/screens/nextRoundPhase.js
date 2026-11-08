// The Next Round screen's reveal ceremony, pure.
//
//   initial   ──start──────────▶ countdown   (3-2-1)
//   initial   ──skip───────────▶ reveal      (Skip: teams shown at once)
//   countdown ──countdownDone──▶ reveal      (the 3-2-1 ran out)
//   countdown ──skip───────────▶ reveal      (tap to skip)
//   reveal    ── anything ─────▶ reveal      (Re-shuffle replays the cards, not the phase)
//
// Any other event returns the same phase: a countdown that finishes after a
// skip is a rejected `countdownDone`, never a second reveal.
export const NEXT_ROUND_PHASE = Object.freeze({
  INITIAL: 'initial',
  COUNTDOWN: 'countdown',
  REVEAL: 'reveal',
});

const MOVES = {
  [NEXT_ROUND_PHASE.INITIAL]: { start: NEXT_ROUND_PHASE.COUNTDOWN, skip: NEXT_ROUND_PHASE.REVEAL },
  [NEXT_ROUND_PHASE.COUNTDOWN]: { countdownDone: NEXT_ROUND_PHASE.REVEAL, skip: NEXT_ROUND_PHASE.REVEAL },
  [NEXT_ROUND_PHASE.REVEAL]: {},
};

/**
 * @param {'initial'|'countdown'|'reveal'} phase
 * @param {'start'|'skip'|'countdownDone'} event
 * @returns {'initial'|'countdown'|'reveal'}
 */
export function nextRoundTransition(phase, event) {
  return MOVES[phase]?.[event] ?? phase;
}
