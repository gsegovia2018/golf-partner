// The scorecard's Finish as one machine — driven by hooks/useScorecardFinish,
// read by ScorecardScreen. Pure: no React, no I/O.
//
//   idle ─start─▶ confirming ─confirm─▶ publishing ─published─▶ writing
//        ─written─▶ celebrating ─navigated─▶ done
//   idle ─start(confirmed)─▶ publishing            (official rounds skip the ask)
//   confirming ─cancel─▶ idle
//   publishing ─blocked─▶ conflicts ─resume─▶ publishing   (two cards disagree)
//   conflicts ─dismiss─▶ idle
//   publishing | writing ─fail─▶ failed
//   failed | done behave as idle for `start` (a retry; a finish after coming
//   back to the screen, as before).
// Any other event is rejected: transition returns the very same state, which
// is how a second run started from the same render (the conflicts sheet's
// primary and its auto-resume, a double tap) is turned away.

export const FINISH = Object.freeze({
  IDLE: 'idle',
  CONFIRMING: 'confirming',
  PUBLISHING: 'publishing',
  CONFLICTS: 'conflicts',
  WRITING: 'writing',
  CELEBRATING: 'celebrating',
  DONE: 'done',
  FAILED: 'failed',
});

const STARTABLE = new Set([FINISH.IDLE, FINISH.FAILED, FINISH.DONE]);

export function finishTransition(state, event) {
  switch (event?.type) {
    case 'start':
      if (!STARTABLE.has(state)) return state;
      return event.confirmed ? FINISH.PUBLISHING : FINISH.CONFIRMING;
    case 'confirm':
      return state === FINISH.CONFIRMING ? FINISH.PUBLISHING : state;
    case 'cancel':
      return state === FINISH.CONFIRMING ? FINISH.IDLE : state;
    case 'blocked':
      return state === FINISH.PUBLISHING ? FINISH.CONFLICTS : state;
    case 'resume':
      return state === FINISH.CONFLICTS ? FINISH.PUBLISHING : state;
    case 'dismiss':
      return state === FINISH.CONFLICTS ? FINISH.IDLE : state;
    case 'published':
      return state === FINISH.PUBLISHING ? FINISH.WRITING : state;
    case 'written':
      return state === FINISH.WRITING ? FINISH.CELEBRATING : state;
    case 'navigated':
      return state === FINISH.CELEBRATING ? FINISH.DONE : state;
    case 'fail':
      return state === FINISH.PUBLISHING || state === FINISH.WRITING ? FINISH.FAILED : state;
    default:
      return state;
  }
}

// The Finish button shows its spinner: something is being written.
export const isFinishBusy = (state) => state === FINISH.PUBLISHING
  || state === FINISH.WRITING || state === FINISH.CELEBRATING;

// The finish owns whatever navigation follows: the back listener steps aside
// and a watch write is refused (it would land behind the final publish).
export const finishOwnsNavigation = (state) => isFinishBusy(state) || state === FINISH.DONE;

// A finish is under way (or over): nothing else may open on top of it.
export const isFinishActive = (state) => state !== FINISH.IDLE && state !== FINISH.FAILED;

// The one overlay the scorecard shows over the card. The finish's own sheets
// win; a mid-round conflict prompt waits until the finish lets go.
//   'finishConfirm' | 'finishConflicts' | 'roundComplete' | 'holeConflict' | null
export function scorecardOverlay({ finish, holeConflict }) {
  if (finish === FINISH.CONFIRMING) return 'finishConfirm';
  if (finish === FINISH.CONFLICTS) return 'finishConflicts';
  if (finish === FINISH.CELEBRATING) return 'roundComplete';
  if (isFinishActive(finish)) return null;
  return holeConflict ? 'holeConflict' : null;
}
