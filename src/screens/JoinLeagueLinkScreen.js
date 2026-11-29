import React, { useEffect, useRef, useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, ScrollView, ActivityIndicator, KeyboardAvoidingView, Platform,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useTheme } from '../theme/ThemeContext';
import { buttonStyles } from '../components/ui/Buttons';
import LeagueHero from '../components/league/LeagueHero';
import { useT, tr, formatNumber, formatDate } from '../i18n';
import { signOut } from '../lib/signOut';
import { signUpForLeague } from '../lib/leagueSignUp';
import { setAfterAuth } from '../lib/afterAuth';
import { holdLeagueJoin, releaseLeagueJoin, markJustJoined } from '../lib/leagueJoinHandoff';
import { getLeagueInvitePreview, getLeagueInvitee } from '../store/leagueStore';
import { joinAction, spotsForPicking, joinRequestTitle } from '../store/leagueJoinRequest';
import useLeagueJoin from '../hooks/useLeagueJoin';
import useAuthSignIn from '../hooks/useAuthSignIn';
import { parseMemberHandicap } from '../store/leagueDraft';
import { formatEuros, currentMonthKey, firstName } from '../store/leagueView';
import AuthForm from '../components/AuthForm';
import { LabeledField } from '../components/league/GuestIdentityFields';
import LeagueAccountForm, { accountFormErrors } from '../components/league/LeagueAccountForm';
import InitialsAvatar from '../components/league/InitialsAvatar';
import StatusChip from '../components/league/StatusChip';
import JoinRequestSentCard from '../components/league/JoinRequestSentCard';
import AuthScreen from './AuthScreen';

