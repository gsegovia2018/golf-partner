-- ============================================================================
-- Official tournaments: the round + party lifecycle, enforced server-side.
-- Client copy of the machine: src/store/officialRoundPhase.js.
--
--   round:  setup ──▶ live ──▶ locked        (no other move; same status = no-op)
--           setup → live needs a party; live → locked needs every party locked
--   party:  open ──▶ locked                  (only while the round is live)
--
-- Once a round is live its parties are frozen: no insert / delete, no change
-- to a party row except locking it, and member rows only take a new
-- marks_roster_id while their party is open (the admin's withdraw flow heals
-- the marker chain that way). The round locks itself when its last party
-- locks — by attestation, by a withdrawal, or by the admin's force-finalize.
-- Scores and attestations are accepted only while the round is live and the
-- party open.
--
-- Functions are redefined from their only earlier definition,
-- 20260517000001_official_tournaments.sql. Safe to re-run.
-- ============================================================================

-- 1) Round status moves -----------------------------------------------------
CREATE OR REPLACE FUNCTION public.official_round_status_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.status IS NOT DISTINCT FROM OLD.status THEN RETURN NEW; END IF;
  IF OLD.status = 'setup' AND NEW.status = 'live' THEN
    IF NOT EXISTS (SELECT 1 FROM public.tournament_parties WHERE round_id = NEW.id) THEN
      RAISE EXCEPTION 'round has no parties';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'live' AND NEW.status = 'locked' THEN
    IF EXISTS (SELECT 1 FROM public.tournament_parties
                WHERE round_id = NEW.id AND locked = false) THEN
      RAISE EXCEPTION 'round has open parties';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'round status % -> % not allowed', OLD.status, NEW.status;
END $$;

DROP TRIGGER IF EXISTS trg_official_round_status ON public.tournament_rounds;
CREATE TRIGGER trg_official_round_status
  BEFORE UPDATE OF status ON public.tournament_rounds
  FOR EACH ROW EXECUTE FUNCTION public.official_round_status_guard();

-- 2) Parties frozen once the round leaves setup ------------------------------
-- A round that is no longer visible (its tournament or itself being deleted,
-- cascading down here) lets the delete through.
CREATE OR REPLACE FUNCTION public.official_party_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_status text; v_round uuid;
BEGIN
  v_round := CASE WHEN TG_OP = 'DELETE' THEN OLD.round_id ELSE NEW.round_id END;
  SELECT r.status INTO v_status
    FROM public.tournament_rounds r
    JOIN public.tournaments t ON t.id = r.tournament_id
   WHERE r.id = v_round;
  IF v_status IS NULL THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.locked AND NOT NEW.locked THEN RAISE EXCEPTION 'party cannot be unlocked'; END IF;
    -- Locking is the one change a live round takes.
    IF NEW.locked AND NOT OLD.locked
       AND NEW.round_id = OLD.round_id AND NEW.tournament_id = OLD.tournament_id
       AND NEW.number = OLD.number THEN
      IF v_status <> 'live' THEN RAISE EXCEPTION 'round not live'; END IF;
      RETURN NEW;
    END IF;
    IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
    -- Moving a party to another round must respect both rounds.
    IF NEW.round_id <> OLD.round_id AND EXISTS (
         SELECT 1 FROM public.tournament_rounds WHERE id = OLD.round_id AND status <> 'setup') THEN
      RAISE EXCEPTION 'parties are frozen once the round has started';
    END IF;
  END IF;

  IF v_status <> 'setup' THEN
    RAISE EXCEPTION 'parties are frozen once the round has started';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;

DROP TRIGGER IF EXISTS trg_official_party_guard ON public.tournament_parties;
CREATE TRIGGER trg_official_party_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.tournament_parties
  FOR EACH ROW EXECUTE FUNCTION public.official_party_guard();

CREATE OR REPLACE FUNCTION public.official_party_member_guard()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_status text; v_locked boolean; v_party uuid;
BEGIN
  v_party := CASE WHEN TG_OP = 'DELETE' THEN OLD.party_id ELSE NEW.party_id END;
  SELECT r.status, pa.locked INTO v_status, v_locked
    FROM public.tournament_parties pa
    JOIN public.tournament_rounds r ON r.id = pa.round_id
    JOIN public.tournaments t ON t.id = r.tournament_id
   WHERE pa.id = v_party;
  IF v_status IS NULL THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW IS NOT DISTINCT FROM OLD THEN RETURN NEW; END IF;
    -- Withdraw healing: only who-marks-whom, only in an open party of a live round.
    IF v_status = 'live' AND NOT v_locked
       AND NEW.party_id = OLD.party_id AND NEW.roster_id = OLD.roster_id
       AND NEW.seat = OLD.seat AND NEW.pair_id IS NOT DISTINCT FROM OLD.pair_id THEN
      RETURN NEW;
    END IF;
    IF NEW.party_id <> OLD.party_id AND EXISTS (
         SELECT 1 FROM public.tournament_parties pa
           JOIN public.tournament_rounds r ON r.id = pa.round_id
          WHERE pa.id = OLD.party_id AND r.status <> 'setup') THEN
      RAISE EXCEPTION 'parties are frozen once the round has started';
    END IF;
  END IF;

  IF v_status <> 'setup' THEN
    RAISE EXCEPTION 'parties are frozen once the round has started';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;

