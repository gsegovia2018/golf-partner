import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { ThemeProvider } from '../../theme/ThemeContext';
import AccountScreen from '../AccountScreen';

jest.mock('../../lib/guestAccount', () => {
  const actual = jest.requireActual('../../lib/guestAccount');
  return {
    ...actual, saveGuestWithPassword: jest.fn(), linkGuestToGoogle: jest.fn(), refreshSessionOnFocus: jest.fn(() => jest.fn()),
  };
});
const mockAuth = { user: { id: 'g1', is_anonymous: true } };
jest.mock('../../context/AuthContext', () => ({ useAuth: () => mockAuth }));
jest.mock('../../lib/signOut', () => ({ signOut: jest.fn(() => Promise.resolve()) }));

const { saveGuestWithPassword, linkGuestToGoogle, refreshSessionOnFocus } = require('../../lib/guestAccount');
const { signOut } = require('../../lib/signOut');
const handoff = require('../../lib/leagueJoinHandoff');
const { takeAfterAuth } = require('../../lib/afterAuth');

const wrap = (ui) => <ThemeProvider>{ui}</ThemeProvider>;
const makeNav = () => ({
  goBack: jest.fn(),
  dispatch: jest.fn(),
  getState: () => ({ index: 1, routes: [{ key: 'board-1', name: 'LeagueBoard' }, { key: 'acc-1', name: 'Account' }] }),
});

async function fill(utils, email = 'lucia@example.com', password = 'secret1') {
  fireEvent.changeText(utils.getByLabelText('Email'), email);
  fireEvent.changeText(utils.getByLabelText('Password'), password);
}

