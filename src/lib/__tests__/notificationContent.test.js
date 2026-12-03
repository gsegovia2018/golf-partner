import { renderNotification, notificationLink, normalizeDeepLink } from '../notificationContent';
import { renderPushText } from '../../../supabase/functions/_shared/notificationRender';

describe('renderNotification', () => {
  test('friend_request uses the actor name', () => {
    const r = renderNotification('friend_request', { actor_name: 'Sam' });
    expect(r.title).toBe('New friend request');
    expect(r.body).toBe('Sam wants to be your golf partner');
  });

  test('friend_accepted uses the actor name', () => {
    const r = renderNotification('friend_accepted', { actor_name: 'Sam' });
    expect(r.title).toBe('Friend request accepted');
    expect(r.body).toBe('Sam accepted your friend request');
  });

  test('added_to_game names the tournament', () => {
    const r = renderNotification('added_to_game', { tournament_name: 'Weekend Cup' });
    expect(r.title).toBe('Added to a game');
    expect(r.body).toBe('You were added to Weekend Cup');
  });

  test('round_finished uses actor name and course name', () => {
    const r = renderNotification('round_finished', { actor_name: 'Jo', course_name: 'Pebble' });
    expect(r.title).toBe('Round finished');
    expect(r.body).toBe('Jo finished a round at Pebble');
  });

  test('round_finished falls back to tournament name when course is empty', () => {
    const r = renderNotification('round_finished', { actor_name: 'Jo', course_name: '', tournament_name: 'Spring Open' });
    expect(r.body).toBe('Jo finished a round at Spring Open');
  });

  test('missing actor name falls back to "A friend"', () => {
    const r = renderNotification('round_finished', { course_name: 'Pebble' });
    expect(r.body).toBe('A friend finished a round at Pebble');
  });

  test('feed_reaction names the actor, emoji, and course', () => {
    const r = renderNotification('feed_reaction', {
      actor_name: 'Sam',
      emoji: '😎',
      course_name: 'La Moraleja',
    });
    expect(r.title).toBe('New reaction');
    expect(r.body).toBe('Sam reacted 😎 to La Moraleja');
  });

  test('feed_comment names the actor and round context', () => {
    const r = renderNotification('feed_comment', {
      actor_name: 'Sam',
      tournament_name: 'Weekend Cup',
    });
    expect(r.title).toBe('New comment');
    expect(r.body).toBe('Sam commented on Weekend Cup');
  });

  test('unknown type returns a generic notification', () => {
    const r = renderNotification('something_else', {});
    expect(r.title).toBe('Notification');
  });
});

describe('notificationLink', () => {
  test('friend types route to Friends', () => {
    expect(notificationLink('friend_request', {})).toEqual({ screen: 'Friends' });
    expect(notificationLink('friend_accepted', {})).toEqual({ screen: 'Friends' });
  });

  test('added_to_game routes to the Home tab (nested under Main) with the tournament id', () => {
    expect(notificationLink('added_to_game', { tournament_id: 't1' }))
      .toEqual({
        screen: 'Main',
        params: { screen: 'Home', params: { openTournamentId: 't1' } },
      });
  });

  test('round_finished routes to RoundSummary with tournament and round ids', () => {
    expect(notificationLink('round_finished', { tournament_id: 't1', round_id: 'r1' }))
      .toEqual({ screen: 'RoundSummary', params: { tournamentId: 't1', roundId: 'r1' } });
  });

  test('feed activity routes to RoundSummary with tournament and round ids', () => {
    expect(notificationLink('feed_reaction', { tournament_id: 't1', round_id: 'r1' }))
      .toEqual({ screen: 'RoundSummary', params: { tournamentId: 't1', roundId: 'r1' } });
    expect(notificationLink('feed_comment', { tournament_id: 't1', round_id: 'r1' }))
      .toEqual({ screen: 'RoundSummary', params: { tournamentId: 't1', roundId: 'r1' } });
  });

  test('unknown type routes to the Notifications inbox', () => {
    expect(notificationLink('something_else', {})).toEqual({ screen: 'Notifications' });
  });
});

