// Auth-gating tests for AppNavigator's pre-session link routing.
//
// These cover the branches in App.js that decide what a user sees BEFORE a
// Supabase session exists — the part of the app where getting it wrong either
// shows a sign-up wall to someone who should never see one, or leaks the app
// to someone who should. The three link shapes that must survive the gate:
//   /board/<token>           → public read-only board, no auth UI at all
//   /join/<token>            → official invite, guest/login choice
//   /join-tournament/<code>  → casual invite, guest/login choice
//   /league/<code>           → league invite: JoinLeagueLinkScreen (new | account)
//   /m/<token>               → public marker confirmation page, no auth UI
//
// App.js imports ~40 screens at module scope and several of them pull in
// native-only modules Jest can't parse, so every screen is stubbed. Each stub
// renders under `screen-<Name>`, which makes the assertions read as "which
// screen did the gate pick?".
const fs = require('fs');
const path = require('path');

const screensDir = path.join(__dirname, '..', 'src', 'screens');
fs.readdirSync(screensDir)
  .filter((file) => file.endsWith('.js'))
  .forEach((file) => {
    const screenName = file.replace(/\.js$/, '');
    // doMock, not mock: babel-plugin-jest-hoist would hoist a jest.mock() call
    // above `screenName` and register `../src/screens/undefined`. Everything
    // here is CommonJS, so the App require further down still sees these.
    jest.doMock(`../src/screens/${screenName}`, () => {
      const React = require('react');
      const { Text } = require('react-native');
      return function ScreenStub(props) {
        return React.createElement(
          Text,
          { testID: `screen-${screenName}` },
          String(props.token ?? props.code ?? ''),
        );
      };
    });
  });

jest.mock('../src/components/LoadingSplash', () => {
  const React = require('react');
  const { Text } = require('react-native');
  return function SplashStub() {
    return React.createElement(Text, { testID: 'loading-splash' }, 'splash');
  };
});

// Captured so the tests can assert on the deep-link config that turns a URL
// into a route once a session exists (the post-sign-in half of the handoff).
const mockNavigationProps = { current: null };
const mockRegisteredScreens = [];
// Ready once the Stack has registered its screens, like the real container.
const mockNavRef = {
  isReady: () => mockRegisteredScreens.includes('Main'),
  navigate: jest.fn(),
  reset: jest.fn(),
};
jest.mock('@react-navigation/native', () => ({
  NavigationContainer: (props) => {
    mockNavigationProps.current = props;
    return props.children;
  },
  createNavigationContainerRef: () => mockNavRef,
}));

jest.mock('@react-navigation/stack', () => ({
  createStackNavigator: () => ({
    Navigator: ({ children }) => children,
    Screen: ({ name }) => {
      if (!mockRegisteredScreens.includes(name)) mockRegisteredScreens.push(name);
      return null;
    },
  }),
  CardStyleInterpolators: {
    forFadeFromBottomAndroid: 'fadeFromBottomAndroid',
    forHorizontalIOS: 'horizontalIOS',
  },
}));

// The tab bar host listens to the real navigation ref; the shell is enough here.
jest.mock('../src/navigation/TabBarHost', () => ({
  __esModule: true,
  default: () => null,
  TabBarPublisher: () => null,
}));

jest.mock('@react-navigation/bottom-tabs', () => ({
  createBottomTabNavigator: () => ({
    Navigator: ({ children }) => children,
    Screen: () => null,
  }),
}));

