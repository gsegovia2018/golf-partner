-- ============================================================================
-- Smoke test for 20261108100000_official_round_lifecycle.sql — the official
-- round (setup → live → locked) and party (open → locked) machines.
--
-- Plain SQL, no pgTAP. Every check is a DO block that RAISEs on a mismatch,
-- so `psql -v ON_ERROR_STOP=1 -f this` exits non-zero on the first failure and
-- silently on success. The whole run is one transaction ending in ROLLBACK.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/official_round_lifecycle_smoke.sql
--
-- Covered: no scoring in setup; start needs a party; parties frozen once live
-- (insert, delete, renumber, member move) while a marker re-point in an open
-- party still works; an empty card cannot be attested; attestation locks a
-- party; a withdrawal settles a party; force-finalize of the last party locks
-- the round; no scoring / attesting into a locked party; no backwards round
-- move; deleting a tournament with a live round still cascades.
--
-- Ids: rounds 0000…r = …0000000000e1/e2, parties …f1/f2/f3.
-- ============================================================================

BEGIN;

-- Fixture: round e1 with parties f1 (A1, A2) and f2 (B1, B2, B3) -------------
INSERT INTO public.tournaments (id, name, kind) VALUES ('t_olc', 'Lifecycle smoke', 'official');
INSERT INTO public.tournament_roster (id, tournament_id, display_name, magic_token) VALUES
  ('00000000-0000-0000-0000-0000000000a1', 't_olc', 'A1', 'olc_a1'),
  ('00000000-0000-0000-0000-0000000000a2', 't_olc', 'A2', 'olc_a2'),
  ('00000000-0000-0000-0000-0000000000b1', 't_olc', 'B1', 'olc_b1'),
  ('00000000-0000-0000-0000-0000000000b2', 't_olc', 'B2', 'olc_b2'),
  ('00000000-0000-0000-0000-0000000000b3', 't_olc', 'B3', 'olc_b3');
INSERT INTO public.tournament_rounds (id, tournament_id, round_index) VALUES
  ('00000000-0000-0000-0000-0000000000e1', 't_olc', 0),
  ('00000000-0000-0000-0000-0000000000e2', 't_olc', 1);

-- 1) Start needs a party ------------------------------------------------------
DO $$
BEGIN
  BEGIN
    UPDATE public.tournament_rounds SET status = 'live'
     WHERE id = '00000000-0000-0000-0000-0000000000e2';
    RAISE EXCEPTION 'start without parties must be rejected';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%no parties%' THEN RAISE; END IF;
  END;
END $$;

INSERT INTO public.tournament_parties (id, round_id, tournament_id, number) VALUES
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000e1', 't_olc', 1),
  ('00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-0000000000e1', 't_olc', 2);
INSERT INTO public.tournament_party_members (party_id, roster_id, seat, marks_roster_id) VALUES
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000a1', 1, '00000000-0000-0000-0000-0000000000a2'),
  ('00000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000a2', 2, '00000000-0000-0000-0000-0000000000a1'),
  ('00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-0000000000b1', 1, '00000000-0000-0000-0000-0000000000b2'),
  ('00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-0000000000b2', 2, '00000000-0000-0000-0000-0000000000b3'),
  ('00000000-0000-0000-0000-0000000000f2', '00000000-0000-0000-0000-0000000000b3', 3, '00000000-0000-0000-0000-0000000000b1');

-- 2) No scoring while the round is in setup -----------------------------------
DO $$
BEGIN
  BEGIN
    PERFORM public.submit_score('olc_a1', '00000000-0000-0000-0000-0000000000e1', 1,
      '00000000-0000-0000-0000-0000000000a1', 'self', 4);
    RAISE EXCEPTION 'a score in setup must be rejected';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%round not live%' THEN RAISE; END IF;
  END;
END $$;

-- 3) Start; setup edits still worked, now they are frozen ----------------------
UPDATE public.tournament_rounds SET status = 'live' WHERE id = '00000000-0000-0000-0000-0000000000e1';

