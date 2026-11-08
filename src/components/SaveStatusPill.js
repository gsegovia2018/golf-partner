import React from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useTheme } from '../theme/ThemeContext';

// The autosave status pill in an editor header (useAutosave's status).
// Idle keeps a 64 px spacer so the header title doesn't shift when the pill
// appears. `labels` = { saving, saved, failed }.
export default function SaveStatusPill({ status, labels }) {
  const { theme } = useTheme();
  const s = makeStyles(theme);
  if (status === 'idle') return <View style={{ width: 64 }} />;
  const error = status === 'error';
  const saved = status === 'saved';
  return (
    <View style={[s.savePill, error && s.savePillError, saved && s.savePillSaved]}>
      <Feather
        name={error ? 'alert-circle' : saved ? 'check' : 'loader'}
        size={11}
        color={error ? theme.destructive : theme.text.muted}
        style={{ marginRight: 4 }}
      />
      <Text style={[s.savePillText, error && s.savePillTextError]}>
        {error ? labels.failed : saved ? labels.saved : labels.saving}
      </Text>
    </View>
  );
}

const makeStyles = (theme) => StyleSheet.create({
  savePill: {
    flexDirection: 'row', alignItems: 'center',
    minWidth: 64, justifyContent: 'center',
    backgroundColor: theme.bg.secondary,
    borderRadius: 10, borderWidth: 1, borderColor: theme.border.default,
    paddingHorizontal: 8, paddingVertical: 4,
  },
  savePillSaved: { borderColor: theme.accent.primary + '55' },
  savePillError: { borderColor: theme.destructive, backgroundColor: theme.destructive + '15' },
  savePillText: { fontFamily: 'PlusJakartaSans-SemiBold', fontSize: 10, color: theme.text.muted },
  savePillTextError: { color: theme.destructive },
});