// Shown pre-session when someone opens a /league/CODE invite. One screen:
// the league in a hero, then "I'm new" (name, email, password and handicap,
// or Google: an account is made and joins) or "I have an account" (sign in;
// the navigator then routes the same URL to JoinLeagueScreen). A league takes
// accounts only: there is no guest entry here.
//
// When the admin saved spots (preview.invitees), "I'm new" opens on "Who are
// you?": every spot, the claimed ones last with «Reclamada». A free spot
// greets with the handicap the admin set and joins at once; a claimed one
// (usually the player's own lost account) greets with what it holds and
// sends a request; "I'm not on the list" sends a request too. A request ends
// on the «Pendiente» card; «Ver liga» lets the navigator open the league.
//
// The "I'm new" path holds the auth gate (leagueJoinHandoff) so App.js keeps
// this screen mounted after the new session appears, until the join lands.
// A new account also stores this league (afterAuth), so once onboarding is
// done the app opens it again: the board, the «Pendiente» request, or (after
// Google) the join screen with the spot already picked. `initialTab`
// 'account' opens on "I have an account" (a guest sent here to log in).
export default function JoinLeagueLinkScreen({ code, initialTab = 'new' }) {
  const { theme } = useTheme();
  const s = makeStyles(theme);
  const t = useT();

  const mountedRef = useRef(true);
  // True while this screen holds the auth gate. A hold kept after a failed
  // join (so a retry reuses the account) is let go if the screen goes away:
  // nobody is left to retry, and a later invite must not open on it.
  const holdingRef = useRef(false);
  useEffect(() => () => {
    mountedRef.current = false;
    if (holdingRef.current) {
      holdingRef.current = false;
      releaseLeagueJoin();
    }
  }, []);

  const [preview, setPreview] = useState(null);
  const [state, setState] = useState('loading'); // loading | ready | notfound | error
  const [tab, setTab] = useState(initialTab);
  const [showSignIn, setShowSignIn] = useState(false);
  const [attempt, setAttempt] = useState(0); // bumped to retry the preview
  const [step, setStep] = useState('pick'); // pick | greet | form (with invitees)
  const [picked, setPicked] = useState(null); // the spot, as getLeagueInvitee returns it
  const [pickingId, setPickingId] = useState(null);
  const [pickError, setPickError] = useState(false);
  const [noticeDismissed, setNoticeDismissed] = useState(false);
  const [proposing, setProposing] = useState(false);
  const [sent, setSent] = useState(null); // { kind, spotName } once a request is sent
  const [checkEmail, setCheckEmail] = useState(false);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [hcpText, setHcpText] = useState('');
  const [submitted, setSubmitted] = useState(false);
  // One join at a time (ref-guarded): a double tap can't make two accounts.
  const { join, busy } = useLeagueJoin(code);
  // Continue with Google: the session it makes lets the navigator route the
  // same URL to JoinLeagueScreen, which has the same spots and rules.
  const { signInWithProvider, oauthLoading } = useAuthSignIn({ mode: 'signup' });
  const [error, setError] = useState(null); // null | { kind: 'taken' } | { kind: 'other', text }
  // Done in this attempt, so a retry after a failed join reuses the account.
  const stepsRef = useRef({ account: false });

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
        // The preview is a nicety; joining still works without it.
        if (!cancelled) setState('error');
      }
    })();
    return () => { cancelled = true; };
  }, [code, attempt]);

  if (showSignIn) return <AuthScreen />;

  const cap = preview?.handicapCap ?? 30;
  const hcpValue = parseMemberHandicap(hcpText, cap);
  const { nameError, emailError, passwordError } = accountFormErrors({ name, email, password });
  const invitees = spotsForPicking(preview?.invitees);
  const hasSpots = invitees.length > 0;
  const onSpot = step === 'greet' && !!picked;
  const reclaim = onSpot && !!picked.claimed;
  // A free spot with a handicap needs no field until they propose another; a
  // claimed one brings its holder's handicap.
  const showHcpField = !onSpot || (!reclaim && (proposing || picked.handicap == null));
  const joinHcp = showHcpField ? hcpValue : (reclaim ? null : picked.handicap);
  const hcpError = !showHcpField ? null
    : (hcpText.trim() === '' ? t('league.join.hcpLabelEnter') : (hcpValue == null ? t('league.join.hcpLabelNumber') : null));
  const formValid = !nameError && !emailError && !passwordError && !hcpError;
  const archived = !!preview?.archived;
  const action = joinAction({ spot: onSpot ? picked : null, hasSpots });

  async function dropSession() {
    stepsRef.current = { account: false };
    try { await signOut(); } catch { /* already signed out */ }
  }

  function releaseHold() {
    holdingRef.current = false;
    releaseLeagueJoin();
  }

  async function handleJoin() {
    setSubmitted(true);
    if (!formValid || archived) return;
    const res = await join({
      onStart: () => {
        setError(null);
        holdingRef.current = true;
        holdLeagueJoin();
      },
      prepare: async () => {
        if (stepsRef.current.account) return null;
        await setAfterAuth({ screen: 'JoinLeague', params: { code } });
        const made = await signUpForLeague({ email, password, name });
        if (made !== 'session') return { stop: made };
        stepsRef.current.account = true;
        return null;
      },
      handicap: joinHcp,
      extra: onSpot ? [name.trim(), picked.id] : [name.trim()],
    });
    if (res.status === 'busy') return;
    if (res.status === 'joined') {
      markJustJoined(code);
      // A new account onboards first: land on the board itself afterwards
      // (the just-joined forward is spent by then).
      if (stepsRef.current.account && res.leagueId) {
        await setAfterAuth({ screen: 'LeagueBoard', params: { leagueId: res.leagueId } });
      }
      // Releasing the hold lets App.js swap in the navigator, which opens
      // /league/CODE and forwards to the board.
      releaseHold();
      return;
    }
    if (res.status === 'requested') {
      // After onboarding: the request board, not the join screen.
      if (stepsRef.current.account) {
        await setAfterAuth({ screen: 'LeagueBoard', params: { requestCode: code, name: preview?.name } });
      }
      // Signed in now; the hold keeps this screen for the «Pendiente» card.
      if (mountedRef.current) setSent({ kind: res.kind, spotName: onSpot ? picked.name : null });
      return;
    }
    if (res.status === 'emailTaken' || res.status === 'confirmEmail' || res.status === 'throttled') {
      // No session was made: nothing to hold.
      releaseHold();
      if (!mountedRef.current) return;
      if (res.status === 'emailTaken') setError({ kind: 'taken' });
      else if (res.status === 'confirmEmail') setCheckEmail(true);
      else setError({ kind: 'other', text: t('auth.emailThrottled') });
      return;
    }
    // Failed: with an account already made, stay here (hold kept) so a retry
    // reuses it; without one there is nothing to hold.
    if (mountedRef.current) setError({ kind: 'other', text: res.text });
    if (!stepsRef.current.account) releaseHold();
  }

  // Google leaves this screen (web: the page; native: the session swaps in
  // the navigator): the league and the picked spot are stored to land on.
  async function continueWithGoogle() {
    await setAfterAuth({ screen: 'JoinLeague', params: onSpot ? { code, spot: picked.id } : { code } });
    signInWithProvider('google');
  }

  async function pickInvitee(invitee) {
    if (pickingId) return;
    setPickingId(invitee.id);
    setPickError(false);
    try {
      const spot = await getLeagueInvitee(code, invitee.id);
      if (!mountedRef.current) return;
      if (!spot) {
        // The admin removed it meanwhile.
        setPreview((p) => ({ ...p, invitees: (p?.invitees ?? []).filter((i) => i.id !== invitee.id) }));
        setPickError(true);
        return;
      }
      setPicked(spot);
      setName(spot.name);
      setHcpText(spot.handicap == null ? '' : String(spot.handicap));
      setProposing(false);
      setSubmitted(false);
      setError(null);
      setStep('greet');
    } catch {
      if (mountedRef.current) setPickError(true);
    } finally {
      if (mountedRef.current) setPickingId(null);
    }
  }

  // Back to the list.
  function pickAgain() {
    if (busy) return;
    setPicked(null);
    setProposing(false);
    setError(null);
    setPickError(false);
    setStep('pick');
  }

  async function switchTab(next) {
    if (next === tab || busy) return;
    setError(null);
    // An account made by a failed attempt signs out: the login takes over.
    if (next === 'account' && stepsRef.current.account) {
      await dropSession();
      releaseHold();
    }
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
  const capText = formatNumber(cap, { decimals: 1 });
  const byAdmin = (key, params = {}) => (admin ? t(key, { ...params, name: admin }) : t(`${key}Admin`, params));
  const hcpHelp = action === 'request' ? byAdmin('league.join.hcpHelpRequest', { cap: capText }) : byAdmin('league.join.hcpHelp', { cap: capText });
  const showErr = (msg) => (submitted ? msg : null);

  // A failed preview still lets a new person join: the form shows, with a
  // note that the list couldn't load.
  const view = hasSpots ? step : 'form';

  const segment = (
    <View style={s.segment} accessibilityRole="tablist">
      {[['new', t('league.join.tabNew')], ['account', t('league.join.tabAccount')]].map(([key, label]) => (
        <TouchableOpacity
          key={key}
          style={[s.segmentBtn, tab === key && s.segmentBtnActive]}
          onPress={() => switchTab(key)}
          activeOpacity={0.8}
          accessibilityRole="tab"
          accessibilityState={{ selected: tab === key }}
        >
          <Text style={[s.segmentText, tab === key && s.segmentTextActive]}>{label}</Text>
        </TouchableOpacity>
      ))}
    </View>
  );

  const hero = (
    <LeagueHero
      style={{ marginBottom: 16 }}
      overline={admin ? t('league.join.invitedYou', { name: admin.toUpperCase() }) : t('league.join.youreInvited')}
      name={preview?.name ?? t('league.join.leagueInvite')}
      meta={meta}
    />
  );

  const backRow = (label, onPress) => (
    <TouchableOpacity style={s.backRow} onPress={onPress} activeOpacity={0.7} accessibilityRole="button">
      <Feather name="chevron-left" size={20} color={theme.accent.primary} />
      <Text style={s.backText}>{label}</Text>
    </TouchableOpacity>
  );

  const logInNote = (
    <Text style={s.note}>
      {t('league.join.alreadyUse')}
      <Text style={s.errorLink} onPress={() => switchTab('account')} accessibilityRole="link">{t('league.join.logIn')}</Text>
    </Text>
  );

  const errorText = error?.kind === 'other' ? (error.text || t('league.join.joinFailed'))
    : archived ? t('league.join.archived') : null;

  const handicapField = (
    <>
      <LabeledField
        label={t('account.handicap')}
        placeholder={t('league.join.hcpFieldPh')}
        value={hcpText}
        onChangeText={setHcpText}
        keyboardType="decimal-pad"
        error={showErr(hcpError)}
      />
      <Text style={s.help}>{hcpHelp}</Text>
    </>
  );

  const accountForm = (
    <LeagueAccountForm
      withName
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
      submitLabel={action === 'request' ? t('league.join.sendRequest') : t('league.join.join')}
      onSubmit={handleJoin}
      busy={busy}
      disabled={archived}
      onGoogle={continueWithGoogle}
      googleBusy={oauthLoading === 'google'}
    >
      {showHcpField && handicapField}
    </LeagueAccountForm>
  );

  const pickList = (
    <>
      <Text style={s.stepTitle}>{t('league.join.whoAreYou')}</Text>
      <Text style={s.stepHint}>{admin ? t('league.join.savedSpots', { name: admin }) : t('league.join.savedSpotsAdmin')}</Text>
      <View style={s.listCard}>
        {invitees.map((i) => (
          <TouchableOpacity
            key={i.id}
            style={[s.listRow, s.divider]}
            onPress={() => pickInvitee(i)}
            disabled={!!pickingId}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={i.claimed ? `${i.name}, ${t('league.join.claimedChip')}` : i.name}
          >
            <InitialsAvatar name={i.name} muted={i.claimed} />
            <Text style={s.listName} numberOfLines={1}>{i.name}</Text>
            {i.claimed && <StatusChip label={t('league.join.claimedChip')} style={s.rowChip} />}
            {pickingId === i.id
              ? <ActivityIndicator color={theme.accent.primary} />
              : <Feather name="chevron-right" size={18} color={theme.text.muted} />}
          </TouchableOpacity>
        ))}
        <TouchableOpacity
          style={s.listRow}
          onPress={() => { setStep('form'); setError(null); }}
          disabled={!!pickingId}
          activeOpacity={0.7}
          accessibilityRole="button"
        >
          <InitialsAvatar muted><Feather name="plus" size={16} color={theme.text.secondary} /></InitialsAvatar>
          <View style={{ flex: 1 }}>
            <Text style={s.listName}>{t('league.join.notOnList')}</Text>
            <Text style={s.listSub}>{byAdmin('league.join.notOnListRequest')}</Text>
          </View>
          <Feather name="chevron-right" size={18} color={theme.text.muted} />
        </TouchableOpacity>
      </View>
      {pickError && <Text style={s.errorText}>{t('league.join.spotLoadFailedShort')}</Text>}
      {logInNote}
    </>
  );

  // The facts a picked spot greets with: a free one's handicap and who set
  // it; a claimed one's league handicap, cards and claim date.
  const facts = reclaim
    ? [
      [t('league.join.factHcp'), picked.holderHandicap ?? picked.handicap, (v) => formatNumber(v, { decimals: 1 })],
      [t('league.join.factCards'), picked.holderCards, (v) => formatNumber(v)],
      [t('league.join.claimedChip'), picked.claimedAt, (v) => formatDate(v, 'day')],
    ].filter(([, v]) => v != null)
    : picked?.handicap != null
      ? [
        [t('league.join.factHcp'), picked.handicap, (v) => formatNumber(v, { decimals: 1 })],
        [t('league.join.factSetBy'), admin ?? t('league.join.theAdminCap'), (v) => v],
      ]
      : [];

  const greeting = onSpot && (
    <>
      {backRow(t('league.join.notYou'), pickAgain)}
      <Text style={s.hello} numberOfLines={2}>
        {t(reclaim ? 'league.join.helloClaimed' : 'league.join.hello', { name: firstName(picked.name) })}
      </Text>
      {facts.length > 0 && (
        <View style={s.factsCard}>
          {facts.map(([label, value, show], i) => (
            <View key={label} style={[s.factRow, i < facts.length - 1 && s.divider]}>
              <Text style={s.factLabel}>{label}</Text>
              <Text style={s.factValue}>{show(value)}</Text>
            </View>
          ))}
        </View>
      )}
      {reclaim && <Text style={s.stepHint}>{byAdmin('league.join.reclaimHint')}</Text>}
      {!reclaim && picked.handicap != null && !proposing && (
        <Text style={s.stepHint}>
          <Text style={s.errorLink} onPress={() => setProposing(true)} accessibilityRole="link">
            {t('league.join.proposeDifferent')}
          </Text>
          {t('league.join.groupVotes')}
        </Text>
      )}
      <View style={s.card}>{accountForm}</View>
      {logInNote}
    </>
  );

  const loadError = (
    <Text style={s.errorText}>
      {t('league.join.playersFailed')}
      <Text
        style={s.errorLink}
        onPress={() => { setState('loading'); setAttempt((n) => n + 1); }}
        accessibilityRole="link"
      >
        {t('common.retry')}
      </Text>
      {t('league.join.or')}
      <Text style={s.errorLink} onPress={() => setNoticeDismissed(true)} accessibilityRole="link">{t('league.join.joinWithoutPicking')}</Text>
      .
    </Text>
  );

  let body;
  if (tab === 'account') {
    body = (
      <>
        {hero}
        {segment}
        <View style={s.card}><AuthForm mode="signin" /></View>
      </>
    );
  } else if (sent) {
    body = (
      <>
        {hero}
        <JoinRequestSentCard
          title={tr(joinRequestTitle(sent))}
          chip={t('league.home.pendingChip')}
          sub={byAdmin('league.join.sentSub')}
        />
        <TouchableOpacity style={s.primaryBtn} onPress={releaseHold} activeOpacity={0.8} accessibilityRole="button">
          <Text style={s.primaryText}>{t('league.list.hero.open')}</Text>
        </TouchableOpacity>
      </>
    );
  } else if (checkEmail) {
    // The project still confirms emails: the join waits for the link.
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
  } else if (view === 'greet' && onSpot) {
    body = greeting;
  } else if (view === 'pick') {
    body = <>{hero}{pickList}</>;
  } else {
    body = (
      <>
        {hasSpots && backRow(t('league.join.pickYourName'), pickAgain)}
        {hero}
        {state === 'error' && !noticeDismissed && loadError}
        {segment}
        <View style={s.card}>{accountForm}</View>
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

    segment: {
      flexDirection: 'row', backgroundColor: theme.bg.secondary, borderRadius: 12, padding: 4,
      marginBottom: 16, borderWidth: 1, borderColor: theme.border.default,
    },
    segmentBtn: { flex: 1, paddingVertical: 10, borderRadius: 8, alignItems: 'center' },
    segmentBtnActive: { backgroundColor: theme.bg.card, ...(theme.isDark ? {} : theme.shadow?.card) },
    segmentText: { fontFamily: 'PlusJakartaSans-SemiBold', color: theme.text.secondary, fontSize: 13 },
    segmentTextActive: { color: theme.text.primary },

    card: {
      backgroundColor: theme.bg.card, borderRadius: 16, borderWidth: 1, borderColor: cardBorder, padding: 16,
    },
    help: {
      fontFamily: 'PlusJakartaSans-Medium', color: theme.text.secondary, fontSize: 12, lineHeight: 17,
      marginTop: -4, marginBottom: 16,
    },
    errorText: { fontFamily: 'PlusJakartaSans-SemiBold', color: theme.destructive, fontSize: 12, lineHeight: 17, marginBottom: 10 },
    errorLink: { color: theme.accent.primary, textDecorationLine: 'underline' },
    primaryBtn: btn.primaryBtn,
    primaryText: btn.primaryText,
    note: {
      fontFamily: 'PlusJakartaSans-Medium', color: theme.text.secondary, fontSize: 12, lineHeight: 17,
      textAlign: 'center', marginTop: 12,
    },
    stepTitle: { fontFamily: 'PlayfairDisplay-Bold', color: theme.text.primary, fontSize: 24, letterSpacing: -0.3 },
    stepHint: {
      fontFamily: 'PlusJakartaSans-Medium', color: theme.text.secondary, fontSize: 13, lineHeight: 18,
      marginTop: 4, marginBottom: 14,
    },
    listCard: {
      backgroundColor: theme.bg.card, borderRadius: 16, borderWidth: 1, borderColor: cardBorder,
      overflow: 'hidden', ...(theme.isDark ? {} : theme.shadow?.card),
    },
    divider: { borderBottomWidth: 1, borderBottomColor: theme.border.subtle },
    listRow: { flexDirection: 'row', alignItems: 'center', minHeight: 56, paddingHorizontal: 14, paddingVertical: 8 },
    listName: { flex: 1, fontFamily: 'PlusJakartaSans-Bold', color: theme.text.primary, fontSize: 15 },
    listSub: { fontFamily: 'PlusJakartaSans-Medium', color: theme.text.secondary, fontSize: 12, marginTop: 2 },
    rowChip: { marginLeft: 8, marginRight: 6 },
    backRow: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', minHeight: 44, marginLeft: -6 },
    backText: { fontFamily: 'PlusJakartaSans-SemiBold', color: theme.text.secondary, fontSize: 13 },
    hello: {
      fontFamily: 'PlayfairDisplay-Bold', color: theme.text.primary, fontSize: 24, letterSpacing: -0.3, marginBottom: 14,
    },
    factsCard: {
      backgroundColor: theme.bg.card, borderRadius: 16, borderWidth: 1, borderColor: cardBorder,
      overflow: 'hidden', marginBottom: 10,
    },
    factRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 14 },
    factLabel: { fontFamily: 'PlusJakartaSans-Medium', color: theme.text.secondary, fontSize: 13 },
    factValue: { fontFamily: 'PlusJakartaSans-Bold', color: theme.text.primary, fontSize: 15 },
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