DO $$
DECLARE stmt text;
BEGIN
  FOREACH stmt IN ARRAY ARRAY[
    $s$INSERT INTO public.tournament_parties (round_id, tournament_id, number)
       VALUES ('00000000-0000-0000-0000-0000000000e1', 't_olc', 3)$s$,
    $s$DELETE FROM public.tournament_parties WHERE id = '00000000-0000-0000-0000-0000000000f2'$s$,
    $s$UPDATE public.tournament_parties SET number = 9 WHERE id = '00000000-0000-0000-0000-0000000000f2'$s$,
    $s$DELETE FROM public.tournament_party_members
        WHERE party_id = '00000000-0000-0000-0000-0000000000f2'
          AND roster_id = '00000000-0000-0000-0000-0000000000b3'$s$,
    $s$UPDATE public.tournament_party_members SET party_id = '00000000-0000-0000-0000-0000000000f1'
        WHERE roster_id = '00000000-0000-0000-0000-0000000000b3'$s$,
    $s$UPDATE public.tournament_rounds SET status = 'setup'
        WHERE id = '00000000-0000-0000-0000-0000000000e1'$s$
  ] LOOP
    BEGIN
      EXECUTE stmt;
      RAISE EXCEPTION 'must be rejected while live: %', stmt;
    EXCEPTION WHEN raise_exception THEN
      IF SQLERRM LIKE 'must be rejected%' THEN RAISE; END IF;
    END;
  END LOOP;
END $$;

-- A marker re-point inside an open party of a live round is the one edit left.
UPDATE public.tournament_party_members SET marks_roster_id = '00000000-0000-0000-0000-0000000000b3'
 WHERE party_id = '00000000-0000-0000-0000-0000000000f2'
   AND roster_id = '00000000-0000-0000-0000-0000000000b1';

-- 4) An empty card cannot be attested -----------------------------------------
DO $$
BEGIN
  BEGIN
    PERFORM public.attest_card('olc_a1', '00000000-0000-0000-0000-0000000000e1');
    RAISE EXCEPTION 'an empty card must not be attested';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%card is empty%' THEN RAISE; END IF;
  END;
END $$;

-- 5) Both A players score and attest → party f1 locks, round stays live -------
SELECT public.submit_score('olc_a1', '00000000-0000-0000-0000-0000000000e1', 1,
  '00000000-0000-0000-0000-0000000000a1', 'self', 4);
SELECT public.submit_score('olc_a2', '00000000-0000-0000-0000-0000000000e1', 1,
  '00000000-0000-0000-0000-0000000000a2', 'self', 5);
SELECT public.attest_card('olc_a1', '00000000-0000-0000-0000-0000000000e1');
SELECT public.attest_card('olc_a2', '00000000-0000-0000-0000-0000000000e1');

DO $$
DECLARE v_locked boolean; v_status text; v_n int;
BEGIN
  SELECT locked INTO v_locked FROM public.tournament_parties WHERE id = '00000000-0000-0000-0000-0000000000f1';
  SELECT status INTO v_status FROM public.tournament_rounds WHERE id = '00000000-0000-0000-0000-0000000000e1';
  SELECT count(*) INTO v_n FROM public.tournament_notifications
   WHERE round_id = '00000000-0000-0000-0000-0000000000e1' AND kind = 'party_locked';
  IF NOT v_locked THEN RAISE EXCEPTION 'f1 should lock after both attested'; END IF;
  IF v_status <> 'live' THEN RAISE EXCEPTION 'round should stay live, got %', v_status; END IF;
  IF v_n <> 1 THEN RAISE EXCEPTION 'expected one party_locked notification, got %', v_n; END IF;
END $$;

-- 6) No scoring into a locked party; a locked party never reopens -------------
DO $$
BEGIN
  BEGIN
    PERFORM public.submit_score('olc_a1', '00000000-0000-0000-0000-0000000000e1', 2,
      '00000000-0000-0000-0000-0000000000a1', 'self', 4);
    RAISE EXCEPTION 'a score into a locked party must be rejected';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%party locked%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE public.tournament_parties SET locked = false WHERE id = '00000000-0000-0000-0000-0000000000f1';
    RAISE EXCEPTION 'a locked party must not reopen';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%cannot be unlocked%' THEN RAISE; END IF;
  END;
  BEGIN
    UPDATE public.tournament_rounds SET status = 'locked' WHERE id = '00000000-0000-0000-0000-0000000000e1';
    RAISE EXCEPTION 'the round must not lock with f2 open';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%open parties%' THEN RAISE; END IF;
  END;
END $$;

-- 7) B1 + B2 attest, B3 withdraws → f2 settles by the withdrawal → round locks
SELECT public.submit_score('olc_b1', '00000000-0000-0000-0000-0000000000e1', 1,
  '00000000-0000-0000-0000-0000000000b1', 'self', 4);
SELECT public.submit_score('olc_b2', '00000000-0000-0000-0000-0000000000e1', 1,
  '00000000-0000-0000-0000-0000000000b2', 'self', 4);
