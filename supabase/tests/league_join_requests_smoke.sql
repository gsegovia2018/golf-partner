-- ============================================================================
-- Smoke test for 20261126000000_league_join_requests.sql — a player asks to
-- join a league (a new member, or reclaiming a spot another account holds),
-- an admin approves or rejects, and a reclaim moves the spot, the league
-- handicap and the cards to the new account.
--
-- Same conventions as league_invitees_smoke.sql: plain SQL, one row per check
-- in the temp table `jr_smoke`, a final DO block RAISEs listing every failure,
-- and the whole run is one transaction ending in ROLLBACK.
--
--   psql "$DB_URL" -v ON_ERROR_STOP=1 -f supabase/tests/league_join_requests_smoke.sql
--
-- Cast: A Ana Admin (admin); O a guest holding "Pablo Spot" with two cards,
-- N Pablo's new account (reclaims it); R asks to join without a spot
-- (approved, capped), S too (rejected), C too (cancels); K holds "Kiko Spot"
-- and K2 reclaims it but both have an October card; X holds "Xavi Spot", Y
-- reclaims it and the admin releases the spot before deciding.
-- league_open_join_request is internal, so it is called as the table owner.
-- ============================================================================

BEGIN;

CREATE TEMP TABLE jr_smoke (seq serial, name text, ok boolean, detail text) ON COMMIT DROP;
CREATE TEMP TABLE jr_ctx (k text PRIMARY KEY, v text) ON COMMIT DROP;
GRANT ALL ON jr_smoke, jr_ctx TO authenticated, anon;
GRANT USAGE ON SEQUENCE jr_smoke_seq_seq TO authenticated, anon;

INSERT INTO auth.users (id, instance_id, aud, role, email, is_anonymous, created_at, updated_at)
SELECT u.id::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       u.email, u.anon, now(), now()
  FROM (VALUES ('d1000000-0000-4000-8000-00000000000a', 'jr-smoke-a@example.invalid',  false),
               ('d1000000-0000-4000-8000-000000000001', NULL,                          true),
               ('d1000000-0000-4000-8000-000000000002', 'jr-smoke-n@example.invalid',  false),
               ('d1000000-0000-4000-8000-000000000003', 'jr-smoke-r@example.invalid',  false),
               ('d1000000-0000-4000-8000-000000000004', 'jr-smoke-s@example.invalid',  false),
               ('d1000000-0000-4000-8000-000000000005', 'jr-smoke-c@example.invalid',  false),
               ('d1000000-0000-4000-8000-000000000007', 'jr-smoke-k@example.invalid',  false),
               ('d1000000-0000-4000-8000-000000000008', 'jr-smoke-k2@example.invalid', false),
               ('d1000000-0000-4000-8000-000000000009', 'jr-smoke-x@example.invalid',  false),
               ('d1000000-0000-4000-8000-00000000000b', 'jr-smoke-y@example.invalid',  false)) u(id, email, anon);

INSERT INTO public.profiles (user_id, display_name)
VALUES ('d1000000-0000-4000-8000-00000000000a', 'Ana Admin'),
       ('d1000000-0000-4000-8000-000000000001', NULL),
       ('d1000000-0000-4000-8000-000000000002', 'Pablo New'),
       ('d1000000-0000-4000-8000-000000000003', 'Rita Real'),
       ('d1000000-0000-4000-8000-000000000004', 'Sara Real'),
       ('d1000000-0000-4000-8000-000000000005', 'Carla Real'),
       ('d1000000-0000-4000-8000-000000000007', 'Kiko Old'),
       ('d1000000-0000-4000-8000-000000000008', 'Kiko New'),
       ('d1000000-0000-4000-8000-000000000009', 'Xavi Old'),
       ('d1000000-0000-4000-8000-00000000000b', 'Xavi New')
ON CONFLICT (user_id) DO UPDATE SET display_name = EXCLUDED.display_name;

-- 1) A creates a league (cap 28) with three spots; O, K, X hold theirs -----------------
SELECT set_config('request.jwt.claims', '{"sub":"d1000000-0000-4000-8000-00000000000a","role":"authenticated","is_anonymous":false}', true);
SET LOCAL ROLE authenticated;
DO $$
DECLARE r jsonb;
BEGIN
  r := public.create_league('Join Request Smoke League', '2026-01-01', '2026-12-31', NULL, 28, 0,
         '[{"user_id":"d1000000-0000-4000-8000-00000000000a","handicap":10},
           {"name":"Pablo Spot","handicap":18},
           {"name":"Kiko Spot","handicap":14},
           {"name":"Xavi Spot","handicap":20}]'::jsonb);
  INSERT INTO jr_ctx VALUES ('code', r->>'invite_code'), ('league', r->>'id');
END $$;

RESET ROLE;
INSERT INTO jr_ctx SELECT 'inv:' || name, id::text FROM public.league_invitees
 WHERE league_id = (SELECT v::uuid FROM jr_ctx WHERE k='league');

-- O is a guest who claimed Pablo Spot before guests were kept out of leagues
-- (20261126000001): written as the rows that claim left behind, since
-- join_league now refuses a guest. A guest is named after the spot.
UPDATE public.profiles SET display_name = 'Pablo Spot'
 WHERE user_id = 'd1000000-0000-4000-8000-000000000001';