describe('AccountScreen', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockAuth.user = { id: 'g1', is_anonymous: true };
    handoff.clearLeagueLogin();
  });

  test('says what stays, offers email + password or Google', () => {
    const utils = render(wrap(<AccountScreen navigation={makeNav()} />));
    expect(utils.getByText('Account')).toBeTruthy();
    expect(utils.getByText('Your spot, cards and games stay.')).toBeTruthy();
    expect(utils.getByText('Save account')).toBeTruthy();
    expect(utils.getByText('Continue with Google')).toBeTruthy();
    expect(utils.queryByLabelText('Name')).toBeNull();
  });

  test('checks the fields before saving', async () => {
    const utils = render(wrap(<AccountScreen navigation={makeNav()} />));
    await fill(utils, 'nope', '123');
    fireEvent.press(utils.getByText('Save account'));
    await waitFor(() => utils.getByText('Enter a valid email address'));
    expect(utils.getByText('Password must be at least 6 characters')).toBeTruthy();
    expect(saveGuestWithPassword).not.toHaveBeenCalled();
  });

  test('saved: back to the previous screen with accountSaved', async () => {
    saveGuestWithPassword.mockResolvedValue('saved');
    const navigation = makeNav();
    const utils = render(wrap(<AccountScreen navigation={navigation} />));
    await fill(utils);
    fireEvent.press(utils.getByText('Save account'));
    await waitFor(() => expect(navigation.goBack).toHaveBeenCalled());
    expect(saveGuestWithPassword).toHaveBeenCalledWith({ email: 'lucia@example.com', password: 'secret1' });
    const action = navigation.dispatch.mock.calls[0][0];
    expect(action.type).toBe('SET_PARAMS');
    expect(action.source).toBe('board-1');
    expect(action.payload.params.accountSaved).toEqual(expect.any(Number));
  });

  test('an email in use says so under the field and stays', async () => {
    saveGuestWithPassword.mockRejectedValue({ code: 'email_exists', status: 422, message: 'already been registered' });
    const navigation = makeNav();
    const utils = render(wrap(<AccountScreen navigation={navigation} />));
    await fill(utils);
    fireEvent.press(utils.getByText('Save account'));
    await waitFor(() => utils.getByText(/That email already has a Golf Partner account\./));
    expect(navigation.goBack).not.toHaveBeenCalled();
  });

  test('the "already has an account" error clears when the email changes', async () => {
    saveGuestWithPassword.mockRejectedValue({ code: 'email_exists', status: 422, message: 'already been registered' });
    const utils = render(wrap(<AccountScreen navigation={makeNav()} />));
    await fill(utils);
    fireEvent.press(utils.getByText('Save account'));
    await waitFor(() => utils.getByText(/That email already has a Golf Partner account\./));
    fireEvent.changeText(utils.getByLabelText('Email'), 'other@example.com');
    expect(utils.queryByText(/That email already has a Golf Partner account\./)).toBeNull();
    expect(utils.queryByText('Log in')).toBeNull();
  });

  test('confirmation still on: check the email; throttled: says so', async () => {
    saveGuestWithPassword.mockResolvedValueOnce('confirmEmail');
    const first = render(wrap(<AccountScreen navigation={makeNav()} />));
    await fill(first);
    fireEvent.press(first.getByText('Save account'));
    await waitFor(() => first.getByText('Check your email'));
    first.unmount();

    saveGuestWithPassword.mockResolvedValueOnce('throttled');
    const second = render(wrap(<AccountScreen navigation={makeNav()} />));
    await fill(second);
    fireEvent.press(second.getByText('Save account'));
    await waitFor(() => second.getByText(/Too many emails were sent/));
  });

  test('confirm-email: refreshes on focus, and goes back saved once the guest is permanent', async () => {
    saveGuestWithPassword.mockResolvedValue('confirmEmail');
    const navigation = makeNav();
    const utils = render(wrap(<AccountScreen navigation={navigation} />));
    await fill(utils);
    fireEvent.press(utils.getByText('Save account'));
    await waitFor(() => utils.getByText('Check your email'));
    expect(refreshSessionOnFocus).toHaveBeenCalled();
    mockAuth.user = { id: 'g1', is_anonymous: false };
    utils.rerender(wrap(<AccountScreen navigation={navigation} />));
    await waitFor(() => expect(navigation.goBack).toHaveBeenCalled());
  });

  test("email taken: «Log in» asks first, then signs out to that league's log-in", async () => {
    saveGuestWithPassword.mockRejectedValue({ code: 'email_exists', status: 422, message: 'already been registered' });
    const utils = render(wrap(<AccountScreen navigation={makeNav()} route={{ params: { code: 'MULL' } }} />));
    expect(utils.queryByText('Log in')).toBeNull();
    await fill(utils);
    fireEvent.press(utils.getByText('Save account'));
    await waitFor(() => utils.getByText('Log in'));
    fireEvent.press(utils.getByText('Log in'));
    await waitFor(() => utils.getByText('Log in to your account?'));
    expect(signOut).not.toHaveBeenCalled();
    fireEvent.press(utils.getAllByText('Log in').pop());
    await waitFor(() => expect(signOut).toHaveBeenCalled());
    expect(handoff.leagueLoginCode()).toBe('MULL');
    expect(await takeAfterAuth()).toEqual({ screen: 'JoinLeague', params: { code: 'MULL' } });
  });

  test('back from a refused Google link (web reload): the error and «Log in»', () => {
    const utils = render(wrap(<AccountScreen navigation={makeNav()} route={{ params: { code: 'MULL', linkError: 'Identity is already linked to another user' } }} />));
    expect(utils.getByText('That Google account belongs to another player.')).toBeTruthy();
    expect(utils.getByText('Log in')).toBeTruthy();
  });

  test('Google: linked goes back saved; a Google account already used says so', async () => {
    linkGuestToGoogle.mockResolvedValueOnce('linked');
    const navigation = makeNav();
    const utils = render(wrap(<AccountScreen navigation={navigation} />));
    fireEvent.press(utils.getByText('Continue with Google'));
    await waitFor(() => expect(navigation.goBack).toHaveBeenCalled());

    linkGuestToGoogle.mockRejectedValueOnce({ code: 'identity_already_exists', message: 'Identity is already linked' });
    const other = render(wrap(<AccountScreen navigation={makeNav()} />));
    fireEvent.press(other.getByText('Continue with Google'));
    await waitFor(() => other.getByText('That Google account belongs to another player.'));
  });
});
