import React, { useEffect, useRef, useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet, ScrollView, ActivityIndicator,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import ScreenContainer from '../components/ScreenContainer';
import { buttonStyles } from '../components/ui/Buttons';
import ScreenHeader from '../components/ui/ScreenHeader';
import LeagueHero from '../components/league/LeagueHero';
import { useTheme } from '../theme/ThemeContext';
import { useT, formatNumber, formatDate } from '../i18n';
import { loadProfile } from '../store/profileStore';
import { getLeagueByCode, getLeagueInvitee } from '../store/leagueStore';
import { defaultMemberHandicap, parseMemberHandicap } from '../store/leagueDraft';
import { formatEuros, currentMonthKey } from '../store/leagueView';
import { isMedalFormat } from '../store/leagueStandings';
import { useAuth } from '../context/AuthContext';
import { consumeJustJoined } from '../lib/leagueJoinHandoff';
import useLeagueJoin from '../hooks/useLeagueJoin';
import InitialsAvatar from '../components/league/InitialsAvatar';
import StatusChip from '../components/league/StatusChip';
import GuestAccountNotice from '../components/league/GuestAccountNotice';
import { leagueErrorText } from '../lib/leagueErrorText';
import { joinAction, spotsForPicking, joinScreenState } from '../store/leagueJoinRequest';

// /league/:code. Shows the league, the rules in brief and the league handicap
// the admin proposed (the member can propose another), then Join. When the
// admin saved spots, "Are you one of these?" lists them all: a free one is
// claimed at once with the handicap set for it; one marked «Reclamada»
// (usually the player's own lost account) and "None" in a league with spots
// send a request an admin decides, and the button says which. A guest
// (anonymous session, e.g. from a tournament guest link) saves the account
// first («Guardar cuenta» opens Account): leagues take accounts only.
// Someone whose request waits, or was turned down, goes to the league's
// request board instead, unless they came back to pick again (`pick`).
export default function JoinLeagueScreen({ navigation, route }) {
  const { theme } = useTheme();
  const s = makeStyles(theme);
  const t = useT();
  const code = route?.params?.code ?? '';
  const pickAgain = !!route?.params?.pick;
  // A spot picked on the invite link before a Google sign-in: chosen again here.
  const carriedSpot = route?.params?.spot ?? null;
  const carriedRef = useRef(false);
  const accountSaved = route?.params?.accountSaved ?? null;
  const authUser = useAuth()?.user ?? null;
  const isGuest = !!authUser?.is_anonymous;

  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);

  const [league, setLeague] = useState(null);
  const [profileHcp, setProfileHcp] = useState(null);
  const [state, setState] = useState('loading'); // loading | ready | notfound | error
  const [attempt, setAttempt] = useState(0); // bumped by Try again
  const [errorText, setErrorText] = useState('');
  const [proposing, setProposing] = useState(false);
  const [hcpText, setHcpText] = useState('');
  // One join at a time (ref-guarded), held once joined.
  const { join, busy, isJoining } = useLeagueJoin(code);
  const [joinError, setJoinError] = useState('');
  const [savedNotice, setSavedNotice] = useState(false);
  const [myName, setMyName] = useState('');
  const [spot, setSpot] = useState(null); // the reserved spot claimed, null = none of these
  const [spotBusyId, setSpotBusyId] = useState(null);
  const defaultHcpRef = useRef('');

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [summary, profile] = await Promise.all([
          getLeagueByCode(code),
          loadProfile().catch(() => null),
        ]);
        if (cancelled) return;
        if (!summary) { setState('notfound'); return; }
        // Just joined from the signed-out invite screen: straight to the board.
        if (summary.isMember && consumeJustJoined(code)) {
          navigation.replace('LeagueBoard', { leagueId: summary.id });
          return;
        }
        // A request waits or was turned down: the league's request board.
        const asked = joinScreenState({ isMember: summary.isMember, request: summary.myRequest });
        if (!pickAgain && (asked === 'pending' || asked === 'rejected')) {
          navigation.replace('LeagueBoard', { requestCode: code, name: summary.name });
          return;
        }
        setMyName(profile?.displayName || '');
        const cap = summary.handicapCap;
        setProfileHcp(profile?.handicap ?? null);
        const start = summary.proposedHandicap ?? defaultMemberHandicap(profile?.handicap, cap);
        defaultHcpRef.current = start == null ? '' : String(start);
        setHcpText(defaultHcpRef.current);
        setLeague({ ...summary, invitees: spotsForPicking(summary.invitees) });
        setState('ready');
      } catch (e) {
        if (cancelled) return;
        setErrorText(leagueErrorText(e) || '');
        setState('error');
      }
    })();
    return () => { cancelled = true; };
  }, [code, navigation, attempt, pickAgain]);

  useEffect(() => {
    if (state !== 'ready' || !carriedSpot || carriedRef.current || league?.isMember) return;
    carriedRef.current = true;
    const found = (league?.invitees ?? []).find((i) => i.id === carriedSpot);
    if (found) chooseSpot(found);
  }, [state, carriedSpot, league]); // eslint-disable-line react-hooks/exhaustive-deps

  // Back from Account with the account saved: say so once.
  useEffect(() => { if (accountSaved) setSavedNotice(true); }, [accountSaved]);

  function retryLoad() {
    setState('loading');
    setAttempt((n) => n + 1);
  }

  // Pick one of the admin's reserved spots (or back to none): a free one's
  // handicap replaces the field; a claimed one shows its holder's.
  async function chooseSpot(invitee) {
    if (spotBusyId || isJoining()) return;
    if (!invitee) {
      setSpot(null);
      setHcpText(defaultHcpRef.current);
      setProposing(false);
      return;
    }
    setSpotBusyId(invitee.id);
    setJoinError('');
    try {
      const found = await getLeagueInvitee(code, invitee.id);
      if (!mountedRef.current) return;
      if (!found) {
        // The admin removed it meanwhile.
        setLeague((l) => ({ ...l, invitees: l.invitees.filter((i) => i.id !== invitee.id) }));
        setJoinError(t('league.join.spotLoadFailed'));
        return;
      }
      setSpot(found);
      if (!found.claimed && found.handicap != null) setHcpText(String(found.handicap));
      setProposing(false);
    } catch (e) {
      if (mountedRef.current) setJoinError(leagueErrorText(e) || t('league.join.spotLoadFailed'));
    } finally {
      if (mountedRef.current) setSpotBusyId(null);
    }
  }

  async function handleJoin() {
    if (isJoining() || !league || isGuest) return;
    // Extra args only when they apply, so a plain join keeps its plain call.
    const res = await join({
      onStart: () => setJoinError(''),
      // A reclaim brings the spot's handicap; nothing to propose.
      handicap: spot?.claimed ? null : parseMemberHandicap(hcpText, league.handicapCap),
      extra: spot ? [null, spot.id] : [],
    });
    if (res.status === 'joined') {
      navigation.replace('LeagueBoard', { leagueId: res.leagueId });
      return;
    }
    if (res.status === 'requested') {
      navigation.replace('LeagueBoard', { requestCode: code, name: league.name });
      return;
    }
    if (!mountedRef.current || res.status !== 'failed') return;
    setJoinError(res.text || t('league.join.joinFailed'));
  }

  if (state === 'loading') {
    return (
      <ScreenContainer style={s.container} edges={['top', 'bottom']}>
        <View style={s.center}><ActivityIndicator color={theme.accent.primary} /></View>
      </ScreenContainer>
    );
  }

  if (state !== 'ready') {
    const notFound = state === 'notfound';
    return (
      <ScreenContainer style={s.container} edges={['top', 'bottom']}>
        <View style={s.center}>
          <Feather name={notFound ? 'help-circle' : 'cloud-off'} size={40} color={theme.text.muted} />
          <Text style={s.emptyTitle}>{notFound ? t('league.join.invalidCode') : t('league.join.couldntLoad')}</Text>
          <Text style={s.emptyText}>
            {notFound ? t('league.join.checkCode') : (errorText || t('league.join.loadFailed'))}
          </Text>
          {!notFound && (
            <TouchableOpacity style={[s.secondaryBtn, { marginBottom: 10 }]} onPress={retryLoad} activeOpacity={0.8}>
              <Text style={s.secondaryText}>{t('common.retry')}</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity style={s.secondaryBtn} onPress={() => navigation.goBack()} activeOpacity={0.8}>
            <Text style={s.secondaryText}>{t('league.join.goBack')}</Text>
          </TouchableOpacity>

        </View>
      </ScreenContainer>
    );
  }

  const rule = (icon, title, sub, last) => (
    <View style={[s.ruleRow, !last && s.divider]}>
      <Feather name={icon} size={16} color={theme.accent.primary} style={{ marginRight: 12 }} />
      <View style={{ flex: 1 }}>
        <Text style={s.ruleTitle}>{title}</Text>
        <Text style={s.ruleSub}>{sub}</Text>
      </View>
    </View>
  );

  const proposedBy = league.adminName ? t('league.join.proposedBy', { name: league.adminName }) : t('league.join.proposedByAdmin');
  const hcpValue = parseMemberHandicap(hcpText, league.handicapCap);
  const canJoin = !league.archived && !busy;
  const reclaim = !!spot?.claimed;
  const action = joinAction({ spot, hasSpots: (league.invitees ?? []).length > 0 });
  const shownHcp = reclaim ? (spot.holderHandicap ?? spot.handicap) : hcpValue;
  const hcpSub = reclaim
    ? t(league.adminName ? 'league.join.reclaimCards' : 'league.join.reclaimCardsAdmin',
      { count: spot.holderCards ?? 0, name: league.adminName })
    : [
      spot?.handicap != null
        ? (league.adminName ? t('league.join.savedBy', { name: league.adminName }) : t('league.join.savedByAdmin'))
        : league.proposedHandicap != null ? proposedBy : t('league.join.adminWillSet'),
      profileHcp != null ? t('league.join.yourIndex', { hcp: formatNumber(profileHcp) }) : null,
    ].filter(Boolean).join(' ');

  return (
    <ScreenContainer style={s.container} edges={['top', 'bottom']}>
      <ScreenHeader onBack={() => navigation.goBack()} backLabel={t('league.join.goBack')} title={t('league.join.title')} />

      <ScrollView contentContainerStyle={s.content} keyboardShouldPersistTaps="handled">
        {savedNotice && (
          <TouchableOpacity style={s.notice} onPress={() => setSavedNotice(false)} accessibilityRole="alert">
            <Feather name="check-circle" size={16} color={theme.accent.primary} />
            <Text style={s.noticeText}>{t('account.saved')}</Text>
          </TouchableOpacity>
        )}
        <LeagueHero
          overline={league.adminName ? t('league.join.invitedYou', { name: league.adminName.toUpperCase() }) : t('league.join.youAreInvited')}
          name={league.name}
          chips={[
            t('league.join.members', { count: league.memberCount }),
            t('league.join.monthOpen', { month: formatDate(`${currentMonthKey()}-01`, 'monthName') }),
          ]}
        />

        <Text style={s.overline}>{t('league.join.howItWorks')}</Text>
        <View style={s.card}>
          {rule('calendar', t('league.join.ruleOneCard'), t('league.join.ruleOneCardSub'))}
          {league.format === 'medal_net' && rule('target', t('league.join.ruleMedalNet'), t('league.join.ruleMedalNetSub', { cap: formatNumber(league.handicapCap) }))}
          {league.format === 'medal_gross' && rule('target', t('league.join.ruleMedalGross'), t('league.join.ruleMedalGrossSub'))}
          {!isMedalFormat(league.format) && rule('target', t('league.join.ruleNet'), t('league.join.ruleNetSub', { cap: formatNumber(league.handicapCap) }))}
          {rule('check-circle', t('league.join.ruleMarker'), t('league.join.ruleMarkerSub'))}
          {rule('award', league.entryFeeCents > 0 ? t('league.join.ruleFee', { fee: formatEuros(league.entryFeeCents) }) : t('league.join.ruleNoFee'),
            league.entryFeeCents > 0
              ? (league.adminName ? t('league.join.rulePaid', { name: league.adminName }) : t('league.join.rulePaidAdmin'))
              : t('league.join.ruleJustPlay'), true)}
        </View>

        {league.isMember ? (
          <TouchableOpacity
            style={s.primaryBtn}
            onPress={() => navigation.replace('LeagueBoard', { leagueId: league.id })}
            activeOpacity={0.8}
          >
            <Text style={s.primaryText}>{t('league.join.youreIn')}</Text>
          </TouchableOpacity>
        ) : (
          <>
            {(league.invitees ?? []).length > 0 && (
              <View style={s.spotBlock}>
                <Text style={s.overline}>{t('league.join.spotsTitle')}</Text>
                <Text style={s.spotHint}>{league.adminName ? t('league.join.spotHint', { name: league.adminName }) : t('league.join.spotHintAdmin')}</Text>
                <View style={s.spotCard}>
                  {league.invitees.map((i) => {
                    const on = spot?.id === i.id;
                    return (
                      <TouchableOpacity
                        key={i.id}
                        style={[s.spotRow, s.divider, on && s.spotRowOn]}
                        onPress={() => chooseSpot(i)}
                        disabled={!!spotBusyId}
                        activeOpacity={0.7}
                        accessibilityRole="radio"
                        accessibilityState={{ selected: on }}
                        accessibilityLabel={i.claimed ? `${i.name}, ${t('league.join.claimedChip')}` : i.name}
                      >
                        <InitialsAvatar name={i.name} muted={i.claimed} />
                        <Text style={s.spotName} numberOfLines={1}>{i.name}</Text>
                        {i.claimed && <StatusChip label={t('league.join.claimedChip')} style={s.rowChip} />}
                        {spotBusyId === i.id
                          ? <ActivityIndicator color={theme.accent.primary} />
                          : <View style={[s.radio, on && s.radioOn]}>{on && <View style={s.radioDot} />}</View>}
                      </TouchableOpacity>
                    );
                  })}
                  <TouchableOpacity
                    style={[s.spotRow, !spot && s.spotRowOn]}
                    onPress={() => chooseSpot(null)}
                    disabled={!!spotBusyId}
                    activeOpacity={0.7}
                    accessibilityRole="radio"
                    accessibilityState={{ selected: !spot }}
                  >
                    <Text style={s.spotName} numberOfLines={2}>
                      {myName ? t('league.join.noneOfThese', { name: myName }) : t('league.join.noneOfTheseBare')}
                    </Text>
                    <View style={[s.radio, !spot && s.radioOn]}>{!spot && <View style={s.radioDot} />}</View>
                  </TouchableOpacity>
                </View>
              </View>
            )}

            <View style={s.hcpCard}>
              <Text style={s.overline}>{t('league.join.hcpTitle')}</Text>
              {proposing && !reclaim ? (
                <TextInput
                  style={s.hcpInput}
                  value={hcpText}
                  onChangeText={setHcpText}
                  keyboardType="decimal-pad"
                  placeholder={t('league.join.hcpPh')}
                  placeholderTextColor={theme.text.muted}
                  keyboardAppearance={theme.isDark ? 'dark' : 'light'}
                  selectionColor={theme.accent.primary}
                  accessibilityLabel={t('league.join.hcpProposedA11y')}
                />
              ) : (
                <Text style={s.hcpValue}>{shownHcp == null ? t('league.join.hcpNotSet') : formatNumber(shownHcp, { decimals: 1 })}</Text>
              )}
              <Text style={s.hcpSub}>{hcpSub}</Text>
              {!proposing && !reclaim && (
                <TouchableOpacity onPress={() => setProposing(true)} activeOpacity={0.7}>
                  <Text style={s.proposeLink}>{t('league.join.proposeAnother')}</Text>
                </TouchableOpacity>
              )}
            </View>

            {!!joinError && <Text style={s.errorText}>{joinError}</Text>}
            {league.archived && <Text style={s.errorText}>{t('league.join.archived')}</Text>}

            {isGuest ? (
              // Leagues take accounts only: save this guest first (same user id).
              <>
                <GuestAccountNotice text={t('league.join.guestNeedsAccount')} />
                <TouchableOpacity
                  style={s.primaryBtn}
                  onPress={() => navigation.navigate('Account', { code })}
                  activeOpacity={0.8}
                  accessibilityRole="button"
                >
                  <Text style={s.primaryText}>{t('account.save')}</Text>
                </TouchableOpacity>
              </>
            ) : (
              <TouchableOpacity
                style={[s.primaryBtn, !canJoin && { opacity: 0.5 }]}
                onPress={handleJoin}
                disabled={!canJoin}
                activeOpacity={0.8}
                accessibilityRole="button"
              >
                {busy && <ActivityIndicator color={theme.text.inverse} style={{ marginRight: 8 }} />}
                <Text style={s.primaryText}>{action === 'request' ? t('league.join.sendRequest') : t('league.join.join')}</Text>
              </TouchableOpacity>
            )}
          </>
        )}
      </ScrollView>
    </ScreenContainer>
  );
}

function makeStyles(theme) {
  const cardBorder = theme.isDark ? theme.glass?.border : theme.border.default;
  const btn = buttonStyles(theme);
  return StyleSheet.create({
    container: { ...StyleSheet.absoluteFillObject, backgroundColor: theme.bg.primary },
    center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
    content: { padding: 20, paddingBottom: 40 },
    emptyTitle: { fontFamily: 'PlusJakartaSans-Bold', color: theme.text.primary, fontSize: 18, lineHeight: 24, marginTop: 14, textAlign: 'center' },
    emptyText: { fontFamily: 'PlusJakartaSans-Medium', color: theme.text.secondary, fontSize: 13, marginTop: 6, marginBottom: 18, textAlign: 'center' },


    overline: {
      fontFamily: 'PlusJakartaSans-Bold', color: theme.accent.primary, fontSize: 11,
      letterSpacing: 1.8, textTransform: 'uppercase', marginBottom: 8,
    },
    card: {
      backgroundColor: theme.bg.card, borderRadius: 16, borderWidth: 1, borderColor: cardBorder,
      overflow: 'hidden', marginBottom: 16, ...(theme.isDark ? {} : theme.shadow.card),
    },
    divider: { borderBottomWidth: 1, borderBottomColor: theme.border.subtle },
    ruleRow: { flexDirection: 'row', alignItems: 'center', padding: 14 },
    ruleTitle: { fontFamily: 'PlusJakartaSans-Bold', color: theme.text.primary, fontSize: 14 },
    ruleSub: { fontFamily: 'PlusJakartaSans-Medium', color: theme.text.secondary, fontSize: 12, marginTop: 2 },

    spotBlock: { marginBottom: 16 },
    spotHint: { fontFamily: 'PlusJakartaSans-Medium', color: theme.text.secondary, fontSize: 13, lineHeight: 18, marginBottom: 10 },
    spotCard: {
      backgroundColor: theme.bg.card, borderRadius: 16, borderWidth: 1, borderColor: cardBorder, overflow: 'hidden',
    },
    spotRow: { flexDirection: 'row', alignItems: 'center', minHeight: 52, paddingHorizontal: 14, paddingVertical: 8 },
    spotRowOn: { backgroundColor: theme.accent.light },
    spotName: { flex: 1, fontFamily: 'PlusJakartaSans-Bold', color: theme.text.primary, fontSize: 14 },
    rowChip: { marginLeft: 8 },
    radio: {
      width: 20, height: 20, borderRadius: 10, borderWidth: 1.5, borderColor: theme.border.default,
      alignItems: 'center', justifyContent: 'center', marginLeft: 8,
    },
    radioOn: { borderColor: theme.accent.primary },
    radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: theme.accent.primary },
    hcpCard: {
      backgroundColor: theme.bg.card, borderRadius: 16, borderWidth: 1, borderColor: cardBorder,
      padding: 16, marginBottom: 16, alignItems: 'flex-start',
    },
    hcpValue: { fontFamily: 'PlusJakartaSans-ExtraBold', color: theme.text.primary, fontSize: 34, fontVariant: ['tabular-nums'] },
    hcpInput: {
      alignSelf: 'stretch', color: theme.text.primary, borderRadius: 10, borderWidth: 1,
      borderColor: theme.border.default, backgroundColor: theme.bg.secondary, padding: 12,
      fontSize: 18, fontFamily: 'PlusJakartaSans-Bold',
    },
    hcpSub: { fontFamily: 'PlusJakartaSans-Medium', color: theme.text.secondary, fontSize: 12, lineHeight: 17, marginTop: 6 },
    proposeLink: { fontFamily: 'PlusJakartaSans-Bold', color: theme.accent.primary, fontSize: 13, marginTop: 10 },

    errorText: { fontFamily: 'PlusJakartaSans-SemiBold', color: theme.destructive, fontSize: 12, marginBottom: 10 },
    notice: {
      flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: theme.accent.light,
      borderRadius: 12, padding: 12, marginBottom: 14,
    },
    noticeText: { flex: 1, fontFamily: 'PlusJakartaSans-SemiBold', color: theme.text.primary, fontSize: 13, lineHeight: 18 },
    primaryBtn: btn.primaryBtn,
    primaryText: btn.primaryText,
    secondaryBtn: { ...btn.secondaryBtn, paddingHorizontal: 28 },
    secondaryText: btn.secondaryText,
  });
}
