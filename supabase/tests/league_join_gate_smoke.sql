-- ============================================================================
-- Smoke test for 20261126000001_league_join_gate.sql (run after
-- 20261126000000_league_join_requests.sql): accounts only, admin approval in
-- leagues with reserved spots, every spot in the previews, the guest card
-- guard, and the pending board.
--
-- Same conventions as league_invitees_smoke.sql: plain SQL, one row per check
-- in the temp table `jg_smoke`, a final DO block RAISEs listing every failure,
-- and the whole run is one transaction ending in ROLLBACK.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/league_join_gate_smoke.sql
--
-- Cast: A Ana Admin; two leagues by A: "Gate Spots" (spots "Pablo Spot" and
-- "Free Spot") and "Gate Open" (no spots). G a guest, not a member; H a guest
-- who is already a member of Gate Spots (from before the gate); O an account
-- that claims Pablo Spot; N an account reclaiming it (rejected); P an account joining
-- Gate Spots without a spot (then taking Free Spot); Q an account joining
-- Gate Open; R an account with no request (later an old app, p_client 1).
-- O also leaves and picks their own spot again (a request).
-- ============================================================================

BEGIN;

CREATE TEMP TABLE jg_smoke (seq serial, name text, ok boolean, detail text) ON COMMIT DROP;
CREATE TEMP TABLE jg_ctx (k text PRIMARY KEY, v text) ON COMMIT DROP;
GRANT ALL ON jg_smoke, jg_ctx TO authenticated, anon;
GRANT USAGE ON SEQUENCE jg_smoke_seq_seq TO authenticated, anon;

INSERT INTO auth.users (id, instance_id, aud, role, email, is_anonymous, created_at, updated_at)
SELECT u.id::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       u.email, u.anon, now(), now()
  FROM (VALUES ('d2000000-0000-4000-8000-00000000000a', 'jg-smoke-a@example.invalid', false),
               ('d2000000-0000-4000-8000-000000000001', NULL,                         true),
               ('d2000000-0000-4000-8000-000000000002', NULL,                         true),
               ('d2000000-0000-4000-8000-000000000003', 'jg-smoke-o@example.invalid', false),
               ('d2000000-0000-4000-8000-000000000004', 'jg-smoke-n@example.invalid', false),
               ('d2000000-0000-4000-8000-000000000005', 'jg-smoke-p@example.invalid', false),
               ('d2000000-0000-4000-8000-000000000006', 'jg-smoke-q@example.invalid', false),
               ('d2000000-0000-4000-8000-000000000007', 'jg-smoke-r@example.invalid', false)) u(id, email, anon);

INSERT INTO public.profiles (user_id, display_name)
VALUES ('d2000000-0000-4000-8000-00000000000a', 'Ana Admin'),
       ('d2000000-0000-4000-8000-000000000001', 'Gus Guest'),
       ('d2000000-0000-4000-8000-000000000002', 'Hugo Guest'),
       ('d2000000-0000-4000-8000-000000000003', 'Olga Old'),
       ('d2000000-0000-4000-8000-000000000004', 'Nacho New'),
       ('d2000000-0000-4000-8000-000000000005', 'Paula Pending'),
       ('d2000000-0000-4000-8000-000000000006', 'Quique Open'),
       ('d2000000-0000-4000-8000-000000000007', 'Rosa Nobody')
ON CONFLICT (user_id) DO UPDATE SET display_name = EXCLUDED.display_name;

INSERT INTO jg_ctx VALUES
  ('course', '{"name":"Gate Muni","tee":"Blancas","slope":120,"rating":70.0,"holes":[{"n":1,"par":4,"si":3},{"n":2,"par":4,"si":5},{"n":3,"par":3,"si":7},{"n":4,"par":5,"si":1},{"n":5,"par":4,"si":9},{"n":6,"par":4,"si":11},{"n":7,"par":3,"si":13},{"n":8,"par":4,"si":15},{"n":9,"par":5,"si":17},{"n":10,"par":4,"si":4},{"n":11,"par":3,"si":6},{"n":12,"par":5,"si":2},{"n":13,"par":4,"si":8},{"n":14,"par":4,"si":10},{"n":15,"par":4,"si":12},{"n":16,"par":3,"si":14},{"n":17,"par":5,"si":16},{"n":18,"par":4,"si":18}]}'),
  ('holes', '{"1":5,"2":5,"3":3,"4":6,"5":5,"6":5,"7":3,"8":5,"9":6,"10":5,"11":3,"12":6,"13":5,"14":4,"15":5,"16":3,"17":5,"18":4}');

