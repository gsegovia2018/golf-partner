// The swing's lifecycle, in one place. Pure (no React, no I/O).
//
// 1) The stored record (swingStore's index row `status`):
//
//      pending --partial--> pending     the first save of a run (pass 1): usable, not ready yet
//      error   --partial--> pending     a retried run got that far
//      pending --save-----> ready       the run's final save (pass 2 done, or kept from pass 1)
//      ready   --save-----> ready       an edit (marks, clubhead, view) re-saves the analysis
//      error   --save-----> ready
//      pending --upgrade--> pending     an older analysis re-run at the current schema keeps the
//      ready   --upgrade--> ready       status it had
//      pending --fail-----> error       the run failed before its first save (D12 code)
//      error   --fail-----> error
//      pending --cancel---> error       the golfer pressed Cancel ('cancelled', with Retry)
//      anything else: rejected (a ready swing never becomes failed or cancelled)
//
//    Leaving the screen is not an event: nothing is written, the row stays pending.
//
// 2) What the list shows for a row (recordPhase): pending splits on whether a run is going on
//    in this process right now. A pending row nobody is analysing (the app was killed, the
//    screen was left) is 'stopped' and opens into a new run.
//
//      pending + running -> analysing     pending, not running -> stopped
//      error -> error     ready -> marking (pass unfinished, D26) | done
//
// 3) The analysis run on the Results screen (runTransition):
//
//      loading    --start--> processing    a pending row
//      loading    --loaded-> ready         a ready row read from disk
//      loading    --failed-> error         an error row, or a row that cannot be read
//      processing --done---> ready         the run saved; the marking pass comes next
//      processing --failed-> error
//      processing --cancel-> cancelled
//      error | cancelled --start--> processing    Retry
//      ready      --loaded-> ready         a re-read after Edit marks
//      anything else: rejected (same state back)

import { markedFromMarks, passDone } from './markPass';

export const RECORD = Object.freeze({ PENDING: 'pending', READY: 'ready', ERROR: 'error' });

const RECORD_MOVES = Object.freeze({
  partial: { pending: 'pending', error: 'pending' },
  save: { pending: 'ready', ready: 'ready', error: 'ready' },
  upgrade: { pending: 'pending', ready: 'ready', error: 'ready' },
  fail: { pending: 'error', error: 'error' },
  cancel: { pending: 'error' },
});
export const RECORD_EVENTS = Object.freeze(Object.keys(RECORD_MOVES));

/** The record status after `event`, or the same status when the move is not allowed. */
export function recordTransition(status, event) {
  return RECORD_MOVES[event]?.[status] ?? status;
}

/** True when `event` moves (or keeps, by an allowed move) a record in `status`. */
export function recordAllows(status, event) {
  return RECORD_MOVES[event]?.[status] != null;
}

/**
 * Does this ready swing still owe its marking pass (D26)? `marks` (marks.json) is read only when
 * the row has no `marked` yet (a row from before D26); without either the answer is unknown: false.
 */
export function needsMarking(row, marks) {
  if (row?.status !== RECORD.READY) return false;
  const marked = row.marked ?? (marks !== undefined ? markedFromMarks(marks, row.view) : null);
  return !!marked && !passDone(marked);
}

export const ROW_PHASE = Object.freeze({
  ANALYSING: 'analysing', STOPPED: 'stopped', ERROR: 'error', MARKING: 'marking', DONE: 'done',
});

/** What the list shows for a row; `running`: an analysis of it is going on in this process. */
export function recordPhase(row, running = false) {
  if (row?.status === RECORD.PENDING) return running ? ROW_PHASE.ANALYSING : ROW_PHASE.STOPPED;
  if (row?.status === RECORD.ERROR) return ROW_PHASE.ERROR;
  return needsMarking(row) ? ROW_PHASE.MARKING : ROW_PHASE.DONE;
}

export const RUN = Object.freeze({
  LOADING: 'loading', PROCESSING: 'processing', READY: 'ready', ERROR: 'error', CANCELLED: 'cancelled',
});

const RUN_MOVES = Object.freeze({
  loading: { start: 'processing', loaded: 'ready', failed: 'error' },
  processing: { done: 'ready', failed: 'error', cancel: 'cancelled' },
  ready: { loaded: 'ready' },
  error: { start: 'processing' },
  cancelled: { start: 'processing' },
});

/** The Results run phase after `event`, or the same phase when the move is not allowed. */
export function runTransition(phase, event) {
  return RUN_MOVES[phase]?.[event] ?? phase;
}

/** The run ended where the golfer gets a Retry (or Record again): the error slot. */
export const runStopped = (phase) => phase === RUN.ERROR || phase === RUN.CANCELLED;
