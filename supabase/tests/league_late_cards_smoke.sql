-- ============================================================================
-- Smoke test for 20261203000000_league_late_cards.sql: late cards for the
-- previous month after it closes (L1), counted only once an admin approves
-- them (L2), the three ways in (L3a off-app add + photo, L3b a finished app
-- round, L3c resubmitting a missed card), the rest of a closed month staying
-- closed (L4) and the admins-only notification (L5).
--
-- Same shape as league_integrity_smoke.sql: each check is one row in the temp
-- table `lc_smoke`, a final DO block RAISEs listing every failed check, and
-- the whole run is one transaction ending in ROLLBACK.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/league_late_cards_smoke.sql
--
-- The clock: now() can't be moved, and on days 1-3 of a month the previous
-- month is still open. So, inside this transaction only, the test replaces
-- league_month_closes_at with "closes at the start of the next month" (no
-- 3-day grace): the previous month is then always closed and in its late
-- window, two months back is closed for good, this month is open. The
-- replacement is rolled back with everything else and is invisible to other
-- sessions (uncommitted DDL).
--
-- Cast: A Ana and G Gil (admins), members N Nico, M Mar.
-- ============================================================================

BEGIN;

CREATE TEMP TABLE lc_smoke (seq serial, name text, ok boolean, detail text) ON COMMIT DROP;
CREATE TEMP TABLE lc_ctx (k text PRIMARY KEY, v text) ON COMMIT DROP;
GRANT ALL ON lc_smoke, lc_ctx TO authenticated, anon;
GRANT USAGE ON SEQUENCE lc_smoke_seq_seq TO authenticated, anon;

-- Helpers ------------------------------------------------------------------------------
-- lc_v(k): a context value. lc_as(user key): sign in as that user.
-- lc_ok(name, ok, detail): record a check. lc_refuses(name, sql, hint, state):
-- run sql as the current role and pass when it raises with that HINT (and
-- SQLSTATE, when given). lc_sql(sql) / lc_n(sql): superuser (SECURITY DEFINER).
-- lc_board(user key): that member's cards on the league's board payload.
CREATE FUNCTION pg_temp.lc_v(p_k text) RETURNS text LANGUAGE sql STABLE AS $$
  SELECT v FROM lc_ctx WHERE k = p_k $$;
CREATE FUNCTION pg_temp.lc_as(p_k text) RETURNS void LANGUAGE sql AS $$
  SELECT set_config('request.jwt.claims',
    jsonb_build_object('sub', (SELECT v FROM lc_ctx WHERE k = 'u:' || p_k), 'role', 'authenticated')::text, true) $$;
CREATE FUNCTION pg_temp.lc_ok(p_name text, p_ok boolean, p_detail text DEFAULT NULL) RETURNS void
LANGUAGE sql AS $$ INSERT INTO lc_smoke (name, ok, detail) VALUES (p_name, COALESCE(p_ok, false), p_detail) $$;
CREATE FUNCTION pg_temp.lc_refuses(p_name text, p_sql text, p_hint text, p_state text DEFAULT NULL) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE v_hint text; v_state text; v_msg text;
BEGIN
  BEGIN
    EXECUTE p_sql;
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT, v_state = RETURNED_SQLSTATE, v_msg = MESSAGE_TEXT;
    INSERT INTO lc_smoke (name, ok, detail) VALUES (p_name,
      (p_hint IS NULL OR v_hint IS NOT DISTINCT FROM p_hint) AND (p_state IS NULL OR v_state = p_state),
      v_state || ' ' || COALESCE(NULLIF(v_hint, ''), '-') || ' ' || v_msg);
    RETURN;
  END;
  INSERT INTO lc_smoke (name, ok, detail) VALUES (p_name, false, 'no error');
END $$;
CREATE FUNCTION pg_temp.lc_sql(p_sql text) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$
BEGIN EXECUTE p_sql; END $$;
CREATE FUNCTION pg_temp.lc_n(p_sql text) RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER AS $$
DECLARE n bigint; BEGIN EXECUTE p_sql INTO n; RETURN n; END $$;
CREATE FUNCTION pg_temp.lc_board(p_user text) RETURNS bigint LANGUAGE sql SECURITY DEFINER AS $$
  SELECT count(*)
    FROM jsonb_array_elements(
           public.league_board_payload((SELECT v::uuid FROM lc_ctx WHERE k = 'league'), 'smoke') -> 'cards') e
   WHERE e ->> 'member' = left(md5('smoke:' || (SELECT v FROM lc_ctx WHERE k = 'u:' || p_user)), 16) $$;
