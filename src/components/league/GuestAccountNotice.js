import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useTheme } from '../../theme/ThemeContext';
import { semantic } from '../../theme/tokens';
import { withAlpha } from '../../theme/alpha';

// One line telling a guest what the league needs from them (D-3, D-5): the
// board's staleBanner layout in the warning tint, with a lock.
export default function GuestAccountNotice({ text, style }) {
  const { theme } = useTheme();
  const s = makeStyles(theme);
  const warn = theme.isDark ? semantic.warning.dark : semantic.warning.light;
  return (
    <View style={[s.notice, style]} accessibilityRole="text">
      <Feather name="lock" size={14} color={warn} />
      <Text style={s.text}>{text}</Text>
    </View>
  );
}

function makeStyles(theme) {
  const warn = theme.isDark ? semantic.warning.dark : semantic.warning.light;
  return StyleSheet.create({
    notice: {
      flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'stretch',
      backgroundColor: withAlpha(warn, theme.isDark ? 0.18 : 0.14), borderRadius: 12, padding: 10, marginBottom: 12,
    },
    text: { flex: 1, fontFamily: 'PlusJakartaSans-Medium', color: theme.text.primary, fontSize: 12 },
  });
}