DROP TRIGGER IF EXISTS trg_official_party_member_guard ON public.tournament_party_members;
CREATE TRIGGER trg_official_party_member_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.tournament_party_members
  FOR EACH ROW EXECUTE FUNCTION public.official_party_member_guard();

-- 3) A party locks when no active member is left to attest -------------------
-- Shared by the attestation trigger and the withdrawal trigger. Locks the
-- party row first so concurrent attestations serialize (see the original
-- on_attestation); an already-locked party is left alone.
CREATE OR REPLACE FUNCTION public.official_settle_party(p_party uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_locked boolean; v_round uuid; v_status text; v_open int;
BEGIN
  SELECT locked, round_id INTO v_locked, v_round
    FROM public.tournament_parties WHERE id = p_party FOR UPDATE;
  IF v_locked IS NULL OR v_locked THEN RETURN; END IF;
  SELECT status INTO v_status FROM public.tournament_rounds WHERE id = v_round;
  IF v_status <> 'live' THEN RETURN; END IF;

  SELECT count(*) INTO v_open
    FROM public.tournament_party_members pm
    JOIN public.tournament_roster ro ON ro.id = pm.roster_id
   WHERE pm.party_id = p_party AND ro.withdrawn = false
     AND NOT EXISTS (SELECT 1 FROM public.tournament_attestations a
                      WHERE a.round_id = v_round AND a.roster_id = pm.roster_id);
  IF v_open > 0 THEN RETURN; END IF;

  UPDATE public.tournament_parties SET locked = true WHERE id = p_party;
END $$;

-- Internal: reached only from the triggers below, never as an RPC.
REVOKE EXECUTE ON FUNCTION public.official_settle_party(uuid) FROM PUBLIC, anon, authenticated;

-- The attestation trigger now only settles the party; notifications and the
-- round lock moved to the party's own AFTER UPDATE trigger below.
CREATE OR REPLACE FUNCTION public.on_attestation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_party uuid;
BEGIN
  SELECT pm.party_id INTO v_party
    FROM public.tournament_party_members pm
    JOIN public.tournament_parties pa ON pa.id = pm.party_id
   WHERE pm.roster_id = NEW.roster_id AND pa.round_id = NEW.round_id;
  IF v_party IS NULL THEN RETURN NEW; END IF;
  PERFORM public.official_settle_party(v_party);
  RETURN NEW;
END $$;

-- trg_on_attestation (AFTER INSERT ON tournament_attestations) keeps pointing
-- at on_attestation(); re-created for re-runs on a fresh database.
DROP TRIGGER IF EXISTS trg_on_attestation ON public.tournament_attestations;
CREATE TRIGGER trg_on_attestation
  AFTER INSERT ON public.tournament_attestations
  FOR EACH ROW EXECUTE FUNCTION public.on_attestation();

-- Withdrawing the last player who had not attested settles the party too.
CREATE OR REPLACE FUNCTION public.official_on_withdraw()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_party uuid;
BEGIN
  IF NOT NEW.withdrawn OR OLD.withdrawn THEN RETURN NEW; END IF;
  FOR v_party IN
    SELECT pm.party_id
      FROM public.tournament_party_members pm
      JOIN public.tournament_parties pa ON pa.id = pm.party_id
      JOIN public.tournament_rounds r ON r.id = pa.round_id
     WHERE pm.roster_id = NEW.id AND r.status = 'live' AND pa.locked = false
  LOOP
    PERFORM public.official_settle_party(v_party);
  END LOOP;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_official_on_withdraw ON public.tournament_roster;
CREATE TRIGGER trg_official_on_withdraw
  AFTER UPDATE OF withdrawn ON public.tournament_roster
  FOR EACH ROW EXECUTE FUNCTION public.official_on_withdraw();

-- 4) Party locked → notify, and lock the round when it was the last one -------
-- Fires for every lock: attestation, withdrawal and force-finalize alike.
CREATE OR REPLACE FUNCTION public.official_on_party_locked()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_round_status text; v_round_open int;
BEGIN
  IF NOT NEW.locked OR OLD.locked THEN RETURN NEW; END IF;
  INSERT INTO public.tournament_notifications (tournament_id, round_id, kind, body)
  VALUES (NEW.tournament_id, NEW.round_id, 'party_locked',
          'A party finished and locked its scores.');

  -- Lock the round row so two parties locking concurrently cannot both
  -- skip the round lock.
  SELECT status INTO v_round_status
    FROM public.tournament_rounds WHERE id = NEW.round_id FOR UPDATE;
  IF v_round_status IS DISTINCT FROM 'live' THEN RETURN NEW; END IF;

  SELECT count(*) INTO v_round_open
    FROM public.tournament_parties WHERE round_id = NEW.round_id AND locked = false;
  IF v_round_open = 0 THEN
    UPDATE public.tournament_rounds SET status = 'locked' WHERE id = NEW.round_id;
    INSERT INTO public.tournament_notifications (tournament_id, round_id, kind, body)
    VALUES (NEW.tournament_id, NEW.round_id, 'round_locked', 'A round is complete.');
  END IF;
  RETURN NEW;
