import { syncQueue } from './syncQueue';
import { saveLocal, readLocal, _setSyncStatus } from './tournamentStore';
import { isOnline } from '../lib/connectivity';
import { normalizeRoundNotes } from './roundNotes';
import { ROUND_UPSERT_OWNED_FIELDS } from './mutationWrites';
import { prefetchWeatherForRounds } from './weatherStore';

// Maps a mutation to a stable dotted path identifying what it touches.
// Asserted on directly by tests/legacy call sites — it is NOT a queue
// coalescing/identity key (the queue never reads entry.path) and it no
// longer stamps anything on the tournament blob (sync is row-based, not
// blob-merged).
// Returns null for library-only mutations (which do not touch the tournament blob).
export function metaPathFor(m) {
  switch (m.type) {
    case 'note.set':
      return m.scope === 'hole'
        ? `rounds.${m.roundId}.notes.hole.${m.hole}`
        : `rounds.${m.roundId}.notes.round`;
    case 'pairs.set':    return `rounds.${m.roundId}.pairs`;
    case 'round.setScoringMode':
      return [`rounds.${m.roundId}.scoringMode`, `rounds.${m.roundId}.pairs`];
    // Per-round best/worst ball point value overrides. Two scalar LWW paths.
    case 'round.setBestBallValues':
      return [`rounds.${m.roundId}.bestBallValue`, `rounds.${m.roundId}.worstBallValue`];
    // Tournament-wide team behavior (fixed teams / manual teams). Edited from
    // the gear Team Settings sheet; each toggle is its own LWW path.
    case 'tournament.setTeamSettings':
      return ['settings.fixedTeams', 'settings.manualTeams'];
    // Side-bet stakes (store/sideBets.js): one object, replaced whole.
    case 'tournament.setStakes': return 'settings.stakes';
    case 'handicap.set': return `rounds.${m.roundId}.playerHandicaps.${m.playerId}`;
    // Per-round handicap INDEX override (recomputes the playing handicap for
    // non-manual entries). Scoped to one round, one player.
    case 'index.set': return `rounds.${m.roundId}.playerIndexes.${m.playerId}`;
    // My league handicap on a round I count for the league before it starts
    // (Start Round N): index + derived playing handicap, NOT a manual override.
    case 'handicap.setLeague':
      return [`rounds.${m.roundId}.playerIndexes.${m.playerId}`, `rounds.${m.roundId}.playerHandicaps.${m.playerId}`];
    // Structural round deletion. The path itself is no longer consumed by
    // any merge/reconcile logic (deletion now flows through repo.deleteRound
    // + the row-based read path) — it survives purely as the queue entry's
    // coalescing/identity key.
    case 'round.remove': return `rounds.${m.roundId}._deleted`;
    // Players array LWW's as a single unit. Two concurrent offline adds
    // from different devices → last sync wins; this edge case is out of v1
    // scope per the spec's conflict section. Adding a player mid-round also
    // touches per-round playing handicaps and pairs, so this mutation bumps
    // several paths at once.
    case 'tournament.addPlayer': {
      const paths = ['players'];
      for (const patch of (m.roundPatches ?? [])) {
        paths.push(`rounds.${patch.roundId}.playerHandicaps.${m.player.id}`);
        if (patch.pairs) paths.push(`rounds.${patch.roundId}.pairs`);
        if (patch.clearScoringMode) paths.push(`rounds.${patch.roundId}.scoringMode`);
      }
      if (m.nextScoringMode) paths.push('settings.scoringMode');
      return paths;
    }
    // Removing a player drops them from the roster and clears their per-round
    // scores / shot detail / handicap; like addPlayer it can also flip the
    // scoring mode, so this mutation bumps several paths at once.
    case 'tournament.removePlayer': {
      const paths = ['players'];
      for (const patch of (m.roundPatches ?? [])) {
        paths.push(`rounds.${patch.roundId}.playerHandicaps.${m.playerId}`);
        paths.push(`rounds.${patch.roundId}.scores.${m.playerId}`);
        paths.push(`rounds.${patch.roundId}.shotDetails.${m.playerId}`);
        if (patch.pairs) paths.push(`rounds.${patch.roundId}.pairs`);
        if (patch.clearScoringMode) paths.push(`rounds.${patch.roundId}.scoringMode`);
      }
      if (m.nextScoringMode) paths.push('settings.scoringMode');
      return paths;
    }
    // Archive / reopen a tournament. Scalar LWW path.
    case 'tournament.setFinished': return `finishedAt`;
    // Which tournament player is "me" (drives shot-detail tracking). Per-
    // device identity — never synced. Handled as a local-only mutation in
    // mutate() below (short-circuited before enqueue).
    case 'tournament.setMe': return null;
    // A joining editor links their account to a tournament player: stamps
    // that player's user_id (the joiner's claim must propagate to other
    // devices). The local meId update is intentional but device-local — see
    // deriveMeIdFromAuth in tournamentStore.js, which re-derives meId from
    // auth on every read instead of trusting whatever the fetched/merged
    // blob carried.
    case 'tournament.claimPlayer': return 'players';
    // Mid-game scoring-mode change: bumps the mode flag plus, for every round
    // whose pairs were rebuilt to match the new mode, that round's pairs path.
    case 'tournament.setScoringMode': {
      const paths = ['settings.scoringMode'];
      for (const patch of (m.roundPatches ?? [])) {
        if (patch.pairs) paths.push(`rounds.${patch.roundId}.pairs`);
        paths.push(`rounds.${patch.roundId}.scoringMode`);
      }
      return paths;
    }
    case 'player.upsertLibrary': return null;
    // Advances the tournament's "current round" pointer (drives which round
    // the app opens by default). Monotonic — mirrors advance_game_round's
    // GREATEST() on the server, so an out-of-order replay never regresses it.
    case 'tournament.advanceRound': return 'currentRound';
    // Reveals a round's pairs (post-randomize reveal moment). Optionally
    // carries the pairs themselves when reveal and pairing happen together.
    case 'round.reveal': return `rounds.${m.roundId}.revealed`;
    // When the round was finished. Stamped once, on the finish action, and
    // never re-stamped by a later edit — the feed orders on it.
    case 'round.setFinished': return `rounds.${m.roundId}.finishedAt`;
    // When the round was started — the first score tap. Stamped once.
    case 'round.setStarted': return `rounds.${m.roundId}.startedAt`;
    // Which players have tapped Finish on this round (per player, null reopens).
    case 'round.setPlayerFinished': return `rounds.${m.roundId}.finishedBy`;
    // Tournament profile edit (name/kind/settings/etc.) — mirrors
    // patch_game_tournament's one-level-deep merge. Single LWW path: the
    // whole patch lands together.
    case 'tournament.updateProfile': return 'props';
    // Tournament creation: the row is already saved locally by the creation
    // flow itself, so this mutation only needs to reach the server queue.
    case 'tournament.create': return 'create';
    // Whole-round upsert (EditTournamentScreen / PlayersScreen bulk round
    // save — course/holes/tees/handicaps edited together). Mirrors
    // tournament.create: a coarse path, not a per-field one. `m.isNew` (see
    // mutationWrites.js's round.upsert branch) is server-write-only metadata
    // — it doesn't change this path.
    case 'round.upsert': return `rounds.${m.roundId}.upsert`;
    // Edit an EXISTING roster player's fields (e.g. base handicap) — distinct
    // from tournament.addPlayer (new player) / tournament.claimPlayer (just
    // user_id).
    case 'tournament.updatePlayer': return 'players';
    default: throw new Error(`unknown mutation type: ${m.type}`);
  }
}

