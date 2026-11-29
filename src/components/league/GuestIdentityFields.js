import React from 'react';
import { View, Text, TextInput, StyleSheet } from 'react-native';
import { useTheme } from '../../theme/ThemeContext';

export const NAME_MAX = 60;

// Labelled text field used by the league join forms. `error` (string) turns
// the border red and shows under the field.
export function LabeledField({ label, error, inputStyle, ...inputProps }) {
  const { theme } = useTheme();
  const s = makeStyles(theme);
  return (
    <View style={s.field}>
      <Text style={s.label}>{label}</Text>
      <TextInput
        style={[s.input, error && s.inputError, inputStyle]}
        placeholderTextColor={theme.text.muted}
        keyboardAppearance={theme.isDark ? 'dark' : 'light'}
        selectionColor={theme.accent.primary}
        accessibilityLabel={label}
        {...inputProps}
      />
      {!!error && <Text style={s.error}>{error}</Text>}
    </View>
  );
}

function makeStyles(theme) {
  return StyleSheet.create({
    field: { marginBottom: 14 },
    label: {
      fontFamily: 'PlusJakartaSans-SemiBold', color: theme.text.secondary, fontSize: 12, marginBottom: 6,
    },
    input: {
      backgroundColor: theme.isDark ? theme.bg.secondary : theme.bg.primary,
      color: theme.text.primary, borderRadius: 12, borderWidth: 1,
      borderColor: theme.border.default, padding: 14, fontSize: 15,
      fontFamily: 'PlusJakartaSans-Medium',
    },
    inputError: { borderColor: theme.destructive },
    error: {
      fontFamily: 'PlusJakartaSans-Medium', color: theme.destructive, fontSize: 12, marginTop: 6, marginLeft: 2,
    },
  });
}
