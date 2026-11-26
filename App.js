import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, StyleSheet } from 'react-native';
import { curves, duration as motionDuration } from './src/theme/motion';
import { NavigationContainer, createNavigationContainerRef } from '@react-navigation/native';
import { createStackNavigator, CardStyleInterpolators } from '@react-navigation/stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { SafeAreaProvider, initialWindowMetrics } from 'react-native-safe-area-context';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { StatusBar } from 'expo-status-bar';
import * as Linking from 'expo-linking';
import { useFonts } from 'expo-font';
import {
  PlusJakartaSans_300Light,
  PlusJakartaSans_400Regular,
  PlusJakartaSans_500Medium,
  PlusJakartaSans_600SemiBold,
  PlusJakartaSans_700Bold,
  PlusJakartaSans_800ExtraBold,
} from '@expo-google-fonts/plus-jakarta-sans';
import {
  PlayfairDisplay_400Regular,
  PlayfairDisplay_700Bold,
  PlayfairDisplay_900Black,
} from '@expo-google-fonts/playfair-display';

import { ThemeProvider, useTheme } from './src/theme/ThemeContext';
import LoadingSplash from './src/components/LoadingSplash';
import ErrorBoundary from './src/components/ErrorBoundary';
import { AuthProvider, useAuth } from './src/context/AuthContext';
import AuthScreen from './src/screens/AuthScreen';
import OnboardingScreen from './src/screens/OnboardingScreen';
import { loadProfile, loadCachedProfile } from './src/store/profileStore';
import { isBootRevealed, subscribeBootReveal, markBootReady } from './src/store/bootReveal';
import SetNewPasswordScreen from './src/screens/SetNewPasswordScreen';
import JoinTournamentLinkScreen from './src/screens/JoinTournamentLinkScreen';
import JoinLeagueLinkScreen from './src/screens/JoinLeagueLinkScreen';
import { leagueCodeFromPath, leagueCodeFromUrl } from './src/lib/leagueInviteLink';
import { useLeagueJoinHeld, useLeagueLoginCode, clearLeagueLogin } from './src/lib/leagueJoinHandoff';
import { parseOAuthError } from './src/lib/oauth';
import SharedBoardScreen from './src/screens/SharedBoardScreen';
import MarkerCardScreen from './src/screens/MarkerCardScreen';
import LeagueBoardPublicScreen from './src/screens/LeagueBoardPublicScreen';
import { publicBoardTokenFromPath } from './src/store/leagueShare';
import LeagueMarkerQRScreen from './src/screens/LeagueMarkerQRScreen';
import LeagueMarkerConfirmScreen from './src/screens/LeagueMarkerConfirmScreen';
import JoinLeagueScreen from './src/screens/JoinLeagueScreen';
import LeagueCreateScreen from './src/screens/LeagueCreateScreen';
import LeagueBoardScreen from './src/screens/LeagueBoardScreen';
import LeagueStatsScreen from './src/screens/LeagueStatsScreen';
import LeagueMembersScreen from './src/screens/LeagueMembersScreen';
import AccountScreen from './src/screens/AccountScreen';
import LeagueSettingsScreen from './src/screens/LeagueSettingsScreen';
import LeagueFinalScreen from './src/screens/LeagueFinalScreen';
import LeagueValidateScreen from './src/screens/LeagueValidateScreen';
import LeagueAnnounceScreen from './src/screens/LeagueAnnounceScreen';
import LeagueCardScreen from './src/screens/LeagueCardScreen';
import LeagueAddScoreScreen from './src/screens/LeagueAddScoreScreen';
import LeagueAddProofScreen from './src/screens/LeagueAddProofScreen';