-- 1) A creates both leagues --------------------------------------------------------------
SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-00000000000a","role":"authenticated","is_anonymous":false}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE r jsonb;
BEGIN
  r := public.create_league('Gate Spots', '2026-01-01', '2027-12-31', NULL, 30, 0,
         '[{"user_id":"d2000000-0000-4000-8000-00000000000a","handicap":10},
           {"name":"Pablo Spot","handicap":18},
           {"name":"Free Spot","handicap":20}]'::jsonb);
  INSERT INTO jg_ctx VALUES ('code', r->>'invite_code'), ('league', r->>'id');
  r := public.create_league('Gate Open', '2026-01-01', '2027-12-31', NULL, 30, 0, '[]'::jsonb);
  INSERT INTO jg_ctx VALUES ('code2', r->>'invite_code'), ('league2', r->>'id');
END $$;

RESET ROLE;
INSERT INTO jg_ctx SELECT 'inv:' || name, id::text FROM public.league_invitees
 WHERE league_id = (SELECT v::uuid FROM jg_ctx WHERE k='league');
-- H joined before the gate existed: a guest who is already a member.
INSERT INTO public.league_members (league_id, user_id, role, league_handicap, joined_at)
VALUES ((SELECT v::uuid FROM jg_ctx WHERE k='league'), 'd2000000-0000-4000-8000-000000000002', 'member', 15, now());

-- 2) D1: a guest who is not a member is refused; a guest member is still in ---------------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-000000000001","role":"authenticated","is_anonymous":true}', true);
DO $$
DECLARE v_hint text;
BEGIN
  PERFORM public.join_league((SELECT v FROM jg_ctx WHERE k='code2'), 12, 'Gus Guest', NULL, 2);
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('a guest cannot join a league (no spots)', false, 'no error');
EXCEPTION WHEN others THEN
  GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('a guest cannot join a league (no spots)',
    SQLSTATE = 'P0001' AND v_hint = 'account_required', SQLERRM);
END $$;
DO $$
DECLARE v_hint text;
BEGIN
  PERFORM public.join_league((SELECT v FROM jg_ctx WHERE k='code'), NULL, NULL,
                             (SELECT v::uuid FROM jg_ctx WHERE k='inv:Free Spot'), 2);
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('a guest cannot take a free spot', false, 'no error');
EXCEPTION WHEN others THEN
  GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('a guest cannot take a free spot',
    SQLSTATE = 'P0001' AND v_hint = 'account_required', SQLERRM);
END $$;

SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-000000000002","role":"authenticated","is_anonymous":true}', true);
DO $$
DECLARE r jsonb;
BEGIN
  r := public.join_league((SELECT v FROM jg_ctx WHERE k='code'), NULL, NULL, NULL, 2);
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('a guest who is a member is still "in" (pending false)',
    r->>'league_id' = (SELECT v FROM jg_ctx WHERE k='league') AND (r->>'pending')::boolean = false, r::text);
END $$;

RESET ROLE;
INSERT INTO jg_smoke (name, ok, detail)
SELECT 'the refused guest left no member row and no request',
       NOT EXISTS (SELECT 1 FROM public.league_members WHERE user_id = 'd2000000-0000-4000-8000-000000000001')
   AND NOT EXISTS (SELECT 1 FROM public.league_join_requests WHERE user_id = 'd2000000-0000-4000-8000-000000000001'),
       NULL;

-- 3) D6: a free spot is immediate; D4: no spot in a league without spots is immediate ------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-000000000003","role":"authenticated","is_anonymous":false}', true);
DO $$
DECLARE r jsonb;
BEGIN
  r := public.join_league((SELECT v FROM jg_ctx WHERE k='code'), NULL, NULL,
                          (SELECT v::uuid FROM jg_ctx WHERE k='inv:Pablo Spot'), 2);
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('a free spot: answered at once (pending false)',
    (r->>'pending')::boolean = false AND NOT r ? 'request_id', r::text);
END $$;

SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-000000000006","role":"authenticated","is_anonymous":false}', true);
DO $$
DECLARE r jsonb;
BEGIN
  r := public.join_league((SELECT v FROM jg_ctx WHERE k='code2'), 14, NULL, NULL, 2);
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('no spot, league without spots: answered at once',
    (r->>'pending')::boolean = false AND NOT r ? 'request_id', r::text);