INSERT INTO public.league_members (league_id, user_id, role, league_handicap, joined_at)
VALUES ((SELECT v::uuid FROM jr_ctx WHERE k='league'), 'd1000000-0000-4000-8000-000000000001', 'member', 18, now());
UPDATE public.league_invitees SET claimed_by = 'd1000000-0000-4000-8000-000000000001', claimed_at = now()
 WHERE id = (SELECT v::uuid FROM jr_ctx WHERE k='inv:Pablo Spot');

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"d1000000-0000-4000-8000-000000000007","role":"authenticated","is_anonymous":false}', true);
SELECT public.join_league((SELECT v FROM jr_ctx WHERE k='code'), NULL, NULL,
                          (SELECT v::uuid FROM jr_ctx WHERE k='inv:Kiko Spot'), 2);
SELECT set_config('request.jwt.claims', '{"sub":"d1000000-0000-4000-8000-000000000009","role":"authenticated","is_anonymous":false}', true);
SELECT public.join_league((SELECT v FROM jr_ctx WHERE k='code'), NULL, NULL,
                          (SELECT v::uuid FROM jr_ctx WHERE k='inv:Xavi Spot'), 2);

-- O's history: two cards and a spot card already moved to O. K and K2 both
-- have an October card (K2 has no membership: an earlier, left account).
RESET ROLE;
INSERT INTO public.league_cards (league_id, user_id, month, source, status, played_on, league_handicap, points)
VALUES ((SELECT v::uuid FROM jr_ctx WHERE k='league'), 'd1000000-0000-4000-8000-000000000001',
        '2026-09-01', 'offapp', 'confirmed', '2026-09-12', 18, 34),
       ((SELECT v::uuid FROM jr_ctx WHERE k='league'), 'd1000000-0000-4000-8000-000000000001',
        '2026-10-01', 'offapp', 'confirmed', '2026-10-10', 18, 31),
       ((SELECT v::uuid FROM jr_ctx WHERE k='league'), 'd1000000-0000-4000-8000-000000000007',
        '2026-10-01', 'offapp', 'confirmed', '2026-10-03', 14, 30),
       ((SELECT v::uuid FROM jr_ctx WHERE k='league'), 'd1000000-0000-4000-8000-000000000008',
        '2026-10-01', 'offapp', 'confirmed', '2026-10-04', 14, 29);
INSERT INTO public.league_spot_cards (league_id, invitee_id, course, played_on, holes, proof_path,
                                      added_by, moved_at, moved_to)
VALUES ((SELECT v::uuid FROM jr_ctx WHERE k='league'), (SELECT v::uuid FROM jr_ctx WHERE k='inv:Pablo Spot'),
        '{"name":"Smoke Course"}'::jsonb, '2026-08-15', '{}'::jsonb, 'smoke/proof.jpg',
        'd1000000-0000-4000-8000-00000000000a', now(), 'd1000000-0000-4000-8000-000000000001');

INSERT INTO jr_smoke (name, ok, detail)
SELECT 'setup: O holds Pablo Spot at 18 with two cards',
       i.claimed_by = 'd1000000-0000-4000-8000-000000000001' AND m.league_handicap = 18.0
   AND (SELECT count(*) FROM public.league_cards c
         WHERE c.league_id = i.league_id AND c.user_id = 'd1000000-0000-4000-8000-000000000001') = 2,
       concat_ws(' / ', i.claimed_by, m.league_handicap)
  FROM public.league_invitees i
  JOIN public.league_members m ON m.league_id = i.league_id AND m.user_id = i.claimed_by
 WHERE i.id = (SELECT v::uuid FROM jr_ctx WHERE k='inv:Pablo Spot');

-- 2) Opening requests (internal function, as the owner) ----------------------------------
-- N first asks as new, then reclaims Pablo Spot: one pending request, replaced.
SELECT public.league_open_join_request((SELECT v::uuid FROM jr_ctx WHERE k='league'),
         'd1000000-0000-4000-8000-000000000002', 'new', NULL, NULL, 22);
INSERT INTO jr_ctx
SELECT 'req:N', public.league_open_join_request((SELECT v::uuid FROM jr_ctx WHERE k='league'),
         'd1000000-0000-4000-8000-000000000002', 'reclaim',
         (SELECT v::uuid FROM jr_ctx WHERE k='inv:Pablo Spot'), '  Pablo  ', NULL)::text;
INSERT INTO jr_ctx
SELECT 'req:R', public.league_open_join_request((SELECT v::uuid FROM jr_ctx WHERE k='league'),
         'd1000000-0000-4000-8000-000000000003', 'new', NULL, NULL, 40)::text;
INSERT INTO jr_ctx
SELECT 'req:S', public.league_open_join_request((SELECT v::uuid FROM jr_ctx WHERE k='league'),
         'd1000000-0000-4000-8000-000000000004', 'new', NULL, NULL, 12)::text;
INSERT INTO jr_ctx
SELECT 'req:C', public.league_open_join_request((SELECT v::uuid FROM jr_ctx WHERE k='league'),
         'd1000000-0000-4000-8000-000000000005', 'new', NULL, NULL, 15)::text;
INSERT INTO jr_ctx
SELECT 'req:K2', public.league_open_join_request((SELECT v::uuid FROM jr_ctx WHERE k='league'),
         'd1000000-0000-4000-8000-000000000008', 'reclaim',
         (SELECT v::uuid FROM jr_ctx WHERE k='inv:Kiko Spot'), NULL, NULL)::text;