CREATE FUNCTION pg_temp.lc_notes(p_type text, p_card text) RETURNS text LANGUAGE sql SECURITY DEFINER AS $$
  SELECT COALESCE(string_agg(k.k, ',' ORDER BY k.k), '')
    FROM public.notifications n JOIN lc_ctx k ON k.k LIKE 'u:%' AND k.v = n.user_id::text
   WHERE n.type = p_type AND n.entity_id = p_card::uuid $$;

-- The clock (see the header): rolled back with the rest.
CREATE OR REPLACE FUNCTION public.league_month_closes_at(p_month date)
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT (date_trunc('month', p_month::timestamp) + interval '1 month') AT TIME ZONE 'Europe/Madrid';
$$;

-- Fixture --------------------------------------------------------------------------------
INSERT INTO lc_ctx (k, v) VALUES
  ('u:a', 'e1000000-0000-4000-8000-00000000000a'), ('u:g', 'e1000000-0000-4000-8000-00000000000b'),
  ('u:n', 'e1000000-0000-4000-8000-00000000000c'), ('u:m', 'e1000000-0000-4000-8000-00000000000d'),
  ('this',  (date_trunc('month', now() AT TIME ZONE 'Europe/Madrid'))::date::text),
  ('prev',  (date_trunc('month', now() AT TIME ZONE 'Europe/Madrid') - interval '1 month')::date::text),
  ('prev2', (date_trunc('month', now() AT TIME ZONE 'Europe/Madrid') - interval '2 months')::date::text),
  ('libid', 'e1c00000-0000-4000-8000-0000000000c1'),
  ('h5', (SELECT jsonb_object_agg(h::text, 5) FROM generate_series(1, 18) h)::text);
-- A library course (par 72, SI 1-18) with a rated tee: cards on it are
-- tee-verified, so only lateness keeps them off the board.
INSERT INTO lc_ctx (k, v) VALUES
  ('course', jsonb_build_object('course_id', pg_temp.lc_v('libid'), 'name', 'Late Links', 'tee', 'Amarillas',
     'holes', (SELECT jsonb_agg(jsonb_build_object('n', n, 'par', 4, 'si', n) ORDER BY n)
                 FROM generate_series(1, 18) n))::text);

INSERT INTO auth.users (id, instance_id, aud, role, email, created_at, updated_at)
SELECT v::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'league-late-' || substr(k, 3) || '@example.invalid', now(), now()
  FROM lc_ctx WHERE k LIKE 'u:%';
INSERT INTO public.profiles (user_id, display_name)
SELECT v::uuid, CASE substr(k, 3) WHEN 'a' THEN 'Ana' WHEN 'g' THEN 'Gil' WHEN 'n' THEN 'Nico' ELSE 'Mar' END || ' Late'
  FROM lc_ctx WHERE k LIKE 'u:%'
ON CONFLICT (user_id) DO UPDATE SET display_name = EXCLUDED.display_name;
INSERT INTO public.friendships (requester_id, addressee_id, status)
SELECT pg_temp.lc_v('u:a')::uuid, v::uuid, 'accepted' FROM lc_ctx WHERE k IN ('u:g','u:n','u:m');

INSERT INTO public.courses (id, name) VALUES (pg_temp.lc_v('libid')::uuid, 'Late Links');
INSERT INTO public.course_holes (course_id, number, par, stroke_index)
SELECT pg_temp.lc_v('libid')::uuid, n, 4, n FROM generate_series(1, 18) n;
INSERT INTO public.course_tees (course_id, label, rating, slope, rating_women, slope_women, sort_order)
VALUES (pg_temp.lc_v('libid')::uuid, 'Amarillas', 71.4, 130, 73.9, 135, 0);

-- Games:
--   t_lc_g  r0  last month (startedAt an ISO string): N (pN, has a missed card) and A (pA, never a card)
--   t_lc_g2 r0  two months back (startedAt epoch ms): M (pM)
--   t_lc_g3 r0  this month (startedAt epoch ms): G (pG)
INSERT INTO public.tournaments (id, name, props) VALUES
  ('t_lc_g',  'Late game',      '{"kind":"game"}'),
  ('t_lc_g2', 'Late old game',  '{"kind":"game"}'),
  ('t_lc_g3', 'Late this game', '{"kind":"game"}');