// Applies the mutation's side effect to a cloned tournament object in place.
export function applyToTournament(t, m) {
  switch (m.type) {
    case 'note.set': {
      const round = t.rounds.find((r) => r.id === m.roundId);
      if (!round) return;
      if (m.scope === 'hole') {
        // normalizeRoundNotes omits `hole` entirely when there are no hole
        // notes (matches get_game_tournament's shape) — so it can't be
        // indexed into directly; build the bucket here instead.
        const notes = normalizeRoundNotes(round.notes);
        notes.hole = { ...(notes.hole ?? {}), [m.hole]: m.text };
        round.notes = notes;
      } else {
        round.notes = { ...normalizeRoundNotes(round.notes), round: m.text };
      }
      break;
    }
    case 'pairs.set': {
      const round = t.rounds.find((r) => r.id === m.roundId);
      if (!round) return;
      round.pairs = m.pairs;
      // `revealed` is monotonic — setting pairs reveals them, except when a
      // fixed-teams edit propagates pairs to future rounds that haven't had
      // their own reveal yet (m.reveal === false preserves their state).
      if (m.reveal !== false) round.revealed = true;
      break;
    }
    case 'round.setScoringMode': {
      const round = t.rounds?.find((r) => r.id === m.roundId);
      if (!round) return;
      // Per-round mode override. Teams are rebuilt by the caller for the
      // new shape; revealed is preserved — changing a future round's mode
      // must not spoil its reveal.
      round.scoringMode = m.scoringMode;
      if (m.pairs) round.pairs = m.pairs;
      break;
    }
    case 'round.setBestBallValues': {
      const round = t.rounds?.find((r) => r.id === m.roundId);
      if (!round) return;
      round.bestBallValue = m.bestBallValue;
      round.worstBallValue = m.worstBallValue;
      break;
    }
    case 'tournament.setTeamSettings': {
      t.settings = {
        ...(t.settings ?? {}),
        fixedTeams: Boolean(m.fixedTeams),
        manualTeams: Boolean(m.manualTeams),
      };
      break;
    }
    case 'tournament.setStakes': {
      t.settings = { ...(t.settings ?? {}), stakes: m.stakes ?? null };
      break;
    }
    case 'handicap.set': {
      const round = t.rounds.find((r) => r.id === m.roundId);
      if (!round) return;
      round.playerHandicaps = { ...(round.playerHandicaps ?? {}), [m.playerId]: m.handicap };
      round.manualHandicaps = { ...(round.manualHandicaps ?? {}), [m.playerId]: true };
      break;
    }
    case 'handicap.setLeague': {
      const round = t.rounds.find((r) => r.id === m.roundId);
      if (!round) return;
      // Like an auto-computed entry: a later tee change still recomputes it.
      round.playerIndexes = { ...(round.playerIndexes ?? {}), [m.playerId]: m.index };
      round.playerHandicaps = { ...(round.playerHandicaps ?? {}), [m.playerId]: m.handicap };
      round.manualHandicaps = { ...(round.manualHandicaps ?? {}), [m.playerId]: false };
      break;
    }
    case 'index.set': {
      const round = t.rounds.find((r) => r.id === m.roundId);
      if (!round) return;
      // Per-round index override. The recomputed playing handicap rides its
      // own handicap.set path; this just records the index for that round so
      // display + later auto-recomputes (e.g. a tee change) use it.
      round.playerIndexes = { ...(round.playerIndexes ?? {}), [m.playerId]: m.index };
      break;
    }
    case 'tournament.addPlayer': {
      // Dedupe by id: a realtime game_players INSERT can patch this player
      // into the cache before this still-queued addPlayer replays on top of
      // that same base (the read-path overlay in realtimeSync/tournamentStore
      // applies pending mutations over a freshly-patched object). Without the
      // guard the player would land in players[] twice. The roundPatches /
      // nextScoringMode below are re-applied either way — they set handicaps/
      // pairs/mode the row event never carried, and doing so is idempotent.
      if (!(t.players ?? []).some((p) => p.id === m.player.id)) {
        t.players = [...(t.players ?? []), m.player];
      }
      for (const patch of (m.roundPatches ?? [])) {
        const round = t.rounds?.find((r) => r.id === patch.roundId);
        if (!round) continue;
        round.playerHandicaps = {
          ...(round.playerHandicaps ?? {}),
          [m.player.id]: patch.playerHandicap,
        };
        if (patch.pairs) round.pairs = patch.pairs;
        // The new roster size invalidated this round's override — it falls
        // back to the tournament's (possibly also new) default mode.
        if (patch.clearScoringMode) delete round.scoringMode;
      }
      if (m.nextScoringMode) {
        t.settings = { ...(t.settings ?? {}), scoringMode: m.nextScoringMode };
      }
      break;
    }
    case 'tournament.removePlayer': {
      t.players = (t.players ?? []).filter((p) => p.id !== m.playerId);
      for (const patch of (m.roundPatches ?? [])) {
        const round = t.rounds?.find((r) => r.id === patch.roundId);
        if (!round) continue;
        const handicaps = { ...(round.playerHandicaps ?? {}) };
        delete handicaps[m.playerId];
        round.playerHandicaps = handicaps;
        const scores = { ...(round.scores ?? {}) };
        delete scores[m.playerId];
        round.scores = scores;
        const shotDetails = { ...(round.shotDetails ?? {}) };
        delete shotDetails[m.playerId];
        round.shotDetails = shotDetails;
        if (patch.pairs) round.pairs = patch.pairs;
        // See tournament.addPlayer: the smaller roster invalidated this
        // round's override.
        if (patch.clearScoringMode) delete round.scoringMode;
      }
      if (m.nextScoringMode) {
        t.settings = { ...(t.settings ?? {}), scoringMode: m.nextScoringMode };
      }
      break;
    }
    case 'tournament.setFinished': {
      // Null reopens. Otherwise first write wins: the feed and history sort
      // on this stamp, so re-finishing (a stale copy that never saw the
      // stamp, or a replayed queued mutation) must not move the entry.
      // A reopen also stamps `reopenedAt`, so a game whose every hole is
      // scored stays open until it is finished again (gamePhase.js).
      if (m.finishedAt == null) {
        t.finishedAt = null;
        if (m.reopenedAt) t.reopenedAt = m.reopenedAt;
      } else if (!t.finishedAt) t.finishedAt = m.finishedAt;
      break;
    }
    case 'tournament.setMe': {
      t.meId = m.meId ?? null;
      break;
    }
    case 'tournament.claimPlayer': {
      t.players = (t.players ?? []).map((p) => (
        p.id === m.playerId ? { ...p, user_id: m.userId } : p
      ));
      t.meId = m.playerId;
      break;
    }
    case 'round.remove': {
      t.rounds = (t.rounds ?? []).filter((r) => r.id !== m.roundId);
      break;
    }
    case 'tournament.setScoringMode': {
      t.settings = { ...(t.settings ?? {}), scoringMode: m.scoringMode };
      for (const patch of (m.roundPatches ?? [])) {
        const round = t.rounds?.find((r) => r.id === patch.roundId);
        if (!round) continue;
        if (patch.pairs) round.pairs = patch.pairs;
        // The tournament-wide setter makes the tournament uniform again:
        // per-round overrides on the patched (future) rounds are cleared.
        delete round.scoringMode;
      }
      break;
    }
    case 'tournament.advanceRound': {
      // Monotonic like the server's advance_game_round: an out-of-order
      // replay (e.g. a stale queued mutation applied after a newer local
      // state) never regresses the pointer.
      t.currentRound = Math.max(t.currentRound ?? 0, m.roundIndex);
      break;
    }
    case 'round.reveal': {
      const round = t.rounds?.find((r) => r.id === m.roundId);
      if (!round) return;
      round.revealed = true;
      if (m.pairs) round.pairs = m.pairs;
      break;
    }
    case 'round.setFinished': {
      const round = t.rounds?.find((r) => r.id === m.roundId);
      if (!round) return;
      // First write wins: re-finishing a round (or replaying a queued
      // mutation) must not move the timestamp the feed sorts on. Null reopens.
      if (m.finishedAt == null) round.finishedAt = null;
      else if (!round.finishedAt) round.finishedAt = m.finishedAt;
      break;
    }
    case 'round.setPlayerFinished': {
      const round = t.rounds?.find((r) => r.id === m.roundId);
      if (!round) return;
      // Per player, first write wins like the round stamp; null reopens.
      const by = { ...(round.finishedBy ?? {}) };
      for (const playerId of m.playerIds ?? []) {
        if (m.finishedAt == null) delete by[playerId];
        else if (!by[playerId]) by[playerId] = m.finishedAt;
      }
      round.finishedBy = by;
      break;
    }
    case 'round.setStarted': {
      const round = t.rounds?.find((r) => r.id === m.roundId);
      if (!round) return;
      // First write wins: the tee time is the FIRST tap on any phone.
      if (!round.startedAt) round.startedAt = m.startedAt;
      break;
    }
    case 'tournament.updateProfile': {
      for (const [k, v] of Object.entries(m.patch ?? {})) {
        // name/kind are plain top-level fields on the local object, never
        // merged into any nested object. Server-side, name is a dedicated
        // (unconstrained) column; kind is the app's domain kind and now
        // lives in tournaments.props.kind (patch_game_tournament also derives
        // the CHECK-constrained casual/official column from it, but that
        // column is never what this local object's `kind` reflects). Both
        // map to NOT NULL fields server-side, where a null means "skip the
        // update" (never "clear") — mirror that here so local and server
        // state can't diverge on a null name/kind patch.
        if (k === 'name' || k === 'kind') {
          if (v != null) t[k] = v;
          continue;
        }
        // currentRound routes through the same monotonic rule as
        // tournament.advanceRound (mirrors the server's routing to
        // advance_game_round from within patch_game_tournament).
        if (k === 'currentRound') { t.currentRound = Math.max(t.currentRound ?? 0, v); continue; }
        // Object values merge one level deep; scalars/arrays/null replace
        // outright (an explicit null clears the field locally).
        if (v !== null && typeof v === 'object' && !Array.isArray(v)
          && t[k] && typeof t[k] === 'object' && !Array.isArray(t[k])) {
          t[k] = { ...t[k], ...v };
        } else {
          t[k] = v;
        }
      }
      break;
    }
    case 'tournament.create': {
      // No-op: the tournament creation flow already saves this tournament
      // locally before this mutation is enqueued.
      break;
    }
    case 'round.upsert': {
      // A brand-new round (idx === -1) writes the full object — there is
      // nothing to clobber yet. An EXISTING round's local replay must be
      // symmetric with the server write (mutationWrites.js narrows that
      // write to ROUND_UPSERT_OWNED_FIELDS): `m.round` is a snapshot from
      // the emitting screen (EditTournamentScreen / PlayersScreen) that can
      // be stale w.r.t. fields owned by other mutations — scores,
      // shotDetails, pairs, revealed, scoringMode, notes — so swapping in
      // the whole object would clobber a peer's concurrent write to one of
      // those. Merge only the owned fields onto the existing round instead.
      const rounds = [...(t.rounds ?? [])];
      const idx = rounds.findIndex((r) => r.id === m.roundId);
      if (idx === -1) {
        rounds.splice(m.roundIndex ?? rounds.length, 0, m.round);
      } else {
        const patch = {};
        for (const key of ROUND_UPSERT_OWNED_FIELDS) {
          if (m.round?.[key] !== undefined) patch[key] = m.round[key];
        }
        rounds[idx] = { ...rounds[idx], ...patch };
      }
      t.rounds = rounds;
      break;
    }
    case 'tournament.updatePlayer': {
      t.players = (t.players ?? []).map((p) => (
        p.id === m.playerId ? { ...p, ...m.patch } : p
      ));
      break;
    }
    default:
      break; // library-only mutations don't change the tournament object
  }
}

