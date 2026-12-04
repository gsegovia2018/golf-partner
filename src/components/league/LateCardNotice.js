// The league home's late-card card (20261203000000_league_late_cards.sql),
// under my card of the current month. Its state comes from
// store/leagueLate.lateCardState:
//   owed     «Te falta la tarjeta de {month}» + «Presentar la de {month}», which
//            opens a sheet with the ways in (store/leagueLate.lateOptions):
//            my finished app games of that month, or my missed app card
//            (Validate); off the app (LeagueAddScore for that month, or my
//            missed off-app card)
//   waiting  my late card is in: «Presentada tarde · espera a {admin}», and
//            «Añadir la foto» while an off-app one still lacks its photo
import React, { useEffect, useRef, useState } from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, ActivityIndicator,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import BottomSheet from '../BottomSheet';
import { buttonStyles } from '../ui/Buttons';
import { useTheme } from '../../theme/ThemeContext';
import { useT, formatDate } from '../../i18n';
import { firstName, monthName } from '../../store/leagueView';
import { LATE_KIND, lateOptions, lateAppRounds } from '../../store/leagueLate';
import { addLateAppLeagueCard } from '../../store/leagueStore';
import { loadAllTournamentsWithFallback } from '../../store/tournamentStore';
import { leagueErrorText } from '../../lib/leagueErrorText';
import useAsyncAction from '../../hooks/useAsyncAction';

export default function LateCardNotice({
  late, leagueId, cards, meId, navigation, onPosted,
}) {
  const { theme } = useTheme();
  const t = useT();
  const s = makeStyles(theme);
  const [open, setOpen] = useState(false);
  // null while loading; [] when none.
  const [games, setGames] = useState(null);
  const options = lateOptions(late);
  const monthKey = late?.monthKey;
  const month = monthName(monthKey);
  const admin = late?.approver ? firstName(late.approver) : t('league.late.anAdmin');

  const post = useAsyncAction(async (g) => {
    await addLateAppLeagueCard({
      leagueId, tournamentId: g.tournamentId, roundId: g.roundId, playerId: g.playerId,
    });
    setOpen(false);
    await onPosted?.();
  });

  // My finished games of that month, read once each time the sheet opens. A
  // board reload hands new `cards` objects: only a change to my own cards
  // there (myCardsKey) reads them again.
  const cardsRef = useRef(cards);
  cardsRef.current = cards;
  const myCardsKey = (cards ?? []).filter((c) => c.userId === meId)
    .map((c) => `${c.id}:${c.status}:${c.voidKind ?? ''}`).sort().join(',');
  useEffect(() => {
    if (!open || options.app !== 'games') return undefined;
    let alive = true;
    setGames(null);
    (async () => {
      let list = [];
      try {
        list = (await loadAllTournamentsWithFallback())?.list ?? [];
      } catch { /* none to offer */ }
      if (alive) setGames(lateAppRounds(list, { meId, monthKey, cards: cardsRef.current }));
    })();
    return () => { alive = false; };
  }, [open, options.app, meId, monthKey, myCardsKey]);

  if (!late) return null;

  if (late.kind === LATE_KIND.WAITING) {
    const { card, needsPhoto } = late;
    return (
      <TouchableOpacity
        style={s.card}
        onPress={() => navigation.navigate('LeagueCard', { leagueId, month: monthKey, userId: meId })}
        activeOpacity={0.8}
        accessibilityRole="button"
      >
        <Text style={s.title}>{t('league.late.waitingTitle', { month })}</Text>
        <Text style={s.text}>
          {needsPhoto ? t('league.late.waitingPhoto') : t('league.late.waiting', { admin })}
        </Text>
        {needsPhoto && (
          <TouchableOpacity
            style={s.secondaryBtn}
            onPress={() => navigation.navigate('LeagueAddProof', { leagueId, cardId: card.id, resume: true })}
            activeOpacity={0.7}
            accessibilityRole="button"
          >
            <Text style={s.secondaryText}>{t('league.late.addPhoto')}</Text>
          </TouchableOpacity>
        )}
      </TouchableOpacity>
    );
  }

  const go = (screen, params) => { setOpen(false); navigation.navigate(screen, params); };
  const { resubmit } = late;
  const dayOf = (ms) => formatDate(new Date(ms), 'day');
  const row = ({
    key, icon, title, sub, onPress, disabled = false,
  }) => (
    <TouchableOpacity
      key={key}
      style={[s.row, disabled && s.rowOff]}
      onPress={onPress}
      disabled={disabled}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
    >
      <Feather name={icon} size={18} color={theme.text.primary} />
      <View style={s.rowText}>
        <Text style={s.rowTitle}>{title}</Text>
        {!!sub && <Text style={s.rowSub}>{sub}</Text>}
      </View>
      <Feather name="chevron-right" size={18} color={theme.text.muted} />
    </TouchableOpacity>
  );

  return (
    <View style={s.card}>
      <Text style={s.title}>{t('league.late.title', { month })}</Text>
      <Text style={s.text}>
        {t('league.late.line', { lastDay: formatDate(late.lastDay, 'day'), admin })}
      </Text>
      <TouchableOpacity
        style={s.secondaryBtn}
        onPress={() => { post.reset(); setOpen(true); }}
        activeOpacity={0.7}
        accessibilityRole="button"
      >
        <Text style={s.secondaryText}>{t('league.late.cta', { month })}</Text>
      </TouchableOpacity>

      <BottomSheet visible={open} onClose={post.busy ? undefined : () => setOpen(false)} sheetStyle={s.sheet}>
        <Text style={s.sheetTitle} accessibilityRole="header">{t('league.late.pickTitle')}</Text>
        {!!options.app && (
          <>
            <Text style={s.overline}>{t('league.late.appGame')}</Text>
            {options.app === 'resubmit' ? row({
              key: 'resubmit-app',
              icon: 'smartphone',
              title: t('league.late.resubmitApp', { course: resubmit.course?.name ?? '' }),
              sub: t('league.late.resubmitAppSub'),
              onPress: () => go('LeagueValidate', {
                leagueId, cardId: resubmit.id, tournamentId: resubmit.tournamentId, roundId: resubmit.roundId,
              }),
            }) : games == null ? (
              <View style={s.loading}>
                <ActivityIndicator color={theme.accent.primary} />
                <Text style={s.rowSub}>{t('league.late.loadingGames', { month })}</Text>
              </View>
            ) : games.length === 0 ? (
              <Text style={s.rowSub}>{t('league.late.noGames', { month })}</Text>
            ) : games.map((g) => row({
              key: `${g.tournamentId}|${g.roundId}`,
              icon: 'smartphone',
              title: g.name || g.courseName || t('league.late.appGame'),
              sub: [g.courseName, dayOf(g.playedAt)].filter(Boolean).join(' · '),
              onPress: () => post.run(g),
              disabled: post.busy,
            }))}
          </>
        )}
        {!!options.offApp && (
          <>
            <Text style={s.overline}>{t('league.late.offApp')}</Text>
            {row({
              key: 'offapp',
              icon: 'edit-3',
              title: t('league.late.offApp'),
              sub: t('league.late.offAppSub'),
              onPress: () => go('LeagueAddScore', options.offApp === 'resubmit'
                ? { leagueId, cardId: resubmit.id }
                : { leagueId, month: monthKey }),
              disabled: post.busy,
            })}
          </>
        )}
        {post.busy && <ActivityIndicator color={theme.accent.primary} style={{ marginTop: 8 }} />}
        {!!post.error && (
          <Text style={s.error} accessibilityRole="alert">
            {leagueErrorText(post.error) || t('league.late.failed')}
          </Text>
        )}
      </BottomSheet>
    </View>
  );
}

