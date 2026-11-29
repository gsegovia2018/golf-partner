import React, { useEffect, useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet, ActivityIndicator,
} from 'react-native';
import { useTheme } from '../../theme/ThemeContext';
import { useT, formatNumber } from '../../i18n';
import { parseMemberHandicap } from '../../store/leagueDraft';
import InitialsAvatar from './InitialsAvatar';
import StatusChip from './StatusChip';

// «SOLICITUDES · n» on Members (D-4): one block per pending join request,
// with what approving it does and «Rechazar» / «Aprobar». A reclaim says
// which account holds the spot now (and if it is a guest) and what moves; a
// new player's proposed handicap is editable, capped like the handicap sheet,
// and sent with «Aprobar», which waits for a valid number (the field shows
// why, in the join form's error style). A refusal prints under its block.
export default function JoinRequestsSection({
  requests, handicapCap, busyId = null, errors = {}, disabled = false, onDecide,
}) {
  const { theme } = useTheme();
  const t = useT();
  const s = makeStyles(theme);
  if (!requests?.length) return null;
  return (
    <>
      <Text style={s.sectionLabel}>{t('league.members.requests', { count: requests.length })}</Text>
      <View style={s.card}>
        {requests.map((r, i) => (
          <RequestBlock
            key={r.id}
            request={r}
            handicapCap={handicapCap}
            busy={busyId === r.id}
            locked={disabled || (busyId != null && busyId !== r.id)}
            error={errors[r.id]}
            last={i === requests.length - 1}
            onDecide={onDecide}
            s={s}
          />
        ))}
      </View>
    </>
  );
}

function RequestBlock({
  request: r, handicapCap, busy, locked, error, last, onDecide, s,
}) {
  const { theme } = useTheme();
  const t = useT();
  const reclaim = r.kind === 'reclaim';
  // In the viewer's notation ("18,4" in Spanish); either separator is read back.
  const proposedText = r.proposedHandicap == null ? '' : formatNumber(r.proposedHandicap, { decimals: 1 });
  const [hcpText, setHcpText] = useState(proposedText);
  // The player sent another figure meanwhile: start from theirs again.
  useEffect(() => { setHcpText(proposedText); }, [proposedText]);
  const movedHcp = r.holder?.handicap ?? r.spotHandicap;
  const cards = r.holder?.cards ?? 0;
  const name = r.name ?? r.spotName ?? '';
  const off = busy || locked;
  const hcp = reclaim ? null : parseMemberHandicap(hcpText, handicapCap);
  const hcpError = reclaim || hcp != null ? null
    : t(hcpText.trim() === '' ? 'league.members.hcpEnter' : 'league.join.hcpLabelNumber');
  const approveOff = off || !!hcpError;

  const approve = () => { if (!hcpError) onDecide(r, true, hcp); };

  return (
    <View style={[s.block, !last && s.divider]}>
      <View style={s.row}>
        <InitialsAvatar name={name} />
        <View style={s.body}>
          <View style={s.nameRow}>
            <Text style={s.name} numberOfLines={1}>{name}</Text>
            <StatusChip label={t(reclaim ? 'league.members.kindReclaim' : 'league.members.kindNew')} />
          </View>
          {reclaim && r.holder && (
            <View style={s.nameRow}>
              <Text style={s.sub} numberOfLines={1}>{t('league.members.holderLine', { account: r.holder.name ?? '' })}</Text>
              {r.holder.isGuest && <StatusChip label={t('league.members.guestChip')} />}
            </View>
          )}
          {reclaim && (
            <Text style={s.sub}>
              {movedHcp == null
                ? t('league.members.movesNoHcp', { count: cards })
                : t('league.members.moves', { count: cards, hcp: formatNumber(movedHcp, { decimals: 1 }) })}
            </Text>
          )}
          {!reclaim && (
            <>
              <Text style={s.sub}>{t('league.members.proposedHcp')}</Text>
              <TextInput
                style={[s.hcpInput, !!hcpError && s.hcpInputError]}
                value={hcpText}
                onChangeText={setHcpText}
                keyboardType="decimal-pad"
                placeholder={t('league.membersMisc.hcpPlaceholder')}
                placeholderTextColor={theme.text.muted}
                keyboardAppearance={theme.isDark ? 'dark' : 'light'}
                selectionColor={theme.accent.primary}
                editable={!off}
                accessibilityLabel={`${t('league.members.proposedHcp')}, ${name}`}
              />
              {!!hcpError && <Text style={s.fieldError}>{hcpError}</Text>}
            </>
          )}
        </View>
      </View>
      {!!error && <Text style={s.error}>{error}</Text>}
      <View style={s.btns}>
        <TouchableOpacity
          style={[s.btn, s.no, off && s.off]}
          onPress={() => onDecide(r, false)}
          disabled={off}
          activeOpacity={0.8}
          accessibilityRole="button"
        >
          <Text style={s.noText}>{t('league.members.reject')}</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[s.btn, s.yes, approveOff && s.off]}
          onPress={approve}
          disabled={approveOff}
          activeOpacity={0.8}
          accessibilityRole="button"
          accessibilityState={{ disabled: approveOff, busy }}
        >
          {busy ? <ActivityIndicator color={theme.text.inverse} /> : <Text style={s.yesText}>{t('league.members.approve')}</Text>}
        </TouchableOpacity>
      </View>
    </View>
  );
}

