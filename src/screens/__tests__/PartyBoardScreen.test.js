import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '../../theme/ThemeContext';
import PartyBoardScreen from '../PartyBoardScreen';

// Once a round is live its parties are frozen (server-enforced). The board
// used to read the status only for a label and left Save / Start active.

const mockRound = { status: 'setup' };

jest.mock('../../navigation/tabBarChrome', () => ({
  useTabBarScroll: () => ({}),
  useTabBarClearance: () => 0,
}));

jest.mock('../../lib/supabase', () => {
  const result = (table) => (table === 'tournament_rounds'
    ? { data: { format: 'stableford', status: mockRound.status }, error: null }
    : { data: [{ id: 'p1', number: 1, tournament_party_members: [{ roster_id: 'a', seat: 1, marks_roster_id: null }] }], error: null });
  const builder = (table) => {
    const chain = {
      select: () => chain, eq: () => chain, order: () => chain,
      single: () => Promise.resolve(result(table)),
      then: (res, rej) => Promise.resolve(result(table)).then(res, rej),
    };
    return chain;
  };
  return { supabase: { from: builder } };
});

jest.mock('../../store/officialAdmin', () => ({
  listRoster: jest.fn(() => Promise.resolve([
    { id: 'a', display_name: 'Ana', handicap: 10, withdrawn: false },
  ])),
  saveParties: jest.fn(() => Promise.resolve()),
  startRound: jest.fn(() => Promise.resolve()),
  overrideMarker: jest.fn(() => Promise.resolve()),
}));

const navigation = { navigate: jest.fn(), goBack: jest.fn() };
const route = { params: { tournamentId: 't1', roundId: 'r1' } };
const wrap = (ui) => <ThemeProvider>{ui}</ThemeProvider>;

describe('PartyBoardScreen round phase', () => {
  beforeEach(() => jest.clearAllMocks());

  test('a live round: note shown, Save and Start do nothing', async () => {
    mockRound.status = 'live';
    const { getByText, findByText } = render(wrap(<PartyBoardScreen route={route} navigation={navigation} />));
    await findByText(/Parties and markers are fixed/);
    fireEvent.press(getByText('Save'));
    fireEvent.press(getByText('Start Round — locks parties'));
    const { saveParties, startRound } = require('../../store/officialAdmin');
    expect(saveParties).not.toHaveBeenCalled();
    expect(startRound).not.toHaveBeenCalled();
  });

  test('a setup round: no note, Save writes', async () => {
    mockRound.status = 'setup';
    const { getByText, queryByText, findByText } = render(wrap(<PartyBoardScreen route={route} navigation={navigation} />));
    await findByText('Save');
    expect(queryByText(/Parties and markers are fixed/)).toBeNull();
    fireEvent.press(getByText('Save'));
    const { saveParties } = require('../../store/officialAdmin');
    await waitFor(() => expect(saveParties).toHaveBeenCalled());
  });
});