INSERT INTO public.game_rounds (id, tournament_id, round_index, body)
SELECT 'r0', t.id, 0, jsonb_build_object(
         'courseId', pg_temp.lc_v('libid'), 'courseName', 'Late Links',
         'holes', (SELECT jsonb_agg(jsonb_build_object('number', n, 'par', 4, 'strokeIndex', n) ORDER BY n)
                     FROM generate_series(1, 18) n),
         'playerTees', jsonb_build_object('pN', jsonb_build_object('label', 'Amarillas'),
                                          'pA', jsonb_build_object('label', 'Amarillas'),
                                          'pM', jsonb_build_object('label', 'Amarillas'),
                                          'pG', jsonb_build_object('label', 'Amarillas')),
         'startedAt', t.started)
  FROM (VALUES
    ('t_lc_g',  to_jsonb(pg_temp.lc_v('prev') || 'T10:00:00+01:00')),
    ('t_lc_g2', to_jsonb((extract(epoch FROM (pg_temp.lc_v('prev2')::date + interval '10 hours')
                                             AT TIME ZONE 'Europe/Madrid') * 1000)::bigint)),
    ('t_lc_g3', to_jsonb((extract(epoch FROM now()) * 1000)::bigint))
  ) t(id, started);
INSERT INTO public.game_players (tournament_id, player_id, user_id, pos, body) VALUES
  ('t_lc_g',  'pN', pg_temp.lc_v('u:n')::uuid, 0, '{}'),
  ('t_lc_g',  'pA', pg_temp.lc_v('u:a')::uuid, 1, '{}'),
  ('t_lc_g2', 'pM', pg_temp.lc_v('u:m')::uuid, 0, '{}'),
  ('t_lc_g3', 'pG', pg_temp.lc_v('u:g')::uuid, 0, '{}');
INSERT INTO public.game_scores (tournament_id, round_id, player_id, hole, strokes)
SELECT p.t, 'r0', p.p, h, 5
  FROM (VALUES ('t_lc_g','pN'), ('t_lc_g','pA'), ('t_lc_g2','pM'), ('t_lc_g3','pG')) p(t, p),
       generate_series(1, 18) h;

SET LOCAL ROLE authenticated;

-- League: A creates it with G, N, M; G becomes admin.
SELECT pg_temp.lc_as('a');
DO $$
DECLARE r jsonb;
BEGIN
  r := public.create_league('Late Smoke', '2020-01-01', '2030-12-31', NULL, 30, 0,
         jsonb_build_array(
           jsonb_build_object('user_id', pg_temp.lc_v('u:a'), 'handicap', 18),
           jsonb_build_object('user_id', pg_temp.lc_v('u:g'), 'handicap', 18),
           jsonb_build_object('user_id', pg_temp.lc_v('u:n'), 'handicap', 18),
           jsonb_build_object('user_id', pg_temp.lc_v('u:m'), 'handicap', 18)));
  INSERT INTO lc_ctx VALUES ('league', r->>'id'), ('code', r->>'invite_code');
END $$;
SELECT pg_temp.lc_as(u), public.join_league(pg_temp.lc_v('code'), 18) FROM unnest(ARRAY['g','n','m']) u;
SELECT pg_temp.lc_as('a');
SELECT public.set_league_role(pg_temp.lc_v('league')::uuid, pg_temp.lc_v('u:g')::uuid, 'admin');
-- Everyone joined before the late months (L8: a later joiner gets no late card).
SELECT pg_temp.lc_sql(format($q$UPDATE public.league_members SET joined_at = %L::date - interval '1 month'
                                 WHERE league_id = %L$q$, pg_temp.lc_v('prev2'), pg_temp.lc_v('league')));

SELECT pg_temp.lc_ok('L1: last month is in its late window, two months back and this month are not',
  pg_temp.lc_n(format($s$SELECT count(*) WHERE public.league_month_late_open(%L)
                          AND NOT public.league_month_late_open(%L)
                          AND NOT public.league_month_late_open(%L)$s$,
                      pg_temp.lc_v('prev'), pg_temp.lc_v('prev2'), pg_temp.lc_v('this'))) = 1);

