import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '../../theme/ThemeContext';
import JoinLeagueLinkScreen from '../JoinLeagueLinkScreen';

jest.mock('../../store/leagueStore', () => ({
  getLeagueInvitePreview: jest.fn(),
  getLeagueInvitee: jest.fn(),
  joinLeague: jest.fn(),
}));
jest.mock('../../lib/leagueSignUp', () => ({ signUpForLeague: jest.fn() }));
const mockGoogle = jest.fn();
jest.mock('../../hooks/useAuthSignIn', () => () => ({ signInWithProvider: mockGoogle, oauthLoading: null }));
jest.mock('../../lib/supabase', () => ({
  supabase: { auth: { signOut: jest.fn(() => Promise.resolve({ error: null })) } },
}));
// The account tab's form is AuthScreen's; its own behaviour is tested there.
jest.mock('../../components/AuthForm', () => {
  const { Text } = require('react-native');
  return function AuthFormStub({ mode }) { return <Text>{`AuthForm:${mode}`}</Text>; };
});
jest.mock('../AuthScreen', () => {
  const { Text } = require('react-native');
  return function AuthScreenStub() { return <Text>AuthScreen</Text>; };
});

const store = require('../../store/leagueStore');
const { signUpForLeague } = require('../../lib/leagueSignUp');
const { supabase } = require('../../lib/supabase');
const handoff = require('../../lib/leagueJoinHandoff');
const { takeAfterAuth } = require('../../lib/afterAuth');

const PREVIEW = {
  name: 'El Club del Mulligan', adminFirstName: 'Javi', memberCount: 7,
  entryFeeCents: 3000, handicapCap: 30, archived: false,
};
const wrap = (ui) => <ThemeProvider>{ui}</ThemeProvider>;
const renderScreen = () => render(wrap(<JoinLeagueLinkScreen code="MULL7Q4K" />));

async function fillForm(utils, {
  name = 'Lucía Pérez', email = 'lucia@example.com', password = 'secret1', hcp = '24',
} = {}) {
  fireEvent.changeText(utils.getByLabelText('Name'), name);
  fireEvent.changeText(utils.getByLabelText('Email'), email);
  fireEvent.changeText(utils.getByLabelText('Password'), password);
  if (hcp != null) fireEvent.changeText(utils.getByLabelText('Handicap'), hcp);
}

