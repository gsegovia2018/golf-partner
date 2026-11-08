import NetInfo from '@react-native-community/netinfo';
import { AppState } from 'react-native';
import {
  listQueue, getQueueEntry, updateQueueEntry, removeQueueEntry,
} from '../store/mediaQueue';
import { transition, nextWakeAt } from '../store/mediaQueueLifecycle';
import { processUpload } from './mediaUpload';

let _running = false;
let _dirty = false;
let _started = false;
let _scheduled = null;

// Re-entrant: if drain() is invoked while a drain is already in flight (e.g.
// a new photo is attached mid-drain, or a NetInfo/AppState event fires
// during an upload), it doesn't start a second overlapping pass over the
// queue — it flags the running pass to loop again once the current queue
// snapshot finishes, so a newly attached entry isn't stranded `pending`
// until the next external event kicks the worker.
// Every status change goes through mediaQueueLifecycle's transition().
async function drain() {
  if (_running) {
    _dirty = true;
    return;
  }
  _running = true;
  try {
    do {
      _dirty = false;
      const queue = await listQueue();
      const now = Date.now();
      for (const entry of queue) {
        // Per-entry backoff gate: an entry whose retry isn't due yet is
        // rejected, so a NetInfo/AppState event doesn't retry every failed
        // entry at once (retry storm). The `schedule()` timer below is what
        // actually drives the retry once nextAttemptAt elapses.
        const started = transition(entry, { type: 'start', now });
        if (started === entry) continue;
        try {
          await updateQueueEntry(entry.id, { status: started.status });
          // Deleting a queued photo (MediaLightbox) only drops its entry;
          // processUpload asks this before and after inserting the row, so a
          // photo deleted mid-upload doesn't come back.
          await processUpload(entry, {
            isCancelled: async () => !(await getQueueEntry(entry.id)),
          });
          await removeQueueEntry(entry.id);
        } catch (err) {
          const failed = transition(started, { type: 'fail', now: Date.now(), error: err });
          await updateQueueEntry(entry.id, {
            status: failed.status,
            attempts: failed.attempts,
            lastError: failed.lastError,
            nextAttemptAt: failed.nextAttemptAt,
          });
        }
      }
    } while (_dirty);
    schedule(nextWakeAt(await listQueue()));
  } finally {
    _running = false;
  }
}

// One timer, for the earliest pending retry across the whole queue (a later
// failure with a longer backoff must not push back an entry due sooner).
function schedule(at) {
  if (_scheduled) clearTimeout(_scheduled);
  _scheduled = null;
  if (at == null) return;
  _scheduled = setTimeout(() => { _scheduled = null; drain(); }, Math.max(0, at - Date.now()));
}

export function kickUploadWorker() {
  return drain();
}

export function startUploadWorker() {
  if (_started) return;
  _started = true;

  drain();

  NetInfo.addEventListener((state) => {
    if (state.isConnected) drain();
  });

  AppState.addEventListener('change', (next) => {
    if (next === 'active') drain();
  });
}