-- Cards set up by the server (superuser): N's missed app card of last month,
-- and G's already-submitted (not late) off-app card of last month.
SELECT pg_temp.lc_sql(format($q$
  INSERT INTO public.league_cards (id, league_id, user_id, month, source, status, tournament_id, round_id, player_id,
                                   course, tee_time, played_on, announced_at, first_shot_at, league_handicap, post_by)
  VALUES ('e1c00000-0000-4000-8000-000000000001', %1$L, %2$L, %3$L, 'app', 'missed', 't_lc_g', 'r0', 'pN',
          %4$L::jsonb, %3$L::date + interval '8 hours', %3$L::date, %3$L::date + interval '8 hours',
          %3$L::date + interval '9 hours', 18, %3$L::date + interval '17 hours');
  INSERT INTO public.league_cards (id, league_id, user_id, month, source, status, course, tee_time, played_on,
                                   announced_at, not_announced, league_handicap, holes, tee_verified)
  VALUES ('e1c00000-0000-4000-8000-000000000002', %1$L, %5$L, %3$L, 'offapp', 'submitted', %4$L::jsonb,
          %3$L::date + interval '10 hours', %3$L::date, %3$L::date, false, 18, %6$L::jsonb, true)$q$,
  pg_temp.lc_v('league'), pg_temp.lc_v('u:n'), pg_temp.lc_v('prev'), pg_temp.lc_v('course'),
  pg_temp.lc_v('u:g'), pg_temp.lc_v('h5')));

-- 1) L3a: an off-app card added by hand for last month -------------------------------------
SELECT pg_temp.lc_as('m');
DO $$
DECLARE r jsonb;
BEGIN
  r := public.add_unannounced_league_card(pg_temp.lc_v('league')::uuid, pg_temp.lc_v('course')::jsonb, NULL,
         pg_temp.lc_v('prev')::date + 2, pg_temp.lc_v('h5')::jsonb, 90, 0, 0);
  INSERT INTO lc_ctx VALUES ('cardM', r->>'id');
  PERFORM pg_temp.lc_ok('L3a: an off-app card for last month is added in its late window, marked late',
    r->>'month' = pg_temp.lc_v('prev') AND r->>'status' = 'submitted' AND r->>'late_at' IS NOT NULL
    AND (r->>'tee_verified')::boolean, r::text);
END $$;
SELECT pg_temp.lc_ok('L3a: the stored card carries late_at',
  pg_temp.lc_n(format('SELECT count(*) FROM public.league_cards WHERE id = %L AND late_at IS NOT NULL AND approved_at IS NULL',
                      pg_temp.lc_v('cardM'))) = 1);
SELECT pg_temp.lc_ok('L5: both admins are told of the late card, the poster is not',
  pg_temp.lc_notes('league_card_late', pg_temp.lc_v('cardM')) = 'u:a,u:g',
  pg_temp.lc_notes('league_card_late', pg_temp.lc_v('cardM')));
SELECT pg_temp.lc_refuses('L1: a card two months back is still refused',
  format($s$SELECT public.add_unannounced_league_card(%L, %L::jsonb, NULL, %L::date + 2, %L::jsonb, 90, 0, 0)$s$,
         pg_temp.lc_v('league'), pg_temp.lc_v('course'), pg_temp.lc_v('prev2'), pg_temp.lc_v('h5')), 'month_closed');
SELECT pg_temp.lc_refuses('L1: a second card for last month is card_exists',
  format($s$SELECT public.add_unannounced_league_card(%L, %L::jsonb, NULL, %L::date + 3, %L::jsonb, 90, 0, 0)$s$,
         pg_temp.lc_v('league'), pg_temp.lc_v('course'), pg_temp.lc_v('prev'), pg_temp.lc_v('h5')), 'card_exists');

-- Its photo (L4: allowed for a late card).
SELECT pg_temp.lc_sql(format($q$INSERT INTO storage.objects (bucket_id, name, owner)
                                VALUES ('league-proofs', %L, %L)$q$,
  pg_temp.lc_v('league') || '/' || pg_temp.lc_v('cardM') || '.jpg', pg_temp.lc_v('u:m')));
SELECT public.attach_league_proof(pg_temp.lc_v('cardM')::uuid,
         pg_temp.lc_v('league') || '/' || pg_temp.lc_v('cardM') || '.jpg', 'photo', 'Club secretary');