INSERT INTO jr_ctx
SELECT 'req:Y', public.league_open_join_request((SELECT v::uuid FROM jr_ctx WHERE k='league'),
         'd1000000-0000-4000-8000-00000000000b', 'reclaim',
         (SELECT v::uuid FROM jr_ctx WHERE k='inv:Xavi Spot'), NULL, NULL)::text;

INSERT INTO jr_smoke (name, ok, detail)
SELECT 'open twice: one pending request, replaced by the reclaim (kind, spot, holder, name, handicap)',
       count(*) = 1
   AND bool_and(id = (SELECT v::uuid FROM jr_ctx WHERE k='req:N') AND kind = 'reclaim'
                AND invitee_id = (SELECT v::uuid FROM jr_ctx WHERE k='inv:Pablo Spot')
                AND spot_holder = 'd1000000-0000-4000-8000-000000000001'
                AND display_name = 'Pablo' AND proposed_handicap IS NULL AND status = 'pending'),
       string_agg(kind || ':' || status || ':' || COALESCE(display_name, 'null'), ', ')
  FROM public.league_join_requests
 WHERE league_id = (SELECT v::uuid FROM jr_ctx WHERE k='league')
   AND user_id = 'd1000000-0000-4000-8000-000000000002';

INSERT INTO jr_smoke (name, ok, detail)
SELECT 'open new: kind new, no spot, handicap as proposed (capped only on approval)',
       kind = 'new' AND invitee_id IS NULL AND spot_holder IS NULL AND proposed_handicap = 40.0
   AND status = 'pending', kind || ' ' || proposed_handicap
  FROM public.league_join_requests WHERE id = (SELECT v::uuid FROM jr_ctx WHERE k='req:R');

DO $$
BEGIN
  INSERT INTO public.league_join_requests (league_id, user_id, kind)
  VALUES ((SELECT v::uuid FROM jr_ctx WHERE k='league'), 'd1000000-0000-4000-8000-000000000003', 'new');
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('a second pending request is refused by the index', false, 'no error');
EXCEPTION WHEN unique_violation THEN
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('a second pending request is refused by the index', true, SQLERRM);
END $$;

DO $$
BEGIN
  PERFORM public.league_open_join_request((SELECT v::uuid FROM jr_ctx WHERE k='league'),
            'd1000000-0000-4000-8000-000000000001', 'new', NULL, NULL, NULL);
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('an active member cannot ask to join', false, 'no error');
EXCEPTION WHEN others THEN
  DECLARE v_hint text;
  BEGIN
    GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
    INSERT INTO jr_smoke (name, ok, detail) VALUES ('an active member cannot ask to join',
      SQLSTATE = 'P0001' AND v_hint = 'already_member', SQLERRM);
  END;
END $$;

DO $$
BEGIN
  PERFORM public.league_open_join_request((SELECT v::uuid FROM jr_ctx WHERE k='league'),
            'd1000000-0000-4000-8000-000000000003', 'reclaim', NULL, NULL, NULL);
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('a reclaim needs a spot of the league', false, 'no error');
EXCEPTION WHEN others THEN
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('a reclaim needs a spot of the league',
    SQLERRM = 'That spot is not in this league.', SQLERRM);
END $$;

INSERT INTO jr_smoke (name, ok, detail)
SELECT 'open logs join_requested (one per successful call, refusals log nothing)',
       count(*) = 7 AND bool_and(actor_user_id = user_id),
       count(*)::text
  FROM public.league_member_events
 WHERE league_id = (SELECT v::uuid FROM jr_ctx WHERE k='league') AND kind = 'join_requested';

-- N's two calls share one request (the second replaced the first), so the
-- admin heard twice: once 'new' (profile name, no spot), once 'reclaim'.
INSERT INTO jr_smoke (name, ok, detail)
SELECT 'open tells the admin: league_join_requested with kind, spot and request id',
       count(*) = 2
   AND count(*) FILTER (WHERE data->>'kind' = 'new' AND data->>'spot_name' IS NULL
                          AND data->>'actor_name' = 'Pablo New') = 1
   AND count(*) FILTER (WHERE data->>'kind' = 'reclaim' AND data->>'spot_name' = 'Pablo Spot'
                          AND data->>'actor_name' = 'Pablo'
                          AND data->>'invitee_id' = (SELECT v FROM jr_ctx WHERE k='inv:Pablo Spot')) = 1
   AND bool_and(data->>'league_name' = 'Join Request Smoke League'
                AND data->>'league_id' = (SELECT v FROM jr_ctx WHERE k='league')),
       string_agg(data::text, ' | ')
  FROM public.notifications
 WHERE user_id = 'd1000000-0000-4000-8000-00000000000a' AND type = 'league_join_requested'
   AND data->>'request_id' = (SELECT v FROM jr_ctx WHERE k='req:N');

-- R sends the very same request again: refreshed quietly, no new log or notice.
SELECT public.league_open_join_request((SELECT v::uuid FROM jr_ctx WHERE k='league'),
         'd1000000-0000-4000-8000-000000000003', 'new', NULL, NULL, 40);
