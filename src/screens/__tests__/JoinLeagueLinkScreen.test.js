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
// The log-in form is AuthScreen's; its own behaviour is tested there.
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
const { takeAfterAuth } = require('../../lib/afterAuth');

const PREVIEW = {
  name: 'El Club del Mulligan', adminFirstName: 'Javi', memberCount: 7,
  entryFeeCents: 3000, handicapCap: 30, archived: false,
  invitees: [{ id: 'I1', name: 'Lucía Pérez', claimed: false }],
};
const wrap = (ui) => <ThemeProvider>{ui}</ThemeProvider>;
const renderScreen = (props = {}) => render(wrap(<JoinLeagueLinkScreen code="MULL7Q4K" {...props} />));

function fillForm(utils, { name = 'Lucía Pérez', email = 'lucia@example.com', password = 'secret1' } = {}) {
  fireEvent.changeText(utils.getByLabelText('Name'), name);
  fireEvent.changeText(utils.getByLabelText('Email'), email);
  fireEvent.changeText(utils.getByLabelText('Password'), password);
}

describe('JoinLeagueLinkScreen', () => {
  beforeEach(async () => {
    jest.clearAllMocks();
    store.getLeagueInvitePreview.mockResolvedValue(PREVIEW);
    signUpForLeague.mockResolvedValue('session');
    await takeAfterAuth();
  });

  test('opens on «Create your account» under the hero: no spot list, no handicap, no join', async () => {
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Create your account'));
    expect(utils.getByText('El Club del Mulligan')).toBeTruthy();
    expect(utils.getByText('JAVI INVITED YOU')).toBeTruthy();
    expect(utils.getByText(/^7 members · \w+ open · entry 30 €$/)).toBeTruthy();
    expect(utils.getByText('Then you pick your spot in the league.')).toBeTruthy();
    expect(utils.getByText('Continue with Google')).toBeTruthy();
    expect(utils.getByLabelText('Name')).toBeTruthy();
    expect(utils.getByText('Create account')).toBeTruthy();
    expect(utils.queryByText('Lucía Pérez')).toBeNull();
    expect(utils.queryByLabelText('Handicap')).toBeNull();
    expect(utils.queryByText('Join')).toBeNull();
    expect(store.getLeagueInvitee).not.toHaveBeenCalled();
  });

  test('name, email and password are required', async () => {
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Create account'));
    fireEvent.press(utils.getByText('Create account'));
    await waitFor(() => utils.getByText('Enter your name'));
    expect(utils.getByText('Enter a valid email address')).toBeTruthy();
    expect(utils.getByText('Password must be at least 6 characters')).toBeTruthy();
    expect(signUpForLeague).not.toHaveBeenCalled();
  });

  test('email sign-up makes the account with the typed name and stores JoinLeague for the code; never joins', async () => {
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Create account'));
    fillForm(utils);
    fireEvent.press(utils.getByText('Create account'));
    await waitFor(() => expect(signUpForLeague).toHaveBeenCalledWith({
      email: 'lucia@example.com', password: 'secret1', name: 'Lucía Pérez',
    }));
    expect(await takeAfterAuth()).toEqual({ screen: 'JoinLeague', params: { code: 'MULL7Q4K' } });
    expect(store.joinLeague).not.toHaveBeenCalled();
  });

  test('a double tap signs up once', async () => {
    let finish;
    signUpForLeague.mockReturnValueOnce(new Promise((r) => { finish = r; }));
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Create account'));
    fillForm(utils);
    fireEvent.press(utils.getByText('Create account'));
    fireEvent.press(utils.getByText('Create account'));
    await waitFor(() => expect(signUpForLeague).toHaveBeenCalledTimes(1));
    finish('session');
    await waitFor(() => expect(signUpForLeague).toHaveBeenCalledTimes(1));
  });

  test('email already registered: the error sits under the email, the link opens the log-in form', async () => {
    signUpForLeague.mockResolvedValue('emailTaken');
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Create account'));
    fillForm(utils);
    fireEvent.press(utils.getByText('Create account'));
    await waitFor(() => utils.getByText(/already has a Golf Partner account/));
    fireEvent.press(utils.getByText('Log in instead'));
    await waitFor(() => utils.getByText('AuthForm:signin'));
  });

  test('the "already has an account" error clears when the email changes', async () => {
    signUpForLeague.mockResolvedValue('emailTaken');
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Create account'));
    fillForm(utils);
    fireEvent.press(utils.getByText('Create account'));
    await waitFor(() => utils.getByText(/already has a Golf Partner account/));
    fireEvent.changeText(utils.getByLabelText('Email'), 'other@example.com');
    expect(utils.queryByText(/already has a Golf Partner account/)).toBeNull();
  });

  test('a throttled sign-up says so', async () => {
    signUpForLeague.mockResolvedValue('throttled');
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Create account'));
    fillForm(utils);
    fireEvent.press(utils.getByText('Create account'));
    await waitFor(() => utils.getByText(/too many/i));
  });

  test('a project that still confirms emails ends on "Check your email"', async () => {
    signUpForLeague.mockResolvedValue('confirmEmail');
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Create account'));
    fillForm(utils);
    fireEvent.press(utils.getByText('Create account'));
    await waitFor(() => utils.getByText('Check your email'));
  });

  test('a sign-up that throws shows an error and allows a retry', async () => {
    signUpForLeague.mockRejectedValueOnce(Object.assign(new Error('boom'), { code: 'unexpected' }));
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Create account'));
    fillForm(utils);
    fireEvent.press(utils.getByText('Create account'));
    await waitFor(() => utils.getByText('Could not create the account. Please try again.'));
    fireEvent.press(utils.getByText('Create account'));
    await waitFor(() => expect(signUpForLeague).toHaveBeenCalledTimes(2));
  });

  test('Continue with Google stores JoinLeague for the code, then signs in', async () => {
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Continue with Google'));
    fireEvent.press(utils.getByText('Continue with Google'));
    await waitFor(() => expect(mockGoogle).toHaveBeenCalledWith('google'));
    expect(await takeAfterAuth()).toEqual({ screen: 'JoinLeague', params: { code: 'MULL7Q4K' } });
  });

  test('«Log in» shows the sign-in form, and back to «Create your account»', async () => {
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Log in'));
    expect(utils.getByText(/Already use Golf Partner\?/)).toBeTruthy();
    fireEvent.press(utils.getByText('Log in'));
    await waitFor(() => utils.getByText('AuthForm:signin'));
    expect(utils.queryByLabelText('Name')).toBeNull();
    fireEvent.press(utils.getByText('Create account'));
    await waitFor(() => utils.getByLabelText('Name'));
  });

  test('initialTab "account" opens on the log-in form', async () => {
    const utils = renderScreen({ initialTab: 'account' });
    await waitFor(() => utils.getByText('AuthForm:signin'));
  });

  test('an archived league says so and makes no account', async () => {
    store.getLeagueInvitePreview.mockResolvedValue({ ...PREVIEW, archived: true });
    const utils = renderScreen();
    await waitFor(() => utils.getByText("This league is archived and can't be joined."));
    fillForm(utils);
    fireEvent.press(utils.getByText('Create account'));
    expect(signUpForLeague).not.toHaveBeenCalled();
  });

  test('an unknown code shows the invalid-code state', async () => {
    store.getLeagueInvitePreview.mockResolvedValue(null);
    const utils = renderScreen();
    await waitFor(() => utils.getByText("This invite code isn't valid"));
    fireEvent.press(utils.getByText('Sign in'));
    await waitFor(() => utils.getByText('AuthScreen'));
  });

  test('a failed preview still lets a new person make the account', async () => {
    store.getLeagueInvitePreview.mockRejectedValue(new Error('offline'));
    const utils = renderScreen();
    await waitFor(() => utils.getByText('Create your account'));
    expect(utils.getByText('League invite')).toBeTruthy();
    fillForm(utils);
    fireEvent.press(utils.getByText('Create account'));
    await waitFor(() => expect(signUpForLeague).toHaveBeenCalled());
  });
});
