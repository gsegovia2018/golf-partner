import { supabase } from './supabase';
import { unregisterPushToken } from './pushNotifications';

// Every sign-out goes through here: this device's push token is removed
// first, while the session can still delete its own row, then the session
// ends. The token step never blocks or fails the sign-out.
export async function signOut() {
  await unregisterPushToken();
  return supabase.auth.signOut();
}
