import React from 'react';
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
  return [
    { id: 'p1', name: 'Player One', handicap: 10, user_id: 'me-1' },
    { id: 'p2', name: 'Player Two', handicap: 12, user_id: 'u2' },
  ];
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
let mockRoleUpdate;
jest.mock('../../lib/supabase', () => ({
  supabase: {
    from: () => ({ update: () => ({ eq: () => ({ eq: () => mockRoleUpdate() }) }) }),
  },
}));

let mockCurrentTournament;
jest.mock('../../store/tournamentStore', () => {
  const actual = jest.requireActual('../../store/tournamentStore');
  return {
    ...actual,
    getTournament: jest.fn(() => Promise.resolve(mockCurrentTournament)),
    getTournamentSnapshot: jest.fn(() => mockCurrentTournament),
    loadTournamentMembers: jest.fn(() => Promise.resolve([
      { userId: 'me-1', role: 'owner', profile: { display_name: 'Me' } },
      { userId: 'u2', role: 'editor', profile: { display_name: 'Two' } },
    ])),
    subscribeTournamentChanges: jest.fn(() => () => {}),
    removeTournamentMember: jest.fn(() => Promise.resolve()),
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

describe('PlayersScreen member actions', () => {
  beforeEach(() => {
    mutate.mockClear();
    mockCurrentTournament = mockTournament();
  });

  test('a second action on the same member is ignored while the first runs', async () => {
    const { removeTournamentMember } = require('../../store/tournamentStore');
    let finishRole;
    mockRoleUpdate = jest.fn(() => new Promise((resolve) => { finishRole = () => resolve({ error: null }); }));
    const route = { params: { tournamentId: 't1', tournamentName: 'Test' } };
    const { findByLabelText, getByLabelText, findByText, getByText, queryByText } = render(
      wrap(<PlayersScreen navigation={navigation} route={route} />),
    );

    fireEvent.press(await findByLabelText('Demote Player Two to viewer'));
    await findByText('Change Two to viewer?');
    fireEvent.press(getByText('Change'));
    await waitFor(() => expect(mockRoleUpdate).toHaveBeenCalled());

    fireEvent.press(getByLabelText('Remove Player Two member access'));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(queryByText('Remove Two from the tournament?')).toBeNull();
    expect(removeTournamentMember).not.toHaveBeenCalled();

    finishRole();
    await waitFor(() => expect(getByLabelText('Remove Player Two member access')).toBeTruthy());
    fireEvent.press(getByLabelText('Remove Player Two member access'));
    await findByText('Remove Two from the tournament?');
  });
});