END $$;

-- Membership is read as the table owner (league_is_member is internal).
RESET ROLE;
INSERT INTO jg_smoke (name, ok, detail)
SELECT 'free spot and no-spot-league joins are active members now',
       public.league_is_member((SELECT v::uuid FROM jg_ctx WHERE k='league'), 'd2000000-0000-4000-8000-000000000003')
   AND public.league_is_member((SELECT v::uuid FROM jg_ctx WHERE k='league2'), 'd2000000-0000-4000-8000-000000000006')
   AND (SELECT claimed_by FROM public.league_invitees
         WHERE id = (SELECT v::uuid FROM jg_ctx WHERE k='inv:Pablo Spot')) = 'd2000000-0000-4000-8000-000000000003',
       NULL;
SET LOCAL ROLE authenticated;

-- 4) A claimed spot becomes a reclaim request; no spot in a league with spots waits ------
SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-000000000004","role":"authenticated","is_anonymous":false}', true);
DO $$
DECLARE r jsonb;
BEGIN
  r := public.join_league((SELECT v FROM jg_ctx WHERE k='code'), NULL, 'Nacho',
                          (SELECT v::uuid FROM jg_ctx WHERE k='inv:Pablo Spot'), 2);
  INSERT INTO jg_ctx VALUES ('req:N', r->>'request_id');
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('a claimed spot: pending reclaim request',
    (r->>'pending')::boolean AND r->>'kind' = 'reclaim' AND r->>'request_id' IS NOT NULL
      AND r->>'league_id' = (SELECT v FROM jg_ctx WHERE k='league'), r::text);
END $$;

SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-000000000005","role":"authenticated","is_anonymous":false}', true);
DO $$
DECLARE r jsonb;
BEGIN
  r := public.join_league((SELECT v FROM jg_ctx WHERE k='code'), 22, NULL, NULL, 2);
  INSERT INTO jg_ctx VALUES ('req:P', r->>'request_id');
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('no spot, league with spots: pending new request',
    (r->>'pending')::boolean AND r->>'kind' = 'new' AND r->>'request_id' IS NOT NULL, r::text);
END $$;

RESET ROLE;
INSERT INTO jg_smoke (name, ok, detail)
SELECT 'pending joins write no member row; the requests hold kind, spot and handicap',
       NOT EXISTS (SELECT 1 FROM public.league_members
                    WHERE league_id = (SELECT v::uuid FROM jg_ctx WHERE k='league')
                      AND user_id IN ('d2000000-0000-4000-8000-000000000004', 'd2000000-0000-4000-8000-000000000005'))
   AND (SELECT kind = 'reclaim' AND status = 'pending' AND display_name = 'Nacho'
               AND invitee_id = (SELECT v::uuid FROM jg_ctx WHERE k='inv:Pablo Spot')
               AND spot_holder = 'd2000000-0000-4000-8000-000000000003'
          FROM public.league_join_requests WHERE id = (SELECT v::uuid FROM jg_ctx WHERE k='req:N'))
   AND (SELECT kind = 'new' AND status = 'pending' AND proposed_handicap = 22.0
          FROM public.league_join_requests WHERE id = (SELECT v::uuid FROM jg_ctx WHERE k='req:P')),
       NULL;
INSERT INTO jg_smoke (name, ok, detail)
SELECT 'the spot is still O''s',
       claimed_by = 'd2000000-0000-4000-8000-000000000003', claimed_by::text
  FROM public.league_invitees WHERE id = (SELECT v::uuid FROM jg_ctx WHERE k='inv:Pablo Spot');