INSERT INTO jr_smoke (name, ok, detail)
SELECT 'an identical re-send keeps the request and logs and notifies nothing',
       (SELECT count(*) FROM public.league_join_requests
         WHERE league_id = (SELECT v::uuid FROM jr_ctx WHERE k='league')
           AND user_id = 'd1000000-0000-4000-8000-000000000003') = 1
   AND (SELECT count(*) FROM public.league_member_events
         WHERE league_id = (SELECT v::uuid FROM jr_ctx WHERE k='league') AND kind = 'join_requested') = 7
   AND (SELECT count(*) FROM public.notifications
         WHERE type = 'league_join_requested' AND data->>'request_id' = (SELECT v FROM jr_ctx WHERE k='req:R')) = 1,
       NULL;

-- 3) Reading: admins only ------------------------------------------------------------------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"d1000000-0000-4000-8000-000000000007","role":"authenticated","is_anonymous":false}', true);
DO $$
BEGIN
  PERFORM * FROM public.get_league_join_requests((SELECT v::uuid FROM jr_ctx WHERE k='league'));
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('a member cannot list join requests', false, 'no error');
EXCEPTION WHEN others THEN
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('a member cannot list join requests', SQLSTATE = '42501', SQLERRM);
END $$;

DO $$
BEGIN
  PERFORM count(*) FROM public.league_join_requests;
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('authenticated cannot read league_join_requests', false, 'no error');
EXCEPTION WHEN others THEN
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('authenticated cannot read league_join_requests', SQLSTATE = '42501', SQLERRM);
END $$;

SELECT set_config('request.jwt.claims', '{"sub":"d1000000-0000-4000-8000-00000000000a","role":"authenticated","is_anonymous":false}', true);
DO $$
DECLARE r record; n int;
BEGIN
  SELECT count(*) INTO n FROM public.get_league_join_requests((SELECT v::uuid FROM jr_ctx WHERE k='league'));
  SELECT * INTO r FROM public.get_league_join_requests((SELECT v::uuid FROM jr_ctx WHERE k='league')) q
   WHERE q.id = (SELECT v::uuid FROM jr_ctx WHERE k='req:N');
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('admin lists the pending requests; a reclaim shows the holder',
    n = 6 AND r.kind = 'reclaim' AND r.user_id = 'd1000000-0000-4000-8000-000000000002'
      AND r.name = 'Pablo' AND r.spot_name = 'Pablo Spot' AND r.spot_handicap = 18.0
      AND r.holder_user_id = 'd1000000-0000-4000-8000-000000000001'
      AND r.holder_name = 'Pablo Spot' AND r.holder_cards = 2 AND r.holder_is_guest
      AND r.holder_handicap = 18.0,
    concat_ws(' / ', n, r.kind, r.name, r.spot_name, r.spot_handicap, r.holder_name, r.holder_cards, r.holder_is_guest,
              r.holder_handicap));
  SELECT * INTO r FROM public.get_league_join_requests((SELECT v::uuid FROM jr_ctx WHERE k='league')) q
   WHERE q.id = (SELECT v::uuid FROM jr_ctx WHERE k='req:R');
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('a new request: profile name, proposed handicap, no spot or holder',
    r.kind = 'new' AND r.name = 'Rita Real' AND r.proposed_handicap = 40.0
      AND r.invitee_id IS NULL AND r.holder_user_id IS NULL AND r.holder_cards IS NULL
      AND r.holder_handicap IS NULL,
    concat_ws(' / ', r.kind, r.name, r.proposed_handicap));
END $$;

SELECT set_config('request.jwt.claims', '{"sub":"d1000000-0000-4000-8000-000000000003","role":"authenticated","is_anonymous":false}', true);
DO $$
DECLARE r jsonb;
BEGIN
  r := public.get_my_league_join_request(lower((SELECT v FROM jr_ctx WHERE k='code')));
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('get_my_league_join_request: my pending request',
    r->>'id' = (SELECT v FROM jr_ctx WHERE k='req:R') AND r->>'kind' = 'new' AND r->>'status' = 'pending'
      AND r ? 'spot_name' AND r ? 'created_at' AND r ? 'decided_at'
      AND r ? 'decided_by_name' AND r->>'decided_by_name' IS NULL, r::text);
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('get_my_league_join_request: unknown code -> NULL',
    public.get_my_league_join_request('ZZZZZZZZ') IS NULL, NULL);
END $$;

SELECT set_config('request.jwt.claims', '{"sub":"d1000000-0000-4000-8000-000000000007","role":"authenticated","is_anonymous":false}', true);
INSERT INTO jr_smoke (name, ok, detail)
SELECT 'get_my_league_join_request: no request -> NULL',
       public.get_my_league_join_request((SELECT v FROM jr_ctx WHERE k='code')) IS NULL, NULL;

-- 4) Deciding: admins only ----------------------------------------------------------------
-- K is a member, not an admin.
DO $$
BEGIN
  PERFORM public.decide_league_join_request((SELECT v::uuid FROM jr_ctx WHERE k='req:R'), true);
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('a member cannot decide a request', false, 'no error');
EXCEPTION WHEN others THEN
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('a member cannot decide a request', SQLSTATE = '42501', SQLERRM);
END $$;
-- R, the requester, cannot approve themselves either.
SELECT set_config('request.jwt.claims', '{"sub":"d1000000-0000-4000-8000-000000000003","role":"authenticated","is_anonymous":false}', true);
DO $$
BEGIN
  PERFORM public.decide_league_join_request((SELECT v::uuid FROM jr_ctx WHERE k='req:R'), true);
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('the requester cannot decide their own request', false, 'no error');
EXCEPTION WHEN others THEN
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('the requester cannot decide their own request', SQLSTATE = '42501', SQLERRM);
END $$;

