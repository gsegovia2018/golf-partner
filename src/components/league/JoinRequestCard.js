import React from 'react';
import {
  View, Text, TouchableOpacity, StyleSheet, ActivityIndicator,
} from 'react-native';
import { useTheme } from '../../theme/ThemeContext';
import { buttonStyles } from '../ui/Buttons';
import { useT, tr, formatDate } from '../../i18n';
import { joinRequestTitle } from '../../store/leagueJoinRequest';
import StatusChip from './StatusChip';

// My join request in the place of «Tu tarjeta» on the board (D-5): what I
// asked for and its state. Pending: who decides and «Cancelar solicitud».
// Rejected: who said no and when, and «Elegir plaza» to ask again.
export default function JoinRequestCard({
  request, adminName = null, onCancel, cancelBusy = false, onPickSpot, error = null,
}) {
  const { theme } = useTheme();
  const t = useT();
  const s = makeStyles(theme);
  const rejected = request?.status === 'rejected';
  const decider = request?.decidedByName ?? adminName;

  let line;
  if (rejected) {
    line = decider
      ? t('league.home.rejectedBy', { name: decider, date: formatDate(request.decidedAt, 'day') })
      : formatDate(request.decidedAt, 'day');
  } else {
    line = adminName ? t('league.home.decides', { name: adminName }) : t('league.home.decidesAdmin');
  }

  return (
    <View style={s.card}>
      <View style={s.headRow}>
        <Text style={s.title} numberOfLines={1}>{tr(joinRequestTitle(request))}</Text>
        <StatusChip
          label={t(rejected ? 'league.home.rejectedChip' : 'league.home.pendingChip')}
          tone={rejected ? 'bad' : 'warn'}
        />
      </View>
      <Text style={s.text}>{line}</Text>
      {!!error && <Text style={s.error}>{error}</Text>}
      <TouchableOpacity
        style={[s.secondaryBtn, cancelBusy && { opacity: 0.5 }]}
        onPress={rejected ? onPickSpot : onCancel}
        disabled={cancelBusy}
        activeOpacity={0.7}
        accessibilityRole="button"
      >
        {cancelBusy
          ? <ActivityIndicator color={theme.text.secondary} />
          : <Text style={s.secondaryText}>{t(rejected ? 'league.home.pickSpot' : 'league.home.cancelRequest')}</Text>}
      </TouchableOpacity>
    </View>
  );
}

// The board's card, cardHeadRow, cardText and secondary button.
function makeStyles(theme) {
  const cardBorder = theme.isDark ? theme.glass?.border : theme.border.default;
  const btn = buttonStyles(theme);
  return StyleSheet.create({
    card: {
      backgroundColor: theme.bg.card, borderRadius: 16, borderWidth: 1, borderColor: cardBorder,
      padding: 16, marginBottom: 14, ...(theme.isDark ? {} : theme.shadow.card),
    },
    headRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 8 },
    title: { flexShrink: 1, fontFamily: 'PlusJakartaSans-Bold', color: theme.text.primary, fontSize: 15 },
    text: { fontFamily: 'PlusJakartaSans-Medium', color: theme.text.secondary, fontSize: 13, lineHeight: 19, marginBottom: 12 },
    error: { fontFamily: 'PlusJakartaSans-SemiBold', color: theme.destructive, fontSize: 12, lineHeight: 17, marginBottom: 10 },
    secondaryBtn: { ...btn.secondaryBtn, paddingHorizontal: 28 },
    secondaryText: btn.secondaryText,
  });
}
