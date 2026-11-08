import React from 'react';
import { render, fireEvent, waitFor, act } from '@testing-library/react-native';
import { Platform } from 'react-native';
import { ThemeProvider } from '../../theme/ThemeContext';
import ScorecardScreen from '../ScorecardScreen';

// publishHole resolves async, and its rejection opens the ConflictWizardSheet
// (which itself mounts a BottomSheet and resets several bits of state in a
// useEffect keyed on `visible`); flush those chained promises (inside act)
// so the follow-up setState calls don't land outside act().
const flush = () => act(() => new Promise((resolve) => setImmediate(resolve)));

// The screen uses useFocusEffect for its cross-device live pull; run the effect
// on mount (and its cleanup on unmount) without needing a NavigationContainer.
jest.mock('@react-navigation/native', () => ({
  useFocusEffect: (cb) => {
    const ReactModule = require('react');
    ReactModule.useEffect(() => cb(), [cb]);
  },
  useIsFocused: () => true,
  CommonActions: { reset: (state) => ({ type: 'RESET', payload: state }) },
}));

let mockOfficialRoundState;
let mockHoleViewProps = null;
let mockSyncedListener = null;

jest.mock('../../hooks/useGpsDistances', () => ({
  useGpsDistances: () => ({
    hasMap: true, permissionGranted: true, fixState: 'ok', distances: null, source: null, available: false,
  }),
}));
jest.mock('../../hooks/useRoundTracking', () => ({ useRoundTracking: jest.fn() }));

const mockPlayers = [
  { id: 'p1', name: 'Noé' },
  { id: 'p2', name: 'Alex' },
];

const mockTournament = {
  id: 't1',
  kind: 'game',
  currentRound: 0,
  meId: 'p1',
  settings: { scoringMode: 'stableford' },
  players: mockPlayers,
  rounds: [{
    id: 'r1',
    courseName: 'Neguri',
    holes: [
      { number: 1, par: 4, strokeIndex: 1 },
      { number: 2, par: 4, strokeIndex: 2 },
    ],
    scores: {},
    shotDetails: {},
    notes: {},
    pairs: [[mockPlayers[0]], [mockPlayers[1]]],
  }],
};

// The card engine is exercised in src/engine/**; here it is mocked so the
// screen's own wiring is what the test observes.
const mockCardActions = {
  setDraftEntry: jest.fn(() => Promise.resolve()),
  setDraftShot: jest.fn(() => Promise.resolve()),
  publishHole: jest.fn(() => Promise.resolve(true)),
  resolve: jest.fn(() => Promise.resolve()),
  identify: jest.fn(() => Promise.resolve()),
};

let mockCardState = {
  myAuthorId: 'dev-me',
  cardsByAuthor: {},
  resolutions: {},
  draft: {},
  pending: { cards: false, resolutions: false },
  lastPulledAt: null,
  loaded: true,
};

jest.mock('../../hooks/useRoundCards', () => ({
  useRoundCards: () => ({ state: mockCardState, actions: mockCardActions }),
  useSyncStatus: () => 'idle',
  useGameSyncStatus: () => 'idle',
}));

jest.mock('../../engine/store/roundState', () => ({
  getRoundState: () => mockCardState,
}));

jest.mock('../../engine/store/replicator', () => ({
  closeLive: jest.fn(),
  getLastError: jest.fn(() => null),
  onSynced: jest.fn((cb) => { mockSyncedListener = cb; return jest.fn(); }),
  openLive: jest.fn(),
  pull: jest.fn(() => Promise.resolve(true)),
  reconnect: jest.fn(() => Promise.resolve('t1')),
  schedulePush: jest.fn(),
}));

jest.mock('@expo/vector-icons', () => ({
  Feather: 'Feather',
}));

jest.mock('expo-screen-orientation', () => ({
  lockAsync: jest.fn(() => Promise.resolve()),
  unlockAsync: jest.fn(() => Promise.resolve()),
  OrientationLock: {
    PORTRAIT_UP: 'PORTRAIT_UP',
  },
}));