SELECT pg_temp.lc_ok('L4: the photo of a late card confirms it in the late window',
  pg_temp.lc_n(format($s$SELECT count(*) FROM public.league_cards WHERE id = %L AND status = 'confirmed'
                         AND confirmation = 'photo'$s$, pg_temp.lc_v('cardM'))) = 1);
SELECT pg_temp.lc_ok('L2: a confirmed late card is not on the board before an admin approves it',
  pg_temp.lc_board('m') = 0);
SELECT pg_temp.lc_ok('A: the photo of a late card not yet approved tells nobody it is confirmed',
  pg_temp.lc_notes('league_card_confirmed', pg_temp.lc_v('cardM')) = '',
  pg_temp.lc_notes('league_card_confirmed', pg_temp.lc_v('cardM')));

-- 2) L2: approve ----------------------------------------------------------------------------
SELECT pg_temp.lc_as('a');
DO $$
DECLARE r jsonb := public.approve_league_card(pg_temp.lc_v('cardM')::uuid);
BEGIN
  PERFORM pg_temp.lc_ok('L2: an admin approves a late card in the late window', r->>'approved_at' IS NOT NULL, r::text);
END $$;
SELECT pg_temp.lc_ok('L2: once approved, the late card counts on the board', pg_temp.lc_board('m') = 1);

-- 3) L3c: resubmitting a missed app card of last month ---------------------------------------
SELECT pg_temp.lc_as('g');
SELECT pg_temp.lc_refuses('L4: a closed month''s card that is not late can''t be resubmitted',
  format($s$SELECT public.submit_league_card('e1c00000-0000-4000-8000-000000000002', %L::jsonb, 90, 0, 0, NULL)$s$,
         pg_temp.lc_v('h5')), 'month_closed');
SELECT pg_temp.lc_as('n');
DO $$
DECLARE r jsonb;
BEGIN
  r := public.submit_league_card('e1c00000-0000-4000-8000-000000000001', pg_temp.lc_v('h5')::jsonb, 90, 0, 0, NULL);
  PERFORM pg_temp.lc_ok('L3c: a missed card of last month is posted in the late window, marked late',
    r->>'status' = 'submitted' AND r->>'late_at' IS NOT NULL
    AND NOT (r->>'not_announced')::boolean AND (r->>'tee_verified')::boolean, r::text);
END $$;
SELECT pg_temp.lc_ok('L5: both admins are told of the resubmitted late card',
  pg_temp.lc_notes('league_card_late', 'e1c00000-0000-4000-8000-000000000001') = 'u:a,u:g',
  pg_temp.lc_notes('league_card_late', 'e1c00000-0000-4000-8000-000000000001'));
-- L5: correcting the late card keeps its first late_at and tells nobody again.
SELECT pg_temp.lc_sql($q$UPDATE public.league_cards SET late_at = late_at - interval '1 hour'
                          WHERE id = 'e1c00000-0000-4000-8000-000000000001'$q$);
SELECT pg_temp.lc_sql($q$INSERT INTO lc_ctx SELECT 'late1', late_at::text FROM public.league_cards
                          WHERE id = 'e1c00000-0000-4000-8000-000000000001'$q$);
SELECT public.submit_league_card('e1c00000-0000-4000-8000-000000000001', pg_temp.lc_v('h5')::jsonb, 90, 0, 0, NULL);
SELECT pg_temp.lc_ok('L5: a corrected late card keeps its first late_at, and the admins are not told twice',
  pg_temp.lc_n(format($s$SELECT count(*) FROM public.league_cards WHERE id = 'e1c00000-0000-4000-8000-000000000001'
                         AND late_at = %L::timestamptz$s$, pg_temp.lc_v('late1'))) = 1
  AND pg_temp.lc_n($s$SELECT count(*) FROM public.notifications WHERE type = 'league_card_late'
                        AND entity_id = 'e1c00000-0000-4000-8000-000000000001'$s$) = 2);
SELECT pg_temp.lc_refuses('L4: partner confirmation stays closed for a late card',
  $s$SELECT public.confirm_league_card_by_partner('e1c00000-0000-4000-8000-000000000001')$s$, 'month_closed');
SELECT pg_temp.lc_refuses('L4: announcing a card for last month is still refused',
  format($s$SELECT public.announce_league_card(%L, 'offapp', %L::jsonb, %L::date + interval '10 hours')$s$,
         pg_temp.lc_v('league'), pg_temp.lc_v('course'), pg_temp.lc_v('prev')), NULL, 'P0001');