-- 5) Previews: every spot, claimed flagged; my request -----------------------------------
SELECT set_config('request.jwt.claims', '{"role":"anon"}', true);
SET LOCAL ROLE anon;
DO $$
DECLARE r jsonb;
BEGIN
  r := public.get_league_invite_preview((SELECT v FROM jg_ctx WHERE k='code'));
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('invite preview: every spot as {id,name,claimed}',
    jsonb_array_length(r->'invitees') = 2
      AND (r->'invitees') @> '[{"name":"Pablo Spot","claimed":true},{"name":"Free Spot","claimed":false}]'::jsonb
      AND (SELECT bool_and((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(e) k) = ARRAY['claimed','id','name'])
             FROM jsonb_array_elements(r->'invitees') e),
    r->>'invitees');
  -- The reclaim step: a claimed spot carries its holder's league handicap,
  -- card count (none yet) and claim date; a free spot carries none of them.
  r := public.get_league_invitee((SELECT v FROM jg_ctx WHERE k='code'), (SELECT v::uuid FROM jg_ctx WHERE k='inv:Pablo Spot'));
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('spot read: a claimed spot shows the holder''s handicap, cards and date',
    (r->>'claimed')::boolean AND (r->>'holder_handicap')::numeric = 18.0
      AND (r->>'holder_cards')::int = 0 AND r->>'claimed_at' IS NOT NULL,
    r::text);
  r := public.get_league_invitee((SELECT v FROM jg_ctx WHERE k='code'), (SELECT v::uuid FROM jg_ctx WHERE k='inv:Free Spot'));
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('spot read: a free spot has no holder fields',
    NOT (r->>'claimed')::boolean AND (r->>'handicap')::numeric = 20.0
      AND NOT r ? 'holder_handicap' AND NOT r ? 'holder_cards' AND NOT r ? 'claimed_at',
    r::text);
END $$;

RESET ROLE;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-000000000005","role":"authenticated","is_anonymous":false}', true);
DO $$
DECLARE r jsonb;
BEGIN
  r := public.get_league_by_code((SELECT v FROM jg_ctx WHERE k='code'));
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('get_league_by_code: every spot flagged, my pending request, not a member',
    jsonb_array_length(r->'invitees') = 2
      AND (r->'invitees') @> '[{"name":"Pablo Spot","claimed":true}]'::jsonb
      AND r #>> '{my_request,id}' = (SELECT v FROM jg_ctx WHERE k='req:P')
      AND r #>> '{my_request,kind}' = 'new' AND r #>> '{my_request,status}' = 'pending'
      AND r -> 'my_request' ? 'spot_name'
      AND (r->>'is_member')::boolean = false,
    r::text);
END $$;

SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-000000000007","role":"authenticated","is_anonymous":false}', true);
INSERT INTO jg_smoke (name, ok, detail)
SELECT 'get_league_by_code: no request -> my_request null',
       (r -> 'my_request') = 'null'::jsonb, r::text
  FROM (SELECT public.get_league_by_code((SELECT v FROM jg_ctx WHERE k='code')) AS r) x;

-- 6) D5: the pending board -------------------------------------------------------------------
SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-000000000005","role":"authenticated","is_anonymous":false}', true);
DO $$
DECLARE r jsonb;
BEGIN
  r := public.get_pending_league_board(lower((SELECT v FROM jg_ctx WHERE k='code')));
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('pending board: {league, members, cards} without the requester',
    r #>> '{league,name}' = 'Gate Spots' AND jsonb_typeof(r->'members') = 'array' AND jsonb_typeof(r->'cards') = 'array'
      AND (SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(r) k) = ARRAY['cards','league','members']
      AND NOT (r->'members') @> '[{"name":"Paula P."}]'::jsonb
      AND NOT position('Paula' IN (r->'members')::text) > 0
      AND jsonb_array_length(r->'members') = 3,   -- A, H and O
    r::text);
END $$;

SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-000000000007","role":"authenticated","is_anonymous":false}', true);
DO $$
BEGIN
  PERFORM public.get_pending_league_board((SELECT v FROM jg_ctx WHERE k='code'));
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('pending board: refused without a pending request', false, 'no error');
EXCEPTION WHEN others THEN
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('pending board: refused without a pending request', SQLSTATE = '42501', SQLERRM);
END $$;
-- A member has no pending request either.
SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-000000000003","role":"authenticated","is_anonymous":false}', true);
DO $$
BEGIN
  PERFORM public.get_pending_league_board((SELECT v FROM jg_ctx WHERE k='code'));
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('pending board: refused to a member', false, 'no error');
EXCEPTION WHEN others THEN
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('pending board: refused to a member', SQLSTATE = '42501', SQLERRM);
END $$;