SELECT public.attest_card('olc_b1', '00000000-0000-0000-0000-0000000000e1');
SELECT public.attest_card('olc_b2', '00000000-0000-0000-0000-0000000000e1');
UPDATE public.tournament_roster SET withdrawn = true WHERE id = '00000000-0000-0000-0000-0000000000b3';

DO $$
DECLARE v_locked boolean; v_status text;
BEGIN
  SELECT locked INTO v_locked FROM public.tournament_parties WHERE id = '00000000-0000-0000-0000-0000000000f2';
  SELECT status INTO v_status FROM public.tournament_rounds WHERE id = '00000000-0000-0000-0000-0000000000e1';
  IF NOT v_locked THEN RAISE EXCEPTION 'f2 should lock once B3 withdrew'; END IF;
  IF v_status <> 'locked' THEN RAISE EXCEPTION 'round should lock with its last party, got %', v_status; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tournament_notifications
                  WHERE round_id = '00000000-0000-0000-0000-0000000000e1' AND kind = 'round_locked') THEN
    RAISE EXCEPTION 'expected a round_locked notification';
  END IF;
END $$;

-- 8) Locked is terminal ------------------------------------------------------
DO $$
BEGIN
  BEGIN
    UPDATE public.tournament_rounds SET status = 'live' WHERE id = '00000000-0000-0000-0000-0000000000e1';
    RAISE EXCEPTION 'locked → live must be rejected';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%not allowed%' THEN RAISE; END IF;
  END;
END $$;

-- 9) Force-finalize (a direct lock, no attestations) of the last party locks
--    the round too. Round e2 gets one party f3 with A1.
INSERT INTO public.tournament_parties (id, round_id, tournament_id, number) VALUES
  ('00000000-0000-0000-0000-0000000000f3', '00000000-0000-0000-0000-0000000000e2', 't_olc', 1);
INSERT INTO public.tournament_party_members (party_id, roster_id, seat) VALUES
  ('00000000-0000-0000-0000-0000000000f3', '00000000-0000-0000-0000-0000000000a1', 1);
DO $$
BEGIN
  BEGIN
    UPDATE public.tournament_parties SET locked = true WHERE id = '00000000-0000-0000-0000-0000000000f3';
    RAISE EXCEPTION 'locking a party in setup must be rejected';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%round not live%' THEN RAISE; END IF;
  END;
END $$;
UPDATE public.tournament_rounds SET status = 'live' WHERE id = '00000000-0000-0000-0000-0000000000e2';
UPDATE public.tournament_parties SET locked = true WHERE id = '00000000-0000-0000-0000-0000000000f3';

DO $$
DECLARE v_status text;
BEGIN
  SELECT status INTO v_status FROM public.tournament_rounds WHERE id = '00000000-0000-0000-0000-0000000000e2';
  IF v_status <> 'locked' THEN RAISE EXCEPTION 'force-finalize should lock the round, got %', v_status; END IF;
  BEGIN
    PERFORM public.attest_card('olc_a1', '00000000-0000-0000-0000-0000000000e2');
    RAISE EXCEPTION 'attesting into a locked round must be rejected';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM NOT LIKE '%round not live%' THEN RAISE; END IF;
  END;
END $$;

-- 10) A tournament with a live round can still be deleted (cascade) ----------
INSERT INTO public.tournaments (id, name, kind) VALUES ('t_olc2', 'Lifecycle smoke 2', 'official');
INSERT INTO public.tournament_roster (id, tournament_id, display_name, magic_token) VALUES
  ('00000000-0000-0000-0000-0000000000c1', 't_olc2', 'C1', 'olc_c1');
INSERT INTO public.tournament_rounds (id, tournament_id, round_index) VALUES
  ('00000000-0000-0000-0000-0000000000e3', 't_olc2', 0);
INSERT INTO public.tournament_parties (id, round_id, tournament_id, number) VALUES
  ('00000000-0000-0000-0000-0000000000f4', '00000000-0000-0000-0000-0000000000e3', 't_olc2', 1);
INSERT INTO public.tournament_party_members (party_id, roster_id, seat) VALUES
  ('00000000-0000-0000-0000-0000000000f4', '00000000-0000-0000-0000-0000000000c1', 1);
UPDATE public.tournament_rounds SET status = 'live' WHERE id = '00000000-0000-0000-0000-0000000000e3';
DELETE FROM public.tournaments WHERE id = 't_olc2';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.tournament_parties WHERE id = '00000000-0000-0000-0000-0000000000f4') THEN
    RAISE EXCEPTION 'deleting the tournament should cascade its parties';
  END IF;
END $$;

ROLLBACK;