function makeStyles(theme) {
  const cardBorder = theme.isDark ? theme.glass?.border : theme.border.default;
  const btn = buttonStyles(theme);
  return StyleSheet.create({
    card: {
      backgroundColor: theme.bg.card, borderRadius: 16, borderWidth: 1, borderColor: cardBorder,
      padding: 16, marginBottom: 14, ...(theme.isDark ? {} : theme.shadow.card),
    },
    title: { fontFamily: 'PlusJakartaSans-Bold', color: theme.text.primary, fontSize: 15, marginBottom: 6 },
    text: { fontFamily: 'PlusJakartaSans-Medium', color: theme.text.secondary, fontSize: 13, lineHeight: 19, marginBottom: 12 },
    secondaryBtn: btn.secondaryBtn,
    secondaryText: btn.secondaryText,
    sheet: { padding: 20, gap: 6 },
    sheetTitle: { fontFamily: 'PlayfairDisplay-Bold', fontSize: 22, lineHeight: 28, color: theme.text.primary, marginBottom: 6 },
    overline: {
      fontFamily: 'PlusJakartaSans-Bold', fontSize: 11, letterSpacing: 0.6, color: theme.text.secondary,
      textTransform: 'uppercase', marginTop: 8,
    },
    row: {
      flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 56, paddingVertical: 10, paddingHorizontal: 4,
    },
    rowOff: { opacity: 0.5 },
    rowText: { flex: 1, minWidth: 0 },
    rowTitle: { fontFamily: 'PlusJakartaSans-Bold', fontSize: 15, lineHeight: 20, color: theme.text.primary },
    rowSub: { fontFamily: 'PlusJakartaSans-Medium', fontSize: 12, lineHeight: 17, color: theme.text.secondary, marginTop: 1 },
    loading: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10 },
    error: { fontFamily: 'PlusJakartaSans-SemiBold', fontSize: 13, lineHeight: 19, color: theme.destructive, marginTop: 8 },
  });
}
