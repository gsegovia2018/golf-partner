import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { setLanguagePref } from '../../i18n';
import { ThemeProvider } from '../../theme/ThemeContext';
import LeagueBoardScreen from '../LeagueBoardScreen';

// Fri 4 Dec 2026, 13:00 in Madrid: November closed today and takes late cards
// until 31 December (20261203000000).
const mockNow = { value: new Date('2026-12-04T12:00:00Z') };
jest.mock('../../hooks/useMinuteClock', () => ({ useMinuteClock: () => mockNow.value }));
jest.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
jest.mock('../../components/PullToRefresh', () => {
  const { ScrollView } = require('react-native');
  return function PullToRefresh({ children }) { return <ScrollView>{children}</ScrollView>; };
});
jest.mock('../../store/leagueStore', () => ({
  getLeague: jest.fn(),
  getLeagueCached: jest.fn(() => Promise.resolve(null)),
  getLeagueShareLink: jest.fn(() => Promise.resolve('tok12345678901234567890')),
  addLateAppLeagueCard: jest.fn(),
}));
jest.mock('../../store/tournamentStore', () => ({
  getTournamentSnapshot: jest.fn(() => null),
  loadAllTournamentsWithFallback: jest.fn(),
}));

const store = require('../../store/leagueStore');
const tournaments = require('../../store/tournamentStore');

const member = (userId, displayName, extra = {}) => ({
  userId, displayName, publicName: displayName, role: 'member', feePaid: false, leftAt: null, joinedAt: 'x',
  leagueHandicap: 18, ...extra,
});
const novCard = (extra = {}) => ({
  id: 'c-nov', userId: 'me', month: '2026-11-01', monthKey: '2026-11', source: 'app', status: 'missed', points: null,
  tournamentId: 't9', roundId: 'r9', playerId: 'p9', course: { name: 'La Moraleja' }, notAnnounced: false, ...extra,
});

function snapshot(cards = []) {
  const cardsByMonth = {};
  for (const c of cards) if (c.status !== 'void') (cardsByMonth[c.monthKey] ??= []).push(c);
  return {
    league: {
      id: 'L1', name: 'El Club', pointsTable: [500, 300, 190], handicapCap: 30, entryFeeCents: 0,
      seasonStart: '2026-01-01', seasonEnd: '2026-12-31', archivedAt: null, inviteCode: 'MULL',
    },
    members: [member('me', 'Marcos'), member('adm', 'Ana López', { role: 'admin' }), member('javi', 'Javi')],
    cards,
    cardsByMonth,
    votes: [],
    handicapEvents: [],
    final: null,
  };
}

const holes = Array.from({ length: 18 }, (_, i) => ({ number: i + 1, par: 4, strokeIndex: i + 1 }));
const full = Object.fromEntries(holes.map((h) => [h.number, 5]));
const game = {
  id: 't1', name: 'Sábado con Javi', kind: 'game', players: [{ id: 'p1', user_id: 'me' }],
  rounds: [{
    id: 'r1', holes, courseName: 'Golf Olivar', startedAt: '2026-11-21T09:00:00Z',
    finishedAt: '2026-11-21T13:00:00Z', scores: { p1: full },
    playerTees: { p1: { label: 'Amarillas', slope: 130, rating: 71.4 } },
  }],
};

const makeNav = () => ({
  navigate: jest.fn(), goBack: jest.fn(), addListener: jest.fn(() => jest.fn()), getState: () => ({ routeNames: [] }),
});
const route = { params: { leagueId: 'L1' } };
const wrap = (ui) => <ThemeProvider>{ui}</ThemeProvider>;

