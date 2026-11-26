import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '../../theme/ThemeContext';
import LeagueBoardScreen from '../LeagueBoardScreen';

// D-5: the board for a requester (pending or rejected) and for a guest member.
const mockAuth = { user: { id: 'me' } };
jest.mock('../../context/AuthContext', () => ({ useAuth: () => mockAuth }));
jest.mock('../../components/PullToRefresh', () => {
  const { ScrollView } = require('react-native');
  return function PullToRefresh({ children }) { return <ScrollView>{children}</ScrollView>; };
});
jest.mock('../../store/leagueStore', () => ({
  getLeague: jest.fn(),
  getLeagueCached: jest.fn(() => Promise.resolve(null)),
  getLeagueShareLink: jest.fn(() => Promise.resolve('tok12345678901234567890')),
  getLeagueByCode: jest.fn(),
  getMyLeagueJoinRequest: jest.fn(),
  cancelLeagueJoinRequest: jest.fn(() => Promise.resolve()),
}));
jest.mock('../../store/publicLeagueBoardStore', () => ({ getPendingLeagueBoard: jest.fn() }));
jest.mock('../../store/tournamentStore', () => ({ getTournamentSnapshot: jest.fn(() => null) }));

const store = require('../../store/leagueStore');
const { getPendingLeagueBoard } = require('../../store/publicLeagueBoardStore');

const wrap = (ui) => <ThemeProvider>{ui}</ThemeProvider>;
const makeNav = () => ({
  navigate: jest.fn(), goBack: jest.fn(), replace: jest.fn(), addListener: jest.fn(() => jest.fn()),
  getState: () => ({ routeNames: [] }),
});

const PAYLOAD = {
  league: {
    name: 'Liga Captura', format: 'stableford', season_start: '2025-01-01', season_end: '2099-12-31',
    points_table: [500, 300, 190], participation_points: 10,
  },
  members: [{ key: 'k1', name: 'Marta R.', active: true }, { key: 'k2', name: 'Pablo S.', active: true }],
  cards: [],
};
const SUMMARY = { id: 'L1', name: 'Liga Captura', adminName: 'Marta Ruiz', isMember: false };
const requestRoute = { params: { requestCode: 'CAPT1234', name: 'Liga Captura' } };

describe('LeagueBoardScreen for a join request', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAuth.user = { id: 'me' };
    store.getLeagueByCode.mockResolvedValue(SUMMARY);
    getPendingLeagueBoard.mockResolvedValue(PAYLOAD);
  });

  test('pending: the request takes «Your card», read-only board, no settings, stats or share', async () => {
    store.getMyLeagueJoinRequest.mockResolvedValue({ id: 'R1', kind: 'reclaim', status: 'pending', spotName: 'Pablo Serrano' });
    const navigation = makeNav();
    const { getByText, queryByLabelText, queryByText } = render(wrap(<LeagueBoardScreen navigation={navigation} route={requestRoute} />));
    await waitFor(() => getByText("Pablo Serrano's spot"));
    expect(getByText('Pending')).toBeTruthy();
    expect(getByText('Marta Ruiz decides.')).toBeTruthy();
    expect(getPendingLeagueBoard).toHaveBeenCalledWith('CAPT1234');
    expect(store.getLeague).not.toHaveBeenCalled();
    expect(queryByLabelText('League settings')).toBeNull();
    expect(queryByText(/Your \w+ card/)).toBeNull();
    expect(getByText(/Marta R\./)).toBeTruthy();
  });

  test('Cancel request withdraws it, then the join screen opens to pick again', async () => {
    store.getMyLeagueJoinRequest
      .mockResolvedValueOnce({ id: 'R1', kind: 'new', status: 'pending', spotName: null })
      .mockResolvedValue({ id: 'R1', kind: 'new', status: 'cancelled', spotName: null });
    const navigation = makeNav();
    const { getByText } = render(wrap(<LeagueBoardScreen navigation={navigation} route={requestRoute} />));
    await waitFor(() => getByText('Joining the league'));
    fireEvent.press(getByText('Cancel request'));
    await waitFor(() => expect(store.cancelLeagueJoinRequest).toHaveBeenCalledWith('R1'));
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('JoinLeague', { code: 'CAPT1234', pick: true }));
  });

  test('rejected: who said no and when, and Pick a spot', async () => {
    store.getMyLeagueJoinRequest.mockResolvedValue({
      id: 'R1', kind: 'reclaim', status: 'rejected', spotName: 'Pablo Serrano',
      decidedAt: '2026-11-26T10:00:00Z', decidedByName: 'Marta Ruiz',
    });
    const navigation = makeNav();
    const { getByText } = render(wrap(<LeagueBoardScreen navigation={navigation} route={requestRoute} />));
    await waitFor(() => getByText('Rejected'));
    expect(getByText('Marta Ruiz · 26 Nov')).toBeTruthy();
    fireEvent.press(getByText('Pick a spot'));
    expect(navigation.navigate).toHaveBeenCalledWith('JoinLeague', { code: 'CAPT1234', pick: true });
  });

  test('read-only: no board row opens a card', async () => {
    const d = new Date();
    const month = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
    getPendingLeagueBoard.mockResolvedValue({
      ...PAYLOAD,
      cards: [{ month, member: 'k1', status: 'confirmed', points: 36, to_par: null, course: 'Golf Uno' }],
    });
    store.getMyLeagueJoinRequest.mockResolvedValue({ id: 'R1', kind: 'new', status: 'pending', spotName: null });
    const navigation = makeNav();
    const { getAllByText } = render(wrap(<LeagueBoardScreen navigation={navigation} route={requestRoute} />));
    await waitFor(() => getAllByText('Marta R.'));
    for (const el of getAllByText('Marta R.')) fireEvent.press(el);
    expect(navigation.navigate).not.toHaveBeenCalledWith('LeagueCard', expect.anything());
  });

  test('approved meanwhile: the member board replaces it', async () => {
    store.getLeagueByCode.mockResolvedValue({ ...SUMMARY, isMember: true });
    store.getMyLeagueJoinRequest.mockResolvedValue({ id: 'R1', kind: 'new', status: 'approved' });
    const navigation = makeNav();
    render(wrap(<LeagueBoardScreen navigation={navigation} route={requestRoute} />));
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('LeagueBoard', { leagueId: 'L1' }));
    expect(getPendingLeagueBoard).not.toHaveBeenCalled();
  });
});

