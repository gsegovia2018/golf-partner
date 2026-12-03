import React, { useEffect, useRef, useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, ScrollView, ActivityIndicator, KeyboardAvoidingView, Platform,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useTheme } from '../theme/ThemeContext';
import { buttonStyles } from '../components/ui/Buttons';
import LeagueHero from '../components/league/LeagueHero';
import { useT, formatDate } from '../i18n';
import { signUpForLeague } from '../lib/leagueSignUp';
import { setAfterAuth } from '../lib/afterAuth';
import { getLeagueInvitePreview } from '../store/leagueStore';
import useAsyncAction from '../hooks/useAsyncAction';
import useAuthSignIn from '../hooks/useAuthSignIn';
import { formatEuros, currentMonthKey } from '../store/leagueView';
import AuthForm from '../components/AuthForm';
import LeagueAccountForm, { accountFormErrors } from '../components/league/LeagueAccountForm';
import AuthScreen from './AuthScreen';

// Shown pre-session when someone opens a /league/CODE invite. Account first,
// spot second: the league in a hero, then «Crea tu cuenta» (Google, or name,
// email and password) and «¿Ya usas Golf Partner? Iniciar sesión». No spot,
// handicap or join here: a league takes accounts only, and the signed-in
// JoinLeagueScreen has the spot picker, the handicap and the join or request.
//
// Before any sign-in the league is stored (afterAuth → JoinLeague { code }):
// the new session swaps this screen for the navigator, onboarding runs for a
// new account, and App.js then opens JoinLeague for this code. Google leaves
// the page on the web, so the stored target is what brings it back. An email
// sign-up that makes no session (the project confirms emails, the address is
// taken, or the email was throttled) stays here and says so. `initialTab`
// 'account' opens on the log-in form (a guest sent here to log in).
export default function JoinLeagueLinkScreen({ code, initialTab = 'new' }) {
  const { theme } = useTheme();
  const s = makeStyles(theme);
  const t = useT();

  const [preview, setPreview] = useState(null);
  const [state, setState] = useState('loading'); // loading | ready | notfound | error
  const [tab, setTab] = useState(initialTab); // new | account
  const [showSignIn, setShowSignIn] = useState(false);
  const [checkEmail, setCheckEmail] = useState(false);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState(null); // null | { kind: 'taken' } | { kind: 'other', text }
  // Once a session exists App.js swaps this screen out; nothing signs up twice
  // in between.
  const madeRef = useRef(false);
  // One sign-up at a time (ref-guarded): a double tap can't make two accounts.
  const create = useAsyncAction(async () => {
    await setAfterAuth({ screen: 'JoinLeague', params: { code } });
    return signUpForLeague({ email, password, name });
  });
  const { signInWithProvider, oauthLoading } = useAuthSignIn({ mode: 'signup' });

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const p = await getLeagueInvitePreview(code);
        if (cancelled) return;
        if (!p) { setState('notfound'); return; }
        setPreview(p);
        setState('ready');
      } catch {
        // The preview is a nicety; the account can be made without it.
        if (!cancelled) setState('error');
      }
    })();
    return () => { cancelled = true; };
  }, [code]);

  if (showSignIn) return <AuthScreen />;

  const { nameError, emailError, passwordError } = accountFormErrors({ name, email, password });
  const formValid = !nameError && !emailError && !passwordError;
  const archived = !!preview?.archived;

  async function handleCreate() {
    setSubmitted(true);
    if (!formValid || archived || madeRef.current) return;
    setError(null);
    const res = await create.run();
    if (!res.ok) {
      const e = res.error;
      setError({
        kind: 'other',
        text: e?.code === 'weak_password' ? t('auth.password.tooShort', { min: 6 }) : t('league.join.createFailed'),
      });
      return;
    }
    if (res.value === 'session') { madeRef.current = true; return; }
    if (res.value === 'emailTaken') setError({ kind: 'taken' });
    else if (res.value === 'confirmEmail') setCheckEmail(true);
    else setError({ kind: 'other', text: t('auth.emailThrottled') });
  }

  // Google leaves this screen (web: the page; native: the session swaps in
  // the navigator): the league is stored to land on.
  async function continueWithGoogle() {
    await setAfterAuth({ screen: 'JoinLeague', params: { code } });
    signInWithProvider('google');
  }

  function switchTab(next) {
    if (next === tab || create.busy) return;
    setError(null);
    setTab(next);
  }

  if (state === 'loading') {
    return (
      <View style={s.screen}>
        <View style={s.center}><ActivityIndicator color={theme.accent.primary} /></View>
      </View>
    );
  }

  if (state === 'notfound') {
    return (
      <View style={s.screen}>
        <View style={s.center}>
          <Feather name="help-circle" size={40} color={theme.text.muted} />
          <Text style={s.emptyTitle}>{t('league.join.invalidCode')}</Text>
          <Text style={s.emptyText}>{t('league.join.checkCode')}</Text>
          <TouchableOpacity style={s.secondaryBtn} onPress={() => setShowSignIn(true)} activeOpacity={0.8}>
            <Text style={s.secondaryText}>{t('league.join.signIn')}</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  }

  const meta = preview
    ? [
      t('league.join.members', { count: preview.memberCount }),
      t('league.join.monthOpen', { month: formatDate(`${currentMonthKey()}-01`, 'monthName') }),
      preview.entryFeeCents > 0 ? t('league.join.entryFee', { fee: formatEuros(preview.entryFeeCents) }) : t('league.join.noEntryFee'),
    ].join(' · ')
    : null;
  const admin = preview?.adminFirstName;
  const showErr = (msg) => (submitted ? msg : null);

  const hero = (
    <LeagueHero
      style={{ marginBottom: 16 }}
      overline={admin ? t('league.join.invitedYou', { name: admin.toUpperCase() }) : t('league.join.youreInvited')}
      name={preview?.name ?? t('league.join.leagueInvite')}
      meta={meta}
    />
  );

  const errorText = error?.kind === 'other' ? error.text
    : archived ? t('league.join.archived') : null;

  let body;
  if (tab === 'account') {
    body = (
      <>
        {hero}
        <View style={s.card}><AuthForm mode="signin" /></View>
        <Text style={s.note}>
          {t('league.join.noAccountYet')}
          <Text style={s.link} onPress={() => switchTab('new')} accessibilityRole="link">{t('league.join.createAccount')}</Text>
        </Text>
      </>
    );
  } else if (checkEmail) {
    // The project still confirms emails: the league opens once the link is.
    body = (
      <>
        {hero}
        <View style={s.infoCard}>
          <Feather name="mail" size={18} color={theme.accent.primary} style={{ marginRight: 12, marginTop: 1 }} />
          <View style={{ flex: 1 }}>
            <Text style={s.infoTitle}>{t('auth.checkEmail.title')}</Text>
            <Text style={s.infoSub}>{t('auth.confirmAccount.body')}</Text>
          </View>
        </View>
      </>
    );
  } else {
    body = (
      <>
        {hero}
        <Text style={s.stepTitle}>{t('league.join.createTitle')}</Text>
        <Text style={s.stepHint}>{t('league.join.createSub')}</Text>
        <View style={s.card}>
          <LeagueAccountForm
            withName
            googleFirst
            name={name}
            onChangeName={setName}
            nameError={showErr(nameError)}
            email={email}
            onChangeEmail={(v) => {
              setEmail(v);
              // The "already has an account" error is about the old address.
              if (error?.kind === 'taken') setError(null);
            }}
            emailError={showErr(emailError)}
            emailTaken={error?.kind === 'taken'}
            onLogIn={() => switchTab('account')}
            password={password}
            onChangePassword={setPassword}
            passwordError={showErr(passwordError)}
            errorText={errorText}
            submitLabel={t('league.join.createAccount')}
            onSubmit={handleCreate}
            busy={create.busy}
            disabled={archived}
            onGoogle={continueWithGoogle}
            googleBusy={oauthLoading === 'google'}
          />
        </View>
        <Text style={s.note}>
          {t('league.join.alreadyUse')}
          <Text style={s.link} onPress={() => switchTab('account')} accessibilityRole="link">{t('league.join.logIn')}</Text>
        </Text>
      </>
    );
  }

  return (
    <KeyboardAvoidingView style={s.screen} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        {body}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function makeStyles(theme) {
  const cardBorder = theme.isDark ? theme.glass?.border : theme.border.default;
  const btn = buttonStyles(theme);
  return StyleSheet.create({
    screen: { flex: 1, backgroundColor: theme.bg.primary },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
    content: { padding: 20, paddingBottom: 40, width: '100%', maxWidth: 460, alignSelf: 'center' },
    emptyTitle: { fontFamily: 'PlusJakartaSans-Bold', color: theme.text.primary, fontSize: 18, lineHeight: 24, marginTop: 14, textAlign: 'center' },
    emptyText: { fontFamily: 'PlusJakartaSans-Medium', color: theme.text.secondary, fontSize: 13, marginTop: 6, marginBottom: 18, textAlign: 'center' },
    card: {
      backgroundColor: theme.bg.card, borderRadius: 16, borderWidth: 1, borderColor: cardBorder, padding: 16,
    },
    link: { color: theme.accent.primary, textDecorationLine: 'underline' },
    note: {
      fontFamily: 'PlusJakartaSans-Medium', color: theme.text.secondary, fontSize: 12, lineHeight: 17,
      textAlign: 'center', marginTop: 12,
    },
    stepTitle: { fontFamily: 'PlayfairDisplay-Bold', color: theme.text.primary, fontSize: 24, letterSpacing: -0.3 },
    stepHint: {
      fontFamily: 'PlusJakartaSans-Medium', color: theme.text.secondary, fontSize: 13, lineHeight: 18,
      marginTop: 4, marginBottom: 14,
    },
    infoCard: {
      flexDirection: 'row', backgroundColor: theme.bg.card, borderRadius: 16, borderWidth: 1,
      borderColor: cardBorder, padding: 16, marginBottom: 12,
    },
    infoTitle: { fontFamily: 'PlusJakartaSans-Bold', color: theme.text.primary, fontSize: 14 },
    infoSub: { fontFamily: 'PlusJakartaSans-Medium', color: theme.text.secondary, fontSize: 12, lineHeight: 17, marginTop: 2 },
    secondaryBtn: { ...btn.secondaryBtn, paddingHorizontal: 28 },
    secondaryText: btn.secondaryText,
  });
}
