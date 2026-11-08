import { Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from './supabase';
import { authUserId } from './authUser';

// Push notification plumbing. Registration is best-effort: a denied
// permission, a web browser, or a missing EAS project id all just mean no
// push — the in-app badge keeps working regardless.

// The token this device last registered, and for whom, so sign-out can
// delete exactly that row without asking the OS (or the network) again.
const DEVICE_TOKEN_KEY = '@golf_push_device_token';
const UNREGISTER_TIMEOUT_MS = 3_000;

// Foreground behaviour: still show the banner so the user sees the request
// without leaving their current screen.
export function configureNotificationHandler() {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
}

// Ask permission, fetch this device's Expo push token, and store it. Safe to
// call on every app start — the upsert refreshes updated_at.
export async function registerPushToken() {
  try {
    if (Platform.OS === 'web') return; // Expo push tokens require a device
    const userId = await authUserId();
    if (!userId) return;

    const existing = await Notifications.getPermissionsAsync();
    let status = existing.status;
    if (status !== 'granted') {
      status = (await Notifications.requestPermissionsAsync()).status;
    }
    if (status !== 'granted') return;

    // getExpoPushTokenAsync needs the EAS project id. Read it defensively —
    // if the project has no EAS id yet, this throws and we no-op.
    const projectId =
      Constants?.expoConfig?.extra?.eas?.projectId ??
      Constants?.easConfig?.projectId;
    if (!projectId) return;

    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId });
    if (!token) return;

    await supabase.from('push_tokens').upsert(
      {
        user_id: userId,
        token,
        platform: Platform.OS,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'user_id,token' },
    );
    await AsyncStorage.setItem(DEVICE_TOKEN_KEY, JSON.stringify({ userId, token }));
  } catch {
    // best-effort — push is optional, the in-app badge is the guarantee
  }
}

// Delete this device's token row so the account stops getting pushes here.
// Must run BEFORE signOut: the row is owner-only under RLS. Best-effort and
// bounded: offline the row stays (and this device keeps getting that
// account's pushes) rather than the sign-out waiting on the network.
export async function unregisterPushToken() {
  try {
    const raw = await AsyncStorage.getItem(DEVICE_TOKEN_KEY);
    const stored = raw ? JSON.parse(raw) : null;
    if (!stored?.userId || !stored?.token) return;
    let timer;
    await Promise.race([
      supabase.from('push_tokens').delete()
        .eq('user_id', stored.userId)
        .eq('token', stored.token),
      new Promise((resolve) => { timer = setTimeout(resolve, UNREGISTER_TIMEOUT_MS); }),
    ]).finally(() => clearTimeout(timer));
    await AsyncStorage.removeItem(DEVICE_TOKEN_KEY);
  } catch {
    // best-effort — never blocks signing out
  }
}
