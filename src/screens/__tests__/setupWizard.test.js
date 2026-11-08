import {
  wizardSteps,
  isStepValid,
  shouldOfferPostCreateEditorInvite,
  initialStepIndex,
  setupPrefillState,
  clampStepIndex,
  wizardMove,
} from '../setupWizard';

describe('wizardMove', () => {
  const steps = ['a', 'b', 'c'];
  test('clampStepIndex keeps the index inside the list', () => {
    expect(clampStepIndex(-1, 3)).toBe(0);
    expect(clampStepIndex(5, 3)).toBe(2);
    expect(clampStepIndex(1, 3)).toBe(1);
  });
  test('next moves forward and finishes on the last step', () => {
    expect(wizardMove(0, steps, { type: 'next' })).toEqual({ index: 1 });
    expect(wizardMove(2, steps, { type: 'next' })).toEqual({ index: 2, finish: true });
  });
  test('back moves backward and exits from the first step', () => {
    expect(wizardMove(2, steps, { type: 'back' })).toEqual({ index: 1 });
    expect(wizardMove(0, steps, { type: 'back' })).toEqual({ index: 0, exit: true });
  });
  test('back from a stale index past the list goes back one VISIBLE step', () => {
    expect(wizardMove(4, steps, { type: 'back' })).toEqual({ index: 1 });
  });
  test('goTo a known key jumps, an unknown key stays', () => {
    expect(wizardMove(2, steps, { type: 'goTo', key: 'a' })).toEqual({ index: 0 });
    expect(wizardMove(1, steps, { type: 'goTo', key: 'zz' })).toEqual({ index: 1 });
  });
  test('an unknown move stays on the clamped step', () => {
    expect(wizardMove(9, steps, { type: 'jump' })).toEqual({ index: 2 });
  });
});

describe('wizardSteps', () => {
  test('solo game omits the scoring step', () => {
    expect(wizardSteps('game', 1)).toEqual(['course', 'players', 'tees', 'review']);
  });
  test('multiplayer game includes the scoring step', () => {
    expect(wizardSteps('game', 2)).toEqual(['course', 'players', 'tees', 'scoring', 'review']);
  });
  test('solo tournament uses the rounds step and omits scoring', () => {
    expect(wizardSteps('tournament', 1)).toEqual(['rounds', 'players', 'tees', 'review']);
  });
  test('multiplayer tournament uses rounds and includes scoring', () => {
    expect(wizardSteps('tournament', 4)).toEqual(['rounds', 'players', 'tees', 'scoring', 'review']);
  });
});

describe('initialStepIndex', () => {
  test('returns the requested step index when it exists', () => {
    const steps = ['course', 'players', 'tees', 'scoring', 'review'];
    expect(initialStepIndex(steps, 'tees')).toBe(2);
  });

  test('falls back to the first step when the requested step is absent', () => {
    const steps = ['course', 'players', 'review'];
    expect(initialStepIndex(steps, 'tees')).toBe(0);
    expect(initialStepIndex(steps, null)).toBe(0);
  });
});

describe('setupPrefillState', () => {
  test('clones supplied players, rounds, and owned round collections', () => {
    const player = { id: 'p1', name: 'Ann', handicap: 12 };
    const holes = [{ number: 1, par: 4 }];
    const tees = [{ color: 'Blue' }];
    const playerHandicaps = { p1: 12 };
    const playerTees = { p1: 'Blue' };
    const manualHandicaps = { p1: 11 };
    const round = {
      id: 'r1',
      courseName: 'Pebble',
      holes,
      tees,
      playerHandicaps,
      playerTees,
      manualHandicaps,
      extraField: { preserve: true },
    };
    const players = [player];
    const rounds = [round];
    const settings = { scoringMode: 'teamStableford' };

    const result = setupPrefillState({
      players,
      rounds,
      settings,
    });

    expect(result.players).toEqual([player]);
    expect(result.players).not.toBe(players);
    expect(result.players[0]).not.toBe(player);
    expect(result.rounds).toEqual([round]);
    expect(result.rounds).not.toBe(rounds);
    expect(result.rounds[0]).not.toBe(round);
    expect(result.rounds[0].holes).toEqual(holes);
    expect(result.rounds[0].holes).not.toBe(holes);
    expect(result.rounds[0].tees).toEqual(tees);
    expect(result.rounds[0].tees).not.toBe(tees);
    expect(result.rounds[0].playerHandicaps).toEqual(playerHandicaps);
    expect(result.rounds[0].playerHandicaps).not.toBe(playerHandicaps);
    expect(result.rounds[0].playerTees).toEqual(playerTees);
    expect(result.rounds[0].playerTees).not.toBe(playerTees);
    expect(result.rounds[0].manualHandicaps).toEqual(manualHandicaps);
    expect(result.rounds[0].manualHandicaps).not.toBe(manualHandicaps);
    expect(result.rounds[0].extraField).toBe(round.extraField);
    expect(result.settingsPatch).toEqual({ scoringMode: 'teamStableford' });
    expect(result.settingsPatch).not.toBe(settings);
    expect(result.hasPrefilledPlayers).toBe(true);
  });

  test('falls back for empty or invalid prefill values', () => {
    expect(setupPrefillState(null)).toEqual({
      name: '',
      players: [],
      rounds: null,
      settingsPatch: {},
      hasPrefilledPlayers: false,
    });

    expect(setupPrefillState({
      name: 42,
      players: 'invalid',
      rounds: [],
      settings: null,
    })).toEqual({
      name: '',
      players: [],
      rounds: null,
      settingsPatch: {},
      hasPrefilledPlayers: false,
    });
  });

  test('carries a trimmed prefilled name', () => {
    expect(setupPrefillState({ name: '  Pebble · 1 Jun  ' }).name).toBe('Pebble · 1 Jun');
  });
});