describe('normalizeDeepLink', () => {
  test('rewrites a legacy bare Home link to the nested Main → Home form', () => {
    expect(normalizeDeepLink({ screen: 'Home', params: { openTournamentId: 't1' } }))
      .toEqual({
        screen: 'Main',
        params: { screen: 'Home', params: { openTournamentId: 't1' } },
      });
  });

  test('passes an already-nested link through untouched', () => {
    const nested = {
      screen: 'Main',
      params: { screen: 'Home', params: { openTournamentId: 't1' } },
    };
    expect(normalizeDeepLink(nested)).toEqual(nested);
  });

  test('passes non-Home links through untouched', () => {
    expect(normalizeDeepLink({ screen: 'Friends' })).toEqual({ screen: 'Friends' });
    expect(normalizeDeepLink({
      screen: 'RoundSummary',
      params: { tournamentId: 't1', roundId: 'r1' },
    })).toEqual({
      screen: 'RoundSummary',
      params: { tournamentId: 't1', roundId: 'r1' },
    });
  });

  test('tolerates missing input', () => {
    expect(normalizeDeepLink(undefined)).toEqual({});
  });
});

describe('league notifications', () => {
  const base = { league_id: 'L1', league_name: 'Tour', actor_name: 'Pablo' };

  test('tee off names the actor and course', () => {
    const r = renderNotification('league_tee_off', { ...base, course_name: 'Golf La Herrer\u00eda' });
    expect(r.title).toBe('Teed off');
    expect(r.body).toBe('Pablo teed off for their league card \u00b7 Golf La Herrer\u00eda');
  });

  test('card announced names the month and course', () => {
    const r = renderNotification('league_card_announced', { ...base, month: '2026-10-01', course_name: 'Sotogrande' });
    expect(r.body).toBe('Pablo will play their October card at Sotogrande');
  });

  test('card announced survives missing month and course', () => {
    expect(renderNotification('league_card_announced', base).body).toBe('Pablo will play their card');
  });

  test('card confirmed speaks the Stableford points, whatever the net differential, with no pronouns', () => {
    const at = (extra) => renderNotification('league_card_confirmed', { ...base, month: '2026-10-01', ...extra }).body;
    expect(at({ points: 36 })).toBe("Pablo's October card is confirmed \u00b7 36 pts");
    expect(at({ points: 38, net_differential: -2.4 })).toBe("Pablo's October card is confirmed \u00b7 38 pts");
    expect(at({ points: '40', net_differential: null })).toBe("Pablo's October card is confirmed \u00b7 40 pts");
    expect(at({ points: null })).toBe("Pablo's October card is confirmed");
    expect(at({})).toBe("Pablo's October card is confirmed");
  });

  test('card confirmed in a medal league speaks the score by format; Stableford stays as is', () => {
    const at = (extra) => renderNotification('league_card_confirmed', { ...base, month: '2026-10-01', ...extra }).body;
    expect(at({ format: 'medal_net', to_par: -2, points: 36 })).toBe("Pablo's October card is confirmed \u00b7 net \u22122");
    expect(at({ format: 'medal_net', to_par: 0 })).toBe("Pablo's October card is confirmed \u00b7 net E");
    expect(at({ format: 'medal_gross', to_par: 4 })).toBe("Pablo's October card is confirmed \u00b7 +4");
    expect(at({ format: 'medal_gross', to_par: '12', points: 20 })).toBe("Pablo's October card is confirmed \u00b7 +12");
    // A medal card with no to_par falls back to the points, then to the bare line.
    expect(at({ format: 'medal_net', to_par: null, points: 36 })).toBe("Pablo's October card is confirmed \u00b7 36 pts");
    expect(at({ format: 'medal_net', to_par: null })).toBe("Pablo's October card is confirmed");
    // A Stableford league ignores to_par.
    expect(at({ format: 'stableford', to_par: -2, points: 36 })).toBe("Pablo's October card is confirmed \u00b7 36 pts");
  });

  test('marker issue includes the note', () => {
    const r = renderNotification('league_marker_issue', { ...base, marker_name: 'Ana', note: 'hole 4' });
    expect(r.body).toBe('Ana flagged your card: hole 4');
  });

  test('marker issue sent in the app shows the actor and the note as the body', () => {
    const r = renderNotification('league_marker_issue', {
      ...base, actor_name: 'Javi', note: 'Hole 12: should be 5 (card says 4)', tournament_id: 'T1', round_id: 'R1',
    });
    expect(r.body).toBe('Javi: Hole 12: should be 5 (card says 4)');
  });

  test('marker request and confirmation copy', () => {
    const req = renderNotification('league_marker_request', {
      actor_name: 'Marcos', month: '2026-10-01', course_name: 'El Saler', league_name: 'Tour', token: 'tok',
    });
    expect(req).toMatchObject({ title: 'Marcos asks you to confirm a card', body: 'October card at El Saler in Tour' });
    const done = renderNotification('league_marker_confirmed', {
      actor_name: 'Javi', month: '2026-10-01', league_name: 'Tour',
    });
    expect(done).toMatchObject({ title: 'Javi confirmed your October card', body: 'It counts in Tour now' });
  });

  test('vote opened shows the change', () => {
    const r = renderNotification('league_vote_opened', { ...base, subject_name: 'Ana', old: 12.4, proposed: 10.8 });
    expect(r.body).toBe("Vote on Ana's handicap, 12.4 to 10.8");
  });

  test('ranking updated and reminder', () => {
    expect(renderNotification('league_ranking_updated', { ...base, month: '2026-09-01' }).body)
      .toBe('Tour September ranking is in');
    expect(renderNotification('league_month_reminder', base).body)
      .toBe('You have no card yet in Tour this month');
  });

  test('post reminder formats the deadline time in local time', () => {
    const r = renderNotification('league_post_reminder', {
      ...base,
      course_name: 'Sotogrande',
      post_by: '2026-10-07T15:30:00Z',
    });
    expect(r.title).toBe('2 hours left to post');
    // Time should be formatted as HH:MM, parsed from ISO. The exact time depends on the
    // device's local timezone, so check that it is present and looks like a time.
    expect(r.body).toMatch(/Post your Sotogrande card by \d{2}:\d{2} or it won't count for Tour/);
  });

  test('post reminder survives missing time, course, and league', () => {
    const r = renderNotification('league_post_reminder', base);
    expect(r.title).toBe('2 hours left to post');
    expect(r.body).toBe("Post your card or it won't count for Tour");
  });

  test('post reminder uses course name and league name when provided', () => {
    const r = renderNotification('league_post_reminder', {
      ...base,
      course_name: 'La Moraleja',
      league_name: 'Mulligan League',
    });
    expect(r.body).toBe('Post your La Moraleja card or it won\'t count for Mulligan League');
  });

  test('invite names the league', () => {
    expect(renderNotification('league_invite', { ...base, inviter_name: 'Pablo' }).body)
      .toBe('Pablo invited you to Tour');
  });

  test('every league type has its own icon, not the fallback', () => {
    ['league_invite', 'league_card_announced', 'league_tee_off', 'league_card_confirmed',
      'league_marker_issue', 'league_ranking_updated', 'league_month_reminder', 'league_post_reminder', 'league_vote_opened']
      .forEach((type) => expect(renderNotification(type, base).icon).not.toBe('bell'));
  });

  test('event types link to the board', () => {
    ['league_card_announced', 'league_tee_off', 'league_card_confirmed',
      'league_ranking_updated', 'league_month_reminder', 'league_post_reminder', 'league_vote_opened']
      .forEach((type) => expect(notificationLink(type, base))
        .toEqual({ screen: 'LeagueBoard', params: { leagueId: 'L1' } }));
  });

  test('an app card announced or teeing off opens its round, live', () => {
    ['league_card_announced', 'league_tee_off'].forEach((type) => expect(notificationLink(type, { ...base, tournament_id: 'T1', round_id: 'R1' }))
      .toEqual({ screen: 'RoundSummary', params: { tournamentId: 'T1', roundId: 'R1' } }));
  });

  test('"Ranking updated" opens the board on that month\'s "is final" banner', () => {
    expect(notificationLink('league_ranking_updated', { league_id: 'L1', month: '2026-09-01' }))
      .toEqual({ screen: 'LeagueBoard', params: { leagueId: 'L1', finalMonth: '2026-09' } });
  });

  test('invite links to JoinLeague with the code', () => {
    expect(notificationLink('league_invite', { invite_code: 'ABC' }))
      .toEqual({ screen: 'JoinLeague', params: { code: 'ABC' } });
  });

  test('marker issue links to validate only with all ids, else the board', () => {
    expect(notificationLink('league_marker_issue', { league_id: 'L1', card_id: 'C1' }))
      .toEqual({ screen: 'LeagueBoard', params: { leagueId: 'L1' } });
    expect(notificationLink('league_marker_issue', {
      league_id: 'L1', card_id: 'C1', tournament_id: 'T1', round_id: 'R1',
    })).toEqual({
      screen: 'LeagueValidate',
      params: { leagueId: 'L1', cardId: 'C1', tournamentId: 'T1', roundId: 'R1', submitted: true },
    });
  });

  test('marker request opens the confirm screen with its token; confirmed goes to the board', () => {
    expect(notificationLink('league_marker_request', { token: 'tok', league_id: 'L1' }))
      .toEqual({ screen: 'LeagueMarkerConfirm', params: { token: 'tok' } });
    expect(notificationLink('league_marker_request', { league_id: 'L1' })).toEqual({ screen: 'Notifications' });
    expect(notificationLink('league_marker_confirmed', { league_id: 'L1', card_id: 'C1' }))
      .toEqual({ screen: 'LeagueBoard', params: { leagueId: 'L1' } });
  });
});

describe('league integrity notifications (20261016000000)', () => {
  const card = {
    league_id: 'L1', league_name: 'Mulligan', actor_name: 'Ana', owner_name: 'Pablo',
    month: '2026-10-01', course_name: 'Golf Olivar',
  };

  test('card actions name the actor, the owner and the card', () => {
    expect(renderNotification('league_card_withdrawn', { ...card, actor_name: 'Pablo' }).body)
      .toBe('Pablo withdrew their October card at Golf Olivar');
    expect(renderNotification('league_card_voided', { ...card, reason: 'Wrong tee' }).body)
      .toBe("Ana voided Pablo's October card at Golf Olivar: Wrong tee");
    expect(renderNotification('league_card_reopened', card).body)
      .toBe("Ana reopened Pablo's October card at Golf Olivar: 8 hours to post it");
    expect(renderNotification('league_card_approved', card).body)
      .toBe("Ana approved Pablo's October card at Golf Olivar");
    expect(renderNotification('league_card_auto_withdrawn', card).body)
      .toMatch(/^Your October card at Golf Olivar was withdrawn: no shot was played within 24 hours of Start/);
  });

  test('a reschedule says when, in Madrid time', () => {
    const r = renderNotification('league_card_rescheduled', { ...card, actor_name: 'Pablo', tee_time: '2026-10-24T07:00:00Z' });
    expect(r.title).toBe('Card rescheduled');
    expect(r.body).toMatch(/^Pablo moved their October card at Golf Olivar to Sat 24 Oct.*09:00$/);
    expect(renderNotification('league_card_rescheduled', { ...card, actor_name: 'Pablo' }).body)
      .toBe('Pablo moved their October card at Golf Olivar');
  });

  test('handicap and membership changes', () => {
    expect(renderNotification('league_handicap_changed', { ...card, subject_name: 'Pablo', old: 18, new: 16 }).body)
      .toBe("Ana set Pablo's league handicap from 18 to 16");
    expect(renderNotification('league_member_removed', { ...card, subject_name: 'Pablo' }).body)
      .toBe('Ana removed Pablo from Mulligan');
    expect(renderNotification('league_member_removed', { ...card, you: true }).body)
      .toBe('Ana removed you from Mulligan');
    expect(renderNotification('league_spot_claimed', { ...card, actor_name: 'Kiko', spot_name: 'Kiko G.' }).body)
      .toBe('Kiko joined Mulligan as Kiko G.');
    expect(renderNotification('league_spot_released', { ...card, spot_name: 'Kiko G.' }).body)
      .toBe('Ana released the spot Kiko G. in Mulligan');
    expect(renderNotification('league_spot_released', { ...card, you: true }).body)
      .toBe('Ana released your spot in Mulligan');
  });

  test('a withdrawn card played anyway, and role changes', () => {
    expect(renderNotification('league_card_played_after_withdraw', card).body)
      .toBe('Pablo played their withdrawn October card at Golf Olivar after all: it uses their month');
    expect(renderNotification('league_role_changed', { ...card, subject_name: 'Gil', role: 'admin' }).body)
      .toBe('Ana made Gil an admin of Mulligan');
    expect(renderNotification('league_role_changed', { ...card, subject_name: 'Gil', role: 'member' }).body)
      .toBe('Gil is no longer an admin of Mulligan');
  });

  test('join requests: the admin hears the ask, the requester the decision', () => {
    const ask = { league_id: 'L1', league_name: 'Mulligan', actor_name: 'Pablo', request_id: 'R1' };
    expect(renderNotification('league_join_requested', { ...ask, kind: 'new' })).toEqual({
      icon: 'user-plus', title: 'Request to join', body: 'Pablo asked to join Mulligan',
    });
    expect(renderNotification('league_join_requested', { ...ask, kind: 'reclaim', spot_name: 'Pablo G.' }).body)
      .toBe('Pablo asked to take back the spot Pablo G. in Mulligan');
    expect(renderNotification('league_join_requested', { kind: 'reclaim' }).body)
      .toBe('Someone asked to join the league');

    const decided = { league_id: 'L1', league_name: 'Mulligan', actor_name: 'Ana', invite_code: 'ABCD2345' };
    expect(renderNotification('league_join_decided', { ...decided, approved: true, kind: 'new' })).toEqual({
      icon: 'user-plus', title: 'Request approved', body: 'Ana approved your request to join Mulligan',
    });
    expect(renderNotification('league_join_decided', { ...decided, approved: true, kind: 'reclaim', spot_name: 'Pablo G.' }).body)
      .toBe('Ana gave you back the spot Pablo G. in Mulligan');
    expect(renderNotification('league_join_decided', { ...decided, approved: false, kind: 'reclaim' })).toEqual({
      icon: 'user-x', title: 'Request declined', body: 'Ana declined your request to join Mulligan',
    });
    expect(renderNotification('league_join_decided', {}).body).toBe('An admin declined your request to join the league');
  });

  test('join requests open Members (admin), the board (approved) or the join screen (rejected)', () => {
    expect(notificationLink('league_join_requested', { league_id: 'L1' }))
      .toEqual({ screen: 'LeagueMembers', params: { leagueId: 'L1' } });
    expect(notificationLink('league_join_decided', { league_id: 'L1', approved: true, invite_code: 'ABCD2345' }))
      .toEqual({ screen: 'LeagueBoard', params: { leagueId: 'L1' } });
    expect(notificationLink('league_join_decided', { league_id: 'L1', approved: false, invite_code: 'ABCD2345' }))
      .toEqual({ screen: 'JoinLeague', params: { code: 'ABCD2345' } });
    expect(notificationLink('league_join_decided', { league_id: 'L1', approved: false }))
      .toEqual({ screen: 'Notifications' });
  });

  test('join request pushes match the inbox in en and es', () => {
    const payloads = [
      {},
      { league_name: 'Mulligan', actor_name: 'Pablo', kind: 'new' },
      { league_name: 'Mulligan', actor_name: 'Pablo', kind: 'reclaim', spot_name: 'Tío Juan' },
      { league_name: 'Mulligan', actor_name: 'Ana', kind: 'reclaim', approved: true, spot_name: 'Tío Juan' },
      { league_name: 'Mulligan', actor_name: 'Ana', kind: 'new', approved: true },
      { league_name: 'Mulligan', actor_name: 'Ana', kind: 'new', approved: false },
    ];
    ['league_join_requested', 'league_join_decided'].forEach((type) => {
      ['en', 'es'].forEach((lang) => payloads.forEach((data) => {
        const push = renderPushText(type, data, lang);
        const inbox = renderNotification(type, data, lang);
        expect({ type, lang, data, title: push.title, body: push.body })
          .toEqual({ type, lang, data, title: inbox.title, body: inbox.body });
        expect(`${push.title} ${push.body}`).not.toMatch(/notif\.|\{\w+\}|undefined/);
      }));
    });
  });

  const types = ['league_card_rescheduled', 'league_card_withdrawn', 'league_card_auto_withdrawn',
    'league_card_voided', 'league_card_reopened', 'league_card_approved', 'league_handicap_changed',
    'league_member_removed', 'league_spot_claimed', 'league_spot_released',
    'league_role_changed', 'league_card_played_after_withdraw'];

  test('each has its own icon and opens the board; the removed member goes to the inbox', () => {
    types.forEach((type) => {
      expect(renderNotification(type, card).icon).not.toBe('bell');
      expect(notificationLink(type, card)).toEqual({ screen: 'LeagueBoard', params: { leagueId: 'L1' } });
    });
    expect(notificationLink('league_member_removed', { ...card, you: true })).toEqual({ screen: 'Notifications' });
    expect(notificationLink('league_spot_released', { ...card, you: true })).toEqual({ screen: 'Notifications' });
  });

  test('send-push renders the same types', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../../../supabase/functions/send-push/index.ts'), 'utf8');
    types.forEach((type) => {
      expect(src).toMatch(new RegExp(`\\n  ${type}: (leagueBoard,|\\(d\\) =>)`));
      expect(src).toContain(`  ${type}: 'league',`);
      expect(renderPushText(type, {}, 'en')).not.toBeNull();
    });
  });
});