END $$;

DROP TRIGGER IF EXISTS trg_official_on_party_locked ON public.tournament_parties;
CREATE TRIGGER trg_official_on_party_locked
  AFTER UPDATE OF locked ON public.tournament_parties
  FOR EACH ROW EXECUTE FUNCTION public.official_on_party_locked();

-- 5) Scoring RPCs: live round, open party ------------------------------------
-- The party row is locked while reading it so a concurrent lock either waits
-- for this write or is seen by it.
CREATE OR REPLACE FUNCTION public.submit_score(
  p_token text, p_round_id uuid, p_hole int,
  p_subject uuid, p_source text, p_strokes int)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_roster uuid; v_party uuid; v_locked boolean; v_markee uuid; v_status text;
BEGIN
  SELECT id INTO v_roster FROM public.tournament_roster WHERE magic_token = p_token;
  IF v_roster IS NULL THEN RAISE EXCEPTION 'invalid token'; END IF;
  SELECT pm.party_id, pa.locked, pm.marks_roster_id
    INTO v_party, v_locked, v_markee
    FROM public.tournament_party_members pm
    JOIN public.tournament_parties pa ON pa.id = pm.party_id
   WHERE pm.roster_id = v_roster AND pa.round_id = p_round_id
   FOR SHARE OF pa;
  IF v_party IS NULL THEN RAISE EXCEPTION 'not in this round'; END IF;
  SELECT status INTO v_status FROM public.tournament_rounds WHERE id = p_round_id;
  IF v_status IS DISTINCT FROM 'live' THEN RAISE EXCEPTION 'round not live'; END IF;
  IF v_locked THEN RAISE EXCEPTION 'party locked'; END IF;
  IF p_source NOT IN ('self','marker') THEN RAISE EXCEPTION 'bad source'; END IF;
  IF p_hole IS NULL OR p_hole < 1 OR p_hole > 18 THEN
    RAISE EXCEPTION 'hole out of range'; END IF;
  IF p_strokes IS NOT NULL AND (p_strokes < 1 OR p_strokes > 20) THEN
    RAISE EXCEPTION 'strokes out of range'; END IF;
  IF p_source = 'self' AND p_subject <> v_roster THEN
    RAISE EXCEPTION 'self score must be your own'; END IF;
  IF p_source = 'marker' AND v_markee IS NULL THEN
    RAISE EXCEPTION 'no markee assigned'; END IF;
  IF p_source = 'marker' AND p_subject <> v_markee THEN
    RAISE EXCEPTION 'marker score must be your markee'; END IF;

  INSERT INTO public.tournament_scores
    (round_id, hole, subject_roster_id, source, author_roster_id, strokes, updated_at)
  VALUES (p_round_id, p_hole, p_subject, p_source, v_roster, p_strokes, now())
  ON CONFLICT (round_id, hole, subject_roster_id, source)
  DO UPDATE SET strokes = excluded.strokes,
                author_roster_id = excluded.author_roster_id,
                updated_at = now();
  INSERT INTO public.tournament_score_audit
    (round_id, hole, subject_roster_id, source, strokes, author_roster_id)
  VALUES (p_round_id, p_hole, p_subject, p_source, p_strokes, v_roster);
END $$;

