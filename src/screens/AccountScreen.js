import React, { useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, KeyboardAvoidingView, Platform,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import ScreenContainer from '../components/ScreenContainer';
import ScreenHeader from '../components/ui/ScreenHeader';
import { useTabBarClearance } from '../navigation/tabBarChrome';
import LeagueAccountForm, { accountFormErrors } from '../components/league/LeagueAccountForm';
import useAsyncAction from '../hooks/useAsyncAction';
import {
  saveGuestWithPassword, linkGuestToGoogle, isEmailTakenError, isIdentityTakenError,
} from '../lib/guestAccount';
import { useTheme } from '../theme/ThemeContext';
import { useT } from '../i18n';

// «Cuenta» (D-6): a guest saves the account they play with, keeping the same
// user (spot, cards and games stay): email + password, or Google linked to
// it. Opened from the league join screen and the board; once saved it goes
// back there with `accountSaved` set, and that screen says «Cuenta guardada».
// A project that still confirms emails leaves the guest one step short: the
// screen then says to check the email (the account turns permanent when the
// link is opened).
export default function AccountScreen({ navigation }) {
  const { theme } = useTheme();
  const s = makeStyles(theme);
  const t = useT();
  const tabBarClearance = useTabBarClearance();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [emailTaken, setEmailTaken] = useState(false);
  const [errorText, setErrorText] = useState(null);
  const [checkEmail, setCheckEmail] = useState(false);
  const save = useAsyncAction(() => saveGuestWithPassword({ email, password }));
  const google = useAsyncAction(linkGuestToGoogle);

  const { emailError, passwordError } = accountFormErrors({ email, password, withName: false });
  const showErr = (msg) => (submitted ? msg : null);

  // Back where the player came from, telling that screen the account is
  // saved: React Navigation's SET_PARAMS action aimed at the previous route.
  function backSaved() {
    const state = navigation.getState?.();
    const prev = state?.routes?.[state.index - 1];
    if (prev) {
      navigation.dispatch({ type: 'SET_PARAMS', payload: { params: { accountSaved: Date.now() } }, source: prev.key });
    }
    navigation.goBack();
  }

  async function onSave() {
    setSubmitted(true);
    if (emailError || passwordError || save.busy) return;
    setEmailTaken(false);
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
    const res = await google.run();
    if (!res.ok) {
      setErrorText(isIdentityTakenError(res.error) ? t('account.googleTaken') : t('account.failed'));
      return;
    }
    // 'redirecting' (web) leaves the page; 'cancelled' stays here.
    if (res.value === 'linked') backSaved();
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
                onChangeEmail={setEmail}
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
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </ScreenContainer>
  );
}

function makeStyles(theme) {
  const cardBorder = theme.isDark ? theme.glass?.border : theme.border.default;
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
  });
}