-- 5) Cancel ----------------------------------------------------------------------------------
-- A is not the requester.
SELECT set_config('request.jwt.claims', '{"sub":"d1000000-0000-4000-8000-00000000000a","role":"authenticated","is_anonymous":false}', true);
DO $$
BEGIN
  PERFORM public.cancel_league_join_request((SELECT v::uuid FROM jr_ctx WHERE k='req:C'));
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('only the requester can cancel', false, 'no error');
EXCEPTION WHEN others THEN
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('only the requester can cancel', SQLSTATE = '42501', SQLERRM);
END $$;

SELECT set_config('request.jwt.claims', '{"sub":"d1000000-0000-4000-8000-000000000005","role":"authenticated","is_anonymous":false}', true);
SELECT public.cancel_league_join_request((SELECT v::uuid FROM jr_ctx WHERE k='req:C'));
DO $$
DECLARE r jsonb; v_hint text;
BEGIN
  r := public.get_my_league_join_request((SELECT v FROM jr_ctx WHERE k='code'));
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('cancel: my request reads cancelled, decided_at set, no decider name',
    r->>'status' = 'cancelled' AND r->>'decided_at' IS NOT NULL AND r->>'decided_by_name' IS NULL, r::text);
  BEGIN
    PERFORM public.cancel_league_join_request((SELECT v::uuid FROM jr_ctx WHERE k='req:C'));
    INSERT INTO jr_smoke (name, ok, detail) VALUES ('cancelling twice is not_pending', false, 'no error');
  EXCEPTION WHEN others THEN
    GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
    INSERT INTO jr_smoke (name, ok, detail) VALUES ('cancelling twice is not_pending',
      SQLSTATE = 'P0001' AND v_hint = 'not_pending', SQLERRM);
  END;
END $$;

-- 6) Reject S; approve R (new, capped) --------------------------------------------------------
SELECT set_config('request.jwt.claims', '{"sub":"d1000000-0000-4000-8000-00000000000a","role":"authenticated","is_anonymous":false}', true);
DO $$
DECLARE r jsonb;
BEGIN
  r := public.decide_league_join_request((SELECT v::uuid FROM jr_ctx WHERE k='req:S'), false);
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('reject returns status rejected',
    r->>'status' = 'rejected' AND r->>'kind' = 'new', r::text);
  r := public.decide_league_join_request((SELECT v::uuid FROM jr_ctx WHERE k='req:R'), true, NULL);
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('approve new returns approved with the capped handicap',
    r->>'status' = 'approved' AND (r->>'league_handicap')::numeric = 28, r::text);
END $$;

-- S reads the rejection with the deciding admin's name.
SELECT set_config('request.jwt.claims', '{"sub":"d1000000-0000-4000-8000-000000000004","role":"authenticated","is_anonymous":false}', true);
DO $$
DECLARE r jsonb;
BEGIN
  r := public.get_my_league_join_request((SELECT v FROM jr_ctx WHERE k='code'));
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('get_my_league_join_request: rejected, with the admin''s name',
    r->>'status' = 'rejected' AND r->>'decided_at' IS NOT NULL AND r->>'decided_by_name' = 'Ana Admin', r::text);
END $$;
SELECT set_config('request.jwt.claims', '{"sub":"d1000000-0000-4000-8000-00000000000a","role":"authenticated","is_anonymous":false}', true);

DO $$
DECLARE v_hint text;
BEGIN
  PERFORM public.decide_league_join_request((SELECT v::uuid FROM jr_ctx WHERE k='req:R'), false);
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('deciding twice is not_pending', false, 'no error');
EXCEPTION WHEN others THEN
  GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('deciding twice is not_pending',
    SQLSTATE = 'P0001' AND v_hint = 'not_pending', SQLERRM);
END $$;

DO $$
DECLARE v_hint text;
BEGIN
  PERFORM public.decide_league_join_request((SELECT v::uuid FROM jr_ctx WHERE k='req:C'), true);
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('a cancelled request cannot be approved', false, 'no error');
EXCEPTION WHEN others THEN
  GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('a cancelled request cannot be approved',
    SQLSTATE = 'P0001' AND v_hint = 'not_pending', SQLERRM);
END $$;

RESET ROLE;
INSERT INTO jr_smoke (name, ok, detail)
SELECT 'reject: status, decided_by, not a member, event, requester told (approved false)',
       r.status = 'rejected' AND r.decided_at IS NOT NULL AND r.decided_by = 'd1000000-0000-4000-8000-00000000000a'
   AND NOT EXISTS (SELECT 1 FROM public.league_members m WHERE m.league_id = r.league_id AND m.user_id = r.user_id)
   AND EXISTS (SELECT 1 FROM public.league_member_events e
                WHERE e.league_id = r.league_id AND e.kind = 'join_rejected' AND e.user_id = r.user_id
                  AND e.actor_user_id = 'd1000000-0000-4000-8000-00000000000a')
   AND EXISTS (SELECT 1 FROM public.notifications n
                WHERE n.user_id = r.user_id AND n.type = 'league_join_decided'
                  AND n.data->>'approved' = 'false' AND n.data->>'kind' = 'new'
                  AND n.data->>'league_id' = r.league_id::text),
       r.status
  FROM public.league_join_requests r WHERE r.id = (SELECT v::uuid FROM jr_ctx WHERE k='req:S');