-- Attest the caller's own card. Allowed only in a live round and an open
-- party, on a card that has at least one score (an empty card would lock the
-- party with nothing on it), and when none of the caller's holes are in
-- discrepancy (both entries present and unequal).
CREATE OR REPLACE FUNCTION public.attest_card(p_token text, p_round_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_roster uuid; v_conflicts int; v_party uuid; v_locked boolean; v_status text;
BEGIN
  SELECT id INTO v_roster FROM public.tournament_roster WHERE magic_token = p_token;
  IF v_roster IS NULL THEN RAISE EXCEPTION 'invalid token'; END IF;
  SELECT pm.party_id, pa.locked INTO v_party, v_locked
    FROM public.tournament_party_members pm
    JOIN public.tournament_parties pa ON pa.id = pm.party_id
   WHERE pm.roster_id = v_roster AND pa.round_id = p_round_id
   FOR UPDATE OF pa;  -- not SHARE: the attestation trigger locks this row for update
  IF v_party IS NULL THEN RAISE EXCEPTION 'not in this round'; END IF;
  SELECT status INTO v_status FROM public.tournament_rounds WHERE id = p_round_id;
  IF v_status IS DISTINCT FROM 'live' THEN RAISE EXCEPTION 'round not live'; END IF;
  IF v_locked THEN RAISE EXCEPTION 'party locked'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tournament_scores
                  WHERE round_id = p_round_id AND subject_roster_id = v_roster
                    AND strokes IS NOT NULL) THEN
    RAISE EXCEPTION 'card is empty';
  END IF;
  SELECT count(*) INTO v_conflicts FROM (
    SELECT hole FROM public.tournament_scores
     WHERE round_id = p_round_id AND subject_roster_id = v_roster
     GROUP BY hole
    HAVING count(*) FILTER (WHERE source='self')   = 1
       AND count(*) FILTER (WHERE source='marker') = 1
       AND max(strokes) FILTER (WHERE source='self')
         <> max(strokes) FILTER (WHERE source='marker')
  ) c;
  IF v_conflicts > 0 THEN RAISE EXCEPTION 'resolve discrepancies first'; END IF;
  INSERT INTO public.tournament_attestations (round_id, roster_id)
  VALUES (p_round_id, v_roster) ON CONFLICT DO NOTHING;
END $$;

-- 6) Round state carries the party's lock, so the phone can stop scoring -----
CREATE OR REPLACE FUNCTION public.get_round_state(p_token text, p_round_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_roster uuid; v_party uuid; v_party_locked boolean;
BEGIN
  SELECT id INTO v_roster FROM public.tournament_roster WHERE magic_token = p_token;
  IF v_roster IS NULL THEN RAISE EXCEPTION 'invalid token'; END IF;
  SELECT pm.party_id, pa.locked INTO v_party, v_party_locked
    FROM public.tournament_party_members pm
    JOIN public.tournament_parties pa ON pa.id = pm.party_id
   WHERE pm.roster_id = v_roster AND pa.round_id = p_round_id;
  IF v_party IS NULL THEN RAISE EXCEPTION 'not in this round'; END IF;
  RETURN jsonb_build_object(
    'party_id', v_party,
    'party_locked', v_party_locked,
    'my_roster_id', v_roster,
    'round', (SELECT to_jsonb(r) FROM public.tournament_rounds r WHERE r.id = p_round_id),
    'members', (SELECT jsonb_agg(jsonb_build_object(
                  'roster_id', pm.roster_id, 'seat', pm.seat,
                  'marks_roster_id', pm.marks_roster_id, 'pair_id', pm.pair_id,
                  'display_name', ro.display_name, 'handicap', ro.handicap,
                  'withdrawn', ro.withdrawn) ORDER BY pm.seat)
                FROM public.tournament_party_members pm
                JOIN public.tournament_roster ro ON ro.id = pm.roster_id
               WHERE pm.party_id = v_party),
    'scores', (SELECT COALESCE(jsonb_agg(jsonb_build_object(
                  'hole', s.hole, 'subject_roster_id', s.subject_roster_id,
                  'source', s.source, 'strokes', s.strokes)), '[]'::jsonb)
                FROM public.tournament_scores s
                WHERE s.round_id = p_round_id
                  AND s.subject_roster_id IN (
                    SELECT roster_id FROM public.tournament_party_members WHERE party_id = v_party)),
    'attestations', (SELECT COALESCE(jsonb_agg(a.roster_id), '[]'::jsonb)
                FROM public.tournament_attestations a
               WHERE a.round_id = p_round_id
                 AND a.roster_id IN (
                   SELECT roster_id FROM public.tournament_party_members WHERE party_id = v_party)));
END $$;

-- 7) Heal rounds the old force-finalize left live with every party locked -----
UPDATE public.tournament_rounds r
   SET status = 'locked'
 WHERE r.status = 'live'
   AND EXISTS (SELECT 1 FROM public.tournament_parties p WHERE p.round_id = r.id)
   AND NOT EXISTS (SELECT 1 FROM public.tournament_parties p
                    WHERE p.round_id = r.id AND p.locked = false);