describe('isStepValid', () => {
  test('players step needs at least one player', () => {
    expect(isStepValid('players', { players: [], rounds: [] })).toBe(false);
    expect(isStepValid('players', { players: [{ id: 'a' }], rounds: [] })).toBe(true);
  });
  test('course step needs the round to have a course name', () => {
    expect(isStepValid('course', { players: [], rounds: [{ courseName: '' }] })).toBe(false);
    expect(isStepValid('course', { players: [], rounds: [{ courseName: 'Pebble' }] })).toBe(true);
  });
  test('rounds step is invalid when any round lacks a course', () => {
    expect(isStepValid('rounds', {
      players: [], rounds: [{ courseName: 'A' }, { courseName: '  ' }],
    })).toBe(false);
    expect(isStepValid('rounds', {
      players: [], rounds: [{ courseName: 'A' }, { courseName: 'B' }],
    })).toBe(true);
  });
  test('tees step is always valid', () => {
    expect(isStepValid('tees', { players: [], rounds: [] })).toBe(true);
  });
  test('scoring and review steps are always valid', () => {
    expect(isStepValid('scoring', { players: [], rounds: [] })).toBe(true);
    expect(isStepValid('review', { players: [], rounds: [] })).toBe(true);
  });
});

describe('league kind', () => {
  const draft = {
    name: 'El Club', seasonStart: '2026-10-04', seasonEnd: '2026-12-31', pointsTable: [500, 300], cap: 30,
  };

  test('league steps are name, rules, members, review whatever the player count', () => {
    expect(wizardSteps('league', 0)).toEqual(['name', 'rules', 'members', 'review']);
    expect(wizardSteps('league', 7)).toEqual(['name', 'rules', 'members', 'review']);
  });

  test('name step needs a name and a season that does not end before it starts', () => {
    expect(isStepValid('name', { league: draft })).toBe(true);
    expect(isStepValid('name', { league: { ...draft, name: '  ' } })).toBe(false);
    expect(isStepValid('name', { league: { ...draft, seasonEnd: '2026-10-03' } })).toBe(false);
    expect(isStepValid('name', { league: { ...draft, seasonStart: '' } })).toBe(false);
    expect(isStepValid('name', {})).toBe(false);
  });

  test('rules step needs a points table and a cap within 0-54', () => {
    expect(isStepValid('rules', { league: draft })).toBe(true);
    expect(isStepValid('rules', { league: { ...draft, pointsTable: null } })).toBe(false);
    expect(isStepValid('rules', { league: { ...draft, pointsTable: [] } })).toBe(false);
    expect(isStepValid('rules', { league: { ...draft, cap: NaN } })).toBe(false);
    expect(isStepValid('rules', { league: { ...draft, cap: 60 } })).toBe(false);
  });

  test('members step is always valid (a league can start with just its admin)', () => {
    expect(isStepValid('members', {})).toBe(true);
  });
});

describe('official kind', () => {
  test('official steps are roster, rounds, format, review', () => {
    expect(wizardSteps('official', 0)).toEqual(['roster', 'rounds', 'format', 'review']);
    expect(wizardSteps('official', 8)).toEqual(['roster', 'rounds', 'format', 'review']);
  });

  test('roster step needs at least one roster entry', () => {
    expect(isStepValid('roster', { roster: [], rounds: [] })).toBe(false);
    expect(isStepValid('roster', { roster: [{ displayName: 'Ann' }], rounds: [] })).toBe(true);
  });

  test('a roster entry with a blank name is invalid', () => {
    expect(isStepValid('roster', { roster: [{ displayName: '  ' }], rounds: [] })).toBe(false);
  });

  test('format step is always valid', () => {
    expect(isStepValid('format', { roster: [], rounds: [] })).toBe(true);
  });
});

describe('shouldOfferPostCreateEditorInvite', () => {
  const me = { id: 'p1', name: 'Me', user_id: 'u-me' };
  const appPlayer = { id: 'p2', name: 'App Player', user_id: 'u-friend' };
  const guest = { id: 'p3', name: 'Guest', user_id: null };

  test('offers an editor invite when a multiplayer game has an unlinked other player', () => {
    expect(shouldOfferPostCreateEditorInvite('game', [me, guest], 'u-me')).toBe(true);
    expect(shouldOfferPostCreateEditorInvite('game', [me, appPlayer, guest], 'u-me')).toBe(true);
  });

  test('does not offer an editor invite when all other players have app accounts', () => {
    expect(shouldOfferPostCreateEditorInvite('game', [me, appPlayer], 'u-me')).toBe(false);
  });

  test('does not offer an editor invite for solo games or tournaments', () => {
    expect(shouldOfferPostCreateEditorInvite('game', [me], 'u-me')).toBe(false);
    expect(shouldOfferPostCreateEditorInvite('tournament', [me, guest], 'u-me')).toBe(false);
    expect(shouldOfferPostCreateEditorInvite('official', [me, guest], 'u-me')).toBe(false);
  });
});
