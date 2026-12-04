import {
  lateCardState, lateOptions, lateAppRounds, LATE_KIND,
} from '../leagueLate';

// 4 December 2026, Madrid: November closed at the start of today, its late
// window runs to 31 December.
const NOW = new Date('2026-12-04T12:00:00Z');
const GRACE = new Date('2026-12-02T12:00:00Z');

const members = [
  { userId: 'me', role: 'member', joinedAt: 'x' },
  { userId: 'adm', role: 'admin', displayName: 'Nacho Pérez', joinedAt: 'x' },
  { userId: 'pab', role: 'member', joinedAt: 'x' },
];
const league = { seasonStart: '2026-03-01', seasonEnd: '2026-12-31' };
const snap = (cards = [], extra = {}) => ({ league, members, cards, ...extra });
const card = (o) => ({
  id: 'c1', userId: 'me', month: '2026-11-01', monthKey: '2026-11', source: 'app', status: 'confirmed', ...o,
});

describe('lateCardState', () => {
  test('no card for last month: owed, a new card, approved by the one admin', () => {
    expect(lateCardState(snap(), NOW, 'me')).toEqual({
      kind: LATE_KIND.OWED, monthKey: '2026-11', lastDay: '2026-12-31', approver: 'Nacho Pérez', resubmit: null,
    });
  });

  test('outside the late window, for a non-member, an archived league or a month outside the season: nothing', () => {
    expect(lateCardState(snap(), GRACE, 'me')).toBeNull();
    expect(lateCardState(snap(), NOW, 'stranger')).toBeNull();
    expect(lateCardState(snap([], { members: [{ ...members[0], leftAt: 'x' }, members[1]] }), NOW, 'me')).toBeNull();
    expect(lateCardState(snap([], { league: { ...league, archivedAt: 'x' } }), NOW, 'me')).toBeNull();
    expect(lateCardState(snap([], { league: { ...league, seasonEnd: '2026-10-31' } }), NOW, 'me')).toBeNull();
    expect(lateCardState(snap([], { league: { ...league, seasonStart: '2026-12-01' } }), NOW, 'me')).toBeNull();
  });

  test('a member who joined after the month ended (Madrid) gets no late notice', () => {
    const joined = (at) => snap([], { members: [{ ...members[0], joinedAt: at }, members[1]] });
    // 30 Nov 23:30 UTC is already 1 December in Madrid.
    expect(lateCardState(joined('2026-11-30T23:30:00Z'), NOW, 'me')).toBeNull();
    expect(lateCardState(joined('2026-12-02T10:00:00Z'), NOW, 'me')).toBeNull();
    expect(lateCardState(joined('2026-11-30T22:30:00Z'), NOW, 'me').kind).toBe(LATE_KIND.OWED);
  });

  test('another member, this month or two months back do not count as mine for last month', () => {
    const cards = [card({ userId: 'pab' }), card({ monthKey: '2026-12', month: '2026-12-01' }), card({ monthKey: '2026-10', month: '2026-10-01' })];
    expect(lateCardState(snap(cards), NOW, 'me').kind).toBe(LATE_KIND.OWED);
  });

  test('a missed card (swept, or live past its post_by) is posted again', () => {
    const missed = card({ status: 'missed' });
    expect(lateCardState(snap([missed]), NOW, 'me')).toMatchObject({ kind: LATE_KIND.OWED, resubmit: missed });
    const stale = card({ status: 'playing', postBy: '2026-11-20T10:00:00Z' });
    expect(lateCardState(snap([stale]), NOW, 'me')).toMatchObject({ kind: LATE_KIND.OWED, resubmit: stale });
  });

  test('a card that counts, waits on its own, or an admin void that keeps the month: nothing', () => {
    expect(lateCardState(snap([card({})]), NOW, 'me')).toBeNull();
    expect(lateCardState(snap([card({ status: 'submitted' })]), NOW, 'me')).toBeNull();
    expect(lateCardState(snap([card({ status: 'void', voidKind: 'admin' })]), NOW, 'me')).toBeNull();
    // A withdrawn card frees the month: owed.
    expect(lateCardState(snap([card({ status: 'void', voidKind: 'withdrawn' })]), NOW, 'me').kind).toBe(LATE_KIND.OWED);
  });

  test('a late card waiting for an admin: waiting; with an off-app card still missing its photo, needsPhoto', () => {
    const late = card({ status: 'submitted', lateAt: '2026-12-04T09:00:00Z' });
    expect(lateCardState(snap([late]), NOW, 'me')).toMatchObject({ kind: LATE_KIND.WAITING, card: late, needsPhoto: false });
    const off = card({ source: 'offapp', status: 'submitted', lateAt: 'x' });
    expect(lateCardState(snap([off]), NOW, 'me').needsPhoto).toBe(true);
    expect(lateCardState(snap([{ ...off, proofPath: 'p', status: 'confirmed' }]), NOW, 'me').needsPhoto).toBe(false);
    // Approved: it counts, nothing to show. Rejected: the month stays used.
    expect(lateCardState(snap([{ ...late, status: 'confirmed', approvedAt: 'x' }]), NOW, 'me')).toBeNull();
    expect(lateCardState(snap([{ ...late, status: 'void', voidKind: 'admin' }]), NOW, 'me')).toBeNull();
  });

  test('approver: the one other admin; "an admin" (null) with several, or when I am the only one', () => {
    const two = [...members, { userId: 'adm2', role: 'admin', displayName: 'Ana', joinedAt: 'x' }];
    expect(lateCardState(snap([], { members: two }), NOW, 'me').approver).toBeNull();
    const meAdmin = [{ ...members[0], role: 'admin' }, members[2]];
    expect(lateCardState(snap([], { members: meAdmin }), NOW, 'me').approver).toBeNull();
    const meAndAdm = [{ ...members[0], role: 'admin' }, members[1]];
    expect(lateCardState(snap([], { members: meAndAdm }), NOW, 'me').approver).toBe('Nacho Pérez');
  });
});