INSERT INTO jr_smoke (name, ok, detail)
SELECT 'approve new: active member, role member, handicap capped to 28, set event by the admin',
       m.role = 'member' AND m.joined_at IS NOT NULL AND m.left_at IS NULL AND m.league_handicap = 28.0
   AND (SELECT count(*) FROM public.league_handicap_events e
         WHERE e.league_id = m.league_id AND e.user_id = m.user_id AND e.reason = 'set'
           AND e.old IS NULL AND e.new = 28.0 AND e.by_user = 'd1000000-0000-4000-8000-00000000000a') = 1,
       concat_ws(' / ', m.role, m.league_handicap)
  FROM public.league_members m
 WHERE m.league_id = (SELECT v::uuid FROM jr_ctx WHERE k='league')
   AND m.user_id = 'd1000000-0000-4000-8000-000000000003';

INSERT INTO jr_smoke (name, ok, detail)
SELECT 'approve new: request approved, join_approved logged, requester told (approved true)',
       r.status = 'approved' AND r.decided_by = 'd1000000-0000-4000-8000-00000000000a'
   AND EXISTS (SELECT 1 FROM public.league_member_events e
                WHERE e.league_id = r.league_id AND e.kind = 'join_approved' AND e.user_id = r.user_id)
   AND EXISTS (SELECT 1 FROM public.notifications n
                WHERE n.user_id = r.user_id AND n.type = 'league_join_decided'
                  AND n.data->>'approved' = 'true' AND n.data->>'league_name' = 'Join Request Smoke League'),
       r.status
  FROM public.league_join_requests r WHERE r.id = (SELECT v::uuid FROM jr_ctx WHERE k='req:R');

-- 7) Approve the reclaim: Pablo Spot moves from O to N -----------------------------------------
-- O had paid the fee and has 3 extra strokes in the league Final: both move.
UPDATE public.league_members SET fee_paid = true
 WHERE league_id = (SELECT v::uuid FROM jr_ctx WHERE k='league')
   AND user_id = 'd1000000-0000-4000-8000-000000000001';
INSERT INTO public.tournaments (id, name, props, created_by)
VALUES ('t_jr_final', 'Join Request Final', '{}'::jsonb, 'd1000000-0000-4000-8000-00000000000a');
INSERT INTO public.league_finals (league_id, tournament_id, strokes)
VALUES ((SELECT v::uuid FROM jr_ctx WHERE k='league'), 't_jr_final',
        '{"d1000000-0000-4000-8000-000000000001": 3, "d1000000-0000-4000-8000-00000000000a": 0}'::jsonb);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"d1000000-0000-4000-8000-00000000000a","role":"authenticated","is_anonymous":false}', true);
DO $$
DECLARE r jsonb;
BEGIN
  r := public.decide_league_join_request((SELECT v::uuid FROM jr_ctx WHERE k='req:N'), true, 5);
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('approve reclaim returns approved, 2 cards, the old handicap',
    r->>'status' = 'approved' AND r->>'kind' = 'reclaim' AND (r->>'cards')::int = 2
      AND (r->>'league_handicap')::numeric = 18, r::text);
END $$;

RESET ROLE;
INSERT INTO jr_smoke (name, ok, detail)
SELECT 'reclaim: both cards now N''s, none left on O',
       (SELECT count(*) FROM public.league_cards
         WHERE league_id = (SELECT v::uuid FROM jr_ctx WHERE k='league')
           AND user_id = 'd1000000-0000-4000-8000-000000000002') = 2
   AND NOT EXISTS (SELECT 1 FROM public.league_cards
                    WHERE league_id = (SELECT v::uuid FROM jr_ctx WHERE k='league')
                      AND user_id = 'd1000000-0000-4000-8000-000000000001'),
       NULL;
INSERT INTO jr_smoke (name, ok, detail)
SELECT 'reclaim: the spot is claimed by N, its spot card moved_to N',
       i.claimed_by = 'd1000000-0000-4000-8000-000000000002'
   AND (SELECT bool_and(s.moved_to = 'd1000000-0000-4000-8000-000000000002')
          FROM public.league_spot_cards s WHERE s.invitee_id = i.id),
       i.claimed_by::text
  FROM public.league_invitees i WHERE i.id = (SELECT v::uuid FROM jr_ctx WHERE k='inv:Pablo Spot');
INSERT INTO jr_smoke (name, ok, detail)
SELECT 'reclaim: N is an active member on O''s 18 (not the 5 passed), set event by the admin',
       m.role = 'member' AND m.joined_at IS NOT NULL AND m.left_at IS NULL AND m.league_handicap = 18.0
   AND EXISTS (SELECT 1 FROM public.league_handicap_events e
                WHERE e.league_id = m.league_id AND e.user_id = m.user_id AND e.reason = 'set'
                  AND e.new = 18.0 AND e.by_user = 'd1000000-0000-4000-8000-00000000000a'),
       concat_ws(' / ', m.role, m.league_handicap, m.left_at)
  FROM public.league_members m
 WHERE m.league_id = (SELECT v::uuid FROM jr_ctx WHERE k='league')
   AND m.user_id = 'd1000000-0000-4000-8000-000000000002';