SELECT pg_temp.lc_sql(format($q$INSERT INTO storage.objects (bucket_id, name, owner)
                                VALUES ('league-proofs', %L, %L)$q$,
  pg_temp.lc_v('league') || '/e1c00000-0000-4000-8000-000000000001.jpg', pg_temp.lc_v('u:n')));
SELECT public.attach_league_proof('e1c00000-0000-4000-8000-000000000001',
         pg_temp.lc_v('league') || '/e1c00000-0000-4000-8000-000000000001.jpg', 'photo', 'Ana');
SELECT pg_temp.lc_ok('L2: a confirmed, announced, tee-verified late card is still off the board until approved',
  pg_temp.lc_board('n') = 0
  AND pg_temp.lc_n($s$SELECT count(*) FROM public.league_cards WHERE id = 'e1c00000-0000-4000-8000-000000000001'
                        AND status = 'confirmed' AND NOT not_announced AND tee_verified AND late_at IS NOT NULL$s$) = 1);

-- 4) L2: void is the rejection ---------------------------------------------------------------
SELECT pg_temp.lc_as('g');
SELECT public.void_league_card('e1c00000-0000-4000-8000-000000000001', 'No marker');
SELECT pg_temp.lc_ok('L2: an admin voids (rejects) a late card in the late window; the month stays used',
  pg_temp.lc_n($s$SELECT count(*) FROM public.league_cards WHERE id = 'e1c00000-0000-4000-8000-000000000001'
                      AND status = 'void' AND void_kind = 'admin'$s$) = 1
  AND pg_temp.lc_board('n') = 0);
SELECT pg_temp.lc_as('n');
SELECT pg_temp.lc_refuses('L2: after a rejection the month is used: no new late card',
  format($s$SELECT public.add_unannounced_league_card(%L, %L::jsonb, NULL, %L::date + 4, %L::jsonb, 90, 0, 0)$s$,
         pg_temp.lc_v('league'), pg_temp.lc_v('course'), pg_temp.lc_v('prev'), pg_temp.lc_v('h5')), 'card_exists');

-- 5) L3b: a finished app round that was never a league card ----------------------------------
SELECT pg_temp.lc_as('a');
SELECT pg_temp.lc_refuses('L3b: only my own player of the game',
  format($s$SELECT public.add_late_app_league_card(%L, 't_lc_g', 'r0', 'pN')$s$, pg_temp.lc_v('league')),
  'not_your_player');
DO $$
DECLARE r jsonb;
BEGIN
  r := public.add_late_app_league_card(pg_temp.lc_v('league')::uuid, 't_lc_g', 'r0', 'pA');
  INSERT INTO lc_ctx VALUES ('cardA', r->>'id');
  PERFORM pg_temp.lc_ok('L3b: a last-month app round becomes a late app card, scored from the game',
    r->>'month' = pg_temp.lc_v('prev') AND r->>'status' = 'submitted' AND r->>'source' = 'app'
    AND r->>'late_at' IS NOT NULL AND (r->>'not_announced')::boolean AND (r->>'tee_verified')::boolean
    AND (r->>'gross')::int = 90, r::text);
END $$;
SELECT pg_temp.lc_ok('L3b: the stored card is the round''s, with the round''s course',
  pg_temp.lc_n(format($s$SELECT count(*) FROM public.league_cards WHERE id = %L AND source = 'app'
                         AND tournament_id = 't_lc_g' AND round_id = 'r0' AND player_id = 'pA'
                         AND course ->> 'course_id' = %L AND (course ->> 'slope')::numeric = 130
                         AND holes = %L::jsonb AND late_at IS NOT NULL$s$,
                      pg_temp.lc_v('cardA'), pg_temp.lc_v('libid'), pg_temp.lc_v('h5'))) = 1);
SELECT pg_temp.lc_ok('L5: only the other admin is told when an admin posts a late card',
  pg_temp.lc_notes('league_card_late', pg_temp.lc_v('cardA')) = 'u:g',
  pg_temp.lc_notes('league_card_late', pg_temp.lc_v('cardA')));
