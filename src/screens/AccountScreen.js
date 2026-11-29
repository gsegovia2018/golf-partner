import React, { useEffect, useRef, useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, ScrollView, KeyboardAvoidingView, Platform,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import ScreenContainer from '../components/ScreenContainer';
import ScreenHeader from '../components/ui/ScreenHeader';
import { buttonStyles } from '../components/ui/Buttons';
import { useTabBarClearance } from '../navigation/tabBarChrome';
import LeagueAccountForm, { accountFormErrors } from '../components/league/LeagueAccountForm';
import { useConfirmSheet } from '../components/league/ConfirmSheet';
import useAsyncAction from '../hooks/useAsyncAction';
import { useAuth } from '../context/AuthContext';
import {
  saveGuestWithPassword, linkGuestToGoogle, isEmailTakenError, isIdentityTakenError, refreshSessionOnFocus,
} from '../lib/guestAccount';
import { setAfterAuth } from '../lib/afterAuth';
import { requestLeagueLogin } from '../lib/leagueJoinHandoff';
import { signOut } from '../lib/signOut';
import { useTheme } from '../theme/ThemeContext';
import { useT } from '../i18n';

// «Cuenta» (D-6): a guest saves the account they play with, keeping the same
// user (spot, cards and games stay): email + password, or Google linked to
// it. Opened from the league join screen and the board with { code }; once
// saved it goes back there with `accountSaved` set, and that screen says
// «Cuenta guardada» (App.js keeps the navigator: no onboarding for a guest
// who saves mid-run). On the web, Google leaves the page: the screen to come
// back to is stored (afterAuth) and App.js reopens it, or reopens this one
// with `linkError` when Google refused.
// A project that still confirms emails leaves the guest one step short: the
// screen says to check the email and refreshes the session whenever the app
// comes back, going back saved once the account is permanent.
// An email or Google account that already has an account offers «Iniciar
// sesión»: after the confirm sheet the guest is signed out and the league's
// invite link opens on its log-in tab.
export default function AccountScreen({ navigation, route }) {
  const { theme } = useTheme();
  const s = makeStyles(theme);
  const t = useT();
  const tabBarClearance = useTabBarClearance();
  const isGuest = !!useAuth()?.user?.is_anonymous;
  const code = route?.params?.code ?? null;
  const linkError = route?.params?.linkError ?? null;
  const { ask, sheet: confirmSheet } = useConfirmSheet();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [emailTaken, setEmailTaken] = useState(false);
  const [googleTaken, setGoogleTaken] = useState(false);
  const [errorText, setErrorText] = useState(null);
  const [checkEmail, setCheckEmail] = useState(false);
  const leftRef = useRef(false);
  const save = useAsyncAction(() => saveGuestWithPassword({ email, password }));
  const google = useAsyncAction(linkGuestToGoogle);

  const { emailError, passwordError } = accountFormErrors({ email, password, withName: false });
  const showErr = (msg) => (submitted ? msg : null);

  // Back from a refused Google link (web reload): say why.
  useEffect(() => {
    if (!linkError) return;
    const taken = isIdentityTakenError({ message: linkError });
    setGoogleTaken(taken);
    setErrorText(taken ? t('account.googleTaken') : t('account.failed'));
  }, [linkError, t]);

  // Waiting for the confirmation link: check again whenever the app returns.
  useEffect(() => (checkEmail ? refreshSessionOnFocus() : undefined), [checkEmail]);

  // Back where the player came from, telling that screen the account is
  // saved: React Navigation's SET_PARAMS action aimed at the previous route.
  function backSaved() {
    if (leftRef.current) return;
    leftRef.current = true;
    const state = navigation.getState?.();
    const prev = state?.routes?.[state.index - 1];
    if (prev) {
      navigation.dispatch({ type: 'SET_PARAMS', payload: { params: { accountSaved: Date.now() } }, source: prev.key });
    }
    navigation.goBack();
  }

  // The confirmation link was opened (refreshed on focus): saved.
  useEffect(() => {
    if (checkEmail && !isGuest) backSaved();
  }, [checkEmail, isGuest]); // eslint-disable-line react-hooks/exhaustive-deps

  async function onSave() {
    setSubmitted(true);
    if (emailError || passwordError || save.busy) return;
    setEmailTaken(false);
    setGoogleTaken(false);
    setErrorText(null);
    const res = await save.run();
    if (!res.ok) {
      const e = res.error;
      if (isEmailTakenError(e)) setEmailTaken(true);
      else if (e?.code === 'weak_password') setErrorText(t('auth.password.tooShort', { min: 6 }));
      else setErrorText(t('account.failed'));
      return;
    }
    if (res.value === 'saved') backSaved();
    else if (res.value === 'confirmEmail') setCheckEmail(true);
    else setErrorText(t('auth.emailThrottled'));
  }

  async function onGoogle() {
    setErrorText(null);
    setGoogleTaken(false);
    let redirectTo = null;
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      // The page leaves for Google: store the screen to come back to.
      const state = navigation.getState?.();
      const prev = state?.routes?.[state.index - 1];
      if (prev) await setAfterAuth({ screen: prev.name, params: prev.params ?? {}, linkFrom: 'account', code });
      redirectTo = `${window.location.origin}/${code ? `league/${code}` : ''}`;
    }
    const res = await google.run({ redirectTo });
    if (!res.ok) {
      const taken = isIdentityTakenError(res.error);
      setGoogleTaken(taken);
      setErrorText(taken ? t('account.googleTaken') : t('account.failed'));
      return;
    }
    // 'redirecting' (web) leaves the page; 'cancelled' stays here.
    if (res.value === 'linked') backSaved();
  }

  // The email or Google account is someone's account already: log in to it.
  async function logInInstead() {
    const yes = await ask({
      title: t('league.join.loginTitle'),
      message: t('league.join.loginBody'),
      confirmLabel: t('league.join.logIn'),
      cancelLabel: t('league.join.stayGuest'),
    });
    if (!yes) return;
    if (code) {
      await setAfterAuth({ screen: 'JoinLeague', params: { code } });
      requestLeagueLogin(code);
    }
    signOut().catch(() => {});
  }

  return (
    <ScreenContainer style={s.container} edges={['top']}>
      <ScreenHeader onBack={() => navigation.goBack()} title={t('account.title')} />
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <ScrollView contentContainerStyle={[s.content, { paddingBottom: tabBarClearance }]} keyboardShouldPersistTaps="handled">
          <Text style={s.lead}>{t('account.saveLead')}</Text>
          {checkEmail ? (
            <View style={s.infoCard}>
              <Feather name="mail" size={18} color={theme.accent.primary} />
              <Text style={s.infoTitle}>{t('auth.checkEmail.title')}</Text>
            </View>
          ) : (
            <View style={s.card}>
              <LeagueAccountForm
                email={email}
                onChangeEmail={(v) => {
                  setEmail(v);
                  // The "already has an account" error is about the old address.
                  if (emailTaken) setEmailTaken(false);
                }}
                emailError={showErr(emailError)}
                emailTaken={emailTaken}
                password={password}
                onChangePassword={setPassword}
                passwordError={showErr(passwordError)}
                errorText={errorText}
                submitLabel={t('account.save')}
                onSubmit={onSave}
                busy={save.busy}
                onGoogle={onGoogle}
                googleBusy={google.busy}
              />
              {(emailTaken || googleTaken) && (
                <TouchableOpacity style={s.secondaryBtn} onPress={logInInstead} activeOpacity={0.8} accessibilityRole="button">
                  <Text style={s.secondaryText}>{t('league.join.logIn')}</Text>
                </TouchableOpacity>
              )}
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
      {confirmSheet}
    </ScreenContainer>
  );
}

function makeStyles(theme) {
  const cardBorder = theme.isDark ? theme.glass?.border : theme.border.default;
  const btn = buttonStyles(theme);
  return StyleSheet.create({
    container: { ...StyleSheet.absoluteFillObject, backgroundColor: theme.bg.primary },
    content: { padding: 16, width: '100%', maxWidth: 520, alignSelf: 'center' },
    lead: { fontFamily: 'PlusJakartaSans-Medium', color: theme.text.secondary, fontSize: 13, lineHeight: 18, marginBottom: 12 },
    card: {
      backgroundColor: theme.bg.card, borderRadius: 16, borderWidth: 1, borderColor: cardBorder, padding: 16,
      ...(theme.isDark ? {} : theme.shadow.card),
    },
    infoCard: {
      flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: theme.bg.card, borderRadius: 16,
      borderWidth: 1, borderColor: cardBorder, padding: 16,
    },
    infoTitle: { flex: 1, fontFamily: 'PlusJakartaSans-Bold', color: theme.text.primary, fontSize: 14 },
    secondaryBtn: { ...btn.secondaryBtn, marginTop: 12 },
    secondaryText: btn.secondaryText,
  });
}