INSERT INTO jr_smoke (name, ok, detail)
SELECT 'reclaim: the fee paid and the Final strokes move to N; others'' strokes stay',
       (SELECT fee_paid FROM public.league_members
         WHERE league_id = (SELECT v::uuid FROM jr_ctx WHERE k='league')
           AND user_id = 'd1000000-0000-4000-8000-000000000002')
   AND f.strokes = '{"d1000000-0000-4000-8000-000000000002": 3, "d1000000-0000-4000-8000-00000000000a": 0}'::jsonb,
       f.strokes::text
  FROM public.league_finals f WHERE f.league_id = (SELECT v::uuid FROM jr_ctx WHERE k='league');
INSERT INTO jr_smoke (name, ok, detail)
SELECT 'reclaim: O has left (left_at set, role member)',
       m.left_at IS NOT NULL AND m.role = 'member', concat_ws(' / ', m.role, m.left_at)
  FROM public.league_members m
 WHERE m.league_id = (SELECT v::uuid FROM jr_ctx WHERE k='league')
   AND m.user_id = 'd1000000-0000-4000-8000-000000000001';
INSERT INTO jr_smoke (name, ok, detail)
SELECT 'reclaim: member_transferred logged with from, to, names, spot_name, cards, handicap',
       count(*) = 1
   AND bool_and(data->>'from' = 'd1000000-0000-4000-8000-000000000001'
                AND data->>'to' = 'd1000000-0000-4000-8000-000000000002'
                AND data->>'spot_name' = 'Pablo Spot' AND (data->>'cards')::int = 2
                AND data->>'name' = 'Pablo New' AND data->>'from_name' = 'Pablo Spot'
                AND (data->>'handicap')::numeric = 18
                AND user_id = 'd1000000-0000-4000-8000-000000000002'
                AND invitee_id = (SELECT v::uuid FROM jr_ctx WHERE k='inv:Pablo Spot')),
       string_agg(data::text, ' | ')
  FROM public.league_member_events
 WHERE league_id = (SELECT v::uuid FROM jr_ctx WHERE k='league') AND kind = 'member_transferred';
INSERT INTO jr_smoke (name, ok, detail)
SELECT 'reclaim: request approved; N told with kind reclaim and the spot name',
       r.status = 'approved'
   AND EXISTS (SELECT 1 FROM public.notifications n
                WHERE n.user_id = r.user_id AND n.type = 'league_join_decided'
                  AND n.data->>'approved' = 'true' AND n.data->>'kind' = 'reclaim'
                  AND n.data->>'spot_name' = 'Pablo Spot'),
       r.status
  FROM public.league_join_requests r WHERE r.id = (SELECT v::uuid FROM jr_ctx WHERE k='req:N');

-- 8) card_conflict: K and K2 both have an October card --------------------------------------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"d1000000-0000-4000-8000-00000000000a","role":"authenticated","is_anonymous":false}', true);
DO $$
DECLARE v_hint text;
BEGIN
  PERFORM public.decide_league_join_request((SELECT v::uuid FROM jr_ctx WHERE k='req:K2'), true);
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('a month both accounts played is card_conflict', false, 'no error');
EXCEPTION WHEN others THEN
  GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('a month both accounts played is card_conflict',
    SQLSTATE = 'P0001' AND v_hint = 'card_conflict', SQLERRM);
END $$;

RESET ROLE;
INSERT INTO jr_smoke (name, ok, detail)
SELECT 'card_conflict changes nothing: request pending, spot and card still K''s, K2 not a member',
       r.status = 'pending'
   AND (SELECT claimed_by FROM public.league_invitees
         WHERE id = (SELECT v::uuid FROM jr_ctx WHERE k='inv:Kiko Spot')) = 'd1000000-0000-4000-8000-000000000007'
   AND (SELECT count(*) FROM public.league_cards
         WHERE league_id = r.league_id AND user_id = 'd1000000-0000-4000-8000-000000000007') = 1
   AND NOT EXISTS (SELECT 1 FROM public.league_members
                    WHERE league_id = r.league_id AND user_id = 'd1000000-0000-4000-8000-000000000008')
   AND (SELECT left_at FROM public.league_members
         WHERE league_id = r.league_id AND user_id = 'd1000000-0000-4000-8000-000000000007') IS NULL,
       r.status
  FROM public.league_join_requests r WHERE r.id = (SELECT v::uuid FROM jr_ctx WHERE k='req:K2');

-- 9) spot_changed: the admin releases Xavi Spot before deciding Y's reclaim ---------------
SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims', '{"sub":"d1000000-0000-4000-8000-00000000000a","role":"authenticated","is_anonymous":false}', true);
SELECT public.release_league_invitee((SELECT v::uuid FROM jr_ctx WHERE k='league'),
                                     (SELECT v::uuid FROM jr_ctx WHERE k='inv:Xavi Spot'));
DO $$
DECLARE v_hint text;
BEGIN
  PERFORM public.decide_league_join_request((SELECT v::uuid FROM jr_ctx WHERE k='req:Y'), true);
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('a released spot is spot_changed', false, 'no error');
EXCEPTION WHEN others THEN
  GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('a released spot is spot_changed',
    SQLSTATE = 'P0001' AND v_hint = 'spot_changed', SQLERRM);