import TabBarHost, { TabBarPublisher } from './src/navigation/TabBarHost';
import { stackTransitionListeners } from './src/navigation/stackTransition';
import { TAB_ROUTE_NAMES } from './src/navigation/tabBarModel';
import HomeScreen from './src/screens/HomeScreen';
import FeedScreen from './src/screens/FeedScreen';
import HistoryScreen from './src/screens/HistoryScreen';
import FriendsScreen from './src/screens/FriendsScreen';
import NotificationsScreen from './src/screens/NotificationsScreen';
import RoundSummaryScreen from './src/screens/RoundSummaryScreen';
import SetupScreen from './src/screens/SetupScreen';
import ScorecardScreen from './src/screens/ScorecardScreen';
import NextRoundScreen from './src/screens/NextRoundScreen';
import CourseEditorScreen from './src/screens/CourseEditorScreen';
import EditTournamentScreen from './src/screens/EditTournamentScreen';
import OfficialCreateScreen from './src/screens/OfficialCreateScreen';
import OfficialSetupScreen from './src/screens/OfficialSetupScreen';
import PartyBoardScreen from './src/screens/PartyBoardScreen';
import OfficialAdminScreen from './src/screens/OfficialAdminScreen';
import JoinOfficialScreen from './src/screens/JoinOfficialScreen';
import PlayersLibraryScreen from './src/screens/PlayersLibraryScreen';
import CoursesLibraryScreen from './src/screens/CoursesLibraryScreen';
import CourseLibraryDetailScreen from './src/screens/CourseLibraryDetailScreen';
import PlayerPickerScreen from './src/screens/PlayerPickerScreen';
import CoursePickerScreen from './src/screens/CoursePickerScreen';
import StatsScreen from './src/screens/StatsScreen';
import MyStatsScreen from './src/screens/MyStatsScreen';
import PlayerStatsScreen from './src/screens/PlayerStatsScreen';
import CourseStatsScreen from './src/screens/CourseStatsScreen';
import EditTeamsScreen from './src/screens/EditTeamsScreen';
import GalleryScreen from './src/screens/GalleryScreen';
import JoinTournamentScreen from './src/screens/JoinTournamentScreen';
import ClaimPlayerScreen from './src/screens/ClaimPlayerScreen';
import ProfileScreen from './src/screens/ProfileScreen';
import SettingsScreen from './src/screens/SettingsScreen';
import BagScreen from './src/screens/BagScreen';
import SwingHomeScreen from './src/screens/SwingHomeScreen';
import SwingCaptureScreen from './src/screens/SwingCaptureScreen';
import SwingResultsScreen from './src/screens/SwingResultsScreen';
import SwingCompareScreen from './src/screens/SwingCompareScreen';
import SwingEditMarksScreen from './src/screens/SwingEditMarksScreen';
import SwingSharedScreen from './src/screens/SwingSharedScreen';
import { swingShareTokenFromPath, swingShareTokenFromUrl } from './src/store/swingShare';
import { setAfterAuth, takeAfterAuth, afterAuthRoutes } from './src/lib/afterAuth';
import { SWING_STRINGS } from './src/swing/strings';
import ClubStatScreen from './src/screens/ClubStatScreen';
import PlayersScreen from './src/screens/PlayersScreen';
import FinishedScreen from './src/screens/FinishedScreen';
import { startUploadWorker } from './src/lib/uploadWorker';
import { initDeviceAuthorId } from './src/store/deviceId';
import { startReplication } from './src/engine/store/replicator';
import { hydrateCourseGeometry } from './src/store/courseGeometryStore';
import { hydrateShots } from './src/store/shotStore';
import { startGpsTrailSync } from './src/store/gpsTrailStore';
import { startTelemetry, track } from './src/lib/telemetry';
import { startCrashReporting, setCrashReportUser } from './src/lib/crashReporting';
import { hydrateAppSettings } from './src/store/settingsStore';
import * as ScreenOrientation from 'expo-screen-orientation';
import * as Notifications from 'expo-notifications';
import { registerPushToken, configureNotificationHandler } from './src/lib/pushNotifications';
import { normalizeDeepLink } from './src/lib/notificationContent';
import { startLeagueFinalPending } from './src/lib/leagueFinalPending';
import { startProfileLocaleSync } from './src/lib/profileLocale';

const Stack = createStackNavigator();

// Stack transitions on the motion tokens (src/theme/motion.js): a push for
// drill-down, a rise from the bottom for create / pick flows.
const PUSH_EASING = Easing.bezier(...curves.push);
const PUSH_SPEC = {
  open: { animation: 'timing', config: { duration: motionDuration.place, easing: PUSH_EASING } },
  close: { animation: 'timing', config: { duration: motionDuration.place - 60, easing: PUSH_EASING } },
};
const RISE_OPTIONS = {
  cardStyleInterpolator: CardStyleInterpolators.forVerticalIOS,
  gestureDirection: 'vertical',
};
const Tab = createBottomTabNavigator();

const navigationRef = createNavigationContainerRef();

// Set the foreground notification handler once, at module load.
configureNotificationHandler();

const TAB_SCREENS = {
  Feed: { component: FeedScreen },
  MyStats: { component: MyStatsScreen, initialParams: { presentation: 'tab' } },
  Home: { component: HomeScreen, initialParams: { viewMode: 'list' } },
  History: { component: HistoryScreen },
  Profile: { component: ProfileScreen, initialParams: { presentation: 'tab' } },
};

// Primary navigation: Feed, personal Stats, the Play disc, History,
// and Profile. The center route keeps the name "Home" so existing
// navigate('Home') targets still resolve; a tap always lands on Home — the
// live strip above the bar and Home's live card lead back into a scorecard.
// The bar itself is drawn by TabBarHost, over the whole stack.
function MainTabs() {
  return (
    <Tab.Navigator
      initialRouteName="Home"
      screenOptions={{ headerShown: false }}
      screenListeners={({ route }) => ({ focus: () => track('tab_viewed', { tab: route.name }) })}
      tabBar={(props) => <TabBarPublisher {...props} />}
    >
      {TAB_ROUTE_NAMES.map((routeName) => {
        const screen = TAB_SCREENS[routeName];
        return (
          <Tab.Screen
            key={routeName}
            name={routeName}
            component={screen.component}
            initialParams={screen.initialParams}
          />
        );
      })}
    </Tab.Navigator>
  );
}

