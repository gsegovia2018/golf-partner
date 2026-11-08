import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '../../theme/ThemeContext';
import PlayersScreen from '../PlayersScreen';
import { mutate } from '../../store/mutate';

// Task 6 (audit-tier3): the debounced autosave setTimeout was never cleared
// on unmount. Navigating away within the 400ms debounce window used to let
// the timer fire anyway, running setState/Alert against an unmounted
// screen (React "state update on an unmounted component" warning) and
// persisting a save the user had already navigated away from.

function onePlayer() {
  return [{ id: 'p1', name: 'Player One', handicap: 10 }];
}

function mockTournament() {
  return {
    id: 't1',
    kind: 'tournament',
    name: 'Test',
    players: onePlayer(),
    rounds: [],
    settings: { scoringMode: 'stableford' },
  };
}

jest.mock('@react-navigation/native', () => ({
  useFocusEffect: jest.fn((effect) => {
    const React = require('react');
    React.useEffect(effect, []);
  }),
}));

jest.mock('../../context/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'me-1' } }),
}));

jest.mock('../../store/mutate', () => ({ mutate: jest.fn((t) => Promise.resolve(t)) }));
jest.mock('../../store/friendStore', () => ({
  listFriends: jest.fn(() => Promise.resolve([])),
  getCachedFriends: jest.fn(() => Promise.resolve([])),
}));
jest.mock('../../lib/supabase', () => ({ supabase: { from: () => ({}) } }));

let mockCurrentTournament;
jest.mock('../../store/tournamentStore', () => {
  const actual = jest.requireActual('../../store/tournamentStore');
  return {
    ...actual,
    getTournament: jest.fn(() => Promise.resolve(mockCurrentTournament)),
    getTournamentSnapshot: jest.fn(() => mockCurrentTournament),
    loadTournamentMembers: jest.fn(() => Promise.resolve([])),
    subscribeTournamentChanges: jest.fn(() => () => {}),
    removeTournamentMember: jest.fn(),
    generateInviteCode: jest.fn(),
    releaseTournamentPlayer: jest.fn(),
    addPlayerRoundPatches: jest.fn(),
    removePlayerRoundPatches: jest.fn(),
    findClaimedSlot: jest.fn(() => null),
    buildJoinLink: jest.fn(() => ''),
  };
});

const navigation = { goBack: jest.fn(), navigate: jest.fn(), addListener: jest.fn(() => () => {}) };
const wrap = (ui) => <ThemeProvider>{ui}</ThemeProvider>;

describe('PlayersScreen autosave ordering', () => {
  beforeEach(() => {
    mutate.mockReset();
    mockCurrentTournament = mockTournament();
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(() => { Alert.alert.mockRestore(); });

  test('saves run one at a time and only the latest decides the pill', async () => {
    let rejectFirst;
    let calls = 0;
    mutate.mockImplementation((t, m) => {
      if (m.type === 'tournament.updatePlayer') {
        calls += 1;
        if (calls === 1) return new Promise((_, reject) => { rejectFirst = reject; });
      }
      return Promise.resolve(t);
    });
    const route = { params: { tournamentId: 't1', tournamentName: 'Test' } };
    const { getByLabelText, findByText, queryByText } = render(
      wrap(<PlayersScreen navigation={navigation} route={route} />),
    );
    await findByText('Player One');

    fireEvent.changeText(getByLabelText('Handicap for Player One'), '15');
    await waitFor(() => expect(rejectFirst).toBeDefined(), { timeout: 2000 });
    fireEvent.changeText(getByLabelText('Handicap for Player One'), '16');
    await new Promise((resolve) => setTimeout(resolve, 600));
    // The second save waits for the first instead of writing alongside it.
    expect(calls).toBe(1);

    rejectFirst(new Error('network'));
    await findByText('Saved', {}, { timeout: 2000 });
    expect(calls).toBe(2);
    expect(queryByText('Save failed')).toBeNull();
    expect(Alert.alert).not.toHaveBeenCalled();
  });
});