END $$;

RESET ROLE;
INSERT INTO jr_smoke (name, ok, detail)
SELECT 'spot_changed changes nothing: request pending, Y not a member, spot unclaimed',
       r.status = 'pending'
   AND NOT EXISTS (SELECT 1 FROM public.league_members
                    WHERE league_id = r.league_id AND user_id = 'd1000000-0000-4000-8000-00000000000b')
   AND (SELECT claimed_by FROM public.league_invitees
         WHERE id = (SELECT v::uuid FROM jr_ctx WHERE k='inv:Xavi Spot')) IS NULL,
       r.status
  FROM public.league_join_requests r WHERE r.id = (SELECT v::uuid FROM jr_ctx WHERE k='req:Y');

-- 9b) C asks again after cancelling, from the app (no typed name) -----------------------------
RESET ROLE;
INSERT INTO jr_ctx
SELECT 'req:C2', public.league_open_join_request((SELECT v::uuid FROM jr_ctx WHERE k='league'),
         'd1000000-0000-4000-8000-000000000005', 'new', NULL, NULL, 15)::text;
INSERT INTO jr_smoke (name, ok, detail)
SELECT 'a request re-sent after a cancel is a new row named after the profile',
       r.id <> (SELECT v::uuid FROM jr_ctx WHERE k='req:C') AND r.status = 'pending'
   AND r.display_name = 'Carla Real',
       concat_ws(' / ', r.status, r.display_name)
  FROM public.league_join_requests r WHERE r.id = (SELECT v::uuid FROM jr_ctx WHERE k='req:C2');

-- A new request may carry a free spot (someone coming back), not one held by another.
DO $$
DECLARE v_hint text;
BEGIN
  PERFORM public.league_open_join_request((SELECT v::uuid FROM jr_ctx WHERE k='league'),
            'd1000000-0000-4000-8000-000000000005', 'new',
            (SELECT v::uuid FROM jr_ctx WHERE k='inv:Kiko Spot'), NULL, NULL);
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('a new request with someone else''s spot is spot_changed', false, 'no error');
EXCEPTION WHEN others THEN
  GET STACKED DIAGNOSTICS v_hint = PG_EXCEPTION_HINT;
  INSERT INTO jr_smoke (name, ok, detail) VALUES ('a new request with someone else''s spot is spot_changed',
    SQLSTATE = 'P0001' AND v_hint = 'spot_changed', SQLERRM);
END $$;

-- 10) Shape and grants ----------------------------------------------------------------------
INSERT INTO jr_smoke (name, ok, detail)
SELECT 'grants: authenticated runs the four RPCs, anon none, nobody the internal ones',
       has_function_privilege('authenticated', 'public.get_league_join_requests(uuid)', 'EXECUTE')
   AND has_function_privilege('authenticated', 'public.get_my_league_join_request(text)', 'EXECUTE')
   AND has_function_privilege('authenticated', 'public.cancel_league_join_request(uuid)', 'EXECUTE')
   AND has_function_privilege('authenticated', 'public.decide_league_join_request(uuid, boolean, numeric)', 'EXECUTE')
   AND NOT has_function_privilege('anon', 'public.get_league_join_requests(uuid)', 'EXECUTE')
   AND NOT has_function_privilege('anon', 'public.get_my_league_join_request(text)', 'EXECUTE')
   AND NOT has_function_privilege('anon', 'public.cancel_league_join_request(uuid)', 'EXECUTE')
   AND NOT has_function_privilege('anon', 'public.decide_league_join_request(uuid, boolean, numeric)', 'EXECUTE')
   AND NOT has_function_privilege('authenticated', 'public.league_open_join_request(uuid, uuid, text, uuid, text, numeric)', 'EXECUTE')
   AND NOT has_function_privilege('anon', 'public.league_open_join_request(uuid, uuid, text, uuid, text, numeric)', 'EXECUTE')
   AND NOT has_function_privilege('authenticated', 'public.league_transfer_member(uuid, uuid, uuid, uuid, uuid)', 'EXECUTE')
   AND NOT has_function_privilege('anon', 'public.league_transfer_member(uuid, uuid, uuid, uuid, uuid)', 'EXECUTE'),
       NULL;
INSERT INTO jr_smoke (name, ok, detail)
SELECT 'league_join_requests: RLS on, no table privileges for anon/authenticated',
       c.relrowsecurity
   AND NOT has_table_privilege('anon', c.oid, 'SELECT,INSERT,UPDATE,DELETE')
   AND NOT has_table_privilege('authenticated', c.oid, 'SELECT,INSERT,UPDATE,DELETE'),
       NULL
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
 WHERE n.nspname = 'public' AND c.relname = 'league_join_requests';

-- Verdict ------------------------------------------------------------------------------------
DO $$
DECLARE v_failed text;
BEGIN
  SELECT string_agg(name || ' [' || COALESCE(detail, '') || ']', E'\n' ORDER BY seq) INTO v_failed
    FROM jr_smoke WHERE ok IS NOT TRUE;
  IF v_failed IS NOT NULL THEN
    RAISE EXCEPTION E'league join requests smoke failed:\n%', v_failed;
  END IF;
END $$;

SELECT seq, name, ok FROM jr_smoke ORDER BY seq;

ROLLBACK;