jest.mock('react-native-safe-area-context', () => ({
  SafeAreaProvider: ({ children }) => children,
  initialWindowMetrics: null,
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock('react-native-gesture-handler', () => ({
  GestureHandlerRootView: ({ children }) => children,
}));

jest.mock('expo-linking', () => ({
  getInitialURL: jest.fn(() => Promise.resolve(null)),
  addEventListener: jest.fn(() => ({ remove: jest.fn() })),
}));

// expo-font / expo-notifications resolve through Expo's own module graph at
// runtime but aren't resolvable from the repo root under Jest.
jest.mock('expo-font', () => ({ useFonts: () => [true] }), { virtual: true });
const mockLaunchResponse = { current: null };
jest.mock('expo-notifications', () => ({
  addNotificationResponseReceivedListener: () => ({ remove: jest.fn() }),
  getLastNotificationResponse: () => mockLaunchResponse.current,
  clearLastNotificationResponse: jest.fn(),
  setNotificationHandler: jest.fn(),
}), { virtual: true });
jest.mock('expo-status-bar', () => ({ StatusBar: () => null }));
// The repo-wide __mocks__ stub returns undefined from lockAsync, which App.js
// chains .catch() onto.
jest.mock('expo-screen-orientation', () => ({
  lockAsync: jest.fn(() => Promise.resolve()),
  OrientationLock: { PORTRAIT_UP: 'PORTRAIT_UP' },
}));

jest.mock('../src/store/deviceId', () => ({
  initDeviceAuthorId: () => Promise.resolve('device-1'),
  getDeviceAuthorId: () => 'device-1',
}));
const mockProfileStore = {
  loadProfile: jest.fn(() => Promise.resolve({ username: 'marcos' })),
  loadCachedProfile: jest.fn(() => Promise.resolve(null)),
};
jest.mock('../src/store/profileStore', () => mockProfileStore);
jest.mock('../src/store/courseGeometryStore', () => ({ hydrateCourseGeometry: jest.fn() }));
jest.mock('../src/store/shotStore', () => ({ hydrateShots: jest.fn() }));
jest.mock('../src/store/settingsStore', () => ({ hydrateAppSettings: jest.fn() }));
jest.mock('../src/lib/uploadWorker', () => ({ startUploadWorker: jest.fn() }));
jest.mock('../src/lib/crashReporting', () => ({ startCrashReporting: jest.fn(), setCrashReportUser: jest.fn() }));
jest.mock('../src/lib/pushNotifications', () => ({
  registerPushToken: jest.fn(),
  configureNotificationHandler: jest.fn(),
}));
jest.mock('../src/lib/notificationContent', () => ({ normalizeDeepLink: (data) => data }));

const mockAuth = { session: null, loading: false, passwordRecovery: false };
jest.mock('../src/context/AuthContext', () => ({
  AuthProvider: ({ children }) => children,
  useAuth: () => mockAuth,
}));

const React = require('react');
const { render, waitFor, act } = require('@testing-library/react-native');
const Linking = require('expo-linking');
const App = require('../App').default;

const SESSION = { user: { id: 'u1', is_anonymous: false } };

// Waits out font/device-id hydration and the async getInitialURL resolve, all
// of which the splash covers. Signed-in renders keep a splash on screen (the
// BootSplashOverlay), so those wait for the Stack to mount instead.
async function renderAtUrl(url, auth = {}) {
  Linking.getInitialURL.mockResolvedValue(url);
  Object.assign(mockAuth, { session: null, loading: false, passwordRecovery: false }, auth);
  const utils = render(React.createElement(App));
  if (auth.session) {
    await waitFor(() => expect(mockRegisteredScreens).toContain('Main'));
  } else {
    await waitFor(() => expect(utils.queryByTestId('loading-splash')).toBeNull());
  }
  return utils;
}

describe('App gating: public board links', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Linking.addEventListener.mockReturnValue({ remove: jest.fn() });
    mockRegisteredScreens.length = 0;
  });

  test('signed-out /board/<token> renders the board with the token and no auth UI', async () => {
    const { getByTestId, queryByTestId } = await renderAtUrl(
      'https://golf-partner.vercel.app/board/tok-123',
    );

    expect(getByTestId('screen-SharedBoardScreen').props.children).toBe('tok-123');
    expect(queryByTestId('screen-AuthScreen')).toBeNull();
    expect(queryByTestId('screen-JoinTournamentLinkScreen')).toBeNull();
  });

  test('signed-out golf://board/<token> deep link resolves the same way', async () => {
    const { getByTestId, queryByTestId } = await renderAtUrl('golf://board/tok-abc');

    expect(getByTestId('screen-SharedBoardScreen').props.children).toBe('tok-abc');
    expect(queryByTestId('screen-AuthScreen')).toBeNull();
  });

  test('web reads the board token synchronously from window.location', async () => {
    const original = window.location;
    window.location = { pathname: '/board/tok-web', origin: 'https://golf-partner.vercel.app' };
    try {
      // getInitialURL must not be what answers the question on web.
      Linking.getInitialURL.mockResolvedValue(null);
      Object.assign(mockAuth, { session: null, loading: false, passwordRecovery: false });
      const { getByTestId, queryByTestId } = render(React.createElement(App));
      await waitFor(() => expect(queryByTestId('loading-splash')).toBeNull());

      expect(getByTestId('screen-SharedBoardScreen').props.children).toBe('tok-web');
      expect(queryByTestId('screen-AuthScreen')).toBeNull();
    } finally {
      window.location = original;
    }
  });

  test('password recovery still wins over a board link', async () => {
    const { getByTestId, queryByTestId } = await renderAtUrl(
      'https://golf-partner.vercel.app/board/tok-123',
      { passwordRecovery: true },
    );

    expect(getByTestId('screen-SetNewPasswordScreen')).toBeTruthy();
    expect(queryByTestId('screen-SharedBoardScreen')).toBeNull();
  });

  test('a signed-in visitor gets the routed SharedBoard screen, not the bare render', async () => {
    const { queryByTestId } = await renderAtUrl(
      'https://golf-partner.vercel.app/board/tok-123',
      { session: SESSION },
    );

    // The Stack mounted (bare pre-session render did not happen)…
    expect(queryByTestId('screen-SharedBoardScreen')).toBeNull();
    // …and it can resolve the board URL to a route with a back stack.
    expect(mockRegisteredScreens).toContain('SharedBoard');
    expect(mockNavigationProps.current.linking.config.screens.SharedBoard).toBe('board/:token');
    expect(mockNavigationProps.current.linking.config.initialRouteName).toBe('Main');
  });
});

