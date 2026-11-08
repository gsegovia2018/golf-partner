import {
  saveParties, startRound, forceFinalizeParty, overrideMarker,
} from '../officialAdmin';
import { RoundPhaseError } from '../officialRoundPhase';

// The admin store checks the round / party phase before it writes, so a
// rejected move never reaches the server. The mock answers phase reads from
// mockDb and records every write.
const mockDb = { roundStatus: 'setup', partyLocked: false, partyCount: 1, writes: [] };

jest.mock('uuid', () => ({ v4: () => 'test-uuid-0001' }));

jest.mock('../../lib/supabase', () => {
  const builder = (table) => {
    const q = { table, op: 'select', cols: '' };
    const result = () => {
      if (q.op !== 'select') {
        mockDb.writes.push(`${q.op}:${table}`);
        return { data: { id: 'p-new' }, error: null };
      }
      if (table === 'tournament_rounds') return { data: { status: mockDb.roundStatus }, error: null };
      if (table === 'tournament_parties' && q.cols.includes('tournament_rounds')) {
        return { data: { locked: mockDb.partyLocked, tournament_rounds: { status: mockDb.roundStatus } }, error: null };
      }
      if (table === 'tournament_parties') {
        return { data: Array.from({ length: mockDb.partyCount }, (_, i) => ({ id: `p${i}` })), error: null };
      }
      return { data: null, error: null };
    };
    const chain = {
      select: (cols = '') => { if (q.op === 'select') q.cols = cols; return chain; },
      insert: () => { q.op = 'insert'; return chain; },
      update: () => { q.op = 'update'; return chain; },
      delete: () => { q.op = 'delete'; return chain; },
      eq: () => chain,
      single: () => Promise.resolve(result()),
      then: (res, rej) => Promise.resolve(result()).then(res, rej),
    };
    return chain;
  };
  return { supabase: { from: builder } };
});

beforeEach(() => {
  mockDb.roundStatus = 'setup';
  mockDb.partyLocked = false;
  mockDb.partyCount = 1;
  mockDb.writes = [];
});

describe('saveParties', () => {
  test('writes in setup', async () => {
    await saveParties('t1', 'r1', [['a', 'b']]);
    expect(mockDb.writes).toContain('delete:tournament_parties');
  });
  test.each(['live', 'locked'])('refuses a %s round before touching the server', async (status) => {
    mockDb.roundStatus = status;
    await expect(saveParties('t1', 'r1', [['a', 'b']])).rejects.toBeInstanceOf(RoundPhaseError);
    expect(mockDb.writes).toEqual([]);
  });
});

describe('startRound', () => {
  test('moves a setup round with parties to live', async () => {
    await startRound('r1');
    expect(mockDb.writes).toEqual(['update:tournament_rounds']);
  });
  test('refuses a round that already left setup (no restart, no locked → live)', async () => {
    for (const status of ['live', 'locked']) {
      mockDb.roundStatus = status;
      await expect(startRound('r1')).rejects.toBeInstanceOf(RoundPhaseError);
    }
    expect(mockDb.writes).toEqual([]);
  });
  test('refuses a round with no parties', async () => {
    mockDb.partyCount = 0;
    await expect(startRound('r1')).rejects.toBeInstanceOf(RoundPhaseError);
    expect(mockDb.writes).toEqual([]);
  });
});

describe('forceFinalizeParty', () => {
  test('locks an open party of a live round', async () => {
    mockDb.roundStatus = 'live';
    await forceFinalizeParty('p1');
    expect(mockDb.writes).toEqual(['update:tournament_parties']);
  });
  test('refuses a setup round or a locked party', async () => {
    await expect(forceFinalizeParty('p1')).rejects.toBeInstanceOf(RoundPhaseError);
    mockDb.roundStatus = 'live';
    mockDb.partyLocked = true;
    await expect(forceFinalizeParty('p1')).rejects.toBeInstanceOf(RoundPhaseError);
    expect(mockDb.writes).toEqual([]);
  });
});

describe('overrideMarker', () => {
  test('works in setup and in an open party of a live round', async () => {
    await overrideMarker('p1', 'a', 'b');
    mockDb.roundStatus = 'live';
    await overrideMarker('p1', 'a', 'b');
    expect(mockDb.writes).toEqual(['update:tournament_party_members', 'update:tournament_party_members']);
  });
  test('refuses a locked party', async () => {
    mockDb.roundStatus = 'live';
    mockDb.partyLocked = true;
    await expect(overrideMarker('p1', 'a', 'b')).rejects.toBeInstanceOf(RoundPhaseError);
    expect(mockDb.writes).toEqual([]);
  });
});