// Members' sectionLabel, card and vote buttons (LeagueMembersScreen).
function makeStyles(theme) {
  const cardBorder = theme.isDark ? theme.glass?.border : theme.border.default;
  return StyleSheet.create({
    sectionLabel: {
      fontFamily: 'PlusJakartaSans-SemiBold', color: theme.text.secondary, fontSize: 10, letterSpacing: 1.5,
      marginBottom: 10, marginTop: 8,
    },
    card: {
      backgroundColor: theme.bg.card, borderRadius: 16, borderWidth: 1, borderColor: cardBorder,
      paddingHorizontal: 16, marginBottom: 14, ...(theme.isDark ? {} : theme.shadow.card),
    },
    block: { paddingVertical: 14 },
    divider: { borderBottomWidth: 1, borderBottomColor: theme.border.subtle },
    row: { flexDirection: 'row', alignItems: 'flex-start' },
    body: { flex: 1, minWidth: 0 },
    nameRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    name: { flexShrink: 1, fontFamily: 'PlusJakartaSans-Bold', color: theme.text.primary, fontSize: 14 },
    sub: { flexShrink: 1, fontFamily: 'PlusJakartaSans-Medium', color: theme.text.secondary, fontSize: 12, marginTop: 3 },
    hcpInput: {
      alignSelf: 'flex-start', minWidth: 74, marginTop: 8, backgroundColor: theme.bg.secondary, color: theme.text.primary,
      borderRadius: 10, borderWidth: 1, borderColor: theme.border.default, paddingVertical: 8, paddingHorizontal: 12,
      fontSize: 16, fontFamily: 'PlusJakartaSans-Bold', textAlign: 'center',
    },
    hcpInputError: { borderColor: theme.destructive },
    // LabeledField's error line (GuestIdentityFields).
    fieldError: { fontFamily: 'PlusJakartaSans-Medium', color: theme.destructive, fontSize: 12, marginTop: 6, marginLeft: 2 },
    error: { fontFamily: 'PlusJakartaSans-SemiBold', color: theme.destructive, fontSize: 12, lineHeight: 17, marginTop: 10 },
    btns: { flexDirection: 'row', gap: 10, marginTop: 12 },
    btn: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 12, paddingVertical: 12 },
    no: { borderWidth: 1, borderColor: theme.border.default, backgroundColor: theme.bg.card },
    noText: { fontFamily: 'PlusJakartaSans-Bold', color: theme.text.secondary, fontSize: 14 },
    yes: { backgroundColor: theme.accent.primary },
    yesText: { fontFamily: 'PlusJakartaSans-ExtraBold', color: theme.text.inverse, fontSize: 14 },
    off: { opacity: 0.5 },
  });
}