describe('renderNotification in Spanish', () => {
  const es = (type, data) => renderNotification(type, data, 'es');
  const base = { league_id: 'L1', league_name: 'Tour', actor_name: 'Pablo' };

  test('social types use Spanish copy and fallbacks', () => {
    expect(es('friend_request', { actor_name: 'Sam' })).toEqual({
      icon: 'user-plus',
      title: 'Nueva solicitud de amistad',
      body: 'Sam quiere ser tu pareja de golf',
    });
    expect(es('round_finished', { actor_name: 'Jo' }).body).toBe('Jo terminó una vuelta en el campo');
    expect(es('feed_reaction', { actor_name: 'Ana', emoji: '🔥' }).body).toBe('Ana ha reaccionado 🔥 a una vuelta');
    expect(es('friend_request', {}).body).toBe('Un amigo quiere ser tu pareja de golf');
  });

  test('league card copy uses the Spanish month and card phrase', () => {
    const r = es('league_card_announced', { ...base, month: '2026-10-01', course_name: 'Sotogrande' });
    expect(r.body).toBe('Pablo jugará la tarjeta de octubre en Sotogrande');
    expect(es('league_card_confirmed', { ...base, month: '2026-10-01', points: 38 }).body)
      .toBe('La tarjeta de octubre de Pablo está confirmada · 38 pts');
    expect(es('league_card_confirmed', { ...base, month: '2026-10-01', format: 'medal_net', to_par: -2 }).body)
      .toBe('La tarjeta de octubre de Pablo está confirmada · neto \u22122');
    expect(es('league_card_confirmed', { ...base, month: '2026-10-01', format: 'medal_gross', to_par: 0 }).body)
      .toBe('La tarjeta de octubre de Pablo está confirmada · par');
    expect(es('league_card_auto_withdrawn', { ...base, month: '2026-10-01', course_name: 'Sotogrande' }).body)
      .toBe('Se ha retirado tu tarjeta de octubre en Sotogrande: no se jugó ningún golpe en las 24 horas posteriores a la salida. Puedes jugar otra este mes.');
  });

  test('owner and reason branches read naturally', () => {
    const card = { ...base, month: '2026-10-01', course_name: 'Sotogrande', actor_name: 'Ana' };
    expect(es('league_card_voided', { ...card, owner_name: 'Pablo', reason: 'Wrong tee' }).body)
      .toBe('Ana anuló la tarjeta de octubre en Sotogrande de Pablo: Wrong tee');
    expect(es('league_card_approved', { ...card, owner_name: 'Pablo' }).body)
      .toBe('Ana aprobó la tarjeta de octubre en Sotogrande de Pablo');
    expect(es('league_card_approved', card).body).toBe('Ana aprobó una tarjeta de octubre en Sotogrande');
    expect(es('league_handicap_changed', { ...card, subject_name: 'Pablo', old: 18, new: 16 }).body)
      .toBe('Ana ha fijado el hándicap de liga de Pablo de 18 a 16');
  });

  test('marker, vote and reminder copy', () => {
    expect(es('league_marker_issue', { ...base, marker_name: 'Ana', note: 'hole 4' }).body)
      .toBe('Ana ha señalado tu tarjeta: hole 4');
    expect(es('league_marker_issue', { ...base, marker_name: 'Ana', note: 'hole 4', tournament_id: 'T', round_id: 'R' }).body)
      .toBe('Ana: hole 4');
    expect(es('league_month_reminder', base)).toEqual({
      icon: 'clock',
      title: 'Quedan 3 días',
      body: 'Aún no tienes tarjeta en Tour este mes',
    });
    expect(es('league_vote_opened', { ...base, subject_name: 'Ana', old: 12.4, proposed: 10.8 }).body)
      .toBe('Votación sobre el hándicap de Ana: de 12,4 a 10,8');
    expect(es('league_post_reminder', { ...base, course_name: 'Golf Olivar', post_by: '2026-10-24T18:30:00Z' }).body)
      .toMatch(/^Publica tu tarjeta de Golf Olivar antes de las \d{2}:\d{2} o no contará para Tour$/);
  });

  test('join request copy', () => {
    expect(es('league_join_requested', { ...base, kind: 'reclaim', spot_name: 'Pablo G.' })).toEqual({
      icon: 'user-plus', title: 'Solicitud para unirse', body: 'Pablo ha pedido recuperar la plaza Pablo G. en Tour',
    });
    expect(es('league_join_requested', { ...base, kind: 'new' }).body).toBe('Pablo ha pedido unirse a Tour');
    expect(es('league_join_decided', { ...base, actor_name: 'Ana', approved: true, kind: 'reclaim', spot_name: 'Pablo G.' }).body)
      .toBe('Ana te ha devuelto la plaza Pablo G. en Tour');
    expect(es('league_join_decided', { ...base, actor_name: 'Ana', approved: true, kind: 'new' }).title)
      .toBe('Solicitud aceptada');
    expect(es('league_join_decided', { ...base, actor_name: 'Ana', approved: false })).toEqual({
      icon: 'user-x', title: 'Solicitud rechazada', body: 'Ana ha rechazado tu solicitud para unirte a Tour',
    });
  });

  test('unknown types fall back to the Spanish default', () => {
    expect(es('something_else', {})).toEqual({ icon: 'bell', title: 'Notificación', body: '' });
  });
});

