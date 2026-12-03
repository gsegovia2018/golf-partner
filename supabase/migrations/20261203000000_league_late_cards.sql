-- ============================================================================
-- League late cards: after a month closes, its cards can still come in for
-- the rest of the next month, and count once an admin approves them.
-- Builds on every earlier *league* migration, last 20261126000001_league_join_gate.sql:
-- each function below starts from its newest body (named above it). Idempotent;
-- safe to re-run.
-- ============================================================================
--
-- WHY
-- ---
-- A month closes at the end of the 3rd day of the next month, Madrid time
-- (R12, 20261016000000). Players kept missing it: a card played on the 30th
-- and forgotten, a round played in the app that nobody announced, a card
-- whose 8 hours ran out. The league owner decided:
--   L1  From the month's close until the end of the next month (the "late
--       window"), a member may post a card for the PREVIOUS month only: a
--       "late card". Two months back stays closed.
--   L2  A late card counts in the standings only once an admin approves it.
--       An admin voiding it is the rejection: void_kind 'admin', so the month
--       stays used (R15b).
--   L3  Three ways in, all marked late (league_cards.late_at = now()):
--         a) an off-app card added by hand (add_unannounced_league_card), then
--            its photo (attach_league_proof);
--         b) a finished game played in the app that was never a league card
--            (new: add_late_app_league_card);
--         c) the caller's own 'missed' card of that month, or a live one past
--            its post_by (submit_league_card: no 'post_deadline_passed' in
--            the late window).
--   L4  Everything else on a closed month stays closed: announce, reschedule,
--       withdraw, markers, QR, partner confirmation, reopen
--       (league_assert_month_open is unchanged). Approve, void and the proof
--       photo accept the late window for a late card only.
--   L5  The league's active admins (not the actor) are told when a card first
--       becomes late: notification type 'league_card_late' (not again when
--       a late card is corrected; its late_at stays the first one).
--   L6  A late card waiting for approval stays approvable and rejectable for
--       the rest of the season, after its late window ends too.
--   L7  Approving a late card still 'submitted' confirms it: confirmation
--       'admin' ("approved by an admin"), logged as 'confirmed' (how
--       'admin_approval') then 'approved'.
--   L8  A member who joined after the end of the late month can't post a
--       late card for it ('joined_after_month').
--
-- 1) league_cards.late_at timestamptz (NULL = not late); confirmation 'admin'.
-- 2) league_month_late_open(month): month = the month before the current
--    Madrid month AND now() >= league_month_closes_at(month).
--    league_assert_month_open_or_late(month): the late paths' check
--    ('month_closed' otherwise, as before). league_assert_joined_by(league,
--    user, month): L8. Internal.
-- 3) notify_league_admins: notify_league_members for the active admins only.
-- 4) submit_league_card, add_unannounced_league_card (L3a, L3c),
--    add_late_app_league_card (L3b).
-- 5) approve_league_card / void_league_card / attach_league_proof (L2, L4, L6, L7);
--    league_confirm_card: no 'league_card_confirmed' for a late card not yet
--    approved (it doesn't count yet).
-- 6) league_board_payload (public and pending boards) leaves out a late card
--    until it is approved. Members read league_cards with select *, so the
--    client sees late_at with no reader change.
-- ============================================================================

-- 1) Column ---------------------------------------------------------------------------

ALTER TABLE public.league_cards ADD COLUMN IF NOT EXISTS late_at timestamptz;

-- L7: 'admin', a late card confirmed by its approval (20261013000000's list plus it).
ALTER TABLE public.league_cards DROP CONSTRAINT IF EXISTS league_cards_confirmation_check;
ALTER TABLE public.league_cards ADD CONSTRAINT league_cards_confirmation_check
  CHECK (confirmation IN ('partner','qr','photo','official','marker','admin'));

-- 2) Helpers (internal) -----------------------------------------------------------------

-- L1: is p_month closed but still taking late cards?
CREATE OR REPLACE FUNCTION public.league_month_late_open(p_month date)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT p_month IS NOT NULL
     AND date_trunc('month', p_month::timestamp)::date
         = (public.league_month_of(now()) - interval '1 month')::date
     AND now() >= public.league_month_closes_at(p_month);
$$;

-- The late paths' month check: open, or in its late window.
CREATE OR REPLACE FUNCTION public.league_assert_month_open_or_late(p_month date)
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
  IF NOT public.league_month_late_open(p_month) THEN
    PERFORM public.league_assert_month_open(p_month);
  END IF;
END;
$$;

-- L8: a late card for p_month needs a member who joined by the end of that
-- month (Madrid).
CREATE OR REPLACE FUNCTION public.league_assert_joined_by(p_league uuid, p_user uuid, p_month date)
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path = public
AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.league_members
              WHERE league_id = p_league AND user_id = p_user
                AND joined_at >= (date_trunc('month', p_month::timestamp) + interval '1 month')
                                 AT TIME ZONE 'Europe/Madrid') THEN
    RAISE EXCEPTION 'You joined the league after %.', to_char(p_month, 'FMMonth')
      USING ERRCODE = 'P0001', HINT = 'joined_after_month';
  END IF;
END;
$$;

-- L5: notify_league_members (20261004000000) for the league's active admins only.
CREATE OR REPLACE FUNCTION public.notify_league_admins(
  p_league uuid, p_actor uuid, p_type text, p_entity uuid, p_data jsonb
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_data jsonb;
BEGIN
  SELECT COALESCE(p_data, '{}'::jsonb) || jsonb_build_object(
           'league_id',   l.id,
           'league_name', l.name,
           'actor_name',  public.league_user_name(p_actor))
    INTO v_data
    FROM public.leagues l WHERE l.id = p_league;

  INSERT INTO public.notifications (user_id, type, actor_id, entity_id, data)
  SELECT m.user_id, p_type, p_actor, p_entity, v_data
    FROM public.league_members m
   WHERE m.league_id = p_league AND m.role = 'admin'
     AND m.joined_at IS NOT NULL AND m.left_at IS NULL
     AND m.user_id IS DISTINCT FROM p_actor;
END;
$$;

DO $$
DECLARE
  v_sig text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.league_month_late_open(date)',
    'public.league_assert_month_open_or_late(date)',
    'public.league_assert_joined_by(uuid, uuid, date)',
    'public.notify_league_admins(uuid, uuid, text, uuid, jsonb)'
  ] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', v_sig);
  END LOOP;
END $$;

-- 4) The late paths ----------------------------------------------------------------------
-- Same signatures (CREATE OR REPLACE keeps their grants).