-- A rejected requester still reads the board; the admin turns N down first.
SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-00000000000a","role":"authenticated","is_anonymous":false}', true);
SELECT public.decide_league_join_request((SELECT v::uuid FROM jg_ctx WHERE k='req:N'), false);
SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-000000000004","role":"authenticated","is_anonymous":false}', true);
DO $$
DECLARE r jsonb;
BEGIN
  r := public.get_pending_league_board((SELECT v FROM jg_ctx WHERE k='code'));
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('pending board: a rejected requester still reads it',
    r #>> '{league,name}' = 'Gate Spots' AND jsonb_array_length(r->'members') = 3, r::text);
EXCEPTION WHEN others THEN
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('pending board: a rejected requester still reads it', false, SQLSTATE || ' ' || SQLERRM);
END $$;

-- 7) D2: a guest member starts no card; an account does ---------------------------------------
SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-000000000002","role":"authenticated","is_anonymous":true}', true);
DO $$
DECLARE v_hint text;
BEGIN
  PERFORM public.add_unannounced_league_card((SELECT v::uuid FROM jg_ctx WHERE k='league'),
            (SELECT v::jsonb FROM jg_ctx WHERE k='course'), NULL, current_date,
            (SELECT v::jsonb FROM jg_ctx WHERE k='holes'), 85, 30, 17);
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('a guest member cannot add a card', false, 'no error');
EXCEPTION WHEN others THEN
  GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('a guest member cannot add a card',
    SQLSTATE = 'P0001' AND v_hint = 'account_required', SQLSTATE || ' ' || SQLERRM);
END $$;
DO $$
DECLARE v_hint text;
BEGIN
  PERFORM public.announce_league_card((SELECT v::uuid FROM jg_ctx WHERE k='league'), 'offapp',
            (SELECT v::jsonb FROM jg_ctx WHERE k='course'), now() + interval '1 day', NULL, NULL, NULL);
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('a guest member cannot announce a card', false, 'no error');
EXCEPTION WHEN others THEN
  GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('a guest member cannot announce a card',
    SQLSTATE = 'P0001' AND v_hint = 'account_required', SQLSTATE || ' ' || SQLERRM);
END $$;

SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-000000000003","role":"authenticated","is_anonymous":false}', true);
DO $$
DECLARE r jsonb;
BEGIN
  r := public.add_unannounced_league_card((SELECT v::uuid FROM jg_ctx WHERE k='league'),
         (SELECT v::jsonb FROM jg_ctx WHERE k='course'), NULL, current_date,
         (SELECT v::jsonb FROM jg_ctx WHERE k='holes'), 85, 30, 17);
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('an account member adds a card', r->>'id' IS NOT NULL, r::text);
EXCEPTION WHEN others THEN
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('an account member adds a card', false, SQLSTATE || ' ' || SQLERRM);
END $$;

RESET ROLE;
INSERT INTO jg_smoke (name, ok, detail)
SELECT 'the guard is a BEFORE INSERT trigger on league_cards',
       count(*) = 1, NULL
  FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
 WHERE c.relname = 'league_cards' AND t.tgname = 'league_cards_account_guard' AND NOT t.tgisinternal;
INSERT INTO jg_smoke (name, ok, detail)
SELECT 'no card was stored for the guest member',
       NOT EXISTS (SELECT 1 FROM public.league_cards WHERE user_id = 'd2000000-0000-4000-8000-000000000002'), NULL;

-- 8) Joining through a free spot closes my pending request ----------------------------------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-000000000005","role":"authenticated","is_anonymous":false}', true);
SELECT public.join_league((SELECT v FROM jg_ctx WHERE k='code'), NULL, NULL,
                          (SELECT v::uuid FROM jg_ctx WHERE k='inv:Free Spot'), 2);
RESET ROLE;
INSERT INTO jg_smoke (name, ok, detail)
SELECT 'P took Free Spot: member at once, the pending request cancelled',
       public.league_is_member((SELECT v::uuid FROM jg_ctx WHERE k='league'), 'd2000000-0000-4000-8000-000000000005')
   AND (SELECT status FROM public.league_join_requests WHERE id = (SELECT v::uuid FROM jg_ctx WHERE k='req:P')) = 'cancelled',
       (SELECT status FROM public.league_join_requests WHERE id = (SELECT v::uuid FROM jg_ctx WHERE k='req:P'));

-- 8b) Leaving keeps the spot; picking it again asks the admin ------------------------------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-000000000003","role":"authenticated","is_anonymous":false}', true);
SELECT public.leave_league((SELECT v::uuid FROM jg_ctx WHERE k='league'));
DO $$
DECLARE r jsonb;
BEGIN
  r := public.join_league((SELECT v FROM jg_ctx WHERE k='code'), 18, NULL,
                          (SELECT v::uuid FROM jg_ctx WHERE k='inv:Pablo Spot'), 2);
  INSERT INTO jg_ctx VALUES ('req:O', r->>'request_id');
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('a member who left and picks their own spot gets a new request',
    (r->>'pending')::boolean AND r->>'kind' = 'new' AND r->>'request_id' IS NOT NULL, r::text);
  -- The same request again: one row, one log entry, one notice.
  PERFORM public.join_league((SELECT v FROM jg_ctx WHERE k='code'), 18, NULL,
                             (SELECT v::uuid FROM jg_ctx WHERE k='inv:Pablo Spot'), 2);