// The invite shapes that must be catchable while signed OUT: the casual
// shared invite (/join-tournament/CODE), the official magic-token invite
// (/join/TOKEN) and the league invite (/league/CODE) — all as App Link URLs (https://golf-partner.vercel.app/…)
// and as custom-scheme deep links (golf://…) when the app catches them.
// The alternatives are disjoint: `/join-tournament/x` can never satisfy the
// `join/` branch, because the character after `join` must be a slash.
const JOIN_PATH_RE = /^\/(?:join-tournament|join|league)\/[^/]+/;
const JOIN_SCHEME_RE = /^golf:\/\/(?:join-tournament|join|league)\/[^/?#]+/i;

// Web reads it sync from window.location; native reads it async from
// Linking.getInitialURL so the auth gate can route logged-out scanners to the
// guest/login choice instead of the bare sign-up wall. Official invites go
// through the same gate: their redeem RPCs are granted to anon, so a guest
// session is enough — without this, the token was dropped on the floor.
function matchesJoinLink(url) {
  if (!url) return false;
  if (JOIN_SCHEME_RE.test(url)) return true;
  try {
    return JOIN_PATH_RE.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

// Public shared-board link (/board/TOKEN). Unlike the join matchers this one
// returns the token, because the signed-out render is bare — outside any
// navigator — so SharedBoardScreen can only get the token as a prop.
// Returns the token string, or null when the URL is not a board link.
function boardTokenFromPath(pathname) {
  const m = /^\/board\/([^/]+)/.exec(pathname || '');
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return m[1]; }
}

function boardTokenFromUrl(url) {
  if (!url) return null;
  const scheme = /^golf:\/\/board\/([^/?#]+)/i.exec(url);
  if (scheme) return boardTokenFromPath(`/board/${scheme[1]}`);
  try {
    return boardTokenFromPath(new URL(url).pathname);
  } catch {
    return null;
  }
}

// Public marker link (/m/TOKEN): an outside marker confirms one league card.
// Same shape as the board helpers — bare render, token as a prop.
function markerTokenFromPath(pathname) {
  const m = /^\/m\/([^/]+)/.exec(pathname || '');
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return m[1]; }
}

function markerTokenFromUrl(url) {
  if (!url) return null;
  const scheme = /^golf:\/\/m\/([^/?#]+)/i.exec(url);
  if (scheme) return markerTokenFromPath(`/m/${scheme[1]}`);
  try {
    return markerTokenFromPath(new URL(url).pathname);
  } catch {
    return null;
  }
}

// Public league board link (/league-board/TOKEN), same shape as the board
// helpers. Web only by design: no Android intent filter catches it.
function leagueBoardTokenFromUrl(url) {
  if (!url) return null;
  const scheme = /^golf:\/\/league-board\/([^/?#]+)/i.exec(url);
  if (scheme) return publicBoardTokenFromPath(`/league-board/${scheme[1]}`);
  try {
    return publicBoardTokenFromPath(new URL(url).pathname);
  } catch {
    return null;
  }
}

function AppNavigator() {
  const { theme, mode } = useTheme();
  const { session, loading, passwordRecovery } = useAuth();
  // null = "not resolved yet" (native cold-start); avoids a flash of AuthScreen
  // before getInitialURL settles. On web we read it synchronously up front.
  const [isJoinLink, setIsJoinLink] = useState(() => {
    if (typeof window !== 'undefined' && window.location) {
      return JOIN_PATH_RE.test(window.location.pathname);
    }
    return null;
  });
  // Same resolution dance for the public board link, one sentinel over:
  // undefined = "not resolved yet", null = not a board link, string = token.
  // (null can't be the unresolved sentinel here — it's a real answer.)
  const [boardToken, setBoardToken] = useState(() => {
    if (typeof window !== 'undefined' && window.location) {
      return boardTokenFromPath(window.location.pathname);
    }
    return undefined;
  });
  // The marker link, same three-state sentinel as the board token.
  const [markerToken, setMarkerToken] = useState(() => {
    if (typeof window !== 'undefined' && window.location) {
      return markerTokenFromPath(window.location.pathname);
    }
    return undefined;
  });
  // The public league board (/league-board/TOKEN), same three-state sentinel.
  const [leagueBoardToken, setLeagueBoardToken] = useState(() => {
    if (typeof window !== 'undefined' && window.location) {
      return publicBoardTokenFromPath(window.location.pathname);
    }
    return undefined;
  });
  // A shared swing (/s/TOKEN), same three-state sentinel.
  const [swingToken, setSwingToken] = useState(() => {
    if (typeof window !== 'undefined' && window.location) {
      return swingShareTokenFromPath(window.location.pathname);
    }
    return undefined;
  });
  // "Create account" / "Sign in" on a shared swing: the auth screen over it (null = the swing).
  const [swingAuth, setSwingAuth] = useState(null);
  // The league invite code (/league/CODE), same three-state sentinel. A league
  // link also counts as a join link; this picks the league screen over the
  // generic tournament guest/login choice.
  const [leagueCode, setLeagueCode] = useState(() => {
    if (typeof window !== 'undefined' && window.location) {
      return leagueCodeFromPath(window.location.pathname);
    }
    return undefined;
  });
  // The league invite screen's "I'm new" path holds this while it signs in a
  // guest, attaches the email and joins, so the new session does not unmount
  // it mid-flow (see leagueJoinHandoff).
  const leagueJoinHeld = useLeagueJoinHeld();
  // A guest on «Cuenta» who chose «Iniciar sesión»: that league's invite
  // screen opens on its log-in tab once signed out (leagueJoinHandoff).
  const leagueLoginCode = useLeagueLoginCode();

  useEffect(() => {
    if (isJoinLink !== null && boardToken !== undefined && markerToken !== undefined
      && leagueCode !== undefined && leagueBoardToken !== undefined && swingToken !== undefined) return undefined;
    let cancelled = false;
    Linking.getInitialURL().then((url) => {
      if (cancelled) return;
      setIsJoinLink(matchesJoinLink(url));
      setBoardToken(boardTokenFromUrl(url));
      setMarkerToken(markerTokenFromUrl(url));
      setLeagueCode(leagueCodeFromUrl(url));
      setLeagueBoardToken(leagueBoardTokenFromUrl(url));
      setSwingToken(swingShareTokenFromUrl(url));
    }).catch(() => {
      if (cancelled) return;
      setIsJoinLink(false);
      setBoardToken(null);
      setMarkerToken(null);
      setLeagueCode(null);
      setLeagueBoardToken(null);
      setSwingToken(null);
    });
    return () => { cancelled = true; };
  }, [isJoinLink, boardToken, markerToken, leagueCode, leagueBoardToken, swingToken]);

  useEffect(() => {
    const sub = Linking.addEventListener('url', ({ url }) => {
      if (matchesJoinLink(url)) {
        setIsJoinLink(true);
        setLeagueCode(leagueCodeFromUrl(url));
      }
      const token = boardTokenFromUrl(url);
      if (token) setBoardToken(token);
      const mToken = markerTokenFromUrl(url);
      if (mToken) setMarkerToken(mToken);
      const lbToken = leagueBoardTokenFromUrl(url);
      if (lbToken) setLeagueBoardToken(lbToken);
      const sToken = swingShareTokenFromUrl(url);
      if (sToken) setSwingToken(sToken);
    });
    return () => sub.remove();
  }, []);

  // Keyed on the user id, not the session object: a token refresh or a
  // foreground restore hands over a new session for the same user and must
  // not re-run the settings reconcile and push registration.
  const userId = session?.user?.id ?? null;
  useEffect(() => {
    // Local mirror loads even signed-out; server reconcile happens once a
    // session exists (hydrateAppSettings no-ops server-side without a user).
    hydrateAppSettings();
    setCrashReportUser(userId);
    if (userId) registerPushToken();
  }, [userId]);

  // First-run gate for FRESH SIGN-UPS only: the signup trigger creates the
  // profile row with just display_name, so a missing username means the
  // account never went through onboarding. Legacy accounts all had usernames
  // backfilled (20260419120005), so they sign in straight through even if
  // gender is unset — ProfileScreen still enforces gender on save. Anonymous
  // guests (join links) never onboard. null = still checking, false = clear,
  // a profile object = onboarding needed. Keyed on the user id, not the
  // session object, so token refreshes don't re-trigger the check. A failed
  // load (offline cold start) skips the gate rather than locking the user out;
  // so does a null profile — loadProfile() returns null when the auth client
  // can't produce a user, never for a real account, so treating it as
  // "needs onboarding" would show the username screen to established users.
  const isAnonUser = !!session?.user?.is_anonymous;
  const [onboarding, setOnboarding] = useState(null);
  // The guest this run started as. A guest who saves the account («Cuenta»)
  // stays the same user: no onboarding now, so the navigator (and the screen
  // they saved from) stays put; it runs on a later start instead.
  const guestIdRef = useRef(null);
  useEffect(() => {
    if (userId && isAnonUser) guestIdRef.current = userId;
    if (!userId || isAnonUser) { setOnboarding(userId ? false : null); return undefined; }
    if (guestIdRef.current === userId) { setOnboarding(false); return undefined; }
    let cancelled = false;
    // A profile this device already saw with a username has been through
    // onboarding: open the app on it instead of holding the splash for two
    // network round-trips (one bar on the course made every start wait).
    loadCachedProfile(userId)
      .then((cached) => {
        if (!cancelled && cached?.username) setOnboarding((cur) => (cur === null ? false : cur));
      })
      .catch(() => {});
    loadProfile()
      .then((p) => { if (!cancelled) setOnboarding(p && !p.username ? p : false); })
      .catch(() => { if (!cancelled) setOnboarding(false); });
    return () => { cancelled = true; };
  }, [userId, isAnonUser]);

  // A tapped push's deep link waits here until the Stack is mounted. A tap that
  // launches the app (cold start, or Android killed the process) arrives while
  // the splash is up and the navigator isn't ready; navigating then is a no-op,
  // which left the player on Home. The launch tap is also only delivered via
  // getLastNotificationResponse, not the listener. Deduped by identifier since
  // both can report the same tap.
  const pendingPushLink = useRef(null);
  const handledPushId = useRef(null);
  const [pushTick, setPushTick] = useState(0);
  useEffect(() => {
    const take = (response) => {
      const data = response?.notification?.request?.content?.data;
      const id = response?.notification?.request?.identifier ?? null;
      if (!data?.screen || (id && id === handledPushId.current)) return;
      handledPushId.current = id;
      // Legacy pushes carry a bare 'Home' target the root navigator can't
      // resolve — normalize to the nested form before navigating.
      pendingPushLink.current = normalizeDeepLink(data);
      setPushTick((n) => n + 1);
    };
    const sub = Notifications.addNotificationResponseReceivedListener(take);
    try { take(Notifications.getLastNotificationResponse?.()); } catch { /* web: no launch response */ }
    return () => sub.remove();
  }, []);

  useEffect(() => {
    if (!session || onboarding !== false || !pendingPushLink.current) return undefined;
    let stop = false;
    const go = (n) => {
      if (stop || !pendingPushLink.current) return;
      if (navigationRef.isReady()) {
        const link = pendingPushLink.current;
        pendingPushLink.current = null;
        // So a JS reload (an OTA applying on next start) doesn't replay it.
        try { Notifications.clearLastNotificationResponse?.(); } catch { /* web */ }
        navigationRef.navigate(link.screen, link.params);
      } else if (n > 0) setTimeout(() => go(n - 1), 100);
    };
    go(30);
    return () => { stop = true; };
  }, [session, onboarding, pushTick]);

  // A new player who came from a shared swing ("Create account") lands on the Swing tab once
  // signed in and past onboarding; one who came from a league invite lands on that league (with
  // the spot picked), and Google linked on «Cuenta» returns where it started. The target survives
  // the web's Google redirect (afterAuth). Not while the invite screen holds the gate mid-join.
  useEffect(() => {
    if (!session || onboarding !== false || leagueJoinHeld) return undefined;
    clearLeagueLogin();
    let stop = false;
    takeAfterAuth().then((target) => {
      const web = typeof window !== 'undefined' && !!window.location?.href;
      const oauthError = web && target?.linkFrom ? parseOAuthError(window.location.href) : null;
      const routes = afterAuthRoutes(target, { oauthError });
      if (!routes) return;
      if (oauthError) window.history?.replaceState?.({}, '', window.location.origin + window.location.pathname);
      const go = (n) => {
        if (stop) return;
        if (navigationRef.isReady()) navigationRef.reset({ index: routes.length - 1, routes });
        else if (n > 0) setTimeout(() => go(n - 1), 100);
      };
      go(30);
    });
    return () => { stop = true; };
  }, [session, onboarding, leagueJoinHeld]);

  if (loading || isJoinLink === null || boardToken === undefined || markerToken === undefined
    || leagueCode === undefined || leagueBoardToken === undefined || swingToken === undefined) {
    return <LoadingSplash />;
  }

  // A password-recovery link takes priority over both the signed-out and
  // signed-in screens — it can arrive on a device that's already logged in
  // (a different session than the one being reset) as easily as a fresh
  // cold start. See AuthContext's PASSWORD_RECOVERY / deep-link handling.
  if (passwordRecovery) return <SetNewPasswordScreen />;

  // Mid-join on the league invite screen: keep it mounted although a guest
  // session now exists. Same element as the signed-out branch below, so React
  // keeps its state across the session change.
  if (leagueJoinHeld && leagueCode) return <JoinLeagueLinkScreen code={leagueCode} />;

  if (!session) {
    if (leagueLoginCode) return <JoinLeagueLinkScreen code={leagueLoginCode} initialTab="account" />;
    // A logged-out scanner of a /join-tournament/<code> or /join/<token> link
    // gets the guest/login choice instead of the bare sign-up wall. Once a
    // session (anonymous or otherwise) is established, the Stack mounts and
    // the linking config routes the same URL to JoinTournament / JoinOfficial.
    // Checked before the board so a freshly-arrived invite always wins over a
    // board link the device happened to open earlier.
    // A league invite gets its own screen (hero + "I'm new" | "I have an
    // account"): a league member needs a name and an email, not a bare guest.
    if (isJoinLink && leagueCode) return <JoinLeagueLinkScreen code={leagueCode} />;
    if (isJoinLink) return <JoinTournamentLinkScreen />;
    // The public board is readable with no account at all — no auth UI here.
    // Signed-in visitors get the routed SharedBoard screen instead (below),
    // so they keep a back button into the app.
    if (boardToken) return <SharedBoardScreen token={boardToken} />;
    // The public league board: an anon RPC, no account, no navigator.
    if (leagueBoardToken) return <LeagueBoardPublicScreen token={leagueBoardToken} />;
    // The marker page likewise: anon RPCs only, no account, no navigator.
    if (markerToken) return <MarkerCardScreen token={markerToken} />;
    // A shared swing: no account needed to watch; "Create account" opens the auth screen over it
    // and the new player lands on the Swing tab (afterAuth).
    if (swingToken && swingAuth) {
      return <AuthScreen key={swingAuth} initialMode={swingAuth} onBack={() => setSwingAuth(null)} backLabel={SWING_STRINGS.share.public.backToSwing} />;
    }
    if (swingToken) {
      return <SwingSharedScreen token={swingToken} onAuth={(mode) => { setAfterAuth('swing'); setSwingAuth(mode); }} />;
    }
    return <AuthScreen />;
  }

  if (onboarding === null) {
    return <LoadingSplash />;
  }
  if (onboarding) {
    return (
      <OnboardingScreen
        profile={onboarding}
        onDone={() => setOnboarding(false)}
      />
    );
  }

  return (
    <>
      <StatusBar style={mode === 'dark' ? 'light' : 'dark'} />
      <Stack.Navigator
        initialRouteName="Main"
        screenListeners={stackTransitionListeners}
        screenOptions={{
          headerShown: false,
          cardStyle: { flex: 1, backgroundColor: theme.bg.primary },
          // Going deeper slides in from the right over a receding, dimmed screen
          // (forHorizontalIOS); create flows rise from the bottom (RISE_OPTIONS).
          cardStyleInterpolator: CardStyleInterpolators.forHorizontalIOS,
          transitionSpec: PUSH_SPEC,
          // The stack leaves the web without transitions unless asked; the PWA
          // (iPhone players) gets the same push and rise as Android.
          animation: 'default',
        }}
      >
        <Stack.Screen name="Main" component={MainTabs} />
        <Stack.Screen name="ResetPassword" component={SetNewPasswordScreen} />{/* also short-circuited to directly above AppNavigator's session gate — registered here too so an in-app navigate('ResetPassword') still resolves */}
        <Stack.Screen name="Tournament" component={HomeScreen} initialParams={{ viewMode: 'tournament' }} />
        <Stack.Screen name="Setup" component={SetupScreen} options={RISE_OPTIONS} />
        <Stack.Screen name="Scorecard" component={ScorecardScreen} />
        <Stack.Screen name="NextRound" component={NextRoundScreen} options={{ transitionSpec: { open: { animation: 'timing', config: { duration: 400 } }, close: { animation: 'timing', config: { duration: 300 } } } }} />
        <Stack.Screen name="CourseEditor" component={CourseEditorScreen} />
        <Stack.Screen name="EditTournament" component={EditTournamentScreen} options={RISE_OPTIONS} />
        <Stack.Screen name="OfficialCreate" component={OfficialCreateScreen} options={RISE_OPTIONS} />{/* stepped wizard — creates an official tournament, then navigates to OfficialSetup */}
        <Stack.Screen name="OfficialSetup" component={OfficialSetupScreen} />{/* management screen — reached with { tournamentId } param after wizard creates */}
        <Stack.Screen name="PartyBoard" component={PartyBoardScreen} />
        <Stack.Screen name="OfficialAdmin" component={OfficialAdminScreen} />
        <Stack.Screen name="JoinOfficial" component={JoinOfficialScreen} />
        <Stack.Screen name="LeagueCreate" component={LeagueCreateScreen} options={RISE_OPTIONS} />{/* stepped wizard — creates a league, then offers the invite code, link and QR */}
        <Stack.Screen name="JoinLeague" component={JoinLeagueScreen} />{/* /league/:code */}
        <Stack.Screen name="LeagueBoard" component={LeagueBoardScreen} />{/* reached with { leagueId } */}
        <Stack.Screen name="LeagueStats" component={LeagueStatsScreen} />{/* honours, leaders, season grid, rivals — { leagueId } */}
        <Stack.Screen name="LeagueMembers" component={LeagueMembersScreen} />
        <Stack.Screen name="Account" component={AccountScreen} />{/* a guest saves the account (same user): from JoinLeague and LeagueBoard, back with { accountSaved } */}
        <Stack.Screen name="LeagueSettings" component={LeagueSettingsScreen} />
        <Stack.Screen name="LeagueFinal" component={LeagueFinalScreen} />{/* admin: extra strokes per place, then Setup — { leagueId } */}
        <Stack.Screen name="LeagueValidate" component={LeagueValidateScreen} />{/* after Finish of a league round: { leagueId, cardId, tournamentId, roundId } */}
        <Stack.Screen name="LeagueMarkerQR" component={LeagueMarkerQRScreen} />{/* from LeagueValidate: { cardId, leagueId } */}
        <Stack.Screen name="LeagueMarkerConfirm" component={LeagueMarkerConfirmScreen} />{/* push/inbox "confirm a card" request: { token } */}
        <Stack.Screen name="MarkerCard" component={MarkerCardScreen} />{/* /m/:token opened by a signed-in visitor */}
        <Stack.Screen name="LeagueAnnounce" component={LeagueAnnounceScreen} />{/* off-app card: announce before playing */}
        <Stack.Screen name="LeagueCard" component={LeagueCardScreen} />{/* read-only member card, flick through the month: { leagueId, month, userId } */}
        <Stack.Screen name="LeagueAddScore" component={LeagueAddScoreScreen} options={RISE_OPTIONS} />{/* type the 18 holes after the round */}
        <Stack.Screen name="LeagueAddProof" component={LeagueAddProofScreen} options={RISE_OPTIONS} />{/* signed card photo or official result */}
        <Stack.Screen name="PlayersLibrary" component={PlayersLibraryScreen} />
        <Stack.Screen name="CoursesLibrary" component={CoursesLibraryScreen} />
        <Stack.Screen name="CourseLibraryDetail" component={CourseLibraryDetailScreen} />
        <Stack.Screen name="PlayerPicker" component={PlayerPickerScreen} options={RISE_OPTIONS} />
        <Stack.Screen name="CoursePicker" component={CoursePickerScreen} options={RISE_OPTIONS} />
        <Stack.Screen name="Stats" component={StatsScreen} />
        <Stack.Screen name="MyStats" component={MyStatsScreen} />
        <Stack.Screen name="PlayerStats" component={PlayerStatsScreen} options={{ cardStyleInterpolator: CardStyleInterpolators.forHorizontalIOS }} />
        <Stack.Screen name="CourseStats" component={CourseStatsScreen} />
        <Stack.Screen name="EditTeams" component={EditTeamsScreen} options={RISE_OPTIONS} />
        <Stack.Screen name="Gallery" component={GalleryScreen} />
        <Stack.Screen name="JoinTournament" component={JoinTournamentScreen} />
        <Stack.Screen name="ClaimPlayer" component={ClaimPlayerScreen} />
        <Stack.Screen name="Profile" component={ProfileScreen} />
        <Stack.Screen name="Settings" component={SettingsScreen} />
        <Stack.Screen name="Bag" component={BagScreen} />
        <Stack.Screen name="SwingHome" component={SwingHomeScreen} />
        <Stack.Screen name="SwingCapture" component={SwingCaptureScreen} options={RISE_OPTIONS} />
        <Stack.Screen name="SwingResults" component={SwingResultsScreen} options={{ cardStyleInterpolator: CardStyleInterpolators.forHorizontalIOS }} />
        <Stack.Screen name="SwingEditMarks" component={SwingEditMarksScreen} options={{ cardStyleInterpolator: CardStyleInterpolators.forHorizontalIOS }} />
        <Stack.Screen name="SwingShared" component={SwingSharedScreen} />{/* /s/:token — a shared swing; signed-out visitors are short-circuited above */}
        <Stack.Screen name="SwingCompare" component={SwingCompareScreen} options={{ cardStyleInterpolator: CardStyleInterpolators.forHorizontalIOS }} />
        <Stack.Screen name="ClubStat" component={ClubStatScreen} />
        <Stack.Screen name="Players" component={PlayersScreen} />
        <Stack.Screen name="Finished" component={FinishedScreen} />
        <Stack.Screen name="Friends" component={FriendsScreen} />
        <Stack.Screen name="Notifications" component={NotificationsScreen} />
        <Stack.Screen name="RoundSummary" component={RoundSummaryScreen} />
        <Stack.Screen name="LeagueBoardPublic" component={LeagueBoardPublicScreen} />{/* /league-board/:token opened by a signed-in visitor */}
        <Stack.Screen name="SharedBoard" component={SharedBoardScreen} />{/* public board opened by an already-signed-in visitor — same screen the signed-out branch renders bare, here with a back stack */}
      </Stack.Navigator>
      <TabBarHost navigationRef={navigationRef} />
      <BootSplashOverlay />
    </>
  );
}

// Keeps the boot splash covering the freshly-mounted app shell (tab bar
// included) until the first meaningful screen has content, then fades it out
// once. Without this the splash drops the moment the navigator mounts, and
// cold start reads as splash → empty shell → content. HomeScreen fires
// markBootReady() when its initial load lands; the failsafe guarantees the
// splash can never strand the user on a green screen.
function BootSplashOverlay() {
  const [visible, setVisible] = useState(() => !isBootRevealed());
  const [interactive, setInteractive] = useState(true);
  const opacity = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (!visible) return undefined;
    const reveal = () => {
      setInteractive(false);
      Animated.timing(opacity, {
        toValue: 0, duration: 250, useNativeDriver: true,
        easing: Easing.bezier(0.23, 1, 0.32, 1),
      }).start(() => setVisible(false));
    };
    const unsubscribe = subscribeBootReveal(reveal);
    const failsafe = setTimeout(markBootReady, 6000);
    return () => { unsubscribe(); clearTimeout(failsafe); };
  }, [visible, opacity]);

  if (!visible) return null;
  return (
    <Animated.View
      style={[StyleSheet.absoluteFill, { opacity, zIndex: 999, elevation: 999 }]}
      pointerEvents={interactive ? 'auto' : 'none'}
    >
      <LoadingSplash />
    </Animated.View>
  );
}

// Deep-link config: maps web URL paths to routes so invite links open the
// right flow directly. `join/:token` → official magic-token redeem;
// `join-tournament/:code` → casual shared-invite redeem + claim;
// `league/:code` → league invite summary + join;
// `board/:token` → the public read-only leaderboard (signed-out visitors are
// short-circuited to it above, outside the navigator);
// `m/:token` → the public marker confirmation page (same short-circuit);
// `league-board/:token` → the public league board (same short-circuit);
// `reset-password` → the set-new-password screen (also short-circuited in
// AppNavigator via the passwordRecovery flag, which is the primary path —
// this mapping just makes the deep link literally resolvable).
const linking = {
  prefixes: [
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://golf-partner.vercel.app',
    // Native custom scheme so `golf://reset-password` resolves through the
    // navigator too, not only the manual recovery routing in AuthContext.
    'golf://',
  ],
  config: {
    // Anchor deep-linked screens on top of Main so they always have a screen
    // to return to. Without this, opening /join-tournament/:code builds a
    // single-entry stack — and the post-join navigation.goBack() (e.g. after
    // claiming a player on ClaimPlayer) silently fails, leaving the screen
    // mounted with its spinner stuck forever.
    initialRouteName: 'Main',
    screens: {
      JoinOfficial: 'join/:token',
      JoinTournament: 'join-tournament/:code',
      JoinLeague: 'league/:code',
      SharedBoard: 'board/:token',
      MarkerCard: 'm/:token',
      LeagueBoardPublic: 'league-board/:token',
      SwingShared: 's/:token',
      ResetPassword: 'reset-password',
    },
  },
};

export default function App() {
  // Hydrate the persisted, stable device author id BEFORE any scoring UI can
  // mount. getDeviceAuthorId() (used for score stamping on unclaimed
  // devices) returns null until this resolves — awaiting it here, alongside
  // the fonts gate, guarantees the sync getter is always safe by the time
  // ScorecardScreen renders. See src/store/deviceId.js.
  const [deviceIdReady, setDeviceIdReady] = useState(false);
  useEffect(() => {
    let cancelled = false;
    initDeviceAuthorId().finally(() => { if (!cancelled) setDeviceIdReady(true); });
    // Card replication for every live game: pushes whatever is pending and
    // reconnects whenever connectivity comes back. Idempotent.
    startReplication();
    // Retries linking a started League Final to its league.
    startLeagueFinalPending();
    // Reports the app language to profiles.locale so pushes arrive in it.
    startProfileLocaleSync();
    // Non-blocking: GPS geometry starts from the bundled seed and upgrades to
    // live table data whenever this resolves. Not part of the render gate.
    hydrateCourseGeometry();
    // Personal GPS shot log — cache-first, upgrades to Supabase. Non-blocking.
    hydrateShots();
    // GPS trail experiment: uploads recorded trails now and on every return
    // to the foreground. A no-op when nothing was recorded.
    startGpsTrailSync();
    // Usage counts (opt-out in Settings): sends what earlier runs queued.
    startTelemetry();
    // Crash reports (same opt-out): Sentry starts once settings hydrate.
    startCrashReporting();
    return () => { cancelled = true; };
  }, []);

  const [fontsLoaded] = useFonts({
    'PlusJakartaSans-Light': PlusJakartaSans_300Light,
    'PlusJakartaSans-Regular': PlusJakartaSans_400Regular,
    'PlusJakartaSans-Medium': PlusJakartaSans_500Medium,
    'PlusJakartaSans-SemiBold': PlusJakartaSans_600SemiBold,
    'PlusJakartaSans-Bold': PlusJakartaSans_700Bold,
    'PlusJakartaSans-ExtraBold': PlusJakartaSans_800ExtraBold,
    'PlayfairDisplay-Regular': PlayfairDisplay_400Regular,
    'PlayfairDisplay-Bold': PlayfairDisplay_700Bold,
    'PlayfairDisplay-Black': PlayfairDisplay_900Black,
  });

  useEffect(() => { startUploadWorker(); }, []);

  // The app is portrait-first; only the scorecard grid view opts into
  // landscape. Lock portrait at startup so every other screen stays put.
  useEffect(() => {
    ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP).catch(() => {});
  }, []);

  if (!fontsLoaded || !deviceIdReady) {
    return <LoadingSplash />;
  }

  // GestureHandlerRootView: the swing marking canvas drags marks and scrubs on the UI thread with
  // react-native-gesture-handler (plan D28), which needs one root view above every screen.
  return (
    <GestureHandlerRootView style={appStyles.root}>
      <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        <ErrorBoundary>
          <ThemeProvider>
            <AuthProvider>
              <NavigationContainer
                linking={linking}
                ref={navigationRef}
                documentTitle={{ formatter: () => 'Golf Partner' }}
              >
                <AppNavigator />
              </NavigationContainer>
            </AuthProvider>
          </ThemeProvider>
        </ErrorBoundary>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

const appStyles = StyleSheet.create({ root: { flex: 1 } });