jest.mock('../../components/scorecard/HoleView', () => {
  const React = require('react');
  const { Text, TouchableOpacity, View } = require('react-native');
  return {
    HoleView: ({ onSetScore, onNext, onGoToHole, onFinish, currentHole, finishBusy }) => {
      mockHoleViewProps = { onFinish, finishBusy };
      return (
      <View>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Score plus"
          onPress={() => onSetScore('p1', 1, '4')}
        >
          <Text>Score plus</Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Score plus p2"
          onPress={() => onSetScore('p2', 1, '4')}
        >
          <Text>Score plus p2</Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Next hole"
          onPress={onNext}
        >
          <Text>Next hole</Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Swipe to hole 2"
          onPress={() => onGoToHole(2)}
        >
          <Text>Swipe to hole 2</Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Swipe to hole 1"
          onPress={() => onGoToHole(1)}
        >
          <Text>Swipe to hole 1</Text>
        </TouchableOpacity>
        <TouchableOpacity
          accessibilityRole="button"
          accessibilityLabel="Finish round"
          onPress={onFinish}
        >
          <Text>Finish round</Text>
        </TouchableOpacity>
        <Text accessibilityLabel="Current hole">{String(currentHole)}</Text>
      </View>
      );
    },
  };
});

jest.mock('../../components/scorecard/GridView', () => ({
  ...jest.requireActual('../../components/scorecard/GridView'),
  GridView: () => null,
}));

jest.mock('../../components/MediaLightbox', () => () => null);
jest.mock('../../components/AttachMediaSheet', () => () => null);
jest.mock('../../components/CaptureMenuSheet', () => () => null);
jest.mock('../../components/SyncStatusSheet', () => () => null);
jest.mock('../../components/ScoringModeChangeSheet', () => () => null);

jest.mock('../../hooks/useRoundMedia', () => ({
  useRoundMedia: () => ({ items: [] }),
}));

jest.mock('../../hooks/useOfficialRound', () => ({
  useOfficialRound: () => mockOfficialRoundState,
}));

jest.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: null }),
}));

jest.mock('../../store/tournamentStore', () => ({
  loadTournament: jest.fn(() => Promise.resolve(mockTournament)),
  subscribeTournamentChanges: jest.fn(() => jest.fn()),
  calcBestWorstBall: jest.fn(() => null),
  DEFAULT_SETTINGS: { scoringMode: 'stableford' },
  roundPairClinched: jest.fn(() => null),
  setScoringModeRoundPatches: jest.fn(() => ({ patches: [] })),
  isRoundComplete: jest.fn(() => false),
  isTournamentFinished: jest.fn(() => false),
  subscribeSyncStatus: jest.fn(() => jest.fn()),
  getActiveTournamentSnapshot: jest.fn(() => mockTournament),
  getTournament: jest.fn(() => Promise.resolve(mockTournament)),
  getTournamentSnapshot: jest.fn(() => mockTournament),
  readLocal: jest.fn(() => Promise.resolve(mockTournament)),
}));

jest.mock('../../store/mutate', () => {
  const actual = jest.requireActual('../../store/mutate');
  return { ...actual, mutate: jest.fn(actual.mutate) };
});

jest.mock('../../store/syncWorker', () => ({
  scheduleSync: jest.fn(),
  syncNow: jest.fn(() => Promise.resolve()),
  syncSettled: jest.fn(() => Promise.resolve()),
  retrySync: jest.fn(),
}));

jest.mock('../../store/libraryStore', () => ({
  getCachedPlayers: jest.fn(() => Promise.resolve([])),
  fetchPlayers: jest.fn(() => Promise.resolve([])),
}));

jest.mock('../../store/notificationStore', () => ({
  notifyRoundFinished: jest.fn(() => Promise.resolve()),
}));