END $$;
RESET ROLE;
INSERT INTO jg_smoke (name, ok, detail)
SELECT 'O is not back yet; the spot is still O''s and on the request; the re-send logged and notified nothing new',
       NOT public.league_is_member((SELECT v::uuid FROM jg_ctx WHERE k='league'), 'd2000000-0000-4000-8000-000000000003')
   AND (SELECT kind = 'new' AND invitee_id = (SELECT v::uuid FROM jg_ctx WHERE k='inv:Pablo Spot')
          FROM public.league_join_requests WHERE id = (SELECT v::uuid FROM jg_ctx WHERE k='req:O'))
   AND (SELECT claimed_by FROM public.league_invitees
         WHERE id = (SELECT v::uuid FROM jg_ctx WHERE k='inv:Pablo Spot')) = 'd2000000-0000-4000-8000-000000000003'
   AND (SELECT count(*) FROM public.league_member_events
         WHERE league_id = (SELECT v::uuid FROM jg_ctx WHERE k='league') AND kind = 'join_requested'
           AND user_id = 'd2000000-0000-4000-8000-000000000003') = 1
   AND (SELECT count(*) FROM public.notifications
         WHERE type = 'league_join_requested' AND data->>'request_id' = (SELECT v FROM jg_ctx WHERE k='req:O')) = 1,
       NULL;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-00000000000a","role":"authenticated","is_anonymous":false}', true);
SELECT public.decide_league_join_request((SELECT v::uuid FROM jg_ctx WHERE k='req:O'), true);
RESET ROLE;
INSERT INTO jg_smoke (name, ok, detail)
SELECT 'approved: O is back on the same member row and still holds the spot',
       public.league_is_member((SELECT v::uuid FROM jg_ctx WHERE k='league'), 'd2000000-0000-4000-8000-000000000003')
   AND (SELECT claimed_by FROM public.league_invitees
         WHERE id = (SELECT v::uuid FROM jg_ctx WHERE k='inv:Pablo Spot')) = 'd2000000-0000-4000-8000-000000000003'
   AND (SELECT count(*) FROM public.league_members
         WHERE league_id = (SELECT v::uuid FROM jg_ctx WHERE k='league')
           AND user_id = 'd2000000-0000-4000-8000-000000000003') = 1,
       NULL;

-- 8c) An app from before the gate (p_client omitted = 1) ---------------------------------------
-- A spot an old app can still take at once.
INSERT INTO public.league_invitees (league_id, name, handicap, created_by)
VALUES ((SELECT v::uuid FROM jg_ctx WHERE k='league'), 'Old App Spot', 16, 'd2000000-0000-4000-8000-00000000000a');
INSERT INTO jg_ctx SELECT 'inv:Old App Spot', id::text FROM public.league_invitees
 WHERE league_id = (SELECT v::uuid FROM jg_ctx WHERE k='league') AND name = 'Old App Spot';
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-000000000001","role":"authenticated","is_anonymous":true}', true);
DO $$
DECLARE v_hint text;
BEGIN
  PERFORM public.join_league((SELECT v FROM jg_ctx WHERE k='code2'), 12, 'Gus Guest');
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('old app, guest: update_required', false, 'no error');
EXCEPTION WHEN others THEN
  GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('old app, guest: update_required',
    SQLSTATE = 'P0001' AND v_hint = 'update_required'
      AND SQLERRM = 'Actualiza la app para unirte a esta liga. Update the app to join this league.', SQLERRM);
END $$;
SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-000000000007","role":"authenticated","is_anonymous":false}', true);
DO $$
DECLARE v_hint text;
BEGIN
  PERFORM public.join_league((SELECT v FROM jg_ctx WHERE k='code'), 20);
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('old app, no spot in a league with spots: update_required', false, 'no error');
EXCEPTION WHEN others THEN
  GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('old app, no spot in a league with spots: update_required',
    SQLSTATE = 'P0001' AND v_hint = 'update_required', SQLERRM);
