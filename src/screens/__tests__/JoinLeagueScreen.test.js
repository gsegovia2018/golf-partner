import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '../../theme/ThemeContext';
import JoinLeagueScreen from '../JoinLeagueScreen';

jest.mock('../../store/leagueStore', () => ({
  getLeagueByCode: jest.fn(),
  getLeagueInvitee: jest.fn(),
  joinLeague: jest.fn(),
}));
jest.mock('../../store/profileStore', () => ({
  loadProfile: jest.fn(() => Promise.resolve({ handicap: 21.8 })),
}));
const mockAuth = { user: null };
jest.mock('../../context/AuthContext', () => ({ useAuth: () => mockAuth }));

const store = require('../../store/leagueStore');
const { loadProfile } = require('../../store/profileStore');
const handoff = require('../../lib/leagueJoinHandoff');

const SUMMARY = {
  id: 'L1', name: 'El Club del Mulligan', handicapCap: 30, entryFeeCents: 3000, archived: false,
  adminName: 'Marcos', memberCount: 7, proposedHandicap: 22.5, isMember: false,
  pointsTable: [500, 300], seasonStart: '2026-01-01', seasonEnd: '2026-12-31',
};
const navigation = { goBack: jest.fn(), replace: jest.fn(), navigate: jest.fn() };
const route = { params: { code: 'MULL-7Q4' } };
const wrap = (ui) => <ThemeProvider>{ui}</ThemeProvider>;

