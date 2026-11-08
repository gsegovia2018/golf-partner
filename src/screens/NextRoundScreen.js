import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Animated,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import ScreenContainer from '../components/ScreenContainer';
import IconButton from '../components/ui/IconButton';
import { Feather } from '@expo/vector-icons';
import {
  loadTournament, subscribeTournamentChanges,
  roundScoringMode, pairsForNextRound,
} from '../store/tournamentStore';
import { mutate } from '../store/mutate';
import { scoringModeUsesTeams, needsManualTeamSetup } from '../components/scoringModes';
import { useTheme } from '../theme/ThemeContext';
import { semantic } from '../theme/tokens';
import { shouldHandleStoreChange } from '../lib/navigationFocus';
import { useAuth } from '../context/AuthContext';
import { useRoundLeague } from '../hooks/useRoundLeague';
import { announceRoundCard, confirmStartWithoutLeague, dismissLeagueOptIn } from '../lib/leagueOptIn';
import { leagueStrokes } from '../store/leagueSetup';
import { listText } from '../store/leagueGameCards';
import { cardMonth } from '../store/leagueRules';
import LeagueCardsList from '../components/league/LeagueCardsList';
import { useT, formatNumber } from '../i18n';
import { leagueErrorText } from '../lib/leagueErrorText';
import { NEXT_ROUND_PHASE, nextRoundTransition } from './nextRoundPhase';