SELECT pg_temp.lc_refuses('L3b: the same round again is round_is_card',
  format($s$SELECT public.add_late_app_league_card(%L, 't_lc_g', 'r0', 'pA')$s$, pg_temp.lc_v('league')),
  'round_is_card');
SELECT pg_temp.lc_refuses('L2: an admin doesn''t approve their own late card while another admin exists',
  format('SELECT public.approve_league_card(%L)', pg_temp.lc_v('cardA')), 'own_card', '42501');
SELECT pg_temp.lc_as('m');
SELECT pg_temp.lc_refuses('L3b: a round two months back is refused',
  format($s$SELECT public.add_late_app_league_card(%L, 't_lc_g2', 'r0', 'pM')$s$, pg_temp.lc_v('league')),
  'month_closed');
SELECT pg_temp.lc_as('g');
SELECT pg_temp.lc_refuses('L3b: a round of this month is announced, not added late',
  format($s$SELECT public.add_late_app_league_card(%L, 't_lc_g3', 'r0', 'pG')$s$, pg_temp.lc_v('league')),
  'month_open');
DO $$
DECLARE r jsonb := public.approve_league_card(pg_temp.lc_v('cardA')::uuid);
BEGIN
  PERFORM pg_temp.lc_ok('L2: the other admin approves the late app card', r->>'approved_at' IS NOT NULL, r::text);
END $$;
SELECT pg_temp.lc_ok('L7: approving a submitted late card confirms it (admin, by the approver)',
  pg_temp.lc_n(format($s$SELECT count(*) FROM public.league_cards WHERE id = %L AND status = 'confirmed'
                         AND confirmation = 'admin' AND confirmed_by_user = %L
                         AND confirmed_by_name = 'Gil Late' AND confirmed_at IS NOT NULL$s$,
                      pg_temp.lc_v('cardA'), pg_temp.lc_v('u:g'))) = 1);
SELECT pg_temp.lc_ok('L7: the timeline logs confirmed (admin_approval) then approved',
  pg_temp.lc_n(format($s$SELECT count(*) FROM (
                           SELECT string_agg(kind || ':' || COALESCE(how, ''), ',' ORDER BY id) AS k
                             FROM public.league_card_events WHERE card_id = %L AND kind IN ('confirmed','approved')) e
                          WHERE e.k = 'confirmed:admin_approval,approved:'$s$, pg_temp.lc_v('cardA'))) = 1);
SELECT pg_temp.lc_ok('L7: the approval of a submitted late card sends no confirmed notification',
  pg_temp.lc_notes('league_card_confirmed', pg_temp.lc_v('cardA')) = ''
  AND pg_temp.lc_notes('league_card_approved', pg_temp.lc_v('cardA')) <> '');
SELECT pg_temp.lc_ok('L2: the approved late app card counts on the board with no photo',
  pg_temp.lc_board('a') = 1);

-- 5b) L6: after its late window, a late card waiting for approval is still
-- approved or rejected; any other card of that month stays closed.
SELECT pg_temp.lc_sql(format($q$
  INSERT INTO public.league_cards (id, league_id, user_id, month, source, status, course, tee_time, played_on,
                                   announced_at, not_announced, league_handicap, holes, tee_verified, late_at)
  VALUES ('e1c00000-0000-4000-8000-000000000003', %1$L, %2$L, %3$L, 'offapp', 'submitted', %4$L::jsonb,
          %3$L::date + interval '10 hours', %3$L::date, NULL, true, 18, %6$L::jsonb, true, %3$L::date + interval '40 days'),
         ('e1c00000-0000-4000-8000-000000000004', %1$L, %5$L, %3$L, 'offapp', 'submitted', %4$L::jsonb,
          %3$L::date + interval '10 hours', %3$L::date, NULL, true, 18, %6$L::jsonb, true, %3$L::date + interval '40 days'),
         ('e1c00000-0000-4000-8000-000000000005', %1$L, %7$L, %3$L, 'offapp', 'submitted', %4$L::jsonb,
          %3$L::date + interval '10 hours', %3$L::date, NULL, true, 18, %6$L::jsonb, true, NULL)$q$,
  pg_temp.lc_v('league'), pg_temp.lc_v('u:m'), pg_temp.lc_v('prev2'), pg_temp.lc_v('course'),
  pg_temp.lc_v('u:n'), pg_temp.lc_v('h5'), pg_temp.lc_v('u:a')));