-- Body of 20261020000000_league_medal_play.sql plus late cards (L3c): in the
-- previous month's late window the caller's own missed card (or live card past
-- post_by), or a late card already in, is posted with no deadline refusal and
-- marked late; the admins are told.
CREATE OR REPLACE FUNCTION public.submit_league_card(
  p_card uuid, p_holes jsonb, p_gross int, p_points int, p_playing_handicap int,
  p_played_on date
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid      uuid := auth.uid();
  v_c        public.league_cards%ROWTYPE;
  v_new      public.league_cards%ROWTYPE;
  v_holes    jsonb;
  v_first    timestamptz;
  v_fin      timestamptz;
  v_raw      jsonb;
  v_not      boolean;
  v_course   jsonb;
  v_lib      jsonb;
  v_verified boolean;
  v_bad      int[];
  v_score    jsonb;
  v_ph       int;
  v_diff     numeric;
  v_net      numeric;
  v_to_par   int;
  v_late     boolean;
BEGIN
  SELECT * INTO v_c FROM public.league_cards WHERE id = p_card FOR UPDATE;
  IF NOT FOUND OR v_c.user_id IS DISTINCT FROM v_uid
     OR NOT public.league_is_member(v_c.league_id, v_uid) THEN
    RAISE EXCEPTION 'Card not found.' USING ERRCODE = 'P0001';
  END IF;
  IF v_c.status NOT IN ('announced','playing','submitted','missed') THEN
    RAISE EXCEPTION 'This card can no longer be changed.' USING ERRCODE = 'P0001';
  END IF;
  PERFORM public.league_assert_open(v_c.league_id);
  -- L3c: a closed month in its late window takes a card that wasn't posted in
  -- time (or a late card being corrected); anything else there stays closed.
  v_late := COALESCE(public.league_month_late_open(v_c.month)
                     AND (v_c.late_at IS NOT NULL
                          OR v_c.status = 'missed'
                          OR (v_c.status IN ('announced','playing') AND v_c.post_by < now())),
                     false);
  IF NOT v_late THEN
    PERFORM public.league_assert_month_open(v_c.month);
  ELSE
    -- L8: not for a month that ended before I joined.
    PERFORM public.league_assert_joined_by(v_c.league_id, v_uid, v_c.month);
  END IF;
  -- R16: an app card is the caller's own player of the game.
  IF v_c.source = 'app' THEN
    PERFORM public.league_assert_own_player(v_c.tournament_id, v_c.player_id, v_uid);
  END IF;
  -- R11: past post_by, the resubmission a marker's return allows is once per card.
  IF v_c.status = 'submitted' AND v_c.returned_at IS NOT NULL AND v_c.returned_resubmits >= 1
     AND v_c.post_by IS NOT NULL AND now() > v_c.post_by THEN
    RAISE EXCEPTION 'You already corrected this card once after a marker sent it back, and the 8 hours to post it are over.'
      USING ERRCODE = 'P0001', HINT = 'resubmit_used';
  END IF;

  IF v_c.source = 'offapp' AND v_c.status = 'announced' AND v_c.tee_time IS NOT NULL THEN
    IF now() < v_c.tee_time THEN
      RAISE EXCEPTION 'You can post this card once your tee time has passed.'
        USING ERRCODE = 'P0001', HINT = 'before_tee_time';
    END IF;
    -- R8: a round takes at least 3 hours.
    IF now() < v_c.tee_time + interval '3 hours' THEN
      RAISE EXCEPTION 'You can post this card from 3 hours after your tee time.'
        USING ERRCODE = 'P0001', HINT = 'too_early';
    END IF;
  END IF;

  -- L3c: a late card has no post deadline (an admin approves it instead).
  IF NOT v_late AND (v_c.status = 'missed'
     OR (v_c.post_by IS NOT NULL AND now() > v_c.post_by
         -- R11: past post_by only the one resubmission a marker's return
         -- allows, within 24 h of the return.
         AND (v_c.status <> 'submitted' OR v_c.returned_at IS NULL
              OR now() > v_c.returned_at + interval '24 hours'))) THEN
    IF v_c.source = 'app' AND v_c.status <> 'submitted'
       AND now() <= v_c.post_by + interval '24 hours' THEN
      SELECT body -> 'finishedAt' INTO v_raw FROM public.game_rounds
       WHERE tournament_id = v_c.tournament_id AND id = v_c.round_id;
      v_fin := CASE jsonb_typeof(v_raw)
                 WHEN 'string' THEN (v_raw #>> '{}')::timestamptz
                 WHEN 'number' THEN to_timestamp((v_raw #>> '{}')::double precision / 1000)
                 ELSE NULL END;
    END IF;
    IF v_fin IS NULL OR v_c.post_by IS NULL OR v_fin > v_c.post_by
       OR v_fin < COALESCE(v_c.first_shot_at, v_c.announced_at) THEN
      RAISE EXCEPTION 'The 8 hours to post this card are over.'
        USING ERRCODE = 'P0001', HINT = 'post_deadline_passed';
    END IF;
  END IF;

  IF p_played_on IS NOT NULL AND date_trunc('month', p_played_on)::date <> v_c.month THEN
    RAISE EXCEPTION 'This is your % card, but the date is in %. Check the date.',
      to_char(v_c.month, 'FMMonth'), to_char(p_played_on, 'FMMonth')
      USING ERRCODE = 'P0001', HINT = 'month_mismatch';
  END IF;

  v_holes := public.league_card_holes(p_holes);

  -- No scramble card, even one announced before this rule.
  IF v_c.source = 'app' THEN
    PERFORM public.league_assert_not_scramble(
      public.league_round_scoring_mode(v_c.tournament_id, v_c.round_id));
  END IF;

  -- R4: the library tee when the course is a library course. An app card from
  -- an older build with no slope/rating gets the game round's tee first.
  v_course := public.league_rated_course(v_c.course, v_c.source, v_c.tournament_id,
                                         v_c.round_id, v_c.player_id);
  v_lib := public.league_library_course(v_course, v_c.source, v_c.tournament_id,
                                        v_c.round_id, v_c.player_id, v_c.user_id);
  IF v_lib ->> 'status' = 'unknown_tee' THEN
    RAISE EXCEPTION 'That tee isn''t one of this course''s tees in the course library. Pick one of its tees.'
      USING ERRCODE = 'P0001', HINT = 'unknown_tee';
  END IF;
  v_verified := v_lib ->> 'status' = 'verified';
  v_course := CASE WHEN v_verified THEN v_lib -> 'course' ELSE v_course END;
  IF v_lib ->> 'status' = 'unrated' OR NOT public.league_course_rated(v_course) THEN
    RAISE EXCEPTION 'This tee has no slope and course rating, so it can''t count for the league.'
      USING ERRCODE = 'P0001', HINT = 'unrated_tee';
  END IF;

  -- R5: an app card is the game's card.
  IF v_c.source = 'app' THEN
    SELECT array_agg(g.n ORDER BY g.n) INTO v_bad
      FROM generate_series(1, 18) AS g(n)
      LEFT JOIN public.game_scores s
        ON s.tournament_id = v_c.tournament_id AND s.round_id = v_c.round_id
       AND s.player_id = v_c.player_id AND s.hole = g.n
     WHERE s.strokes IS DISTINCT FROM (v_holes ->> g.n::text)::int;
    IF v_bad IS NOT NULL THEN
      RAISE EXCEPTION 'This card doesn''t match your scores in the game on hole%: %. Wait for every hole to sync, or fix it in the scorecard.',
        CASE WHEN cardinality(v_bad) = 1 THEN '' ELSE 's' END, array_to_string(v_bad, ', ')
        USING ERRCODE = 'P0001', HINT = 'holes_mismatch';
    END IF;
  END IF;

  -- R3: the server's score; the client's p_gross / p_points / p_playing_handicap are ignored.
  v_score := public.league_card_score(v_holes, v_course, v_c.league_handicap);
  IF v_score IS NULL THEN
    RAISE EXCEPTION 'Every hole of a league card needs a score, a par and a stroke index.'
      USING ERRCODE = 'P0001', HINT = 'incomplete_card';
  END IF;
  PERFORM public.league_assert_plausible_course(v_course);
  v_ph   := (v_score ->> 'playing_handicap')::int;
  v_diff := public.league_card_differential(v_holes, v_course, v_ph);
  v_net  := public.league_net_differential(v_diff, v_c.league_handicap);
  -- The ranking value of a medal league (NULL for Stableford).
  v_to_par := public.league_card_to_par(v_score,
                (SELECT format FROM public.leagues WHERE id = v_c.league_id));

  v_first := v_c.first_shot_at;
  IF v_c.source = 'app' THEN
    IF v_first IS NULL THEN
      SELECT body -> 'startedAt' INTO v_raw FROM public.game_rounds
       WHERE tournament_id = v_c.tournament_id AND id = v_c.round_id;
      v_first := CASE jsonb_typeof(v_raw)
                   WHEN 'string' THEN (v_raw #>> '{}')::timestamptz
                   WHEN 'number' THEN to_timestamp((v_raw #>> '{}')::double precision / 1000)
                   ELSE NULL END;
    END IF;
    v_not := v_c.announced_at IS NULL OR v_first IS NULL OR v_first < v_c.announced_at;
  ELSE
    -- The same 15 minutes of slack announce allowed on the first tee.
    v_not := v_c.announced_at IS NULL OR v_c.tee_time IS NULL
             OR v_c.tee_time < v_c.announced_at - interval '15 minutes';
  END IF;

  UPDATE public.league_marker_tokens SET expires_at = LEAST(expires_at, now())
   WHERE card_id = p_card AND used_at IS NULL;

  UPDATE public.league_cards
     SET holes = v_holes, gross = (v_score ->> 'gross')::int,
         points = (v_score ->> 'points')::int, playing_handicap = v_ph,
         to_par = v_to_par,
         course = v_course, tee_verified = v_verified,
         differential = v_diff, net_differential = v_net,
         -- An announced off-app card was played on its tee day.
         played_on = CASE WHEN v_c.source = 'offapp' AND v_c.tee_time IS NOT NULL
                               AND v_c.announced_at IS NOT NULL
                          THEN (v_c.tee_time AT TIME ZONE 'Europe/Madrid')::date
                          ELSE COALESCE(p_played_on, played_on) END,
         first_shot_at = v_first, not_announced = v_not,
         approved_by = NULL, approved_at = NULL, returned_at = NULL,
         returned_resubmits = returned_resubmits
                              + CASE WHEN v_c.status = 'submitted' AND v_c.returned_at IS NOT NULL THEN 1 ELSE 0 END,
         marker_user_id = NULL, marker_name = NULL,
         marker_requested_at = NULL, marker_reminded_at = NULL,
         -- L5: a correction keeps the first late_at.
         late_at = CASE WHEN v_late AND v_c.late_at IS NULL THEN now() ELSE late_at END,
         status = 'submitted', updated_at = now()
   WHERE id = p_card
  RETURNING * INTO v_new;

  PERFORM public.league_card_log(p_card, 'submitted', v_uid, NULL, NULL, NULL,
    jsonb_build_object('points', (v_score ->> 'points')::int, 'gross', (v_score ->> 'gross')::int,
                       'to_par', v_to_par,
                       'tee_verified', v_verified, 'not_announced', v_not,
                       'resubmit', v_c.status = 'submitted',
                       'after_return', v_c.status = 'submitted' AND v_c.returned_at IS NOT NULL,
                       'late', v_late));

  -- L5: the admins approve (or void) a late card; told once, when it first
  -- becomes late (not on a correction).
  IF v_late AND v_c.late_at IS NULL THEN
    PERFORM public.notify_league_admins(v_new.league_id, v_uid, 'league_card_late', p_card,
      public.league_card_notice(v_new) || jsonb_build_object('late_at', v_new.late_at));
  END IF;

  RETURN jsonb_build_object('id', p_card, 'status', 'submitted',
                            'not_announced', v_not, 'first_shot_at', v_first,
                            'gross', (v_score ->> 'gross')::int,
                            'points', (v_score ->> 'points')::int,
                            'to_par', v_to_par,
                            'playing_handicap', v_ph,
                            'tee_verified', v_verified,
                            'differential', v_diff,
                            'net_differential', v_net,
                            'late_at', v_new.late_at);
END;
$$;

-- Body of 20261020000000_league_medal_play.sql plus late cards (L3a): a card
-- for the previous month in its late window is marked late and the admins are told.
CREATE OR REPLACE FUNCTION public.add_unannounced_league_card(
  p_league uuid, p_course jsonb, p_tee_time timestamptz, p_played_on date,
  p_holes jsonb, p_gross int, p_points int, p_playing_handicap int
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid      uuid := auth.uid();
  v_month    date;
  v_holes    jsonb;
  v_hcp      numeric(4,1);
  v_id       uuid;
  v_s0       date;
  v_s1       date;
  v_course   jsonb;
  v_lib      jsonb;
  v_verified boolean;
  v_score    jsonb;
  v_ph       int;
  v_diff     numeric;
  v_to_par   int;
  v_late     boolean;
  v_new      public.league_cards%ROWTYPE;
BEGIN
  IF NOT public.league_is_member(p_league, v_uid) THEN
    RAISE EXCEPTION 'You are not in this league.' USING ERRCODE = '42501';
  END IF;
  PERFORM public.league_assert_open(p_league);
  IF p_course IS NULL OR jsonb_typeof(p_course) <> 'object'
     OR NULLIF(btrim(COALESCE(p_course ->> 'name', '')), '') IS NULL THEN
    RAISE EXCEPTION 'Pick the course you played.' USING ERRCODE = 'P0001';
  END IF;
  IF p_tee_time IS NULL AND p_played_on IS NULL THEN
    RAISE EXCEPTION 'When did you play?' USING ERRCODE = 'P0001';
  END IF;
  v_month := CASE WHEN p_tee_time IS NOT NULL THEN public.league_month_of(p_tee_time)
                  ELSE date_trunc('month', p_played_on)::date END;
  IF p_played_on IS NOT NULL AND date_trunc('month', p_played_on)::date <> v_month THEN
    RAISE EXCEPTION 'The tee time is in % but the date is in %. Check the date.',
      to_char(v_month, 'FMMonth'), to_char(p_played_on, 'FMMonth')
      USING ERRCODE = 'P0001', HINT = 'month_mismatch';
  END IF;
  -- L3a: an open month, or the previous one in its late window (a late card).
  v_late := public.league_month_late_open(v_month);
  PERFORM public.league_assert_month_open_or_late(v_month);
  IF v_late THEN
    -- L8: not for a month that ended before I joined.
    PERFORM public.league_assert_joined_by(p_league, v_uid, v_month);
  END IF;

  SELECT season_start, season_end INTO v_s0, v_s1 FROM public.leagues WHERE id = p_league;
  IF COALESCE(p_played_on, (p_tee_time AT TIME ZONE 'Europe/Madrid')::date) NOT BETWEEN v_s0 AND v_s1 THEN
    RAISE EXCEPTION 'That date is outside the season (% to %).', v_s0, v_s1
      USING ERRCODE = 'P0001', HINT = 'outside_season';
  END IF;

  v_holes := public.league_card_holes(p_holes);

  v_lib := public.league_library_course(p_course, 'offapp', NULL, NULL, NULL, v_uid);
  IF v_lib ->> 'status' = 'unknown_tee' THEN
    RAISE EXCEPTION 'That tee isn''t one of this course''s tees in the course library. Pick one of its tees.'
      USING ERRCODE = 'P0001', HINT = 'unknown_tee';
  END IF;
  v_verified := v_lib ->> 'status' = 'verified';
  v_course := CASE WHEN v_verified THEN v_lib -> 'course' ELSE p_course END;
  IF v_lib ->> 'status' = 'unrated' OR NOT public.league_course_rated(v_course) THEN
    RAISE EXCEPTION 'This tee has no slope and course rating, so it can''t count for the league.'
      USING ERRCODE = 'P0001', HINT = 'unrated_tee';
  END IF;

  IF EXISTS (SELECT 1 FROM public.league_cards
              WHERE league_id = p_league AND user_id = v_uid
                AND month = v_month AND public.league_takes_month(status, void_kind)) THEN
    RAISE EXCEPTION 'You already have your % card.', to_char(v_month, 'FMMonth')
      USING ERRCODE = 'P0001', HINT = 'card_exists';
  END IF;

  SELECT league_handicap INTO v_hcp FROM public.league_members
   WHERE league_id = p_league AND user_id = v_uid;

  v_score := public.league_card_score(v_holes, v_course, v_hcp);
  IF v_score IS NULL THEN
    RAISE EXCEPTION 'Every hole of a league card needs a score, a par and a stroke index.'
      USING ERRCODE = 'P0001', HINT = 'incomplete_card';
  END IF;
  PERFORM public.league_assert_plausible_course(v_course);
  v_ph   := (v_score ->> 'playing_handicap')::int;
  v_diff := public.league_card_differential(v_holes, v_course, v_ph);
  -- The ranking value of a medal league (NULL for Stableford).
  v_to_par := public.league_card_to_par(v_score,
                (SELECT format FROM public.leagues WHERE id = p_league));

  BEGIN
    INSERT INTO public.league_cards
      (league_id, user_id, month, source, status, course, tee_time, played_on,
       announced_at, not_announced, league_handicap, playing_handicap,
       holes, gross, points, differential, net_differential, tee_verified, to_par, late_at)
    VALUES
      (p_league, v_uid, v_month, 'offapp', 'submitted', v_course, p_tee_time,
       COALESCE(p_played_on, (p_tee_time AT TIME ZONE 'Europe/Madrid')::date),
       NULL, true, v_hcp, v_ph, v_holes, (v_score ->> 'gross')::int, (v_score ->> 'points')::int,
       v_diff, public.league_net_differential(v_diff, v_hcp), v_verified, v_to_par,
       CASE WHEN v_late THEN now() END)
    RETURNING * INTO v_new;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'You already have your % card.', to_char(v_month, 'FMMonth')
      USING ERRCODE = 'P0001', HINT = 'card_exists';
  END;
  v_id := v_new.id;

  PERFORM public.league_card_log(v_id, 'added', v_uid, NULL, NULL, NULL,
    jsonb_build_object('points', (v_score ->> 'points')::int, 'gross', (v_score ->> 'gross')::int,
                       'to_par', v_to_par,
                       'tee_verified', v_verified, 'not_announced', true,
                       'late', v_late));

  -- L5: the admins approve (or void) a late card.
  IF v_late THEN
    PERFORM public.notify_league_admins(p_league, v_uid, 'league_card_late', v_id,
      public.league_card_notice(v_new) || jsonb_build_object('late_at', v_new.late_at));
  END IF;

  RETURN jsonb_build_object('id', v_id, 'month', v_month, 'status', 'submitted',
                            'not_announced', true,
                            'gross', (v_score ->> 'gross')::int,
                            'points', (v_score ->> 'points')::int,
                            'to_par', v_to_par,
                            'playing_handicap', v_ph,
                            'tee_verified', v_verified,
                            'late_at', v_new.late_at);
END;
$$;

-- L3b (new): a finished round of a game played in the app that was never a
-- league card becomes the caller's late card for the previous month. The
-- month is the round's (startedAt, else finishedAt, Madrid); the holes are the
-- player's settled scores in the game (all 18); the course is the round's,
-- rated and verified like an app card's at submit; scored off the member's
-- league handicap. Inserted 'submitted', not announced, late; the admins are told.
-- Only for a month in its late window: an open month's rounds are announced
-- before they start ('month_open'), older months are closed ('month_closed').
CREATE OR REPLACE FUNCTION public.add_late_app_league_card(
  p_league uuid, p_tournament_id text, p_round_id text, p_player_id text
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid      uuid := auth.uid();
  v_body     jsonb;
  v_raw      jsonb;
  v_ts       timestamptz;
  v_first    timestamptz;
  v_month    date;
  v_s0       date;
  v_s1       date;
  v_raw_h    jsonb;
  v_n        int;
  v_holes    jsonb;
  v_course   jsonb;
  v_lib      jsonb;
  v_verified boolean;
  v_hcp      numeric(4,1);
  v_score    jsonb;
  v_ph       int;
  v_diff     numeric;
  v_to_par   int;
  v_new      public.league_cards%ROWTYPE;
  v_constraint text;
BEGIN
  IF NOT public.league_is_member(p_league, v_uid) THEN
    RAISE EXCEPTION 'You are not in this league.' USING ERRCODE = '42501';
  END IF;
  PERFORM public.league_assert_open(p_league);
  IF p_tournament_id IS NULL OR p_round_id IS NULL OR p_player_id IS NULL THEN
    RAISE EXCEPTION 'An app card needs its game, round and player.' USING ERRCODE = 'P0001';
  END IF;
  -- R16: my own player of the game.
  PERFORM public.league_assert_own_player(p_tournament_id, p_player_id, v_uid);
  -- R17: a casual game or tournament round, never an official one.
  IF EXISTS (SELECT 1 FROM public.tournaments t
              WHERE t.id = p_tournament_id
                AND COALESCE(t.props ->> 'kind', to_jsonb(t) ->> 'kind') = 'official') THEN
    RAISE EXCEPTION 'Official tournament rounds can''t be league cards.'
      USING ERRCODE = 'P0001', HINT = 'official_round';
  END IF;
  SELECT body INTO v_body FROM public.game_rounds
   WHERE tournament_id = p_tournament_id AND id = p_round_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Round not found.' USING ERRCODE = 'P0001';
  END IF;
  -- No scramble card.
  PERFORM public.league_assert_not_scramble(
    public.league_round_scoring_mode(p_tournament_id, p_round_id));

  -- The round's day: startedAt, else finishedAt (ISO string or epoch ms).
  v_raw := v_body -> 'startedAt';
  v_first := CASE jsonb_typeof(v_raw)
               WHEN 'string' THEN (v_raw #>> '{}')::timestamptz
               WHEN 'number' THEN to_timestamp((v_raw #>> '{}')::double precision / 1000)
               ELSE NULL END;
  v_raw := v_body -> 'finishedAt';
  v_ts := COALESCE(v_first,
            CASE jsonb_typeof(v_raw)
              WHEN 'string' THEN (v_raw #>> '{}')::timestamptz
              WHEN 'number' THEN to_timestamp((v_raw #>> '{}')::double precision / 1000)
              ELSE NULL END);
  IF v_ts IS NULL THEN
    RAISE EXCEPTION 'This round has no date, so it can''t be a league card.'
      USING ERRCODE = 'P0001', HINT = 'no_round_date';
  END IF;
  v_month := public.league_month_of(v_ts);
  IF NOT public.league_month_late_open(v_month) THEN
    PERFORM public.league_assert_month_open(v_month);
    RAISE EXCEPTION '% is still open: a league card is announced before the round starts.',
      to_char(v_month, 'FMMonth')
      USING ERRCODE = 'P0001', HINT = 'month_open';
  END IF;
  -- L8: not for a month that ended before I joined.
  PERFORM public.league_assert_joined_by(p_league, v_uid, v_month);

  SELECT season_start, season_end INTO v_s0, v_s1 FROM public.leagues WHERE id = p_league;
  IF (v_ts AT TIME ZONE 'Europe/Madrid')::date NOT BETWEEN v_s0 AND v_s1 THEN
    RAISE EXCEPTION 'That date is outside the season (% to %).', v_s0, v_s1
      USING ERRCODE = 'P0001', HINT = 'outside_season';
  END IF;

  -- One card per round and player, and one per month.
  IF EXISTS (SELECT 1 FROM public.league_cards
              WHERE league_id = p_league AND source = 'app'
                AND tournament_id = p_tournament_id AND round_id = p_round_id
                AND player_id = p_player_id
                AND public.league_takes_month(status, void_kind)) THEN
    RAISE EXCEPTION 'This game is already a league card.'
      USING ERRCODE = 'P0001', HINT = 'round_is_card';
  END IF;
  IF EXISTS (SELECT 1 FROM public.league_cards
              WHERE league_id = p_league AND user_id = v_uid
                AND month = v_month AND public.league_takes_month(status, void_kind)) THEN
    RAISE EXCEPTION 'You already have your % card.', to_char(v_month, 'FMMonth')
      USING ERRCODE = 'P0001', HINT = 'card_exists';
  END IF;

  -- The player's settled scores in the game, all 18 holes.
  SELECT jsonb_object_agg(s.hole::text, s.strokes), count(*)
    INTO v_raw_h, v_n
    FROM public.game_scores s
   WHERE s.tournament_id = p_tournament_id AND s.round_id = p_round_id
     AND s.player_id = p_player_id AND s.hole BETWEEN 1 AND 18 AND s.strokes IS NOT NULL;
  IF COALESCE(v_n, 0) <> 18 THEN
    RAISE EXCEPTION 'Every hole of a league card needs a score: this round has % of 18.', COALESCE(v_n, 0)
      USING ERRCODE = 'P0001', HINT = 'incomplete_card';
  END IF;
  v_holes := public.league_card_holes(v_raw_h);

  -- The round's course, as Setup's leagueCourse() would have sent it.
  v_course := jsonb_build_object(
    'course_id', NULLIF(btrim(COALESCE(v_body ->> 'courseId', '')), ''),
    'name',      NULLIF(btrim(COALESCE(v_body ->> 'courseName', '')), ''),
    'tee',       NULLIF(btrim(COALESCE(v_body -> 'playerTees' -> p_player_id ->> 'label', '')), ''),
    'slope',     v_body -> 'playerTees' -> p_player_id -> 'slope',
    'rating',    v_body -> 'playerTees' -> p_player_id -> 'rating',
    'holes',     COALESCE((
      SELECT jsonb_agg(jsonb_build_object('n', h -> 'number', 'par', h -> 'par', 'si', h -> 'strokeIndex')
                       ORDER BY public.league_num(h -> 'number'))
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v_body -> 'holes') = 'array'
                                       THEN v_body -> 'holes' ELSE '[]'::jsonb END) h), '[]'::jsonb));
  IF v_course ->> 'name' IS NULL THEN
    RAISE EXCEPTION 'This round has no course, so it can''t be a league card.'
      USING ERRCODE = 'P0001', HINT = 'no_course';
  END IF;
  -- R4: the round's tee when the snapshot has none, then the library tee.
  v_course := public.league_rated_course(v_course, 'app', p_tournament_id, p_round_id, p_player_id);
  v_lib := public.league_library_course(v_course, 'app', p_tournament_id, p_round_id, p_player_id, v_uid);
  IF v_lib ->> 'status' = 'unknown_tee' THEN
    RAISE EXCEPTION 'That tee isn''t one of this course''s tees in the course library. Pick one of its tees.'
      USING ERRCODE = 'P0001', HINT = 'unknown_tee';
  END IF;
  v_verified := v_lib ->> 'status' = 'verified';
  v_course := CASE WHEN v_verified THEN v_lib -> 'course' ELSE v_course END;
  IF v_lib ->> 'status' = 'unrated' OR NOT public.league_course_rated(v_course) THEN
    RAISE EXCEPTION 'This tee has no slope and course rating, so it can''t count for the league.'
      USING ERRCODE = 'P0001', HINT = 'unrated_tee';
  END IF;

  SELECT league_handicap INTO v_hcp FROM public.league_members
   WHERE league_id = p_league AND user_id = v_uid;

  v_score := public.league_card_score(v_holes, v_course, v_hcp);
  IF v_score IS NULL THEN
    RAISE EXCEPTION 'Every hole of a league card needs a score, a par and a stroke index.'
      USING ERRCODE = 'P0001', HINT = 'incomplete_card';
  END IF;
  PERFORM public.league_assert_plausible_course(v_course);
  v_ph   := (v_score ->> 'playing_handicap')::int;
  v_diff := public.league_card_differential(v_holes, v_course, v_ph);
  -- The ranking value of a medal league (NULL for Stableford).
  v_to_par := public.league_card_to_par(v_score,
                (SELECT format FROM public.leagues WHERE id = p_league));

  BEGIN
    INSERT INTO public.league_cards
      (league_id, user_id, month, source, status, tournament_id, round_id, player_id,
       course, tee_time, played_on, announced_at, first_shot_at, not_announced,
       league_handicap, playing_handicap, holes, gross, points,
       differential, net_differential, tee_verified, to_par, late_at)
    VALUES
      (p_league, v_uid, v_month, 'app', 'submitted', p_tournament_id, p_round_id, p_player_id,
       v_course, v_ts, (v_ts AT TIME ZONE 'Europe/Madrid')::date, NULL, v_first, true,
       v_hcp, v_ph, v_holes, (v_score ->> 'gross')::int, (v_score ->> 'points')::int,
       v_diff, public.league_net_differential(v_diff, v_hcp), v_verified, v_to_par, now())
    RETURNING * INTO v_new;
  EXCEPTION WHEN unique_violation THEN
    -- A race past the checks above: which index refused says which one.
    GET STACKED DIAGNOSTICS v_constraint = CONSTRAINT_NAME;
    IF v_constraint = 'league_cards_one_per_round_player' THEN
      RAISE EXCEPTION 'This game is already a league card.'
        USING ERRCODE = 'P0001', HINT = 'round_is_card';
    END IF;
    RAISE EXCEPTION 'You already have your % card.', to_char(v_month, 'FMMonth')
      USING ERRCODE = 'P0001', HINT = 'card_exists';
  END;

  PERFORM public.league_card_log(v_new.id, 'added', v_uid, NULL, NULL, NULL,
    jsonb_build_object('points', (v_score ->> 'points')::int, 'gross', (v_score ->> 'gross')::int,
                       'to_par', v_to_par, 'source', 'app',
                       'tee_verified', v_verified, 'not_announced', true, 'late', true));

  -- L5: the admins approve (or void) a late card.
  PERFORM public.notify_league_admins(p_league, v_uid, 'league_card_late', v_new.id,
    public.league_card_notice(v_new) || jsonb_build_object('late_at', v_new.late_at));

  RETURN jsonb_build_object('id', v_new.id, 'month', v_month, 'status', 'submitted',
                            'source', 'app',
                            'not_announced', true,
                            'gross', (v_score ->> 'gross')::int,
                            'points', (v_score ->> 'points')::int,
                            'to_par', v_to_par,
                            'playing_handicap', v_ph,
                            'tee_verified', v_verified,
                            'late_at', v_new.late_at);
END;
$$;

-- 5) Admin card actions and the proof photo (L2, L4) --------------------------------------

-- Body of 20261016000000_league_integrity.sql plus late cards: an admin voids
-- (rejects) a late card waiting for approval, after its late window too (L6).
CREATE OR REPLACE FUNCTION public.void_league_card(p_card uuid, p_reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid    uuid := auth.uid();
  v_c      public.league_cards%ROWTYPE;
  v_reason text := NULLIF(left(btrim(COALESCE(p_reason, '')), 500), '');
BEGIN
  SELECT * INTO v_c FROM public.league_cards WHERE id = p_card FOR UPDATE;
  IF NOT FOUND OR NOT public.league_is_admin(v_c.league_id, v_uid) THEN
    RAISE EXCEPTION 'Only the league admin can do that.' USING ERRCODE = '42501';
  END IF;
  IF v_c.user_id = v_uid AND public.league_other_admin(v_c.league_id, v_uid) THEN
    RAISE EXCEPTION 'Another admin has to void your own card.'
      USING ERRCODE = '42501', HINT = 'own_card';
  END IF;
  -- L6: a late card waiting for approval is rejected any time in the season
  -- (an archived league stays closed); any other card needs an open month.
  IF v_c.late_at IS NOT NULL AND v_c.approved_at IS NULL AND v_c.status <> 'void' THEN
    PERFORM public.league_assert_open(v_c.league_id);
  ELSE
    PERFORM public.league_assert_month_open(v_c.month);
  END IF;
  IF v_c.status = 'void' THEN
    RAISE EXCEPTION 'This card is already void.' USING ERRCODE = 'P0001', HINT = 'already_void';
  END IF;

  UPDATE public.league_cards
     SET status = 'void', void_kind = 'admin', voided_reason = v_reason,
         marker_user_id = NULL, marker_name = NULL,
         marker_requested_at = NULL, marker_reminded_at = NULL,
         updated_at = now()
   WHERE id = p_card
  RETURNING * INTO v_c;
  UPDATE public.league_marker_tokens SET expires_at = LEAST(expires_at, now())
   WHERE card_id = p_card AND used_at IS NULL;

  PERFORM public.league_card_log(p_card, 'voided', v_uid, NULL, NULL, v_reason);
  PERFORM public.notify_league_members(v_c.league_id, v_uid, 'league_card_voided', p_card,
    public.league_card_notice(v_c) || jsonb_build_object('reason', v_reason));
END;
$$;

-- Body of 20261016000000_league_integrity.sql plus late cards: a late card
-- needs an approval, given any time in the season (L6); approving a late card
-- still 'submitted' confirms it too (confirmation 'admin', L7).
CREATE OR REPLACE FUNCTION public.approve_league_card(p_card uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid      uuid := auth.uid();
  v_c        public.league_cards%ROWTYPE;
  v_at       timestamptz := now();
  v_confirms boolean;
BEGIN
  SELECT * INTO v_c FROM public.league_cards WHERE id = p_card FOR UPDATE;
  IF NOT FOUND OR NOT public.league_is_admin(v_c.league_id, v_uid) THEN
    RAISE EXCEPTION 'Only the league admin can do that.' USING ERRCODE = '42501';
  END IF;
  IF v_c.user_id = v_uid AND public.league_other_admin(v_c.league_id, v_uid) THEN
    RAISE EXCEPTION 'Another admin has to approve your own card.'
      USING ERRCODE = '42501', HINT = 'own_card';
  END IF;
  PERFORM public.league_assert_open(v_c.league_id);
  -- L6: a late card waiting for approval is approved any time in the season;
  -- any other card needs an open month.
  IF NOT (v_c.late_at IS NOT NULL AND v_c.approved_at IS NULL AND v_c.status <> 'void') THEN
    PERFORM public.league_assert_month_open(v_c.month);
  END IF;
  v_confirms := v_c.late_at IS NOT NULL AND v_c.status = 'submitted';
  IF NOT (v_c.not_announced OR v_c.tee_verified IS FALSE OR v_c.late_at IS NOT NULL)
     OR v_c.approved_at IS NOT NULL
     OR v_c.status NOT IN ('submitted','confirmed') THEN
    RAISE EXCEPTION 'This card doesn''t need approving.'
      USING ERRCODE = 'P0001', HINT = 'not_needed';
  END IF;

  -- L2/L7: approving a late card that is still 'submitted' also confirms it
  -- (the admin is its confirmation: no photo needed, e.g. for an app game),
  -- confirmation 'admin'. A late card already confirmed by its photo is only
  -- approved.
  UPDATE public.league_cards
     SET approved_by = v_uid, approved_at = v_at, updated_at = now(),
         status            = CASE WHEN v_confirms THEN 'confirmed' ELSE status END,
         confirmation      = CASE WHEN v_confirms THEN 'admin' ELSE confirmation END,
         confirmed_by_user = CASE WHEN v_confirms THEN v_uid ELSE confirmed_by_user END,
         confirmed_by_name = CASE WHEN v_confirms THEN public.league_user_name(v_uid) ELSE confirmed_by_name END,
         confirmed_at      = CASE WHEN v_confirms THEN v_at ELSE confirmed_at END
   WHERE id = p_card
  RETURNING * INTO v_c;

  -- L7: the confirmation the approval gave, before the approval (no
  -- notification of its own: 'league_card_approved' below tells the members).
  IF v_confirms THEN
    PERFORM public.league_card_log(p_card, 'confirmed', v_uid, NULL, 'admin_approval', NULL,
      jsonb_build_object('proof', false, 'late', true));
  END IF;
  PERFORM public.league_card_log(p_card, 'approved', v_uid, NULL, NULL, NULL,
    jsonb_build_object('not_announced', v_c.not_announced, 'tee_verified', v_c.tee_verified,
                       'late', v_c.late_at IS NOT NULL));
  PERFORM public.notify_league_members(v_c.league_id, v_uid, 'league_card_approved', p_card,
    public.league_card_notice(v_c));

  RETURN jsonb_build_object('id', p_card, 'approved_at', v_at);
END;
$$;

-- Body of 20261020000000_league_medal_play.sql plus late cards: a late card
-- waiting for approval doesn't count yet, so its confirmation (the photo) tells
-- nobody; 'league_card_approved' tells the members once an admin approves it.
CREATE OR REPLACE FUNCTION public.league_confirm_card(
  p_card uuid, p_how text, p_by_user uuid, p_by_name text, p_proof text
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_c public.league_cards%ROWTYPE;
BEGIN
  UPDATE public.league_cards
     SET status = 'confirmed', confirmation = p_how,
         confirmed_by_user = p_by_user, confirmed_by_name = p_by_name,
         confirmed_at = now(), proof_path = COALESCE(p_proof, proof_path),
         marker_user_id = NULL, marker_name = NULL,
         marker_requested_at = NULL, marker_reminded_at = NULL,
         updated_at = now()
   WHERE id = p_card
  RETURNING * INTO v_c;
  -- Any QR still outstanding for this card is dead now.
  UPDATE public.league_marker_tokens SET expires_at = LEAST(expires_at, now())
   WHERE card_id = p_card AND used_at IS NULL;

  PERFORM public.league_card_log(p_card, 'confirmed', p_by_user, COALESCE(p_by_name, ''),
    CASE WHEN p_how = 'marker' THEN 'marker_request' ELSE p_how END, NULL,
    jsonb_build_object('proof', p_proof IS NOT NULL,
                       -- A QR marker signs with a typed name and no account.
                       'marker_account', CASE WHEN p_how IN ('qr','marker','partner') THEN p_by_user IS NOT NULL END));

  IF v_c.late_at IS NOT NULL AND v_c.approved_at IS NULL THEN
    RETURN;
  END IF;
  PERFORM public.notify_league_members(v_c.league_id, v_c.user_id, 'league_card_confirmed', p_card,
    jsonb_build_object(
      'card_id',       p_card,
      'course_name',   v_c.course ->> 'name',
      'points',        v_c.points,
      'format',        (SELECT format FROM public.leagues WHERE id = v_c.league_id),
      'to_par',        v_c.to_par,
      'net_differential', v_c.net_differential,
      'gross',         v_c.gross,
      'confirmation',  p_how,
      'confirmed_by',  p_by_name,
      'not_announced', v_c.not_announced,
      'month',         v_c.month));
END;
$$;
REVOKE EXECUTE ON FUNCTION public.league_confirm_card(uuid, text, uuid, text, text)
  FROM PUBLIC, anon, authenticated;

-- Body of 20261016000000_league_integrity.sql plus late cards: the owner adds
-- the photo of a late card while its month is in the late window.
CREATE OR REPLACE FUNCTION public.attach_league_proof(
  p_card uuid, p_path text, p_kind text, p_marker_name text
) RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_c   public.league_cards%ROWTYPE;
BEGIN
  SELECT * INTO v_c FROM public.league_cards WHERE id = p_card FOR UPDATE;
  IF NOT FOUND OR v_c.user_id IS DISTINCT FROM v_uid
     OR NOT public.league_is_member(v_c.league_id, v_uid) THEN
    RAISE EXCEPTION 'Card not found.' USING ERRCODE = 'P0001';
  END IF;
  PERFORM public.league_assert_open(v_c.league_id);
  -- L4: a late card in its late window, else the month must be open.
  IF v_c.late_at IS NULL OR NOT public.league_month_late_open(v_c.month) THEN
    PERFORM public.league_assert_month_open(v_c.month);
  END IF;
  IF COALESCE(p_kind, '') NOT IN ('photo','official') THEN
    RAISE EXCEPTION 'Unknown proof kind %', p_kind USING ERRCODE = 'P0001';
  END IF;
  IF v_c.status <> 'submitted' THEN
    RAISE EXCEPTION 'Submit the card first.' USING ERRCODE = 'P0001';
  END IF;
  IF p_path IS NULL
     OR split_part(p_path, '/', 1) <> v_c.league_id::text
     OR split_part(split_part(p_path, '/', 2), '.', 1) <> v_c.id::text
     OR split_part(p_path, '/', 3) <> '' THEN
    RAISE EXCEPTION 'The proof must be uploaded for this card.' USING ERRCODE = 'P0001';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM storage.objects
                  WHERE bucket_id = 'league-proofs' AND name = p_path) THEN
    RAISE EXCEPTION 'The proof photo has not finished uploading.' USING ERRCODE = 'P0001';
  END IF;
  PERFORM public.league_confirm_card(p_card, p_kind, NULL,
    NULLIF(left(btrim(COALESCE(p_marker_name, '')), 80), ''), p_path);
END;
$$;

-- 6) The board: a late card counts once approved ------------------------------------------

-- Body of 20261126000001_league_join_gate.sql plus late cards in the approval
-- filter. get_public_league_board and get_pending_league_board both read it.
CREATE OR REPLACE FUNCTION public.league_board_payload(p_league uuid, p_salt text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_l       public.leagues%ROWTYPE;
  v_from    date;
  v_members jsonb;
  v_cards   jsonb;
BEGIN
  SELECT * INTO v_l FROM public.leagues WHERE id = p_league;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  v_from := date_trunc('month', v_l.season_start)::date;

  WITH counting AS (
    SELECT c.user_id, c.month, c.points, c.to_par, c.course ->> 'name' AS course
      FROM public.league_cards c
     WHERE c.league_id = v_l.id
       AND c.status = 'confirmed'
       -- Scored for the league's format: points (Stableford) or to_par (medal).
       AND CASE WHEN v_l.format = 'stableford' THEN c.points IS NOT NULL
                ELSE c.to_par IS NOT NULL END
       AND NOT ((c.not_announced OR c.tee_verified IS FALSE OR c.late_at IS NOT NULL)
                AND c.approved_at IS NULL)
       AND c.month >= v_from AND c.month <= v_l.season_end
  ), people AS (
    SELECT m.user_id, (m.left_at IS NULL) AS active
      FROM public.league_members m
     WHERE m.league_id = v_l.id AND m.joined_at IS NOT NULL
       AND (m.left_at IS NULL OR EXISTS (SELECT 1 FROM counting k WHERE k.user_id = m.user_id))
  )
  SELECT
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
              'key',    left(md5(p_salt || ':' || p.user_id::text), 16),
              'name',   public.league_public_name(p.user_id),
              'active', p.active)
            ORDER BY public.league_public_name(p.user_id) NULLS LAST, left(md5(p_salt || ':' || p.user_id::text), 16)), '[]'::jsonb)
       FROM people p),
    (SELECT COALESCE(jsonb_agg(jsonb_build_object(
              'month',  to_char(k.month, 'YYYY-MM-DD'),
              'member', left(md5(p_salt || ':' || k.user_id::text), 16),
              'status', 'confirmed',
              'points', k.points,
              'to_par', k.to_par,
              'course', k.course)
            -- Most points first (Stableford), fewest strokes first (medal).
            ORDER BY k.month, CASE WHEN v_l.format = 'stableford' THEN -k.points ELSE k.to_par END),
            '[]'::jsonb)
       FROM counting k)
    INTO v_members, v_cards;

  RETURN jsonb_build_object(
    'league', jsonb_build_object(
      'name',                 v_l.name,
      'format',               v_l.format,
      'season_start',         to_char(v_l.season_start, 'YYYY-MM-DD'),
      'season_end',           to_char(v_l.season_end, 'YYYY-MM-DD'),
      'points_table',         to_jsonb(v_l.points_table),
      'participation_points', v_l.participation_points),
    'members', v_members,
    'cards',   v_cards);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.league_board_payload(uuid, text) FROM PUBLIC, anon, authenticated;

-- 7) Grants ------------------------------------------------------------------------------
-- CREATE OR REPLACE keeps the grants of the replaced RPCs; repeated here so a
-- re-run leaves them as intended. The new RPC is for signed-in users only.

DO $$
DECLARE
  v_sig text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.submit_league_card(uuid, jsonb, int, int, int, date)',
    'public.add_unannounced_league_card(uuid, jsonb, timestamptz, date, jsonb, int, int, int)',
    'public.add_late_app_league_card(uuid, text, text, text)',
    'public.void_league_card(uuid, text)',
    'public.approve_league_card(uuid)',
    'public.attach_league_proof(uuid, text, text, text)'
  ] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', v_sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', v_sig);
  END LOOP;
END $$;

/* ===========================================================================
   VERIFY
   ---------------------------------------------------------------------------
   Smoke test (BEGIN … ROLLBACK, never persists):
     supabase/tests/league_late_cards_smoke.sql
   and league_integrity_smoke.sql, league_public_board_smoke.sql still pass.

   -- Late cards waiting for an admin:
   SELECT id, league_id, user_id, month, source, status, late_at
     FROM public.league_cards
    WHERE late_at IS NOT NULL AND approved_at IS NULL AND status <> 'void'
    ORDER BY late_at;
   =========================================================================== */