jest.mock('../../store/officialScoring', () => ({
  cardDiscrepancyHoles: jest.fn(() => []),
  officialHolesFromCourse: jest.fn(() => []),
}));

jest.mock('../../store/officialLeaderboard', () => ({
  buildLeaderboard: jest.fn(() => []),
}));

jest.mock('../../store/officialStore', () => ({
  attestCard: jest.fn(() => Promise.resolve()),
}));

jest.mock('../../lib/mediaCapture', () => ({
  pickMedia: jest.fn(() => Promise.resolve(null)),
  attachMedia: jest.fn(() => Promise.resolve()),
}));

// The finish flow (useScorecardFinish / scorecardFinish.js): one run at a
// time, no sheet over its sheets, no timer outliving the screen; and the
// round's phase (gamePhase.js) decides when the live services stop.
const EMPTY_CARDS = {
  myAuthorId: 'dev-me',
  cardsByAuthor: {},
  resolutions: {},
  draft: {},
  pending: { cards: false, resolutions: false },
  lastPulledAt: null,
  loaded: true,
};

// Hole 1: I published 5 for p1, another phone published 4.
const DISAGREEING_CARDS = {
  ...EMPTY_CARDS,
  cardsByAuthor: {
    'dev-me': {
      scorer: { playerId: 'p1', userId: null },
      holes: { 1: { v: 1, ts: 1000, entries: { p1: 5 } } },
    },
    'dev-peer': {
      scorer: { playerId: 'p2', userId: null },
      holes: { 1: { v: 1, ts: 2000, entries: { p1: 4 } } },
    },
  },
};