describe('JoinLeagueScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAuth.user = null;
    store.getLeagueByCode.mockResolvedValue(SUMMARY);
    store.joinLeague.mockResolvedValue({ leagueId: 'L1' });
    loadProfile.mockResolvedValue({ handicap: 21.8 });
  });

  test('shows the league, the rules and the proposed handicap, then joins and opens the board', async () => {
    const { getByText } = render(wrap(<JoinLeagueScreen navigation={navigation} route={route} />));
    await waitFor(() => getByText('El Club del Mulligan'));
    expect(getByText('MARCOS INVITED YOU')).toBeTruthy();
    expect(getByText('7 members')).toBeTruthy();
    expect(getByText('Entry 30 €')).toBeTruthy();
    expect(getByText('22.5')).toBeTruthy();
    expect(getByText(/Proposed by Marcos\. Your index is 21\.8\./)).toBeTruthy();

    fireEvent.press(getByText('Join'));
    await waitFor(() => expect(store.joinLeague).toHaveBeenCalledWith('MULL-7Q4', 22.5));
    expect(navigation.replace).toHaveBeenCalledWith('LeagueBoard', { leagueId: 'L1' });
  });

  test('the rule line follows the league format', async () => {
    store.getLeagueByCode.mockResolvedValue({ ...SUMMARY, format: 'medal_net' });
    const net = render(wrap(<JoinLeagueScreen navigation={navigation} route={route} />));
    await waitFor(() => net.getByText('Medal play, net, league handicap'));
    expect(net.getByText(/Max 30\. The group can lower it by vote\. Hole out every hole\./)).toBeTruthy();
    expect(net.queryByText('Net Stableford, league handicap')).toBeNull();
    net.unmount();

    store.getLeagueByCode.mockResolvedValue({ ...SUMMARY, format: 'medal_gross' });
    const gross = render(wrap(<JoinLeagueScreen navigation={navigation} route={route} />));
    await waitFor(() => gross.getByText('Medal play, gross'));
    expect(gross.getByText(/Fewest strokes against par, no handicap/)).toBeTruthy();
  });

  test('Propose another lets the member send their own handicap, clamped to the cap', async () => {
    const { getByText, getByLabelText } = render(wrap(<JoinLeagueScreen navigation={navigation} route={route} />));
    await waitFor(() => getByText('Propose another'));
    fireEvent.press(getByText('Propose another'));
    fireEvent.changeText(getByLabelText('Proposed league handicap'), '40');
    fireEvent.press(getByText('Join'));
    await waitFor(() => expect(store.joinLeague).toHaveBeenCalledWith('MULL-7Q4', 30));
  });

  test('a second tap while joining does not join twice', async () => {
    let release;
    store.joinLeague.mockReturnValue(new Promise((r) => { release = r; }));
    const { getByText } = render(wrap(<JoinLeagueScreen navigation={navigation} route={route} />));
    await waitFor(() => getByText('Join'));
    fireEvent.press(getByText('Join'));
    fireEvent.press(getByText('Join'));
    release({ leagueId: 'L1' });
    await waitFor(() => expect(navigation.replace).toHaveBeenCalled());
    expect(store.joinLeague).toHaveBeenCalledTimes(1);
  });

  test('shows the server message when joining fails and stays on the screen', async () => {
    store.joinLeague.mockRejectedValue(new Error('This league is archived.'));
    const { getByText } = render(wrap(<JoinLeagueScreen navigation={navigation} route={route} />));
    await waitFor(() => getByText('Join'));
    fireEvent.press(getByText('Join'));
    await waitFor(() => getByText('This league is archived.'));
    expect(navigation.replace).not.toHaveBeenCalled();
  });

  test('an existing member is sent to the board instead of joining again', async () => {
    store.getLeagueByCode.mockResolvedValue({ ...SUMMARY, isMember: true });
    const { getByText } = render(wrap(<JoinLeagueScreen navigation={navigation} route={route} />));
    await waitFor(() => getByText("You're in. Open the league"));
    fireEvent.press(getByText("You're in. Open the league"));
    expect(navigation.replace).toHaveBeenCalledWith('LeagueBoard', { leagueId: 'L1' });
    expect(store.joinLeague).not.toHaveBeenCalled();
  });

  test('an unknown code shows the invalid-code state', async () => {
    store.getLeagueByCode.mockResolvedValue(null);
    const { getByText } = render(wrap(<JoinLeagueScreen navigation={navigation} route={route} />));
    await waitFor(() => getByText("This invite code isn't valid"));
  });

  test('a failed load offers Try again, which loads the league', async () => {
    store.getLeagueByCode.mockRejectedValueOnce(new Error('You need a connection to do this.'));
    const { getByText, findByText } = render(wrap(<JoinLeagueScreen navigation={navigation} route={route} />));
    await findByText('You need a connection to do this.');
    fireEvent.press(getByText('Try again'));
    await findByText('Join');
    expect(store.getLeagueByCode).toHaveBeenCalledTimes(2);
  });

  test('a real account is not asked for name or email', async () => {
    mockAuth.user = { id: 'u1', is_anonymous: false, email: 'marcos@example.com' };
    const { getByText, queryByLabelText, queryByText } = render(wrap(<JoinLeagueScreen navigation={navigation} route={route} />));
    await waitFor(() => getByText('Join'));
    expect(queryByLabelText('Name')).toBeNull();
    expect(queryByLabelText('Email')).toBeNull();
    expect(queryByText('Save account')).toBeNull();
  });

  // Was: a guest typed a name and an email and joined. Leagues take accounts
  // only now (D-3): the guest saves the account first.
  describe('a guest (anonymous session)', () => {
    beforeEach(() => {
      mockAuth.user = { id: 'g1', is_anonymous: true, email: null };
      loadProfile.mockResolvedValue({ handicap: null, displayName: '' });
    });

    test('sees the league, then a one-line notice and Save account instead of Join', async () => {
      const { getByText, queryByText, queryByLabelText } = render(wrap(<JoinLeagueScreen navigation={navigation} route={route} />));
      await waitFor(() => getByText('Save account'));
      expect(getByText('22.5')).toBeTruthy();
      expect(getByText('Leagues need an account with email or Google.')).toBeTruthy();
      expect(queryByText('Join')).toBeNull();
      expect(queryByLabelText('Name')).toBeNull();
      fireEvent.press(getByText('Save account'));
      expect(navigation.navigate).toHaveBeenCalledWith('Account', { code: 'MULL-7Q4' });
      expect(store.joinLeague).not.toHaveBeenCalled();
    });

    test('back with the account saved, the notice says so', async () => {
      const saved = { params: { code: 'MULL-7Q4', accountSaved: 1 } };
      const { getByText } = render(wrap(<JoinLeagueScreen navigation={navigation} route={saved} />));
      await waitFor(() => getByText('Account saved'));
    });
  });

  describe('reserved spots and requests', () => {
    const WITH_SPOTS = {
      ...SUMMARY,
      invitees: [
        { id: 'I3', name: 'Pablo Serrano', claimed: true },
        { id: 'I1', name: 'Lucía Ortega', claimed: false },
      ],
    };
    beforeEach(() => {
      mockAuth.user = { id: 'u1', is_anonymous: false };
      loadProfile.mockResolvedValue({ handicap: 18.4, displayName: 'Carlos Méndez' });
      store.getLeagueByCode.mockResolvedValue(WITH_SPOTS);
    });

    test('claimed spots are listed last with «Claimed»; None in a league with spots sends a request', async () => {
      store.joinLeague.mockResolvedValue({ leagueId: 'L1', pending: true, requestId: 'R1', kind: 'new' });
      const { getByText, getAllByRole } = render(wrap(<JoinLeagueScreen navigation={navigation} route={route} />));
      await waitFor(() => getByText('Send request'));
      const radios = getAllByRole('radio').map((r) => r.props.accessibilityLabel);
      expect(radios.slice(0, 2)).toEqual(['Lucía Ortega', 'Pablo Serrano, Claimed']);
      expect(getByText('None of these, I\'m Carlos Méndez')).toBeTruthy();
      fireEvent.press(getByText('Send request'));
      await waitFor(() => expect(store.joinLeague).toHaveBeenCalledWith('MULL-7Q4', 22.5));
      expect(navigation.replace).toHaveBeenCalledWith('LeagueBoard', { requestCode: 'MULL-7Q4', name: 'El Club del Mulligan' });
    });

    test('a free spot joins at once with its handicap', async () => {
      store.getLeagueInvitee.mockResolvedValue({ id: 'I1', name: 'Lucía Ortega', handicap: 22, claimed: false });
      const { getByText, getByLabelText } = render(wrap(<JoinLeagueScreen navigation={navigation} route={route} />));
      await waitFor(() => getByText('Lucía Ortega'));
      fireEvent.press(getByLabelText('Lucía Ortega'));
      await waitFor(() => getByText('Join'));
      expect(getByText('22.0')).toBeTruthy();
      fireEvent.press(getByText('Join'));
      await waitFor(() => expect(store.joinLeague).toHaveBeenCalledWith('MULL-7Q4', 22, null, 'I1'));
      expect(navigation.replace).toHaveBeenCalledWith('LeagueBoard', { leagueId: 'L1' });
    });

    test('a claimed spot shows its holder\'s handicap and cards, hides Propose, and sends a request', async () => {
      store.getLeagueInvitee.mockResolvedValue({
        id: 'I3', name: 'Pablo Serrano', handicap: 18, claimed: true, holderHandicap: 14.2, holderCards: 2, claimedAt: 't',
      });
      store.joinLeague.mockResolvedValue({ leagueId: 'L1', pending: true, requestId: 'R2', kind: 'reclaim' });
      const { getByText, getByLabelText, queryByText } = render(wrap(<JoinLeagueScreen navigation={navigation} route={route} />));
      await waitFor(() => getByText('Pablo Serrano'));
      fireEvent.press(getByLabelText('Pablo Serrano, Claimed'));
      await waitFor(() => getByText('14.2'));
      expect(getByText('With 2 cards. Marcos approves it.')).toBeTruthy();
      expect(queryByText('Propose another')).toBeNull();
      fireEvent.press(getByText('Send request'));
      await waitFor(() => expect(store.joinLeague).toHaveBeenCalledWith('MULL-7Q4', null, null, 'I3'));
      expect(navigation.replace).toHaveBeenCalledWith('LeagueBoard', { requestCode: 'MULL-7Q4', name: 'El Club del Mulligan' });
    });

    test('a spot carried across a Google sign-in is chosen again', async () => {
      store.getLeagueInvitee.mockResolvedValue({ id: 'I1', name: 'Lucía Ortega', handicap: 22, claimed: false });
      const { getByText, getByLabelText } = render(wrap(
        <JoinLeagueScreen navigation={navigation} route={{ params: { code: 'MULL-7Q4', spot: 'I1' } }} />,
      ));
      await waitFor(() => expect(store.getLeagueInvitee).toHaveBeenCalledWith('MULL-7Q4', 'I1'));
      await waitFor(() => expect(getByLabelText('Lucía Ortega').props.accessibilityState.selected).toBe(true));
      expect(getByText('Join')).toBeTruthy();
    });

    test('a pending or rejected request opens the request board; pick: true stays to pick again', async () => {
      store.getLeagueByCode.mockResolvedValue({ ...WITH_SPOTS, myRequest: { id: 'R1', kind: 'new', status: 'pending' } });
      const first = render(wrap(<JoinLeagueScreen navigation={navigation} route={route} />));
      await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('LeagueBoard', { requestCode: 'MULL-7Q4', name: 'El Club del Mulligan' }));
      first.unmount();

      navigation.replace.mockClear();
      store.getLeagueByCode.mockResolvedValue({ ...WITH_SPOTS, myRequest: { id: 'R1', kind: 'new', status: 'rejected' } });
      const again = render(wrap(<JoinLeagueScreen navigation={navigation} route={{ params: { code: 'MULL-7Q4', pick: true } }} />));
      await waitFor(() => again.getByText('Send request'));
      expect(navigation.replace).not.toHaveBeenCalled();
    });
  });

  test('right after joining from the invite screen it goes straight to the board', async () => {
    store.getLeagueByCode.mockResolvedValue({ ...SUMMARY, isMember: true });
    handoff.markJustJoined('mull-7q4');
    render(wrap(<JoinLeagueScreen navigation={navigation} route={route} />));
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledWith('LeagueBoard', { leagueId: 'L1' }));
  });
});
