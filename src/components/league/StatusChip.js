import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useTheme } from '../../theme/ThemeContext';
import { semantic } from '../../theme/tokens';
import { withAlpha } from '../../theme/alpha';

// A one- or two-word state pill, the board's statusChip (LeagueBoardScreen)
// for the screens around it: 'warn' (amber, waiting), 'accent' (green),
// 'grey' (neutral), 'bad' (grey with red text). It keeps its width beside a
// long name, which truncates instead.
export default function StatusChip({ label, tone = 'grey', style }) {
  const { theme } = useTheme();
  const s = makeStyles(theme);
  const [box, text] = {
    warn: [s.warn, s.warnText], accent: [s.accent, s.accentText], bad: [s.grey, s.badText], grey: [s.grey, s.greyText],
  }[tone] ?? [s.grey, s.greyText];
  return (
    <View style={[s.chip, box, style]}>
      <Text style={[s.text, text]} numberOfLines={1}>{label}</Text>
    </View>
  );
}

function makeStyles(theme) {
  const warn = theme.isDark ? semantic.warning.dark : semantic.warning.light;
  return StyleSheet.create({
    chip: { borderRadius: 999, paddingVertical: 4, paddingHorizontal: 10, maxWidth: 140, flexShrink: 0 },
    text: { fontFamily: 'PlusJakartaSans-Bold', fontSize: 11 },
    warn: { backgroundColor: withAlpha(warn, theme.isDark ? 0.18 : 0.14) },
    warnText: { color: warn },
    accent: { backgroundColor: theme.accent.light },
    accentText: { color: theme.accent.primary },
    grey: { backgroundColor: theme.bg.secondary },
    greyText: { color: theme.text.secondary },
    badText: { color: theme.destructive },
  });
}