describe('lateOptions', () => {
  test('a new card: app games and off the app; a missed card: only its own way back', () => {
    expect(lateOptions({ kind: 'owed', resubmit: null })).toEqual({ app: 'games', offApp: 'new' });
    expect(lateOptions({ kind: 'owed', resubmit: { source: 'app' } })).toEqual({ app: 'resubmit', offApp: null });
    expect(lateOptions({ kind: 'owed', resubmit: { source: 'offapp' } })).toEqual({ app: null, offApp: 'resubmit' });
    expect(lateOptions({ kind: 'waiting' })).toEqual({ app: null, offApp: null });
    expect(lateOptions(null)).toEqual({ app: null, offApp: null });
  });
});

describe('lateAppRounds', () => {
  const holes = Array.from({ length: 18 }, (_, i) => ({ number: i + 1, par: 4, strokeIndex: i + 1 }));
  const full = Object.fromEntries(holes.map((h) => [h.number, 5]));
  const tee = { label: 'Amarillas', slope: 130, rating: 71.4 };
  const round = (o) => ({
    id: 'r1', holes, courseName: 'Golf Olivar', startedAt: '2026-11-20T09:00:00Z', finishedAt: '2026-11-20T13:30:00Z',
    scores: { p1: full, p2: full }, playerTees: { p1: tee, p2: tee, q1: tee }, ...o,
  });
  const game = (o, r = {}) => ({
    id: 't1', name: 'Sábado', kind: 'game', players: [{ id: 'p1', user_id: 'me' }, { id: 'p2', user_id: 'pab' }], rounds: [round(r)], ...o,
  });
  const opts = { meId: 'me', monthKey: '2026-11', cards: [] };

  test('a finished round of last month with all my holes scored', () => {
    expect(lateAppRounds([game()], opts)).toEqual([{
      tournamentId: 't1', roundId: 'r1', playerId: 'p1', name: 'Sábado', courseName: 'Golf Olivar',
      playedAt: Date.parse('2026-11-20T09:00:00Z'),
    }]);
  });

  test('dated by startedAt (Madrid month), else by when it ended', () => {
    // 30 Nov 23:30 UTC is 1 December in Madrid.
    expect(lateAppRounds([game({}, { startedAt: '2026-11-30T23:30:00Z' })], opts)).toEqual([]);
    expect(lateAppRounds([game({}, { startedAt: null, finishedAt: '2026-11-21T12:00:00Z' })], opts)).toHaveLength(1);
  });

  test('left out: not mine, unfinished, a hole missing, scramble, official, 9 holes, already a card', () => {
    expect(lateAppRounds([game({ players: [{ id: 'p2', user_id: 'pab' }] })], opts)).toEqual([]);
    expect(lateAppRounds([game({}, { finishedAt: null, scores: { p1: { 1: 5 } } })], opts)).toEqual([]);
    const { 18: _gone, ...seventeen } = full;
    expect(lateAppRounds([game({}, { scores: { p1: seventeen } })], opts)).toEqual([]);
    expect(lateAppRounds([game({}, { scoringMode: 'scramble4' })], opts)).toEqual([]);
    expect(lateAppRounds([game({ kind: 'official' })], opts)).toEqual([]);
    expect(lateAppRounds([game({}, { holes: holes.slice(0, 9) })], opts)).toEqual([]);
    const cards = [{ tournamentId: 't1', roundId: 'r1', playerId: 'p1', status: 'void', voidKind: 'admin' }];
    expect(lateAppRounds([game()], { ...opts, cards })).toEqual([]);
    // A withdrawn card freed the round.
    const freed = [{ ...cards[0], voidKind: 'withdrawn' }];
    expect(lateAppRounds([game()], { ...opts, cards: freed })).toHaveLength(1);
  });

  test('left out: my tee unrated, or unnamed on a library course (as Setup requires)', () => {
    expect(lateAppRounds([game({}, { playerTees: { p1: { label: 'Blancas', slope: null, rating: null } } })], opts)).toEqual([]);
    const unnamed = { p1: { label: null, slope: 130, rating: 71.4 } };
    expect(lateAppRounds([game({}, { courseId: 'lib-1', playerTees: unnamed })], opts)).toEqual([]);
    // Off the library, a rated tee needs no name.
    expect(lateAppRounds([game({}, { playerTees: unnamed })], opts)).toHaveLength(1);
    expect(lateAppRounds([game({}, { courseId: 'lib-1' })], opts)).toHaveLength(1);
  });

  test('newest first, across games and tournament rounds', () => {
    const tour = {
      id: 't2', kind: 'tournament', players: [{ id: 'q1', user_id: 'me' }],
      rounds: [
        round({ id: 'a', startedAt: '2026-11-05T09:00:00Z', scores: { q1: full } }),
        round({ id: 'b', startedAt: '2026-11-25T09:00:00Z', scores: { q1: full } }),
      ],
    };
    expect(lateAppRounds([game(), tour], opts).map((r) => r.roundId)).toEqual(['b', 'r1', 'a']);
  });
});