describe('LeagueBoardScreen late card notice', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    setLanguagePref('es');
    mockNow.value = new Date('2026-12-04T12:00:00Z');
    store.getLeagueCached.mockResolvedValue(null);
    tournaments.loadAllTournamentsWithFallback.mockResolvedValue({ list: [game], stale: false });
  });

  test('no November card: the notice, and an app game of November becomes a late card', async () => {
    store.getLeague.mockResolvedValue(snapshot());
    store.addLateAppLeagueCard.mockResolvedValue({ id: 'new', status: 'submitted', lateAt: 'x' });
    const { findByText, getByText } = render(wrap(<LeagueBoardScreen navigation={makeNav()} route={route} />));
    expect(await findByText('Te falta la tarjeta de noviembre')).toBeTruthy();
    expect(getByText('Puedes presentarla tarde hasta el 31 dic. Cuenta cuando la apruebe Ana.')).toBeTruthy();
    fireEvent.press(getByText('Presentar la de noviembre'));
    expect(getByText('Partida de la app')).toBeTruthy();
    expect(getByText('Golpes y foto de la tarjeta')).toBeTruthy();
    fireEvent.press(await findByText('Sábado con Javi'));
    expect(getByText('Golf Olivar · 21 nov')).toBeTruthy();
    await waitFor(() => expect(store.addLateAppLeagueCard).toHaveBeenCalledWith({
      leagueId: 'L1', tournamentId: 't1', roundId: 'r1', playerId: 'p1',
    }));
    // The board reloads after it went in.
    await waitFor(() => expect(store.getLeague).toHaveBeenCalledTimes(2));
  });

  test('a server refusal shows in the sheet', async () => {
    store.getLeague.mockResolvedValue(snapshot());
    store.addLateAppLeagueCard.mockRejectedValue(Object.assign(new Error('This game is already a league card.'), { hint: 'round_is_card' }));
    const { findByText, getByText } = render(wrap(<LeagueBoardScreen navigation={makeNav()} route={route} />));
    fireEvent.press(await findByText('Presentar la de noviembre'));
    fireEvent.press(await findByText('Sábado con Javi'));
    await waitFor(() => getByText('Esta partida ya es una tarjeta de la liga.'));
  });

  test('off the app: Add score for November', async () => {
    store.getLeague.mockResolvedValue(snapshot());
    const nav = makeNav();
    const { findByText, getAllByText } = render(wrap(<LeagueBoardScreen navigation={nav} route={route} />));
    fireEvent.press(await findByText('Presentar la de noviembre'));
    fireEvent.press(getAllByText('Fuera de la app')[1]);
    expect(nav.navigate).toHaveBeenCalledWith('LeagueAddScore', { leagueId: 'L1', month: '2026-11' });
  });

  test('a missed app card of November is posted again through Validate; no other way in', async () => {
    store.getLeague.mockResolvedValue(snapshot([novCard()]));
    const nav = makeNav();
    const { findByText, getByText, queryByText } = render(wrap(<LeagueBoardScreen navigation={nav} route={route} />));
    fireEvent.press(await findByText('Presentar la de noviembre'));
    expect(queryByText('Fuera de la app')).toBeNull();
    fireEvent.press(getByText('Tu tarjeta de La Moraleja'));
    expect(nav.navigate).toHaveBeenCalledWith('LeagueValidate', {
      leagueId: 'L1', cardId: 'c-nov', tournamentId: 't9', roundId: 'r9',
    });
    expect(tournaments.loadAllTournamentsWithFallback).not.toHaveBeenCalled();
  });

  test('a missed off-app card of November goes back to Add score with its id', async () => {
    store.getLeague.mockResolvedValue(snapshot([novCard({ source: 'offapp', tournamentId: null })]));
    const nav = makeNav();
    const { findByText, getAllByText, queryByText } = render(wrap(<LeagueBoardScreen navigation={nav} route={route} />));
    fireEvent.press(await findByText('Presentar la de noviembre'));
    expect(queryByText('Partida de la app')).toBeNull();
    fireEvent.press(getAllByText('Fuera de la app')[1]);
    expect(nav.navigate).toHaveBeenCalledWith('LeagueAddScore', { leagueId: 'L1', cardId: 'c-nov' });
  });

  test('my late card waiting: its state instead of the button; the photo when it lacks one', async () => {
    store.getLeague.mockResolvedValue(snapshot([novCard({ status: 'submitted', lateAt: '2026-12-04T10:00:00Z' })]));
    const first = render(wrap(<LeagueBoardScreen navigation={makeNav()} route={route} />));
    expect(await first.findByText('Presentada tarde · espera a Ana')).toBeTruthy();
    expect(first.queryByText('Presentar la de noviembre')).toBeNull();
    first.unmount();

    store.getLeague.mockResolvedValue(snapshot([novCard({ source: 'offapp', status: 'submitted', lateAt: 'x' })]));
    const nav = makeNav();
    const second = render(wrap(<LeagueBoardScreen navigation={nav} route={route} />));
    expect(await second.findByText('Presentada tarde · falta la foto de la tarjeta')).toBeTruthy();
    fireEvent.press(second.getByText('Añadir la foto'));
    expect(nav.navigate).toHaveBeenCalledWith('LeagueAddProof', { leagueId: 'L1', cardId: 'c-nov', resume: true });
  });

  test('the month-final banner says a late card can still change it while its late window is open', async () => {
    const javiNov = novCard({
      id: 'c-javi', userId: 'javi', status: 'confirmed', points: 34, netDifferential: -2, confirmation: 'photo',
    });
    store.getLeague.mockResolvedValue(snapshot([javiNov]));
    const open = render(wrap(<LeagueBoardScreen navigation={makeNav()} route={route} />));
    expect(await open.findByText('Noviembre ya es definitivo')).toBeTruthy();
    expect(open.getByText('Puede cambiar si un admin aprueba una tarjeta tardía, hasta el 31 dic.')).toBeTruthy();
    expect(open.queryByText('La clasificación está cerrada.')).toBeNull();
    open.unmount();

    // An older month (from the "Ranking updated" push): its late window is over.
    store.getLeague.mockResolvedValue(snapshot([{ ...javiNov, month: '2026-10-01', monthKey: '2026-10' }]));
    const old = render(wrap(<LeagueBoardScreen navigation={makeNav()} route={{ params: { leagueId: 'L1', finalMonth: '2026-10' } }} />));
    expect(await old.findByText('Octubre ya es definitivo')).toBeTruthy();
    expect(old.getByText('La clasificación está cerrada.')).toBeTruthy();
  });

  test('nothing in the grace days, or once my November card counts', async () => {
    mockNow.value = new Date('2026-12-02T12:00:00Z');
    store.getLeague.mockResolvedValue(snapshot());
    const grace = render(wrap(<LeagueBoardScreen navigation={makeNav()} route={route} />));
    await waitFor(() => grace.getByText('Tu tarjeta de diciembre'));
    expect(grace.queryByText('Te falta la tarjeta de noviembre')).toBeNull();
    grace.unmount();

    mockNow.value = new Date('2026-12-04T12:00:00Z');
    store.getLeague.mockResolvedValue(snapshot([novCard({ status: 'confirmed', points: 30 })]));
    const done = render(wrap(<LeagueBoardScreen navigation={makeNav()} route={route} />));
    await waitFor(() => done.getByText('Tu tarjeta de diciembre'));
    expect(done.queryByText('Te falta la tarjeta de noviembre')).toBeNull();
  });
});
