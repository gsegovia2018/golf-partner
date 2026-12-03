import React, { useState } from 'react';
import {
  View, Text, TextInput, TouchableOpacity, StyleSheet, ActivityIndicator,
} from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useTheme } from '../../theme/ThemeContext';
import { buttonStyles } from '../ui/Buttons';
import makeFieldStyles from '../auth/fieldStyles';
import { EMAIL_RE } from '../../lib/email';
import { LabeledField, NAME_MAX } from './GuestIdentityFields';
import { t, useT } from '../../i18n';

export const PASSWORD_MIN = 6;

// What an account form gets wrong, each null when fine: the name (only when
// asked for), the email and the password (Supabase's minimum, 6).
export function accountFormErrors({ name, email, password, withName = true }) {
  return {
    nameError: !withName || String(name ?? '').trim() ? null : t('league.join.guestNameError'),
    emailError: EMAIL_RE.test(String(email ?? '').trim()) ? null : t('league.join.guestEmailError'),
    passwordError: String(password ?? '').length >= PASSWORD_MIN ? null : t('auth.password.tooShort', { min: PASSWORD_MIN }),
  };
}

// The account step of a league (D-2 on the invite link, D-6 «Cuenta»): name
// (optional), email, password with the eye, any extra fields (`children`,
// e.g. the handicap), the primary button, "or" and Continue with Google.
// `googleFirst` puts Google above the fields (the invite link's «Crea tu cuenta»).
// `emailTaken` puts "That email already has an account" under the email,
// with a Log in link when `onLogIn` is given.
export default function LeagueAccountForm({
  withName = false, name, onChangeName, nameError,
  email, onChangeEmail, emailError, emailTaken = false, onLogIn,
  password, onChangePassword, passwordError,
  children, errorText, submitLabel, onSubmit, busy = false, disabled = false,
  onGoogle, googleBusy = false, googleFirst = false,
}) {
  const { theme } = useTheme();
  const tt = useT();
  const s = makeStyles(theme);
  const [showPassword, setShowPassword] = useState(false);
  const locked = busy || disabled;

  const orDivider = (
    <View style={s.divider}>
      <View style={s.dividerLine} />
      <Text style={s.dividerText}>{tt('auth.or')}</Text>
      <View style={s.dividerLine} />
    </View>
  );
  const googleButton = !!onGoogle && (
    <TouchableOpacity
      style={[s.googleBtn, (googleBusy || busy) && { opacity: 0.6 }]}
      onPress={onGoogle}
      disabled={googleBusy || busy}
      activeOpacity={0.85}
      accessibilityRole="button"
    >
      {googleBusy
        ? <ActivityIndicator color="#1f1f1f" />
        : (
          <>
            <Text style={s.googleG}>G</Text>
            <Text style={s.googleText}>{tt('auth.continueGoogle')}</Text>
          </>
        )}
    </TouchableOpacity>
  );

  return (
    <>
      {!!onGoogle && googleFirst && (
        <>
          {googleButton}
          {orDivider}
        </>
      )}
      {withName && (
        <LabeledField
          label={tt('league.join.guestNameLabel')}
          placeholder={tt('league.join.guestNamePh')}
          value={name}
          onChangeText={onChangeName}
          autoCapitalize="words"
          autoComplete="name"
          textContentType="name"
          maxLength={NAME_MAX}
          error={nameError}
        />
      )}
      <LabeledField
        label={tt('league.join.guestEmailLabel')}
        placeholder={tt('league.join.guestEmailPh')}
        value={email}
        onChangeText={onChangeEmail}
        keyboardType="email-address"
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="email"
        textContentType="emailAddress"
        error={emailTaken ? null : emailError}
        inputStyle={emailTaken ? s.inputError : undefined}
      />
      {emailTaken && (
        <Text style={s.takenText}>
          {tt('league.join.emailTaken')}
          {onLogIn && (
            <>
              {' '}
              <Text style={s.link} onPress={onLogIn} accessibilityRole="link">{tt('league.join.logInInstead')}</Text>
            </>
          )}
        </Text>
      )}

      <View style={s.field}>
        <Text style={s.label}>{tt('auth.passwordLabel')}</Text>
        <View style={[s.input, s.passwordRow, !!passwordError && s.inputError]}>
          <TextInput
            style={s.passwordInput}
            value={password}
            onChangeText={onChangePassword}
            placeholder={tt('auth.passwordPlaceholder')}
            placeholderTextColor={theme.text.muted}
            secureTextEntry={!showPassword}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="new-password"
            textContentType="newPassword"
            keyboardAppearance={theme.isDark ? 'dark' : 'light'}
            selectionColor={theme.accent.primary}
            accessibilityLabel={tt('auth.passwordLabel')}
            onSubmitEditing={onSubmit}
          />
          <TouchableOpacity
            style={s.eyeBtn}
            onPress={() => setShowPassword((v) => !v)}
            activeOpacity={0.7}
            accessibilityRole="button"
            accessibilityLabel={showPassword ? tt('auth.hidePassword') : tt('auth.showPassword')}
          >
            <Feather name={showPassword ? 'eye-off' : 'eye'} size={19} color={theme.text.secondary} />
          </TouchableOpacity>
        </View>
        {!!passwordError && <Text style={s.error}>{passwordError}</Text>}
      </View>

      {children}

      {!!errorText && <Text style={s.errorLine}>{errorText}</Text>}

      <TouchableOpacity
        style={[s.primaryBtn, locked && { opacity: 0.5 }]}
        onPress={onSubmit}
        disabled={locked}
        activeOpacity={0.8}
        accessibilityRole="button"
        accessibilityState={{ disabled: locked, busy }}
      >
        {busy && <ActivityIndicator color={theme.text.inverse} style={{ marginRight: 8 }} />}
        <Text style={s.primaryText} numberOfLines={1}>{submitLabel}</Text>
      </TouchableOpacity>

      {!!onGoogle && !googleFirst && (
        <>
          {orDivider}
          {googleButton}
        </>
      )}
    </>
  );
}