describe('App gating: marker links', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Linking.addEventListener.mockReturnValue({ remove: jest.fn() });
    mockRegisteredScreens.length = 0;
  });

  test('signed-out /m/<token> renders the marker page with the token and no auth UI', async () => {
    const { getByTestId, queryByTestId } = await renderAtUrl(
      'https://golf-partner.vercel.app/m/Ab-_9xYz',
    );

    expect(getByTestId('screen-MarkerCardScreen').props.children).toBe('Ab-_9xYz');
    expect(queryByTestId('screen-AuthScreen')).toBeNull();
    expect(queryByTestId('screen-SharedBoardScreen')).toBeNull();
    expect(queryByTestId('screen-JoinTournamentLinkScreen')).toBeNull();
  });

  test('signed-out golf://m/<token> deep link resolves the same way', async () => {
    const { getByTestId, queryByTestId } = await renderAtUrl('golf://m/tok-native');

    expect(getByTestId('screen-MarkerCardScreen').props.children).toBe('tok-native');
    expect(queryByTestId('screen-AuthScreen')).toBeNull();
  });

  test('web reads the marker token synchronously from window.location', async () => {
    const original = window.location;
    window.location = { pathname: '/m/tok-web', origin: 'https://golf-partner.vercel.app' };
    try {
      Linking.getInitialURL.mockResolvedValue(null);
      Object.assign(mockAuth, { session: null, loading: false, passwordRecovery: false });
      const { getByTestId, queryByTestId } = render(React.createElement(App));
      await waitFor(() => expect(queryByTestId('loading-splash')).toBeNull());

      expect(getByTestId('screen-MarkerCardScreen').props.children).toBe('tok-web');
      expect(queryByTestId('screen-AuthScreen')).toBeNull();
    } finally {
      window.location = original;
    }
  });

  test('/m with no token, or a longer prefix, is not a marker link', async () => {
    let r = await renderAtUrl('https://golf-partner.vercel.app/m/');
    expect(r.getByTestId('screen-AuthScreen')).toBeTruthy();
    expect(r.queryByTestId('screen-MarkerCardScreen')).toBeNull();

    r = await renderAtUrl('https://golf-partner.vercel.app/me/tok');
    expect(r.getByTestId('screen-AuthScreen')).toBeTruthy();
    expect(r.queryByTestId('screen-MarkerCardScreen')).toBeNull();
  });

  test('password recovery still wins over a marker link', async () => {
    const { getByTestId, queryByTestId } = await renderAtUrl(
      'https://golf-partner.vercel.app/m/tok-123',
      { passwordRecovery: true },
    );

    expect(getByTestId('screen-SetNewPasswordScreen')).toBeTruthy();
    expect(queryByTestId('screen-MarkerCardScreen')).toBeNull();
  });

  test('a signed-in visitor gets the routed MarkerCard screen; the QR route is registered', async () => {
    const { queryByTestId } = await renderAtUrl(
      'https://golf-partner.vercel.app/m/tok-123',
      { session: SESSION },
    );

    expect(queryByTestId('screen-MarkerCardScreen')).toBeNull();
    expect(mockRegisteredScreens).toEqual(expect.arrayContaining(['MarkerCard', 'LeagueMarkerQR']));
    expect(mockNavigationProps.current.linking.config.screens.MarkerCard).toBe('m/:token');
  });
});

