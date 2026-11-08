// The worker against the real (AsyncStorage-backed) queue: retry timing,
// failed entries, and a delete while the upload is in flight.
jest.mock('../mediaUpload', () => ({
  processUpload: jest.fn(),
}));

const { processUpload } = require('../mediaUpload');
const {
  enqueueMedia, listQueue, updateQueueEntry, removeQueueEntry, clearQueue,
} = require('../../store/mediaQueue');
const { kickUploadWorker } = require('../uploadWorker');

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('uploadWorker lifecycle', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    await clearQueue();
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  test('the retry timer fires for the EARLIEST due entry, not the last failure', async () => {
    // `soon` fails first (short backoff), `late` fails last (5 min). The old
    // timer kept only the last failure's delay, so `soon` waited 5 minutes.
    await enqueueMedia({ id: 'soon', tournamentId: 't', roundId: 'r', kind: 'photo' });
    await enqueueMedia({ id: 'late', tournamentId: 't', roundId: 'r', kind: 'photo' });
    await updateQueueEntry('late', { attempts: 3 });
    processUpload.mockRejectedValue(new Error('offline'));

    await kickUploadWorker();
    const after = await listQueue();
    const soon = after.find((e) => e.id === 'soon');
    expect(soon.status).toBe('pending');

    processUpload.mockClear();
    processUpload.mockResolvedValue();
    jest.advanceTimersByTime(soon.nextAttemptAt - Date.now() + 10);
    await flush(); await flush(); await flush();

    expect(processUpload).toHaveBeenCalledWith(expect.objectContaining({ id: 'soon' }), expect.anything());
  });

  test('a failed entry is retried by the next trigger once its capped backoff passed', async () => {
    await enqueueMedia({ id: 'f', tournamentId: 't', roundId: 'r', kind: 'photo' });
    await updateQueueEntry('f', { status: 'failed', attempts: 5, nextAttemptAt: Date.now() - 1 });
    processUpload.mockResolvedValue();

    await kickUploadWorker();

    expect(processUpload).toHaveBeenCalledTimes(1);
    expect(await listQueue()).toEqual([]);
  });

  test('the worker tells processUpload when the entry was deleted mid-upload', async () => {
    await enqueueMedia({ id: 'd', tournamentId: 't', roundId: 'r', kind: 'photo' });
    let cancelledSeen;
    processUpload.mockImplementation(async (entry, { isCancelled }) => {
      expect(await isCancelled()).toBe(false);
      await removeQueueEntry(entry.id); // the lightbox's Delete
      cancelledSeen = await isCancelled();
    });

    await kickUploadWorker();

    expect(cancelledSeen).toBe(true);
  });
});