// Replays a queue of pending mutations on top of a freshly fetched
// tournament — the read-path replacement for LWW merging (server truth +
// my undrained ops). `entries` is the syncQueue entry array for ONE
// tournament ({ tournamentId, mutation, path, ts }); mutations are applied
// in order via applyToTournament, which is already defensive about
// mutations referencing rounds/players that no longer exist.
export function applyPendingMutations(tournament, entries) {
  const t = JSON.parse(JSON.stringify(tournament));
  for (const entry of entries) {
    applyToTournament(t, entry.mutation);
  }
  return t;
}

// A fetch may ADD or UPDATE a roster player. It may never DELETE one.
//
// `target` (fresh server state) replaces local's `players` wholesale on every
// read path, and until 20260903000000 an absent player was indistinguishable
// from a removed one — so a player whose add never reached the server (a
// queued mutation dropped after repeated failures, or lost before it was ever
// enqueued) was erased from this device the first time it managed a fetch.
// The visible damage was oddly narrow: pairs persist ids only (thinPairs) and
// scores/playerHandicaps are id-keyed, so the slot and the scores stayed and
// only the NAME went.
//
// Now removal is a fact the server reports — `deletedPlayerIds`, the
// tombstoned game_players rows — so the two cases separate cleanly:
//
//   in target.players                         -> server truth, use it
//   absent, id IN target.deletedPlayerIds     -> genuinely removed, drop it
//   absent, id NOT IN deletedPlayerIds        -> never landed, KEEP local's
//
// A server that predates that migration sends no `deletedPlayerIds` key at
// all. That is deliberately treated as "no removals known", which is the safe
// direction: a stale local player lingers on one device until the client is
// pointed at the migrated schema, rather than being destroyed. Callers that
// want the kept ids (to re-queue the write that never landed) diff the result
// against `target.players` themselves — see _overlayAndSave.
//
// Order: kept players are appended, never spliced back at a remembered index.
// game_players.pos is assigned once and frozen server-side
// (20260728000003), so a local-only player has no authoritative position to
// restore, and re-splicing by a local index is exactly the roster-reordering
// bug that migration exists to prevent. Mutates and returns `target`.
export function unionLocalRoster(target, source) {
  if (!Array.isArray(target?.players) || !Array.isArray(source?.players)) return target;
  const known = new Set(target.players.map((p) => p?.id));
  const removed = new Set(target.deletedPlayerIds ?? []);
  // A nameless local player is a corrupt stub, never a real add (every add
  // path requires a name): dropping it here is what cleans a blob that
  // already carries one, and keeps the repair from pushing it to the server.
  const kept = source.players.filter(
    (p) => p?.id && p.name?.trim() && !known.has(p.id) && !removed.has(p.id),
  );
  if (kept.length > 0) target.players = [...target.players, ...kept];
  return target;
}