describe('App gating: invite links', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Linking.addEventListener.mockReturnValue({ remove: jest.fn() });
    mockRegisteredScreens.length = 0;
  });

  test('signed-out official invite /join/<token> reaches the pre-session join screen', async () => {
    const { getByTestId, queryByTestId } = await renderAtUrl(
      'https://golf-partner.vercel.app/join/9f1c-token',
    );

    expect(getByTestId('screen-JoinTournamentLinkScreen')).toBeTruthy();
    expect(queryByTestId('screen-AuthScreen')).toBeNull();
    expect(queryByTestId('screen-SharedBoardScreen')).toBeNull();
  });

  test('signed-out casual invite /join-tournament/<code> is unchanged', async () => {
    const { getByTestId, queryByTestId } = await renderAtUrl(
      'https://golf-partner.vercel.app/join-tournament/ABC123',
    );

    expect(getByTestId('screen-JoinTournamentLinkScreen')).toBeTruthy();
    expect(queryByTestId('screen-AuthScreen')).toBeNull();
  });

  test('golf://join/<token> and golf://join-tournament/<code> both match', async () => {
    let r = await renderAtUrl('golf://join/tok-1');
    expect(r.getByTestId('screen-JoinTournamentLinkScreen')).toBeTruthy();

    r = await renderAtUrl('golf://join-tournament/ABC123');
    expect(r.getByTestId('screen-JoinTournamentLinkScreen')).toBeTruthy();
  });

  test('once a session exists the invite URL resolves to a route, token included', async () => {
    // The pre-session screen establishes a session (guest or login) and then
    // gets out of the way; the URL is still current, and NavigationContainer's
    // stashed initial linking state is what carries the token to the redeem
    // screen. Both invite shapes must have a route to land on.
    await renderAtUrl('https://golf-partner.vercel.app/join/9f1c-token', { session: SESSION });

    const { screens } = mockNavigationProps.current.linking.config;
    expect(screens.JoinOfficial).toBe('join/:token');
    expect(screens.JoinTournament).toBe('join-tournament/:code');
    expect(mockRegisteredScreens).toEqual(
      expect.arrayContaining(['JoinOfficial', 'JoinTournament']),
    );
  });

  test('signed-out league invite /league/<code> reaches the league invite screen with the code', async () => {
    const { getByTestId, queryByTestId } = await renderAtUrl(
      'https://golf-partner.vercel.app/league/MULL-7Q4',
    );

    expect(getByTestId('screen-JoinLeagueLinkScreen').props.children).toBe('MULL-7Q4');
    expect(queryByTestId('screen-JoinTournamentLinkScreen')).toBeNull();
    expect(queryByTestId('screen-AuthScreen')).toBeNull();
    expect(queryByTestId('screen-SharedBoardScreen')).toBeNull();
  });

  test('golf://league/<code> matches too', async () => {
    const r = await renderAtUrl('golf://league/MULL-7Q4');
    expect(r.getByTestId('screen-JoinLeagueLinkScreen').props.children).toBe('MULL-7Q4');
  });

  test('a held league join keeps the invite screen mounted after the guest session appears', async () => {
    const handoff = require('../src/lib/leagueJoinHandoff');
    handoff.holdLeagueJoin();
    try {
      Linking.getInitialURL.mockResolvedValue('golf://league/MULL-7Q4');
      Object.assign(mockAuth, {
        session: { user: { id: 'g1', is_anonymous: true } }, loading: false, passwordRecovery: false,
      });
      const { getByTestId } = render(React.createElement(App));
      await waitFor(() => expect(getByTestId('screen-JoinLeagueLinkScreen')).toBeTruthy());
      expect(mockRegisteredScreens).not.toContain('Main');
    } finally {
      act(() => handoff.releaseLeagueJoin());
    }
  });

  test('once a session exists /league/<code> resolves to the JoinLeague route', async () => {
    await renderAtUrl('https://golf-partner.vercel.app/league/MULL-7Q4', { session: SESSION });

    expect(mockNavigationProps.current.linking.config.screens.JoinLeague).toBe('league/:code');
    expect(mockRegisteredScreens).toEqual(expect.arrayContaining([
      'JoinLeague', 'LeagueCreate', 'LeagueBoard', 'LeagueMembers', 'LeagueSettings',
    ]));
  });

  test('/leagues/<x> is not a league invite', async () => {
    const { getByTestId, queryByTestId } = await renderAtUrl(
      'https://golf-partner.vercel.app/leagues/nope',
    );

    expect(getByTestId('screen-AuthScreen')).toBeTruthy();
    expect(queryByTestId('screen-JoinTournamentLinkScreen')).toBeNull();
  });

  test('no link at all still shows the sign-up wall', async () => {
    const { getByTestId, queryByTestId } = await renderAtUrl(null);

    expect(getByTestId('screen-AuthScreen')).toBeTruthy();
    expect(queryByTestId('screen-JoinTournamentLinkScreen')).toBeNull();
    expect(queryByTestId('screen-SharedBoardScreen')).toBeNull();
  });

  test('an unrelated path is neither an invite nor a board', async () => {
    const { getByTestId, queryByTestId } = await renderAtUrl(
      'https://golf-partner.vercel.app/joined/nope',
    );

    expect(getByTestId('screen-AuthScreen')).toBeTruthy();
    expect(queryByTestId('screen-JoinTournamentLinkScreen')).toBeNull();
    expect(queryByTestId('screen-SharedBoardScreen')).toBeNull();
  });
});

