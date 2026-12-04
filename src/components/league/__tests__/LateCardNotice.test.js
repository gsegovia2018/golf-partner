import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { setLanguagePref } from '../../../i18n';
import { ThemeProvider } from '../../../theme/ThemeContext';
import LateCardNotice from '../LateCardNotice';
import { LATE_KIND } from '../../../store/leagueLate';

jest.mock('../../../store/leagueStore', () => ({ addLateAppLeagueCard: jest.fn() }));
jest.mock('../../../store/tournamentStore', () => ({ loadAllTournamentsWithFallback: jest.fn() }));

const tournaments = require('../../../store/tournamentStore');

const late = {
  kind: LATE_KIND.OWED, monthKey: '2026-11', lastDay: '2026-12-31', approver: 'Ana López', resubmit: null,
};
const cards = () => [
  { id: 'c-oct', userId: 'me', monthKey: '2026-10', status: 'confirmed' },
  { id: 'c-pab', userId: 'pab', monthKey: '2026-11', status: 'confirmed' },
];
const nav = { navigate: jest.fn() };
const wrap = (c) => (
  <ThemeProvider>
    <LateCardNotice late={late} leagueId="L1" cards={c} meId="me" navigation={nav} onPosted={jest.fn()} />
  </ThemeProvider>
);

describe('LateCardNotice', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setLanguagePref('es');
    tournaments.loadAllTournamentsWithFallback.mockResolvedValue({ list: [], stale: false });
  });

  test('the open sheet reads my games once, not on every new cards array', async () => {
    const utils = render(wrap(cards()));
    fireEvent.press(utils.getByText('Presentar la de noviembre'));
    await waitFor(() => expect(tournaments.loadAllTournamentsWithFallback).toHaveBeenCalledTimes(1));
    // A board reload: the same cards, new objects.
    utils.rerender(wrap(cards()));
    utils.rerender(wrap(cards()));
    await waitFor(() => expect(tournaments.loadAllTournamentsWithFallback).toHaveBeenCalledTimes(1));
    // One of my cards changed: read again.
    utils.rerender(wrap([...cards(), { id: 'c-nov', userId: 'me', monthKey: '2026-11', status: 'submitted' }]));
    await waitFor(() => expect(tournaments.loadAllTournamentsWithFallback).toHaveBeenCalledTimes(2));
  });
});