END $$;
DO $$
DECLARE v_hint text;
BEGIN
  PERFORM public.join_league((SELECT v FROM jg_ctx WHERE k='code'), NULL, NULL,
                             (SELECT v::uuid FROM jg_ctx WHERE k='inv:Pablo Spot'));
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('old app, a claimed spot: update_required', false, 'no error');
EXCEPTION WHEN others THEN
  GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('old app, a claimed spot: update_required',
    SQLSTATE = 'P0001' AND v_hint = 'update_required', SQLERRM);
END $$;
DO $$
DECLARE r jsonb;
BEGIN
  r := public.join_league((SELECT v FROM jg_ctx WHERE k='code2'), 21);
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('old app, a league without spots: joins at once',
    r->>'league_id' = (SELECT v FROM jg_ctx WHERE k='league2') AND NOT (r->>'pending')::boolean, r::text);
  r := public.join_league((SELECT v FROM jg_ctx WHERE k='code'), NULL, NULL,
                          (SELECT v::uuid FROM jg_ctx WHERE k='inv:Old App Spot'));
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('old app, a free spot: joins at once',
    r->>'league_id' = (SELECT v FROM jg_ctx WHERE k='league') AND NOT (r->>'pending')::boolean, r::text);
END $$;
RESET ROLE;
INSERT INTO jg_smoke (name, ok, detail)
SELECT 'old app refusals wrote nothing; its free spot is a membership',
       NOT EXISTS (SELECT 1 FROM public.league_join_requests WHERE user_id = 'd2000000-0000-4000-8000-000000000007')
   AND NOT EXISTS (SELECT 1 FROM public.league_members WHERE user_id = 'd2000000-0000-4000-8000-000000000001')
   AND public.league_is_member((SELECT v::uuid FROM jg_ctx WHERE k='league'), 'd2000000-0000-4000-8000-000000000007')
   AND (SELECT claimed_by FROM public.league_invitees
         WHERE id = (SELECT v::uuid FROM jg_ctx WHERE k='inv:Old App Spot')) = 'd2000000-0000-4000-8000-000000000007',
       NULL;

-- 8d) Released from a spot, R picks it again: a request, and approval gives it back -----------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-00000000000a","role":"authenticated","is_anonymous":false}', true);
SELECT public.release_league_invitee((SELECT v::uuid FROM jg_ctx WHERE k='league'),
                                     (SELECT v::uuid FROM jg_ctx WHERE k='inv:Old App Spot'));
SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-000000000007","role":"authenticated","is_anonymous":false}', true);
DO $$
DECLARE r jsonb;
BEGIN
  r := public.join_league((SELECT v FROM jg_ctx WHERE k='code'), 16, NULL,
                          (SELECT v::uuid FROM jg_ctx WHERE k='inv:Old App Spot'), 2);
  INSERT INTO jg_ctx VALUES ('req:R', r->>'request_id');
  INSERT INTO jg_smoke (name, ok, detail) VALUES ('a released player picking the freed spot gets a new request',
    (r->>'pending')::boolean AND r->>'kind' = 'new', r::text);
END $$;
RESET ROLE;
INSERT INTO jg_smoke (name, ok, detail)
SELECT 'R is not back; the spot stays free; the request records it',
       NOT public.league_is_member((SELECT v::uuid FROM jg_ctx WHERE k='league'), 'd2000000-0000-4000-8000-000000000007')
   AND (SELECT claimed_by IS NULL FROM public.league_invitees
         WHERE id = (SELECT v::uuid FROM jg_ctx WHERE k='inv:Old App Spot'))
   AND (SELECT invitee_id = (SELECT v::uuid FROM jg_ctx WHERE k='inv:Old App Spot') AND spot_holder IS NULL
          FROM public.league_join_requests WHERE id = (SELECT v::uuid FROM jg_ctx WHERE k='req:R')),
       NULL;
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"d2000000-0000-4000-8000-00000000000a","role":"authenticated","is_anonymous":false}', true);
SELECT public.decide_league_join_request((SELECT v::uuid FROM jg_ctx WHERE k='req:R'), true, 19);
RESET ROLE;
INSERT INTO jg_smoke (name, ok, detail)
SELECT 'approved: R is back on 19 and holds the spot again, the claim logged by the admin',
       public.league_is_member((SELECT v::uuid FROM jg_ctx WHERE k='league'), 'd2000000-0000-4000-8000-000000000007')
   AND (SELECT league_handicap FROM public.league_members
         WHERE league_id = (SELECT v::uuid FROM jg_ctx WHERE k='league')
           AND user_id = 'd2000000-0000-4000-8000-000000000007') = 19.0
   AND (SELECT claimed_by FROM public.league_invitees
         WHERE id = (SELECT v::uuid FROM jg_ctx WHERE k='inv:Old App Spot')) = 'd2000000-0000-4000-8000-000000000007'
   AND EXISTS (SELECT 1 FROM public.league_member_events
                WHERE league_id = (SELECT v::uuid FROM jg_ctx WHERE k='league') AND kind = 'spot_claimed'
                  AND user_id = 'd2000000-0000-4000-8000-000000000007'
                  AND actor_user_id = 'd2000000-0000-4000-8000-00000000000a'),
       NULL;