// Start-up used to hold the splash until the profile came back from the
// network (two round-trips) on every launch; one bar on the course meant a
// long blank start. A saved profile with a username has been through
// onboarding, so it opens the app while the network check finishes behind.
describe('App gating: onboarding check', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Linking.addEventListener.mockReturnValue({ remove: jest.fn() });
    mockRegisteredScreens.length = 0;
  });

  test('a saved profile with a username opens the app without waiting on the network', async () => {
    mockProfileStore.loadProfile.mockReturnValueOnce(new Promise(() => {}));
    mockProfileStore.loadCachedProfile.mockResolvedValueOnce({ userId: 'u1', username: 'marcos' });
    await renderAtUrl(null, { session: SESSION });
    expect(mockRegisteredScreens).toContain('Main');
  });
});

// A push tapped while the app is closed launches it: the tap arrives while the
// splash is up, before the Stack exists. It used to be dropped (the player
// landed on Home); it must wait for the Stack and then open its screen.
describe('App gating: push tap that launches the app', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Linking.addEventListener.mockReturnValue({ remove: jest.fn() });
    mockRegisteredScreens.length = 0;
  });
  afterEach(() => { mockLaunchResponse.current = null; });

  test("a friend's round_finished push opens that round's summary", async () => {
    const link = { screen: 'RoundSummary', params: { tournamentId: 't1', roundId: 'r1' } };
    mockLaunchResponse.current = {
      notification: { request: { identifier: 'n1', content: { data: link } } },
    };
    await renderAtUrl(null, { session: SESSION });
    await waitFor(() => expect(mockNavRef.navigate).toHaveBeenCalledWith('RoundSummary', link.params));
    expect(mockNavRef.navigate).toHaveBeenCalledTimes(1);
  });
});

