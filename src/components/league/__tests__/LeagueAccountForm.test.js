import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';
import { ThemeProvider } from '../../../theme/ThemeContext';
import LeagueAccountForm, { accountFormErrors } from '../LeagueAccountForm';

const wrap = (ui) => <ThemeProvider>{ui}</ThemeProvider>;

describe('accountFormErrors', () => {
  test('name (when asked), email and a 6-character password', () => {
    expect(accountFormErrors({ name: '', email: 'x', password: '123' })).toEqual({
      nameError: 'Enter your name',
      emailError: 'Enter a valid email address',
      passwordError: 'Password must be at least 6 characters',
    });
    expect(accountFormErrors({ name: ' Ana ', email: 'ana@b.co', password: 'secret' }))
      .toEqual({ nameError: null, emailError: null, passwordError: null });
    expect(accountFormErrors({ withName: false, email: 'ana@b.co', password: 'secret' }).nameError).toBeNull();
  });
});

describe('LeagueAccountForm', () => {
  const base = {
    email: '', onChangeEmail: jest.fn(), password: '', onChangePassword: jest.fn(),
    submitLabel: 'Save account', onSubmit: jest.fn(),
  };
  beforeEach(() => jest.clearAllMocks());

  test('no name field unless asked; the eye shows the password', () => {
    const utils = render(wrap(<LeagueAccountForm {...base} password="secret1" />));
    expect(utils.queryByLabelText('Name')).toBeNull();
    expect(utils.getByLabelText('Password').props.secureTextEntry).toBe(true);
    fireEvent.press(utils.getByLabelText('Show password'));
    expect(utils.getByLabelText('Password').props.secureTextEntry).toBe(false);
    fireEvent.press(utils.getByText('Save account'));
    expect(base.onSubmit).toHaveBeenCalled();
  });

  test('an email in use says so under the field, with the log-in link', () => {
    const onLogIn = jest.fn();
    const utils = render(wrap(<LeagueAccountForm {...base} withName name="" onChangeName={jest.fn()} emailTaken onLogIn={onLogIn} />));
    expect(utils.getByLabelText('Name')).toBeTruthy();
    expect(utils.getByText(/That email already has a Golf Partner account\./)).toBeTruthy();
    fireEvent.press(utils.getByText('Log in instead'));
    expect(onLogIn).toHaveBeenCalled();
  });

  test('Google only when offered; busy locks the button', () => {
    const onGoogle = jest.fn();
    const utils = render(wrap(<LeagueAccountForm {...base} busy onGoogle={onGoogle} />));
    fireEvent.press(utils.getByText('Save account'));
    expect(base.onSubmit).not.toHaveBeenCalled();
    expect(utils.getByText('Continue with Google')).toBeTruthy();
    const none = render(wrap(<LeagueAccountForm {...base} />));
    expect(none.queryByText('Continue with Google')).toBeNull();
  });
});