-- 8e) A new account is named as typed (sign-up metadata), Google's name, else the email ------
INSERT INTO auth.users (id, instance_id, aud, role, email, is_anonymous, raw_user_meta_data, created_at, updated_at)
VALUES ('d2000000-0000-4000-8000-000000000011', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
        'lucia.jg@example.invalid', false, '{"full_name":"Lucía Ortega","display_name":"Lucía Ortega"}', now(), now()),
       ('d2000000-0000-4000-8000-000000000012', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
        'gus.jg@example.invalid', false, '{"name":"Gus Google","full_name":"Gus Google","avatar_url":"x"}', now(), now()),
       ('d2000000-0000-4000-8000-000000000013', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
        'plain.jg@example.invalid', false, '{}', now(), now());
INSERT INTO jg_smoke (name, ok, detail)
SELECT 'new profiles: the typed name, the Google name, else the email''s local part',
       (SELECT display_name FROM public.profiles WHERE user_id = 'd2000000-0000-4000-8000-000000000011') = 'Lucía Ortega'
   AND (SELECT display_name FROM public.profiles WHERE user_id = 'd2000000-0000-4000-8000-000000000012') = 'Gus Google'
   AND (SELECT display_name FROM public.profiles WHERE user_id = 'd2000000-0000-4000-8000-000000000013') = 'plain.jg',
       (SELECT string_agg(display_name, ' | ') FROM public.profiles
         WHERE user_id IN ('d2000000-0000-4000-8000-000000000011', 'd2000000-0000-4000-8000-000000000012',
                           'd2000000-0000-4000-8000-000000000013'));

-- 9) Grants -------------------------------------------------------------------------------
INSERT INTO jg_smoke (name, ok, detail)
SELECT 'grants: pending board for authenticated only; internals for nobody; public board unchanged',
       has_function_privilege('authenticated', 'public.get_pending_league_board(text)', 'EXECUTE')
   AND NOT has_function_privilege('anon', 'public.get_pending_league_board(text)', 'EXECUTE')
   AND NOT has_function_privilege('authenticated', 'public.league_board_payload(uuid, text)', 'EXECUTE')
   AND NOT has_function_privilege('anon', 'public.league_board_payload(uuid, text)', 'EXECUTE')
   AND NOT has_function_privilege('authenticated', 'public.league_invitee_list(uuid)', 'EXECUTE')
   AND NOT has_function_privilege('anon', 'public.league_invitee_list(uuid)', 'EXECUTE')
   AND has_function_privilege('anon', 'public.get_public_league_board(text)', 'EXECUTE')
   AND has_function_privilege('anon', 'public.get_league_invite_preview(text)', 'EXECUTE')
   AND has_function_privilege('anon', 'public.get_league_invitee(text, uuid)', 'EXECUTE')
   AND NOT has_function_privilege('anon', 'public.join_league(text, numeric, text, uuid, int)', 'EXECUTE')
   AND has_function_privilege('authenticated', 'public.join_league(text, numeric, text, uuid, int)', 'EXECUTE'),
       NULL;

-- Verdict ------------------------------------------------------------------------------------
DO $$
DECLARE v_failed text;
BEGIN
  SELECT string_agg(name || ' [' || COALESCE(detail, '') || ']', E'\n' ORDER BY seq) INTO v_failed
    FROM jg_smoke WHERE ok IS NOT TRUE;
  IF v_failed IS NOT NULL THEN
    RAISE EXCEPTION E'league join gate smoke failed:\n%', v_failed;
  END IF;
END $$;

SELECT seq, name, ok FROM jg_smoke ORDER BY seq;

ROLLBACK;