SELECT public.approve_league_card('e1c00000-0000-4000-8000-000000000003');
SELECT pg_temp.lc_ok('L6: a pending late card is approved after its late window',
  pg_temp.lc_n($s$SELECT count(*) FROM public.league_cards WHERE id = 'e1c00000-0000-4000-8000-000000000003'
                      AND approved_at IS NOT NULL AND status = 'confirmed' AND confirmation = 'admin'$s$) = 1);
SELECT public.void_league_card('e1c00000-0000-4000-8000-000000000004', 'Too late');
SELECT pg_temp.lc_ok('L6: a pending late card is rejected after its late window',
  pg_temp.lc_n($s$SELECT count(*) FROM public.league_cards WHERE id = 'e1c00000-0000-4000-8000-000000000004'
                      AND status = 'void' AND void_kind = 'admin'$s$) = 1);
SELECT pg_temp.lc_refuses('L6: an approved late card of a closed month is not voided',
  $s$SELECT public.void_league_card('e1c00000-0000-4000-8000-000000000003', 'x')$s$, 'month_closed');
SELECT pg_temp.lc_refuses('L6: a card that is not late stays closed with its month',
  $s$SELECT public.approve_league_card('e1c00000-0000-4000-8000-000000000005')$s$, 'month_closed');

-- 5c) L8: a member who joined after the late month gets no late card.
SELECT pg_temp.lc_sql(format($q$UPDATE public.league_members SET joined_at = now()
                                 WHERE league_id = %L AND user_id IN (%L, %L)$q$,
  pg_temp.lc_v('league'), pg_temp.lc_v('u:n'), pg_temp.lc_v('u:g')));
SELECT pg_temp.lc_sql($q$UPDATE public.league_cards SET status = 'missed'
                          WHERE id = 'e1c00000-0000-4000-8000-000000000002'$q$);
SELECT pg_temp.lc_as('n');
SELECT pg_temp.lc_refuses('L8: a late off-app card from a later joiner is refused',
  format($s$SELECT public.add_unannounced_league_card(%L, %L::jsonb, NULL, %L::date + 4, %L::jsonb, 90, 0, 0)$s$,
         pg_temp.lc_v('league'), pg_temp.lc_v('course'), pg_temp.lc_v('prev'), pg_temp.lc_v('h5')), 'joined_after_month');
SELECT pg_temp.lc_refuses('L8: a late app card from a later joiner is refused',
  format($s$SELECT public.add_late_app_league_card(%L, 't_lc_g', 'r0', 'pN')$s$, pg_temp.lc_v('league')),
  'joined_after_month');
SELECT pg_temp.lc_as('g');
SELECT pg_temp.lc_refuses('L8: a missed card resubmitted late by a later joiner is refused',
  format($s$SELECT public.submit_league_card('e1c00000-0000-4000-8000-000000000002', %L::jsonb, 90, 0, 0, NULL)$s$,
         pg_temp.lc_v('h5')), 'joined_after_month');

-- 6) Privileges -----------------------------------------------------------------------------
RESET ROLE;
INSERT INTO lc_smoke (name, ok, detail)
SELECT 'add_late_app_league_card: authenticated only',
       has_function_privilege('authenticated', 'public.add_late_app_league_card(uuid, text, text, text)', 'EXECUTE')
       AND NOT has_function_privilege('anon', 'public.add_late_app_league_card(uuid, text, text, text)', 'EXECUTE'),
       NULL;
INSERT INTO lc_smoke (name, ok, detail)
SELECT 'internal helpers: nobody executes them',
       count(*) = 4 AND bool_and(NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
                                AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')),
       string_agg(p.proname, ',')
  FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
 WHERE n.nspname = 'public'
   AND p.proname IN ('league_month_late_open','league_assert_month_open_or_late','league_assert_joined_by',
                     'notify_league_admins');

-- Verdict ------------------------------------------------------------------------------------------
DO $$
DECLARE v_failed text;
BEGIN
  SELECT string_agg(name || ' [' || COALESCE(detail, '') || ']', E'\n' ORDER BY seq) INTO v_failed
    FROM lc_smoke WHERE ok IS NOT TRUE;
  IF v_failed IS NOT NULL THEN
    RAISE EXCEPTION E'league late cards smoke failed:\n%', v_failed;
  END IF;
END $$;

SELECT seq, name, ok FROM lc_smoke ORDER BY seq;

ROLLBACK;