export async function mutate(tournamentBefore, mutation, opts = {}) {
  const ts = mutation.ts ?? Date.now();
  const m = { ...mutation, ts };

  // Library-only mutations do not touch any tournament blob — just enqueue.
  if (m.type === 'player.upsertLibrary') {
    await syncQueue.enqueue({ tournamentId: null, mutation: m, path: null });
    const { scheduleSync } = require('./syncWorker');
    if (isOnline()) scheduleSync();
    else _setSyncStatus('pending');
    return tournamentBefore;
  }

  // tournament.setMe is per-device identity ("which player is me on this
  // phone"). Apply and persist locally, but skip enqueue/sync entirely so
  // a joiner's setMe never overwrites another device's meId.
  //
  // Under the per-tournament mutex, applied to the FRESHEST local blob, not
  // the caller's snapshot: the overlay paths (_overlayAndSave, realtime
  // flushBatch) read local inside this same lock and restore its meId over
  // their merged result, so an unserialized whole-blob write from a stale
  // screen ref here would (a) race those restores — a pick landing between
  // an overlay's read and save was erased by the old null being written
  // back — and (b) revert every field the snapshot was stale about.
  if (m.type === 'tournament.setMe') {
    const { runExclusiveForTournament } = require('./tournamentMutex');
    return runExclusiveForTournament(tournamentBefore.id, async () => {
      const base = (await readLocal(tournamentBefore.id)) ?? tournamentBefore;
      const t = JSON.parse(JSON.stringify(base));
      applyToTournament(t, m);
      await saveLocal(t);
      return t;
    });
  }

  // 1. Clone + apply. `path` no longer stamps anything on the blob (sync is
  // row-based now, not blob-merged) — it rides along on the queue entry as a
  // stable label only (see metaPathFor above), not a coalescing key the
  // queue reads.
  const t = JSON.parse(JSON.stringify(tournamentBefore));
  applyToTournament(t, m);
  const path = metaPathFor(m);

  // 2. Persist local (UI source of truth)
  await saveLocal(t);

  // 3. Enqueue for sync
  await syncQueue.enqueue({ tournamentId: t.id, mutation: m, path });

  // 4. Kick worker (lazy require to break circular import). `deferSync`
  // batches a burst of local edits and lets the caller flush the queue itself.
  if (opts.deferSync) {
    _setSyncStatus('pending');
  } else {
    const { scheduleSync } = require('./syncWorker');
    if (isOnline()) scheduleSync();
    else _setSyncStatus('pending');
  }

  // 5. A new game or round: fetch its course weather now, while there is
  // signal, so plays-like has a forecast on the course (non-blocking).
  if (m.type === 'tournament.create') prefetchWeatherForRounds(t.rounds);
  else if (m.type === 'round.upsert' && m.isNew) prefetchWeatherForRounds([m.round]);

  return t;
}