function makeStyles(theme) {
  const btn = buttonStyles(theme);
  const fields = makeFieldStyles(theme);
  return StyleSheet.create({
    // LabeledField's look, for the password row it has no eye for.
    field: { marginBottom: 14 },
    label: { fontFamily: 'PlusJakartaSans-SemiBold', color: theme.text.secondary, fontSize: 12, marginBottom: 6 },
    input: {
      backgroundColor: theme.isDark ? theme.bg.secondary : theme.bg.primary,
      borderRadius: 12, borderWidth: 1, borderColor: theme.border.default, minHeight: 50,
    },
    inputError: { borderColor: theme.destructive },
    passwordRow: { flexDirection: 'row', alignItems: 'center', paddingLeft: 14 },
    passwordInput: {
      flex: 1, alignSelf: 'stretch', color: theme.text.primary, fontSize: 15, fontFamily: 'PlusJakartaSans-Medium',
    },
    eyeBtn: { width: 46, alignSelf: 'stretch', alignItems: 'center', justifyContent: 'center' },
    error: { fontFamily: 'PlusJakartaSans-Medium', color: theme.destructive, fontSize: 12, marginTop: 6, marginLeft: 2 },
    takenText: {
      fontFamily: 'PlusJakartaSans-Medium', color: theme.destructive, fontSize: 12, lineHeight: 17,
      marginTop: -8, marginBottom: 14, marginLeft: 2,
    },
    link: { color: theme.accent.primary, textDecorationLine: 'underline', fontFamily: 'PlusJakartaSans-SemiBold' },
    errorLine: { fontFamily: 'PlusJakartaSans-SemiBold', color: theme.destructive, fontSize: 12, lineHeight: 17, marginBottom: 10 },
    primaryBtn: btn.primaryBtn,
    primaryText: btn.primaryText,
    divider: { flexDirection: 'row', alignItems: 'center', marginVertical: 16, gap: 12 },
    dividerLine: { flex: 1, height: 1, backgroundColor: theme.border.subtle },
    dividerText: { fontFamily: 'PlusJakartaSans-Medium', fontSize: 13, color: theme.text.secondary },
    googleBtn: {
      height: 52, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 10,
      backgroundColor: '#ffffff', borderRadius: 12,
      borderWidth: theme.isDark ? 0 : 1, borderColor: fields.fieldBorderColor.borderColor,
    },
    googleG: { fontFamily: 'PlusJakartaSans-ExtraBold', fontSize: 18, color: '#4285F4', width: 20, textAlign: 'center' },
    googleText: { fontFamily: 'PlusJakartaSans-SemiBold', fontSize: 15, color: '#1f1f1f', textAlign: 'center' },
  });
}