export default function NextRoundScreen({ navigation, route }) {
  const { theme } = useTheme();
  const s = makeStyles(theme);

  const { revealOnly = false, roundIndex: paramRoundIndex } = route?.params ?? {};
  const { user } = useAuth();
  const t = useT();

  const [tournament, setTournament] = useState(null);
  const [nextPairs, setNextPairs] = useState(null);
  const [phase, setPhase] = useState(NEXT_ROUND_PHASE.INITIAL);
  const [countdownNum, setCountdownNum] = useState(3);
  // 'loading' until the first load resolves; 'error' if it returned null (or
  // threw); 'ready' once a tournament is in hand.
  const [loadState, setLoadState] = useState('loading');
  // Bumped to re-run the load effect when the user taps Retry.
  const [loadAttempt, setLoadAttempt] = useState(0);
  // Guards handleConfirm/reshuffle against double-fire while a mutation is
  // in flight, and is always reset in a finally so a rejected mutation
  // leaves the button retryable instead of stuck disabled. The ref is the
  // guard (a second tap lands before `busy` re-renders); the state drives
  // the disabled buttons.
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

  const countdownOpacity = useRef(new Animated.Value(0)).current;
  const countdownScale = useRef(new Animated.Value(1.4)).current;
  const pairAnimsRef = useRef([]);
  const actionsOpacity = useRef(new Animated.Value(0)).current;
  const actionsTranslateY = useRef(new Animated.Value(20)).current;
  // The live 3-2-1 run. A skip or unmount bumps it, so a tick whose
  // animation was stopped (or that belongs to an older run) never schedules
  // the next number or replays the reveal.
  const countdownRunRef = useRef(0);
  useEffect(() => () => {
    countdownRunRef.current += 1;
    countdownOpacity.stopAnimation();
    countdownScale.stopAnimation();
  }, [countdownOpacity, countdownScale]);

  function phaseEvent(event) {
    setPhase((p) => nextRoundTransition(p, event));
  }

  // League card for this round (R17, D5 B): hooks run before the early returns.
  const leagueRoundIndex = tournament ? (revealOnly ? paramRoundIndex : tournament.currentRound + 1) : null;
  const leagueRound = tournament?.rounds?.[leagueRoundIndex] ?? null;
  const roundLeague = useRoundLeague({ tournament, round: leagueRound, userId: user?.id ?? null });

  function ensurePairAnims(count) {
    while (pairAnimsRef.current.length < count) {
      pairAnimsRef.current.push({
        opacity: new Animated.Value(0),
        scale: new Animated.Value(1.5),
      });
    }
  }

  const phaseRef = useRef(NEXT_ROUND_PHASE.INITIAL);
  useEffect(() => { phaseRef.current = phase; }, [phase]);

  // Individual Stableford and Match Play don't use random partners — every
  // player is their own "pair" so the existing pair-based scorecard /
  // leaderboard machinery ranks them solo. Build single-member pairs for
  // those modes; everything else still randomises partners each round.
  //
  // When fixedTeams is on, reuse the most recent round whose pairs cover
  // exactly the current roster (same member ids) instead of randomising —
  // that keeps the same partnerships for the whole tournament. Falls back
  // to a fresh build when no such round exists yet (e.g. the very first
  // round, or a roster change with no matching history).
  const buildPairsForRound = (t) => {
    const idx = revealOnly ? paramRoundIndex : (t?.currentRound ?? 0) + 1;
    return pairsForNextRound(t, t?.rounds?.[idx]);
  };

  useEffect(() => {
    let cancelled = false;
    async function load({ initial }) {
      let t;
      try {
        t = await loadTournament();
      } catch (e) {
        console.warn('NextRoundScreen: loadTournament failed', e);
        t = null;
      }
      if (cancelled) return;
      if (!t) {
        // Only flip to the error state if nothing is on screen yet — a
        // transient subscription-driven reload should not blank the reveal.
        if (initial && !tournament) setLoadState('error');
        return;
      }
      setLoadState('ready');
      setTournament(t);
      if (!initial) {
        if (phaseRef.current !== NEXT_ROUND_PHASE.INITIAL) return;
        const idx = revealOnly ? paramRoundIndex : t.currentRound + 1;
        // Refresh nextPairs from the persisted round whenever it's already
        // revealed — covers the revealOnly reveal-teams entry point AND a
        // manual-teams save (EditTeamsScreen sets pairs + revealed=true,
        // then goBack() lands back here while still in 'initial' phase).
        // Without this, nextPairs would keep the stale randomly-built teams
        // from the initial mount and silently overwrite the user's manual
        // choice on confirm.
        if (revealOnly || t.rounds[idx]?.revealed) setNextPairs(t.rounds[idx].pairs);
        return;
      }
      if (revealOnly) setNextPairs(t.rounds[paramRoundIndex].pairs);
      else setNextPairs(buildPairsForRound(t));
    }
    load({ initial: true });
    const unsub = subscribeTournamentChanges(() => {
      if (shouldHandleStoreChange(navigation)) load({ initial: false });
    });
    return () => { cancelled = true; unsub(); };
  }, [navigation, revealOnly, paramRoundIndex, loadAttempt]);

  // Retry handler for the "couldn't load" error state.
  function retryLoad() {
    setLoadState('loading');
    setLoadAttempt((n) => n + 1);
  }

  // Explicit load failure — never a blank screen. Keep a working back button.
  if (loadState === 'error' && !tournament) {
    return (
      <ScreenContainer style={s.container} edges={['top', 'bottom']}>
        <View style={s.header}>
          <IconButton icon="chevron-left" onPress={() => navigation.goBack()} />
          <Text style={s.headerTitle}>{t('rounds.next.title')}</Text>
          <View style={{ width: 22 }} />
        </View>
        <View style={s.loadingBody}>
          <Feather name="alert-circle" size={44} color={theme.text.muted} />
          <Text style={s.errorTitle}>{t('rounds.next.loadErrorTitle')}</Text>
          <Text style={s.loadingText}>{t('rounds.next.loadErrorBody')}</Text>
          <TouchableOpacity style={s.retryBtn} onPress={retryLoad} activeOpacity={0.8}>
            <Feather name="rotate-ccw" size={14} color={theme.text.inverse} />
            <Text style={s.retryBtnText}>{t('rounds.next.retry')}</Text>
          </TouchableOpacity>
        </View>
      </ScreenContainer>
    );
  }

  // Loading state — never a blank screen. Keep a working back button.
  if (!tournament || !nextPairs) {
    return (
      <ScreenContainer style={s.container} edges={['top', 'bottom']}>
        <View style={s.header}>
          <IconButton icon="chevron-left" onPress={() => navigation.goBack()} />
          <Text style={s.headerTitle}>{t('rounds.next.title')}</Text>
          <View style={{ width: 22 }} />
        </View>
        <View style={s.loadingBody}>
          <ActivityIndicator color={theme.accent.primary} />
          <Text style={s.loadingText}>{t('rounds.next.loading')}</Text>
        </View>
      </ScreenContainer>
    );
  }

  const roundIndex = revealOnly ? paramRoundIndex : tournament.currentRound + 1;
  const round = tournament.rounds[roundIndex];

  // Teams (assigned/revealed partners) only exist in team modes. Solo modes
  // (Stableford, Match Play) build single-member "pairs", so there is nothing
  // to re-shuffle and the screen avoids "Teams" wording for them.
  const mode = roundScoringMode(tournament, round);
  const usesTeams = scoringModeUsesTeams(mode, tournament?.players?.length);
  // Reshuffle is disabled when teams are fixed for the tournament — they
  // were locked in at creation (or the last roster change), not re-rolled
  // per round.
  const canReshuffle = usesTeams && !tournament?.settings?.fixedTeams;
  // Manual teams: skip the random-draw reveal ceremony for a round that
  // hasn't been set yet — send the user straight to the team editor. Once
  // fixedTeams is also on, later rounds already carry the locked-in teams
  // (buildPairsForRound reuses them), so the normal reveal is fine again.
  const manualTeamsPending = needsManualTeamSetup(
    mode,
    tournament?.players?.length,
    tournament?.settings?.manualTeams,
  ) && !tournament?.settings?.fixedTeams && !round?.revealed;

  // "Round N for <league>": the league cards list for this round, or my row
  // alone when nobody else in the game is in the league.
  function renderRoundLeague() {
    const { mode, league } = roundLeague;
    if (mode === 'hidden') return null;
    const n = roundIndex + 1;
    const course = round.courseName ?? '';
    const title = t('league.cards.roundTitle', { round: n, league: league.name });
    if (mode === 'nineHoles') {
      return <LeagueCardsList title={title} rows={[]} footer={t('league.cards.nineHoles', { round: n, course })} />;
    }
    const hcp = league.leagueHandicap;
    const { meId } = roundLeague;
    let sub;
    if (!roundLeague.rated) sub = t('league.cards.meUnrated');
    else if (hcp == null) sub = t('league.cards.meRoundSubNoHcp', { round: n, course });
    else {
      sub = t('league.cards.meRoundSub', {
        round: n, course, strokes: leagueStrokes(round, meId, hcp), hcp: formatNumber(hcp, { decimals: 1 }),
      });
    }
    const others = tournament.rounds.map((_, i) => i + 1).filter((x) => x !== n);
    const footer = others.length > 0
      ? t('league.cards.onlyRound', {
        count: others.length, round: n,
        rounds: listText(others.map((x) => ({ name: String(x) })), { and: t('league.cards.and') }),
      })
      : null;
    return (
      <LeagueCardsList
        title={title}
        state={roundLeague.state}
        rows={roundLeague.rows}
        monthKey={cardMonth(new Date())}
        short
        onRetry={roundLeague.retry}
        footer={roundLeague.state === 'ready' ? footer : null}
        me={{
          sub,
          value: roundLeague.on,
          onChange: roundLeague.setOn,
          disabled: !roundLeague.rated,
          label: t('league.cards.switchLabel', { league: league.name }),
        }}
      />
    );
  }

  function startReveal() {
    phaseEvent('start');
    countdownRunRef.current += 1;
    runCountdown(3, countdownRunRef.current);
  }

  function runCountdown(n, run) {
    if (run !== countdownRunRef.current) return;
    if (n === 0) {
      phaseEvent('countdownDone');
      revealPairs();
      return;
    }
    setCountdownNum(n);
    countdownOpacity.setValue(0);
    countdownScale.setValue(1.6);
    Animated.sequence([
      Animated.parallel([
        Animated.timing(countdownOpacity, { toValue: 1, duration: 45, useNativeDriver: true }),
        Animated.spring(countdownScale, { toValue: 1, friction: 4, useNativeDriver: true }),
      ]),
      Animated.delay(165),
      Animated.timing(countdownOpacity, { toValue: 0, duration: 60, useNativeDriver: true }),
    ]).start(({ finished }) => { if (finished) runCountdown(n - 1, run); });
  }

  // Snap straight to the fully-revealed state — used by the Skip control and
  // by tap-to-complete during the reveal animation.
  function finishRevealInstant() {
    ensurePairAnims(nextPairs.length);
    countdownRunRef.current += 1;
    countdownOpacity.stopAnimation();
    countdownScale.stopAnimation();
    nextPairs.forEach((_, i) => {
      pairAnimsRef.current[i].opacity.stopAnimation();
      pairAnimsRef.current[i].scale.stopAnimation();
      pairAnimsRef.current[i].opacity.setValue(1);
      pairAnimsRef.current[i].scale.setValue(1);
    });
    actionsOpacity.stopAnimation();
    actionsTranslateY.stopAnimation();
    actionsOpacity.setValue(1);
    actionsTranslateY.setValue(0);
    phaseEvent('skip');
  }

  function revealPairs() {
    ensurePairAnims(nextPairs.length);
    nextPairs.forEach((_, i) => {
      pairAnimsRef.current[i].opacity.setValue(0);
      pairAnimsRef.current[i].scale.setValue(1.5);
    });
    actionsOpacity.setValue(0);
    actionsTranslateY.setValue(20);

    const sequence = [];
    nextPairs.forEach((_, i) => {
      sequence.push(
        Animated.parallel([
          Animated.timing(pairAnimsRef.current[i].opacity, { toValue: 1, duration: 350, useNativeDriver: true }),
          Animated.spring(pairAnimsRef.current[i].scale, {
            toValue: 1,
            damping: 12,
            stiffness: 100,
            useNativeDriver: true,
          }),
        ]),
      );
      if (i < nextPairs.length - 1) sequence.push(Animated.delay(700));
    });
    sequence.push(Animated.delay(500));
    sequence.push(
      Animated.parallel([
        Animated.timing(actionsOpacity, { toValue: 1, duration: 400, useNativeDriver: true }),
        Animated.timing(actionsTranslateY, { toValue: 0, duration: 400, useNativeDriver: true }),
      ]),
    );
    Animated.sequence(sequence).start();
  }

  // Surfaces a mutation failure to the user (mirrors SetupScreen.handleStart's
  // Platform-branch alert convention) so a rejected mutation never leaves the
  // button looking dead with no feedback.
  function showMutationError(err, fallbackMessage) {
    const msg = err?.message ?? fallbackMessage;
    if (Platform.OS === 'web') window.alert(msg);
    else Alert.alert(t('rounds.next.error'), msg);
  }

  async function reshuffle() {
    if (busyRef.current) return;
    // Individual / match-play tournaments have nothing to reshuffle — every
    // pair has one player. Re-running buildPairsForRound keeps the structure
    // valid (same solo-pairs) so the button is a no-op rather than a crash.
    const prevPairs = nextPairs;
    const newPairs = buildPairsForRound(tournament);
    setNextPairs(newPairs);
    busyRef.current = true;
    setBusy(true);
    try {
      if (revealOnly) {
        await mutate(tournament, {
          type: 'round.reveal', roundId: tournament.rounds[roundIndex].id, pairs: newPairs,
        });
      }
      revealPairs();
    } catch (err) {
      // The reveal wasn't saved: show (and later confirm) the teams that are.
      setNextPairs(prevPairs);
      showMutationError(err, t('rounds.next.reshuffleError'));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  async function handleConfirm() {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      let base = tournament;
      // My league card for this round is announced before anyone can score
      // it; left off, the scorecard won't ask me again.
      if (roundLeague.mode === 'cards' && roundLeague.state === 'ready') {
        if (roundLeague.on) {
          try {
            ({ tournament: base } = await announceRoundCard({
              tournament, roundId: round.id, meId: roundLeague.meId, league: roundLeague.league,
            }));
          } catch (err) {
            const ok = await confirmStartWithoutLeague(roundLeague.league.name, leagueErrorText(err) || t('league.cards.offline'));
            if (!ok) return;
          }
        } else {
          await dismissLeagueOptIn(tournament.id, round.id);
        }
      }
      const updated = await mutate(base, {
        type: 'round.reveal', roundId: tournament.rounds[roundIndex].id, pairs: nextPairs,
      });
      if (!revealOnly) {
        await mutate(updated, { type: 'tournament.advanceRound', roundIndex });
      }
      navigation.replace('Scorecard', { roundIndex, tournamentId: tournament.id });
    } catch (err) {
      showMutationError(err, t('rounds.next.startError'));
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  /* ─── Countdown phase ─── */
  if (phase === NEXT_ROUND_PHASE.COUNTDOWN) {
    return (
      <ScreenContainer style={s.fullscreen} edges={['top', 'bottom']}>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <TouchableOpacity
            activeOpacity={1}
            style={s.countdownTapTarget}
            onPress={finishRevealInstant}
            accessibilityLabel={t('rounds.next.skipCountdownLabel')}
          >
            <View style={s.countdownCircle}>
              <Animated.Text
                style={[
                  s.countdownNum,
                  {
                    opacity: countdownOpacity,
                    transform: [{ scale: countdownScale }],
                  },
                ]}
              >
                {countdownNum}
              </Animated.Text>
            </View>
            <Text style={s.skipHint}>{t('rounds.next.tapToSkip')}</Text>
          </TouchableOpacity>
        </View>
      </ScreenContainer>
    );
  }

  /* ─── Reveal phase ─── */
  if (phase === NEXT_ROUND_PHASE.REVEAL) {
    ensurePairAnims(nextPairs.length);
    const pairColors = [theme.pairA, theme.pairB, theme.accent.primary, theme.accent.primary];
    return (
      <ScreenContainer style={s.revealContainer} edges={['top', 'bottom']}>
        <View style={s.pairsContainer}>
          {nextPairs.map((pair, i) => {
            const anim = pairAnimsRef.current[i];
            const color = pairColors[i] ?? theme.accent.primary;
            const isLast = i === nextPairs.length - 1;
            return (
              <React.Fragment key={i}>
              {i > 0 && (
                <Text style={s.vsDivider}>{t('rounds.next.vs')}</Text>
              )}
              <Animated.View
                style={[
                  s.revealPairCard,
                  isLast && s.revealPairCard2,
                  {
                    opacity: anim?.opacity ?? 1,
                    transform: [{ scale: anim?.scale ?? 1 }],
                    borderLeftColor: color,
                  },
                ]}
              >
                <Text style={[s.revealPairLabel, { color }]}>
                  {pair.length === 1 ? t('rounds.next.solo', { n: i + 1 }) : t('rounds.next.pair', { n: i + 1 })}
                </Text>
                {pair.map((p, j) => {
                  const live = tournament.players?.find((x) => x.id === p.id);
                  const displayName = live?.name ?? p.name;
                  return (
                    <React.Fragment key={p.id}>
                      <Text style={s.revealPairNames}>{displayName}</Text>
                      {j < pair.length - 1 && <Text style={s.revealAmpersand}>&</Text>}
                    </React.Fragment>
                  );
                })}
              </Animated.View>
              </React.Fragment>
            );
          })}
        </View>

        <View
          style={[
            s.revealActions,
            {
              opacity: actionsOpacity,
              transform: [{ translateY: actionsTranslateY }],
            },
          ]}
        >
          {renderRoundLeague()}
          {canReshuffle && (
            <TouchableOpacity style={s.btnSecondary} onPress={reshuffle} disabled={busy}>
              <Feather name="shuffle" size={14} color={theme.accent.primary} style={{ marginRight: 8 }} />
              <Text style={s.btnSecondaryText}>{t('rounds.next.reshuffle')}</Text>
            </TouchableOpacity>
          )}
          <TouchableOpacity style={s.btnPrimary} onPress={handleConfirm} disabled={busy}>
            <Feather
              name="play"
              size={18}
              color={theme.isDark ? theme.accent.primary : theme.text.inverse}
              style={{ marginRight: 8 }}
            />
            <Text style={s.btnPrimaryText}>
              {revealOnly ? t('rounds.next.letsPlay') : t('rounds.next.startRound', { n: roundIndex + 1 })}
            </Text>
          </TouchableOpacity>
        </View>
      </ScreenContainer>
    );
  }

  /* ─── Initial phase ─── */
  return (
    <ScreenContainer style={s.container} edges={['top', 'bottom']}>
      <View style={s.header}>
        <IconButton icon="chevron-left" onPress={() => navigation.goBack()} />
        <Text style={s.headerTitle}>{t('rounds.next.title')}</Text>
        <View style={{ width: 22 }} />
      </View>

      <View style={s.body}>
        <Text style={s.roundLabel}>{t('rounds.next.roundLabel', { n: roundIndex + 1 })}</Text>
        <Text style={s.course}>{round.courseName}</Text>

        {manualTeamsPending ? (
          <TouchableOpacity
            style={s.revealBtn}
            onPress={() => navigation.navigate('EditTeams', { roundIndex, tournamentId: tournament.id })}
          >
            <Text style={s.revealBtnText}>{t('rounds.next.setTeams')}</Text>
          </TouchableOpacity>
        ) : (
          <>
            <TouchableOpacity style={s.revealBtn} onPress={startReveal}>
              <Text style={s.revealBtnText}>{usesTeams ? t('rounds.next.revealTeams') : t('rounds.next.revealRound')}</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={s.skipBtn}
              onPress={finishRevealInstant}
              accessibilityLabel={t('rounds.next.skipRevealLabel')}
            >
              <Text style={s.skipBtnText}>{t('rounds.next.skip')}</Text>
            </TouchableOpacity>
          </>
        )}
      </View>
    </ScreenContainer>
  );
}

/* ─── Styles ─── */
function makeStyles(theme) {
  return StyleSheet.create({
    /* Shared fullscreen for countdown + reveal */
    fullscreen: {
      flex: 1,
      backgroundColor: theme.bg.primary,
      alignItems: 'center',
      justifyContent: 'center',
      padding: 32,
    },
    revealContainer: {
      flex: 1,
      flexDirection: 'column',
      backgroundColor: theme.bg.primary,
      padding: 32,
    },
    pairsContainer: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
    },

    /* Initial phase */
    container: {
      flex: 1,
      backgroundColor: theme.bg.primary,
    },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 16,
      paddingTop: 56,
      paddingBottom: 12,
    },
    headerTitle: {
      fontSize: 18,
      fontFamily: 'PlusJakartaSans-Bold',
      color: theme.text.primary,
    },
    body: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      padding: 40,
    },
    roundLabel: {
      fontSize: 14,
      fontFamily: 'PlusJakartaSans-SemiBold',
      color: theme.text.muted,
      letterSpacing: 1.5,
      textTransform: 'uppercase',
      marginBottom: 8,
    },
    course: {
      fontSize: 24,
      fontFamily: 'PlayfairDisplay-Bold',
      color: theme.text.primary,
      marginBottom: 48,
      textAlign: 'center',
    },
    revealBtn: {
      backgroundColor: theme.isDark ? theme.accent.light : theme.accent.primary,
      borderRadius: 16,
      paddingVertical: 20,
      paddingHorizontal: 48,
      ...theme.shadow.accent,
      alignItems: 'center', justifyContent: 'center',
    },
    revealBtnText: {
      color: theme.isDark ? theme.accent.primary : theme.text.inverse,
      fontSize: 20,
      fontFamily: 'PlusJakartaSans-ExtraBold',
      letterSpacing: 1,
      textAlign: 'center',
    },

    /* Countdown */
    countdownCircle: {
      width: 200,
      height: 200,
      borderRadius: 100,
      backgroundColor: 'rgba(0,103,71,0.3)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    countdownNum: {
      fontSize: 140,
      fontFamily: 'PlayfairDisplay-Black',
      color: theme.isDark ? semantic.winner.dark : semantic.winner.light,
    },
    countdownTapTarget: {
      alignItems: 'center',
      justifyContent: 'center',
    },
    skipHint: {
      marginTop: 28,
      fontSize: 13,
      fontFamily: 'PlusJakartaSans-SemiBold',
      color: theme.text.muted,
      letterSpacing: 1,
      textTransform: 'uppercase',
    },

    /* Loading / error states */
    loadingBody: {
      flex: 1,
      alignItems: 'center',
      justifyContent: 'center',
      gap: 12,
      padding: 32,
    },
    loadingText: {
      fontFamily: 'PlusJakartaSans-Regular',
      fontSize: 13,
      color: theme.text.muted,
      textAlign: 'center',
    },
    errorTitle: {
      fontFamily: 'PlayfairDisplay-Bold',
      fontSize: 18,
      color: theme.text.primary,
      textAlign: 'center',
    },
    retryBtn: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      backgroundColor: theme.accent.primary,
      borderRadius: 14,
      paddingVertical: 12,
      paddingHorizontal: 22,
      marginTop: 6,
    },
    retryBtnText: {
      fontFamily: 'PlusJakartaSans-ExtraBold',
      color: theme.text.inverse,
      fontSize: 14,
      textAlign: 'center',
    },

    /* Skip control on the initial phase */
    skipBtn: {
      marginTop: 20,
      paddingVertical: 12,
      paddingHorizontal: 28,
      alignItems: 'center', justifyContent: 'center',
    },
    skipBtnText: {
      fontFamily: 'PlusJakartaSans-Bold',
      fontSize: 14,
      color: theme.text.muted,
      letterSpacing: 1,
      textTransform: 'uppercase',
      textAlign: 'center',
    },

    /* VS divider */
    vsDivider: {
      fontFamily: 'PlayfairDisplay-Regular',
      fontStyle: 'italic',
      fontSize: 16,
      color: theme.text.muted,
      textAlign: 'center',
      marginVertical: 8,
    },

    /* Reveal pairs */
    revealPairCard: {
      backgroundColor: theme.bg.card,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: theme.isDark ? theme.glass?.border : theme.border.default,
      borderLeftWidth: 6,
      alignItems: 'center',
      paddingVertical: 24,
      paddingHorizontal: 32,
      marginBottom: 24,
      alignSelf: 'stretch',
      ...theme.shadow.card,
    },
    revealPairCard2: {
      marginBottom: 0,
    },
    revealPairLabel: {
      fontSize: 11,
      fontFamily: 'PlusJakartaSans-ExtraBold',
      letterSpacing: 3,
      marginBottom: 12,
    },
    revealPairNames: {
      color: theme.text.primary,
      fontSize: 30,
      fontFamily: 'PlusJakartaSans-Bold',
      textAlign: 'center',
    },
    revealAmpersand: {
      color: theme.text.muted,
      fontSize: 20,
      fontFamily: 'PlusJakartaSans-Medium',
      marginVertical: 4,
    },

    /* Action buttons */
    revealActions: {
      marginTop: 24,
      gap: 12,
      alignSelf: 'stretch',
    },
    btnPrimary: {
      backgroundColor: theme.isDark ? theme.accent.light : theme.accent.primary,
      borderRadius: 16,
      padding: 16,
      alignItems: 'center',
      justifyContent: 'center',
      flexDirection: 'row',
      ...theme.shadow.accent,
    },
    btnPrimaryText: {
      color: theme.isDark ? theme.accent.primary : theme.text.inverse,
      fontFamily: 'PlusJakartaSans-Bold',
      fontSize: 16,
    },
    btnSecondary: {
      backgroundColor: theme.isDark ? theme.bg.secondary : theme.bg.primary,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: theme.border.default,
      padding: 16,
      alignItems: 'center',
      justifyContent: 'center',
      flexDirection: 'row',
    },
    btnSecondaryText: {
      color: theme.accent.primary,
      fontFamily: 'PlusJakartaSans-Bold',
      fontSize: 16,
    },
  });
}
