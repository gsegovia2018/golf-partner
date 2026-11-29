import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useTheme } from '../../theme/ThemeContext';
import { semantic } from '../../theme/tokens';
import StatusChip from './StatusChip';

// The invite link once a join request is sent (D-2 «enviada»): what was asked
// («Plaza de Pablo Serrano» / «Alta en la liga»), «Pendiente», and who decides.
export default function JoinRequestSentCard({ title, chip, sub }) {
  const { theme } = useTheme();
  const s = makeStyles(theme);
  const warn = theme.isDark ? semantic.warning.dark : semantic.warning.light;
  return (
    <View style={s.card} accessibilityRole="summary">
      <Feather name="clock" size={18} color={warn} style={s.icon} />
      <View style={s.body}>
        <View style={s.head}>
          <Text style={s.title} numberOfLines={1}>{title}</Text>
          <StatusChip label={chip} tone="warn" />
        </View>
        <Text style={s.sub}>{sub}</Text>
      </View>
    </View>
  );
}

function makeStyles(theme) {
  const cardBorder = theme.isDark ? theme.glass?.border : theme.border.default;
  return StyleSheet.create({
    card: {
      flexDirection: 'row', backgroundColor: theme.bg.card, borderRadius: 16, borderWidth: 1,
      borderColor: cardBorder, padding: 16, marginBottom: 12,
    },
    icon: { marginRight: 12, marginTop: 1 },
    body: { flex: 1, minWidth: 0 },
    head: { flexDirection: 'row', alignItems: 'center', gap: 8 },
    title: { flex: 1, fontFamily: 'PlusJakartaSans-Bold', color: theme.text.primary, fontSize: 14 },
    sub: { fontFamily: 'PlusJakartaSans-Medium', color: theme.text.secondary, fontSize: 12, lineHeight: 17, marginTop: 2 },
  });
}