describe('LeagueBoardScreen for a guest member', () => {
  const snapshot = () => ({
    league: {
      id: 'L1', name: 'Liga Captura', pointsTable: [500, 300], handicapCap: 36, entryFeeCents: 0,
      seasonStart: '2025-01-01', seasonEnd: '2099-12-31', archivedAt: null, inviteCode: 'CAPT1234',
    },
    members: [
      { userId: 'me', displayName: 'Lucía', role: 'member', leftAt: null, leagueHandicap: 22 },
      { userId: 'marta', displayName: 'Marta', role: 'admin', leftAt: null, leagueHandicap: 11 },
    ],
    cards: [], cardsByMonth: {}, votes: [], handicapEvents: [], final: null,
  });

  beforeEach(() => {
    jest.clearAllMocks();
    store.getLeague.mockResolvedValue(snapshot());
  });

  test('a guest gets the notice and Save account; the other two buttons are disabled', async () => {
    mockAuth.user = { id: 'me', is_anonymous: true };
    const navigation = makeNav();
    const { getByText, queryByText } = render(wrap(<LeagueBoardScreen navigation={navigation} route={{ params: { leagueId: 'L1' } }} />));
    await waitFor(() => getByText("Guests can't announce cards."));
    expect(queryByText('Play with the app')).toBeNull();
    fireEvent.press(getByText('Play without the app'));
    fireEvent.press(getByText('I already played it'));
    expect(navigation.navigate).not.toHaveBeenCalled();
    fireEvent.press(getByText('Save account'));
    expect(navigation.navigate).toHaveBeenCalledWith('Account', { code: 'CAPT1234' });
  });

  test('an account member keeps the announce buttons; back from Account the notice shows', async () => {
    mockAuth.user = { id: 'me', is_anonymous: false };
    const navigation = makeNav();
    const { getByText, queryByText } = render(wrap(
      <LeagueBoardScreen navigation={navigation} route={{ params: { leagueId: 'L1', accountSaved: 1 } }} />,
    ));
    await waitFor(() => getByText('Account saved'));
    expect(getByText('Play with the app')).toBeTruthy();
    expect(queryByText("Guests can't announce cards.")).toBeNull();
    fireEvent.press(getByText('Account saved'));
    expect(queryByText('Account saved')).toBeNull();
  });
});