describe('JoinLeagueLinkScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    store.getLeagueInvitePreview.mockResolvedValue(PREVIEW);
    store.joinLeague.mockResolvedValue({ leagueId: 'L1', pending: false });
    signUpForLeague.mockResolvedValue('session');
    handoff.releaseLeagueJoin();
    handoff.consumeJustJoined('MULL7Q4K');
  });

  test('shows the invite hero from the anon preview', async () => {
    const { getByText } = renderScreen();
    await waitFor(() => getByText('El Club del Mulligan'));
    expect(getByText('JAVI INVITED YOU')).toBeTruthy();
    expect(getByText(/^7 members · \w+ open · entry 30 €$/)).toBeTruthy();
    expect(getByText("I'm new")).toBeTruthy();
    expect(getByText('I have an account')).toBeTruthy();
    expect(getByText(/League cap 30\.0\. Javi confirms it/)).toBeTruthy();
  });

  test('the account tab shows the sign-in form, and back', async () => {
    const utils = renderScreen();
    await waitFor(() => utils.getByText('I have an account'));
    expect(utils.queryByText('AuthForm:signin')).toBeNull();
    fireEvent.press(utils.getByText('I have an account'));
    await waitFor(() => utils.getByText('AuthForm:signin'));
    expect(utils.queryByLabelText('Name')).toBeNull();
    fireEvent.press(utils.getByText("I'm new"));
    await waitFor(() => utils.getByLabelText('Name'));
  });

  test('name, email, password and handicap are all required', async () => {
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Join'));
    fireEvent.press(utils.getByText('Join'));
    await waitFor(() => utils.getByText('Enter your name'));
    expect(utils.getByText('Enter a valid email address')).toBeTruthy();
    expect(utils.getByText('Password must be at least 6 characters')).toBeTruthy();
    expect(utils.getByText('Enter your handicap')).toBeTruthy();
    expect(signUpForLeague).not.toHaveBeenCalled();
    expect(store.joinLeague).not.toHaveBeenCalled();

    await fillForm(utils, { password: '12345' });
    fireEvent.press(utils.getByText('Join'));
    expect(utils.getByText('Password must be at least 6 characters')).toBeTruthy();
    expect(signUpForLeague).not.toHaveBeenCalled();
  });

  test('success: an account is made, then joins with handicap and name; gate held then released', async () => {
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Join'));
    await fillForm(utils, { hcp: '24.5' });

    let heldDuringJoin = null;
    store.joinLeague.mockImplementation(async () => {
      heldDuringJoin = handoff.isLeagueJoinHeld();
      return { leagueId: 'L1', pending: false };
    });
    fireEvent.press(utils.getByText('Join'));

    await waitFor(() => expect(store.joinLeague).toHaveBeenCalledWith('MULL7Q4K', 24.5, 'Lucía Pérez'));
    expect(signUpForLeague).toHaveBeenCalledWith({ email: 'lucia@example.com', password: 'secret1', name: 'Lucía Pérez' });
    expect(heldDuringJoin).toBe(true);
    await waitFor(() => expect(handoff.isLeagueJoinHeld()).toBe(false));
    expect(handoff.consumeJustJoined('MULL7Q4K')).toBe(true);
  });

  test('a handicap above the cap is clamped to it', async () => {
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Join'));
    await fillForm(utils, { hcp: '36' });
    fireEvent.press(utils.getByText('Join'));
    await waitFor(() => expect(store.joinLeague).toHaveBeenCalledWith('MULL7Q4K', 30, 'Lucía Pérez'));
  });

  test('email already registered: the error sits under the email, nothing joins, the link opens the account tab', async () => {
    signUpForLeague.mockResolvedValue('emailTaken');
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Join'));
    await fillForm(utils);
    fireEvent.press(utils.getByText('Join'));

    await waitFor(() => utils.getByText('Log in instead'));
    expect(utils.getByText(/That email already has a Golf Partner account\./)).toBeTruthy();
    expect(store.joinLeague).not.toHaveBeenCalled();
    expect(handoff.isLeagueJoinHeld()).toBe(false);
    // No session was made, so there is nothing to sign out.
    fireEvent.press(utils.getByText('Log in instead'));
    await waitFor(() => utils.getByText('AuthForm:signin'));
    expect(supabase.auth.signOut).not.toHaveBeenCalled();
  });

  test('a throttled sign-up says so and joins nothing', async () => {
    signUpForLeague.mockResolvedValue('throttled');
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Join'));
    await fillForm(utils);
    fireEvent.press(utils.getByText('Join'));
    await waitFor(() => utils.getByText(/Too many emails were sent/));
    expect(store.joinLeague).not.toHaveBeenCalled();
    expect(handoff.isLeagueJoinHeld()).toBe(false);
  });

  test('a project that still confirms emails ends on "Check your email"', async () => {
    signUpForLeague.mockResolvedValue('confirmEmail');
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Join'));
    await fillForm(utils);
    fireEvent.press(utils.getByText('Join'));
    await waitFor(() => utils.getByText('Check your email'));
    expect(store.joinLeague).not.toHaveBeenCalled();
    expect(handoff.isLeagueJoinHeld()).toBe(false);
  });

  test('a failed join keeps the account and the hold; retry reuses them', async () => {
    store.joinLeague.mockRejectedValueOnce(new Error('You need a connection to do this.'));
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Join'));
    await fillForm(utils);
    fireEvent.press(utils.getByText('Join'));
    await waitFor(() => utils.getByText('You need a connection to do this.'));
    expect(handoff.isLeagueJoinHeld()).toBe(true);

    fireEvent.press(utils.getByText('Join'));
    await waitFor(() => expect(store.joinLeague).toHaveBeenCalledTimes(2));
    expect(signUpForLeague).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(handoff.isLeagueJoinHeld()).toBe(false));
  });

  test('a double tap on Join signs up once and joins once', async () => {
    let finish;
    signUpForLeague.mockReturnValueOnce(new Promise((r) => { finish = r; }));
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Join'));
    await fillForm(utils);
    fireEvent.press(utils.getByText('Join'));
    fireEvent.press(utils.getByText('Join'));
    finish('session');
    await waitFor(() => expect(store.joinLeague).toHaveBeenCalledTimes(1));
    expect(signUpForLeague).toHaveBeenCalledTimes(1);
  });

  test('leaving the screen after a failed join lets go of the hold', async () => {
    store.joinLeague.mockRejectedValueOnce(new Error('You need a connection to do this.'));
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Join'));
    await fillForm(utils);
    fireEvent.press(utils.getByText('Join'));
    await waitFor(() => utils.getByText('You need a connection to do this.'));
    expect(handoff.isLeagueJoinHeld()).toBe(true);
    utils.unmount();
    expect(handoff.isLeagueJoinHeld()).toBe(false);
  });

  test('Continue with Google stores the league to land on, then starts the Google sign-in', async () => {
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Continue with Google'));
    fireEvent.press(utils.getByText('Continue with Google'));
    await waitFor(() => expect(mockGoogle).toHaveBeenCalledWith('google'));
    expect(await takeAfterAuth()).toEqual({ screen: 'JoinLeague', params: { code: 'MULL7Q4K' } });
  });

  test('a new account stores the league before signing up, then the board once joined', async () => {
    let storedBeforeSignUp = null;
    signUpForLeague.mockImplementation(async () => {
      storedBeforeSignUp = await takeAfterAuth();
      return 'session';
    });
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Join'));
    await fillForm(utils);
    fireEvent.press(utils.getByText('Join'));
    await waitFor(() => expect(handoff.isLeagueJoinHeld()).toBe(false));
    expect(storedBeforeSignUp).toEqual({ screen: 'JoinLeague', params: { code: 'MULL7Q4K' } });
    // After onboarding: straight onto the board (the just-joined forward is spent by then).
    expect(await takeAfterAuth()).toEqual({ screen: 'LeagueBoard', params: { leagueId: 'L1' } });
  });

  test('a new account whose join is a request lands on the request board after onboarding', async () => {
    store.joinLeague.mockResolvedValue({ leagueId: 'L1', pending: true, requestId: 'R1', kind: 'new' });
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Join'));
    await fillForm(utils);
    fireEvent.press(utils.getByText('Join'));
    await waitFor(() => utils.getByText('Pending'));
    expect(await takeAfterAuth()).toEqual({
      screen: 'LeagueBoard', params: { requestCode: 'MULL7Q4K', name: 'El Club del Mulligan' },
    });
  });

  test('the "already has an account" error clears when the email changes', async () => {
    signUpForLeague.mockResolvedValue('emailTaken');
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Join'));
    await fillForm(utils);
    fireEvent.press(utils.getByText('Join'));
    await waitFor(() => utils.getByText(/That email already has a Golf Partner account\./));
    fireEvent.changeText(utils.getByLabelText('Email'), 'other@example.com');
    expect(utils.queryByText(/That email already has a Golf Partner account\./)).toBeNull();
  });

  test('initialTab "account" opens on the log-in form', async () => {
    const utils = render(wrap(<JoinLeagueLinkScreen code="MULL7Q4K" initialTab="account" />));
    await waitFor(() => utils.getByText('AuthForm:signin'));
  });

  test('an archived league cannot be joined', async () => {
    store.getLeagueInvitePreview.mockResolvedValue({ ...PREVIEW, archived: true });
    const utils = renderScreen();
    await waitFor(() => utils.getByText("This league is archived and can't be joined."));
    await fillForm(utils);
    fireEvent.press(utils.getByText('Join'));
    expect(signUpForLeague).not.toHaveBeenCalled();
  });

  test('an unknown code shows the invalid-code state', async () => {
    store.getLeagueInvitePreview.mockResolvedValue(null);
    const utils = renderScreen();
    await waitFor(() => utils.getByText("This invite code isn't valid"));
    fireEvent.press(utils.getByText('Sign in'));
    await waitFor(() => utils.getByText('AuthScreen'));
  });

  test('a failed preview still lets a new person join', async () => {
    store.getLeagueInvitePreview.mockRejectedValue(new Error('offline'));
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Join'));
    await fillForm(utils);
    fireEvent.press(utils.getByText('Join'));
    await waitFor(() => expect(store.joinLeague).toHaveBeenCalledWith('MULL7Q4K', 24, 'Lucía Pérez'));
  });

  describe('with reserved spots', () => {
    const WITH_SPOTS = {
      ...PREVIEW,
      invitees: [
        { id: 'I3', name: 'Pablo Serrano', claimed: true },
        { id: 'I1', name: 'Javi Ortega', claimed: false },
        { id: 'I2', name: 'Pilar Sanz', claimed: false },
      ],
    };
    beforeEach(() => { store.getLeagueInvitePreview.mockResolvedValue(WITH_SPOTS); });

    test('"Who are you?" lists every spot, the claimed one last with its chip', async () => {
      const utils = renderScreen();
      await waitFor(() => utils.getByText('Who are you?'));
      expect(utils.getByText('Javi saved a spot for these players.')).toBeTruthy();
      expect(utils.getByText('Claimed')).toBeTruthy();
      const rows = utils.getAllByRole('button').map((b) => b.props.accessibilityLabel).filter(Boolean);
      expect(rows.slice(0, 3)).toEqual(['Javi Ortega', 'Pilar Sanz', 'Pablo Serrano, Claimed']);
      expect(utils.getByText('Javi approves it')).toBeTruthy();
      expect(utils.queryByLabelText('Name')).toBeNull();
    });

    test('a free spot greets, keeps its handicap and joins at once with the spot id', async () => {
      store.getLeagueInvitee.mockResolvedValue({ id: 'I1', name: 'Javi Ortega', handicap: 18.4, claimed: false });
      const utils = renderScreen();
      await waitFor(() => utils.getByText('Javi Ortega'));
      fireEvent.press(utils.getByText('Javi Ortega'));
      await waitFor(() => utils.getByText('Hi Javi, your spot is ready'));
      expect(utils.getByText('18.4')).toBeTruthy();
      expect(utils.queryByLabelText('Handicap')).toBeNull();
      expect(utils.getByLabelText('Name').props.value).toBe('Javi Ortega');
      fireEvent.changeText(utils.getByLabelText('Email'), 'javi@example.com');
      fireEvent.changeText(utils.getByLabelText('Password'), 'secret1');
      fireEvent.press(utils.getByText('Join'));
      await waitFor(() => expect(store.joinLeague).toHaveBeenCalledWith('MULL7Q4K', 18.4, 'Javi Ortega', 'I1'));
    });

    test('a claimed spot greets with what it holds and sends a request; Pending, then Open league', async () => {
      store.getLeagueInvitee.mockResolvedValue({
        id: 'I3', name: 'Pablo Serrano', handicap: 18, claimed: true,
        claimedAt: '2026-11-26T21:40:00Z', holderHandicap: 14.2, holderCards: 2,
      });
      store.joinLeague.mockResolvedValue({ leagueId: 'L1', pending: true, requestId: 'R1', kind: 'reclaim' });
      const utils = renderScreen();
      await waitFor(() => utils.getByText('Pablo Serrano'));
      fireEvent.press(utils.getByText('Pablo Serrano'));
      await waitFor(() => utils.getByText('Hi Pablo, your spot is in use'));
      expect(utils.getByText('14.2')).toBeTruthy();
      expect(utils.getByText('Cards')).toBeTruthy();
      expect(utils.getByText('2')).toBeTruthy();
      expect(utils.getByText('26 Nov')).toBeTruthy();
      expect(utils.getByText('Javi approves the account change.')).toBeTruthy();
      expect(utils.queryByText('Propose a different handicap')).toBeNull();
      expect(utils.queryByLabelText('Handicap')).toBeNull();

      fireEvent.changeText(utils.getByLabelText('Email'), 'pablo@example.com');
      fireEvent.changeText(utils.getByLabelText('Password'), 'secret1');
      fireEvent.press(utils.getByText('Send request'));
      await waitFor(() => utils.getByText("Pablo Serrano's spot"));
      expect(store.joinLeague).toHaveBeenCalledWith('MULL7Q4K', null, 'Pablo Serrano', 'I3');
      expect(utils.getByText('Pending')).toBeTruthy();
      expect(utils.getByText("We'll tell you when Javi decides.")).toBeTruthy();
      expect(handoff.isLeagueJoinHeld()).toBe(true);
      expect(handoff.consumeJustJoined('MULL7Q4K')).toBe(false);

      fireEvent.press(utils.getByText('Open league'));
      expect(handoff.isLeagueJoinHeld()).toBe(false);
    });

    test('"I\'m not on the list" asks for a handicap and sends a new-player request', async () => {
      store.joinLeague.mockResolvedValue({ leagueId: 'L1', pending: true, requestId: 'R2', kind: 'new' });
      const utils = renderScreen();
      await waitFor(() => utils.getByText("I'm not on the list"));
      fireEvent.press(utils.getByText("I'm not on the list"));
      await waitFor(() => utils.getByLabelText('Handicap'));
      expect(utils.getByLabelText('Name').props.value).toBe('');
      expect(utils.getByText('League cap: 30.0. Javi confirms it.')).toBeTruthy();
      await fillForm(utils, { hcp: '18.4' });
      fireEvent.press(utils.getByText('Send request'));
      await waitFor(() => utils.getByText('Joining the league'));
      expect(store.joinLeague).toHaveBeenCalledWith('MULL7Q4K', 18.4, 'Lucía Pérez');
    });

    test('Google after picking a spot carries the spot across the sign-in', async () => {
      store.getLeagueInvitee.mockResolvedValue({ id: 'I1', name: 'Javi Ortega', handicap: 18.4, claimed: false });
      const utils = renderScreen();
      await waitFor(() => utils.getByText('Javi Ortega'));
      fireEvent.press(utils.getByText('Javi Ortega'));
      await waitFor(() => utils.getByText('Hi Javi, your spot is ready'));
      fireEvent.press(utils.getByText('Continue with Google'));
      await waitFor(() => expect(mockGoogle).toHaveBeenCalled());
      expect(await takeAfterAuth()).toEqual({ screen: 'JoinLeague', params: { code: 'MULL7Q4K', spot: 'I1' } });
    });

    test('a spot removed meanwhile drops from the list', async () => {
      store.getLeagueInvitee.mockResolvedValue(null);
      const utils = renderScreen();
      await waitFor(() => utils.getByText('Javi Ortega'));
      fireEvent.press(utils.getByText('Javi Ortega'));
      await waitFor(() => expect(utils.queryByText('Javi Ortega')).toBeNull());
      expect(utils.getByText('Pilar Sanz')).toBeTruthy();
    });
  });
});