describe('late card notification (20261203000000)', () => {
  const data = {
    league_id: 'L1', league_name: 'Mulligan', actor_name: 'Pablo', owner_id: 'u-pablo', owner_name: 'Pablo Ruiz',
    month: '2026-11-01', card_id: 'c1', late_at: '2026-12-04T10:00:00Z',
  };

  test('tells the admins who posted which month late, in both languages, push and inbox alike', () => {
    expect(renderNotification('league_card_late', data, 'es')).toEqual({
      icon: 'clock', title: 'Tarjeta presentada tarde', body: 'Pablo Ruiz ha presentado tarde su tarjeta de noviembre',
    });
    expect(renderNotification('league_card_late', data, 'en').body).toBe('Pablo Ruiz posted their November card late');
    expect(renderNotification('league_card_late', { ...data, month: null }, 'en').body).toBe('Pablo Ruiz posted a card late');
    expect(renderPushText('league_card_late', data, 'es')).toEqual({
      title: 'Tarjeta presentada tarde', body: 'Pablo Ruiz ha presentado tarde su tarjeta de noviembre',
    });
  });

  test("opens the owner's card of that month; the board without one", () => {
    expect(notificationLink('league_card_late', data))
      .toEqual({ screen: 'LeagueCard', params: { leagueId: 'L1', month: '2026-11', userId: 'u-pablo' } });
    expect(notificationLink('league_card_late', { ...data, owner_id: null }))
      .toEqual({ screen: 'LeagueBoard', params: { leagueId: 'L1' } });
  });

  test('send-push knows it: same link, league category, the admin-actions switch', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../../../supabase/functions/send-push/index.ts'), 'utf8');
    expect(src).toContain("  league_card_late: 'league',");
    expect(src).toContain("  league_card_late: 'league_card_voided',");
    expect(src).toMatch(/\n {2}league_card_late: \(d\) =>/);
  });
});
