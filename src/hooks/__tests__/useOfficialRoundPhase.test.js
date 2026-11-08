import { act, renderHook, waitFor } from '@testing-library/react-native';
import { useOfficialRound } from '../useOfficialRound';

// The official scorecard writes only while the round is live and the party
// open. A queued write the server refuses for a closed round ("party locked",
// P0001) used to keep its optimistic value forever; it is now reverted.

const mockServer = { state: null };
const mockFailureSubs = new Set();

jest.mock('../../store/officialStore', () => ({
  getRoundState: jest.fn(() => Promise.resolve(mockServer.state)),
  submitScore: jest.fn(() => Promise.resolve()),
}));

jest.mock('../../store/tournamentStore', () => ({
  subscribeSyncFailures: (fn) => { mockFailureSubs.add(fn); return () => mockFailureSubs.delete(fn); },
}));

const ME = 'me-1';
const state = (over = {}) => ({
  party_id: 'p1',
  party_locked: false,
  my_roster_id: ME,
  round: { id: 'r1', status: 'live' },
  members: [{ roster_id: ME, seat: 1, marks_roster_id: null }],
  scores: [],
  attestations: [],
  ...over,
});

async function mount() {
  const hook = renderHook(() => useOfficialRound({ token: 'tok', roundId: 'r1' }));
  await waitFor(() => expect(hook.result.current.loading).toBe(false));
  return hook;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockFailureSubs.clear();
  mockServer.state = state();
});

describe('useOfficialRound canScore', () => {
  test('live round, open party, not attested → can score', async () => {
    const { result } = await mount();
    expect(result.current.canScore).toBe(true);
  });

  test.each([
    ['setup round', { round: { id: 'r1', status: 'setup' } }],
    ['locked round', { round: { id: 'r1', status: 'locked' } }],
    ['locked party', { party_locked: true }],
    ['attested', { attestations: [ME] }],
  ])('%s → cannot score, and setScore writes nothing', async (_label, over) => {
    mockServer.state = state(over);
    const { result } = await mount();
    expect(result.current.canScore).toBe(false);
    await act(() => result.current.setScore(ME, 1, 4, 'self'));
    const { submitScore } = require('../../store/officialStore');
    expect(submitScore).not.toHaveBeenCalled();
    expect(result.current.scores).toEqual([]);
  });
});

describe('a write the server refused for a closed party', () => {
  test('is reverted and the round refetched', async () => {
    const { result } = await mount();
    await act(() => result.current.setScore(ME, 1, 4, 'self'));
    expect(result.current.scores).toEqual([{ hole: 1, subject_roster_id: ME, source: 'self', strokes: 4 }]);

    // Meanwhile the admin force-finalised the party; the queued write is refused.
    mockServer.state = state({ party_locked: true });
    const { getRoundState } = require('../../store/officialStore');
    const before = getRoundState.mock.calls.length;
    await act(async () => {
      mockFailureSubs.forEach((fn) => fn({ library: [{
        id: 'q1',
        mutation: { type: 'rpc.call', fn: 'submit_score', args: {
          p_token: 'tok', p_round_id: 'r1', p_hole: 1, p_subject: ME, p_source: 'self', p_strokes: 4,
        } },
        error: { code: 'P0001', message: 'party locked' },
      }] }));
    });

    await waitFor(() => expect(result.current.scores).toEqual([]));
    expect(getRoundState.mock.calls.length).toBeGreaterThan(before);
    expect(result.current.canScore).toBe(false);
  });
});
