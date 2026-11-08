import React from 'react';
import { render, waitFor, fireEvent } from '@testing-library/react-native';
import { Alert } from 'react-native';
import { ThemeProvider } from '../../theme/ThemeContext';
import AuthScreen from '../AuthScreen';
import { supabase } from '../../lib/supabase';
import * as Linking from 'expo-linking';

jest.mock('@expo/vector-icons', () => ({
  Feather: 'Feather',
}));

jest.mock('../../lib/supabase', () => ({
  supabase: {
    auth: {
      exchangeCodeForSession: jest.fn(),
      signInWithOAuth: jest.fn(),
      signInWithPassword: jest.fn(),
      signUp: jest.fn(),
      resetPasswordForEmail: jest.fn(),
    },
  },
}));

jest.mock('expo-linking', () => ({
  getInitialURL: jest.fn(),
  addEventListener: jest.fn(() => ({ remove: jest.fn() })),
  createURL: jest.fn((path) => `golf://${path}`),
}));

jest.mock('expo-auth-session', () => ({
  makeRedirectUri: jest.fn(() => 'golf://auth'),
}));

jest.mock('expo-web-browser', () => ({
  openAuthSessionAsync: jest.fn(),
}));

jest.mock('../../theme/ThemeContext', () => ({
  ThemeProvider: ({ children }) => children,
  useTheme: () => ({
    theme: {
      bg: { card: '#ffffff', primary: '#ffffff', secondary: '#f3f4f6' },
      border: { default: '#d1d5db' },
      text: {
        primary: '#111827',
        muted: '#6b7280',
        inverse: '#ffffff',
      },
      accent: {
        primary: '#006747',
        light: '#e6f4ee',
      },
      destructive: '#dc2626',
      isDark: false,
    },
  }),
}));

describe('AuthScreen OAuth callbacks', () => {
  const wrap = (ui) => <ThemeProvider>{ui}</ThemeProvider>;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    Linking.getInitialURL.mockResolvedValue('golf://auth?code=google-code');
    supabase.auth.exchangeCodeForSession.mockResolvedValue({ error: null });
    require('../../hooks/useAuthSignIn').__resetOAuthCodesForTests?.();
  });

  afterEach(() => {
    Alert.alert.mockRestore();
  });

  test('exchanges native OAuth callback codes without showing debug alerts', async () => {
    render(wrap(<AuthScreen />));

    await waitFor(() => {
      expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledWith('google-code');
    });

    expect(Alert.alert).not.toHaveBeenCalledWith(
      'OAuth debug',
      expect.any(String),
    );
  });

  test('a remounted AuthScreen does not exchange the cold-start code again', async () => {
    // getInitialURL keeps returning the launch URL for the whole app run, so
    // every mount re-reads it; the one-time code must be claimed app-wide.
    const first = render(wrap(<AuthScreen />));
    await waitFor(() => expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(1));
    first.unmount();

    render(wrap(<AuthScreen />));
    await waitFor(() => expect(Linking.getInitialURL).toHaveBeenCalledTimes(2));
    await new Promise((r) => setImmediate(r));
    expect(supabase.auth.exchangeCodeForSession).toHaveBeenCalledTimes(1);
  });

  test('ignores password-recovery deep links so it does not double-consume the PKCE code', async () => {
    // AuthContext owns `golf://reset-password?code=` links. If AuthScreen's
    // OAuth handler also tried to exchange the one-time code, whichever lost
    // the race would either sign the user in (skipping the reset screen) or
    // show a bogus error. It must leave recovery URLs alone.
    Linking.getInitialURL.mockResolvedValue('golf://reset-password?code=recovery-code');

    render(wrap(<AuthScreen />));

    // Give the getInitialURL promise + effects a tick to settle.
    await waitFor(() => expect(Linking.getInitialURL).toHaveBeenCalled());
    expect(supabase.auth.exchangeCodeForSession).not.toHaveBeenCalled();
  });

  test('the link under the form switches between sign in and sign up', () => {
    const { getByText, queryByText } = render(wrap(<AuthScreen />));

    expect(getByText('Forgot password?')).toBeTruthy();
    fireEvent.press(getByText('Create an account'));

    expect(getByText('Create your account')).toBeTruthy();
    expect(getByText('Create Account')).toBeTruthy();
    expect(queryByText('Forgot password?')).toBeNull();

    fireEvent.press(getByText('Sign in'));
    expect(getByText('Forgot password?')).toBeTruthy();
  });

  test('shows Google sign-in without Apple sign-in', () => {
    const { getByText, queryByText } = render(wrap(<AuthScreen />));

    expect(getByText('Continue with Google')).toBeTruthy();
    expect(queryByText('Continue with Apple')).toBeNull();
  });

  test('a rate-limited reset email shows a plain explanation, not the raw Supabase message', async () => {
    supabase.auth.resetPasswordForEmail.mockResolvedValue({
      error: { code: 'over_email_send_rate_limit', status: 429, message: 'email rate limit exceeded' },
    });
    const { getByText, getByLabelText } = render(wrap(<AuthScreen />));

    fireEvent.changeText(getByLabelText('Email'), 'golfer@example.com');
    fireEvent.press(getByText('Forgot password?'));

    await waitFor(() => expect(Alert.alert).toHaveBeenCalledWith(
      'Error',
      expect.stringMatching(/^Too many emails were sent in the last hour/),
    ));
  });
});