describe('ScorecardScreen finish flow', () => {
  const originalWindow = global.window;
  const originalPlatformOS = Platform.OS;
  const navigation = {
    canGoBack: jest.fn(() => true),
    goBack: jest.fn(),
    navigate: jest.fn(),
    dispatch: jest.fn(),
    addListener: jest.fn(() => jest.fn()),
  };
  const route = { params: { roundIndex: 0 } };
  const wrap = (ui) => <ThemeProvider>{ui}</ThemeProvider>;

  beforeEach(() => {
    jest.clearAllMocks();
    mockHoleViewProps = null;
    mockSyncedListener = null;
    // Writes stay in memory: the setup blob is applied, never persisted.
    const { mutate, applyToTournament } = require('../../store/mutate');
    mutate.mockImplementation(async (t, m) => {
      const next = JSON.parse(JSON.stringify(t));
      applyToTournament(next, m);
      return next;
    });
    mockCardState = EMPTY_CARDS;
    mockOfficialRoundState = {
      loading: false,
      error: null,
      round: null,
      members: [],
      scores: [],
      myRosterId: null,
      refresh: jest.fn(),
      setScore: jest.fn(),
      hasAttested: false,
      editableSource: jest.fn(() => null),
    };
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      get: () => 'web',
    });
    global.window = { ...(originalWindow ?? {}), alert: jest.fn() };
  });

  afterEach(() => {
    Object.defineProperty(Platform, 'OS', {
      configurable: true,
      get: () => originalPlatformOS,
    });
    global.window = originalWindow;
  });

  test('two finish runs started in the same frame publish and finish once', async () => {
    const { mutate } = require('../../store/mutate');
    const { findByLabelText } = render(wrap(<ScorecardScreen navigation={navigation} route={route} />));
    await findByLabelText('Finish round');
    // The conflicts sheet's primary and its auto-resume effect both re-enter
    // with `confirmed` set, from the same render.
    const { onFinish } = mockHoleViewProps;
    await act(async () => {
      onFinish({ confirmed: true });
      onFinish({ confirmed: true });
    });
    await waitFor(() => expect(navigation.dispatch).toHaveBeenCalled(), { timeout: 3000 });
    expect(mockCardActions.publishHole).toHaveBeenCalledTimes(1);
    expect(mutate.mock.calls.filter(([, m]) => m.type === 'tournament.setFinished')).toHaveLength(1);
    expect(navigation.dispatch).toHaveBeenCalledTimes(1);
  });

  test('blocked on a disputed hole, the finish resumes once when the cards agree', async () => {
    const { mutate } = require('../../store/mutate');
    mockCardState = DISAGREEING_CARDS;
    const { findByLabelText, findByText, getByText, rerender } = render(wrap(
      <ScorecardScreen navigation={navigation} route={route} />,
    ));
    fireEvent.press(await findByLabelText('Finish round'));
    fireEvent.press(await findByText('Finish anyway'));
    await waitFor(() => expect(getByText(/^Hole 1 ·/)).toBeTruthy());
    expect(mockHoleViewProps.finishBusy).toBe(false);

    mockCardState = EMPTY_CARDS;
    rerender(wrap(<ScorecardScreen navigation={navigation} route={route} />));
    await waitFor(() => expect(navigation.dispatch).toHaveBeenCalled(), { timeout: 3000 });
    expect(mockCardActions.publishHole).toHaveBeenCalledTimes(2);
    expect(mutate.mock.calls.filter(([, m]) => m.type === 'tournament.setFinished')).toHaveLength(1);
    expect(navigation.dispatch).toHaveBeenCalledTimes(1);
  });

  test('the celebration timer does not navigate after the screen is gone', async () => {
    const { findByLabelText, findByText, unmount } = render(wrap(
      <ScorecardScreen navigation={navigation} route={route} />,
    ));
    fireEvent.press(await findByLabelText('Finish round'));
    fireEvent.press(await findByText('Finish anyway'));
    await waitFor(() => expect(require('../../store/notificationStore').notifyRoundFinished).toHaveBeenCalled());
    act(() => { unmount(); });
    await act(() => new Promise((resolve) => setTimeout(resolve, 600)));
    expect(navigation.dispatch).not.toHaveBeenCalled();
  });

  test('a peer conflict does not open over the finish sheet; it waits for it', async () => {
    const { findByLabelText, findByText, queryByText, rerender } = render(wrap(
      <ScorecardScreen navigation={navigation} route={route} />,
    ));
    fireEvent.press(await findByLabelText('Finish round'));
    expect(await findByText('Holes without a score')).toBeTruthy();

    mockCardState = DISAGREEING_CARDS;
    rerender(wrap(<ScorecardScreen navigation={navigation} route={route} />));
    await act(async () => { mockSyncedListener?.(); });
    await flush();
    expect(queryByText(/^Hole 1 ·/)).toBeNull();

    fireEvent.press(await findByText('Keep playing'));
    await waitFor(() => expect(queryByText(/^Hole 1 ·/)).toBeTruthy());
  });

  test('a game ended by every Finish tap stops GPS tracking, archived or not', async () => {
    const { useRoundTracking } = require('../../hooks/useRoundTracking');
    const round = mockTournament.rounds[0];
    mockPlayers[0].user_id = 'u1';
    mockPlayers[1].user_id = 'u2';
    round.finishedBy = { p1: '2026-11-08T10:00:00.000Z', p2: '2026-11-08T10:05:00.000Z' };
    try {
      const { findByLabelText } = render(wrap(<ScorecardScreen navigation={navigation} route={route} />));
      await findByLabelText('Current hole');
      const last = useRoundTracking.mock.calls.at(-1)[0];
      expect(last.active).toBe(false);
      expect(last.why.finished).toBe(true);
    } finally {
      delete round.finishedBy;
      delete mockPlayers[0].user_id;
      delete mockPlayers[1].user_id;
    }
  });

  test('a live round keeps GPS tracking on', async () => {
    const { useRoundTracking } = require('../../hooks/useRoundTracking');
    const { findByLabelText } = render(wrap(<ScorecardScreen navigation={navigation} route={route} />));
    await findByLabelText('Current hole');
    expect(useRoundTracking.mock.calls.at(-1)[0].active).toBe(true);
  });
});