// A token refresh hands AuthContext a new session object for the same user; it
// must not re-run the per-user setup (settings reconcile, push registration).
describe('App: per-user setup is keyed on the user id', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Linking.addEventListener.mockReturnValue({ remove: jest.fn() });
    mockRegisteredScreens.length = 0;
  });

  test('a refreshed session for the same user does not re-register push or re-hydrate', async () => {
    const { registerPushToken } = require('../src/lib/pushNotifications');
    const { hydrateAppSettings } = require('../src/store/settingsStore');
    const utils = await renderAtUrl(null, { session: SESSION });
    const pushCalls = registerPushToken.mock.calls.length;
    const hydrateCalls = hydrateAppSettings.mock.calls.length;
    expect(pushCalls).toBeGreaterThan(0);

    mockAuth.session = { ...SESSION, access_token: 'refreshed' };
    await act(async () => { utils.rerender(React.createElement(App)); });

    expect(registerPushToken.mock.calls.length).toBe(pushCalls);
    expect(hydrateAppSettings.mock.calls.length).toBe(hydrateCalls);
  });
});

// A league join that has to come back: a guest saving the account mid-run,
// a new account landing on its league after onboarding, a guest sent to log in.
describe('App: coming back to a league', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    Linking.addEventListener.mockReturnValue({ remove: jest.fn() });
    mockRegisteredScreens.length = 0;
  });

  test('a guest who saves the account keeps the navigator: no onboarding mid-run', async () => {
    mockProfileStore.loadProfile.mockResolvedValue({ username: null, displayName: 'Lucía' });
    const utils = await renderAtUrl(null, { session: { user: { id: 'g1', is_anonymous: true } } });
    mockAuth.session = { user: { id: 'g1', is_anonymous: false } };
    await act(async () => { utils.rerender(React.createElement(App)); });
    expect(utils.queryByTestId('screen-OnboardingScreen')).toBeNull();
    expect(mockProfileStore.loadProfile).not.toHaveBeenCalled();
    mockProfileStore.loadProfile.mockImplementation(() => Promise.resolve({ username: 'marcos' }));
  });

  test('a brand-new account still onboards', async () => {
    mockProfileStore.loadProfile.mockResolvedValueOnce({ username: null, displayName: 'Ana' });
    Linking.getInitialURL.mockResolvedValue(null);
    Object.assign(mockAuth, { session: { user: { id: 'n1', is_anonymous: false } }, loading: false, passwordRecovery: false });
    const utils = render(React.createElement(App));
    await waitFor(() => expect(utils.getByTestId('screen-OnboardingScreen')).toBeTruthy());
  });

  test('a stored league target opens once signed in and past onboarding', async () => {
    const { setAfterAuth } = require('../src/lib/afterAuth');
    await setAfterAuth({ screen: 'JoinLeague', params: { code: 'MULL', spot: 'I1' } });
    await renderAtUrl(null, { session: SESSION });
    await waitFor(() => expect(mockNavRef.reset).toHaveBeenCalledWith({
      index: 1, routes: [{ name: 'Main' }, { name: 'JoinLeague', params: { code: 'MULL', spot: 'I1' } }],
    }));
  });

  test("a guest sent to log in gets that league's invite screen once signed out", async () => {
    const handoff = require('../src/lib/leagueJoinHandoff');
    handoff.requestLeagueLogin('mull-7q4');
    try {
      const { getByTestId } = await renderAtUrl(null);
      expect(getByTestId('screen-JoinLeagueLinkScreen').props.children).toBe('MULL-7Q4');
    } finally {
      act(() => handoff.clearLeagueLogin());
    }
  });
});
