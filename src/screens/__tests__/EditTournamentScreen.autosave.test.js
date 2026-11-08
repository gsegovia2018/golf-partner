import React from 'react';
import { Alert } from 'react-native';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '../../theme/ThemeContext';
import EditTournamentScreen from '../EditTournamentScreen';

// Autosave ordering: an older save that fails after a newer one succeeded
// must not leave the pill on "Save failed" (or alert) — the newer save
// already wrote the latest edit.

jest.mock('@expo/vector-icons', () => ({ Feather: 'Feather' }));

function mockMakeTournament() {
  return {
    id: 't1',
    name: 'Weekend Match',
    kind: 'game',
    settings: {
      scoringMode: 'stableford', bestBallValue: 1, worstBallValue: 1, fixedTeams: false, manualTeams: false,
    },
    players: [
      { id: 'p1', name: 'Marcos', handicap: 10 },
      { id: 'p2', name: 'Pablo', handicap: 12 },
    ],
    rounds: [{
      id: 'r1',
      courseName: 'La Moraleja',
      holes: Array.from({ length: 18 }, (_, i) => ({ number: i + 1, par: 4, strokeIndex: i + 1 })),
      tees: [],
      playerTees: {},
      playerHandicaps: { p1: 10, p2: 12 },
      manualHandicaps: {},
      pairs: [[{ id: 'p1' }, { id: 'p2' }]],
      scores: {},
      notes: { round: '', hole: {} },
    }],
  };
}

jest.mock('../../store/tournamentStore', () => {
  const actual = jest.requireActual('../../store/tournamentStore');
  return {
    ...actual,
    getTournamentSnapshot: jest.fn(() => mockMakeTournament()),
    getActiveTournamentSnapshot: jest.fn(() => mockMakeTournament()),
    getTournament: jest.fn(() => Promise.resolve(mockMakeTournament())),
    loadTournament: jest.fn(() => Promise.resolve(mockMakeTournament())),
    subscribeTournamentChanges: jest.fn(() => () => {}),
  };
});

jest.mock('../../store/mutate', () => ({
  mutate: jest.fn((current) => Promise.resolve(current)),
}));

const navigation = { goBack: jest.fn(), navigate: jest.fn() };
const route = { params: { tournamentId: 't1' } };
const wrap = (ui) => <ThemeProvider>{ui}</ThemeProvider>;

describe('EditTournamentScreen autosave ordering', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  });
  afterEach(() => { Alert.alert.mockRestore(); });

  test('saves run one at a time and only the latest decides the pill', async () => {
    const { mutate } = require('../../store/mutate');
    const { findByPlaceholderText, findByText, queryByText } = render(wrap(
      <EditTournamentScreen navigation={navigation} route={route} />,
    ));
    const courseInput = await findByPlaceholderText('Course name');
    await findByText('Saved');

    let rejectFirst;
    let calls = 0;
    mutate.mockImplementation((current, m) => {
      if (m.type === 'round.upsert') {
        calls += 1;
        if (calls === 1) return new Promise((_, reject) => { rejectFirst = reject; });
      }
      return Promise.resolve(current);
    });

    fireEvent.changeText(courseInput, 'A');
    await waitFor(() => expect(rejectFirst).toBeDefined(), { timeout: 2000 });
    fireEvent.changeText(courseInput, 'AB');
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
