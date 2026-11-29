-- ============================================================================
-- League join gate: accounts only, admin approval in leagues with spots.
-- Builds on 20261126000000_league_join_requests.sql, 20261016000000_league_integrity.sql
-- (join_league) and 20261020000000_league_medal_play.sql (previews, public board).
-- Idempotent; safe to re-run.
-- ============================================================================
--
-- WHY
-- ---
-- A player who lost their account joined again from a new one and showed up
-- twice on the board. The league owner decided:
--   D1  A league admits accounts only (email + password or Google). A guest
--       (anonymous user) cannot join. Games still admit guests.
--   D2  A guest who is already a member keeps reading everything but cannot
--       start a league card of their own until they save their account.
--   D4  In a league with reserved spots (any league_invitees row, claimed or
--       not), joining without picking a free spot waits for an admin.
--   D5  While waiting, the requester can read the board (read-only) and is
--       not on it.
--   D6  Picking a free reserved spot stays immediate.
--
-- 1) join_league (body of 20261016000000 plus):
--    - an anonymous caller who is not an active member: 'account_required';
--      an anonymous active member keeps today's "already in" answer;
--    - p_invitee claimed by someone else: a 'reclaim' request instead of
--      "Someone already joined as %." (league_open_join_request);
--    - no p_invitee, not an active member, the league has spots: a 'new'
--      request. Someone who left or was removed comes back this way too,
--      also when they pick a spot: the one they still hold (leaving and
--      removal keep claimed_by) or a free one (a released spot is free
--      again). A 'new' request records the spot; on approval their member row
--      comes back and they hold that spot. Someone who was never in the
--      league still takes a free spot at once;
--      An admin-invited friend (member row with joined_at NULL, not left)
--      was already let in by the admin and joins at once, as today;
--    - a pending answer is {league_id, pending: true, request_id, kind} and
--      writes no member row (the profile name is still saved);
--    - every other answer gains pending: false, and a join that does go
--      through closes the caller's own pending request there ('cancelled');
--    - p_client (new, DEFAULT 1): the app sends 2. Installed bundles from
--      before this gate omit it (PostgREST calls by named args), and would
--      misread a refusal or a pending answer; for them every place the gate
--      refuses a guest or opens a request raises P0001 'update_required'
--      with a message in both languages (they print the raw message). A free
--      spot and a league without spots still join at once for them. The old
--      4-argument signature is dropped so there is no overload.
--
-- 2) Previews list every spot as {id, name, claimed} (league_invitee_list),
--    so a player whose old account holds their spot can find it and reclaim
--    it. get_league_by_code also returns my_request (the caller's latest
--    request: {id, kind, status, spot_name} or null). league_open_invitees is
--    kept for any other caller; nothing in the migrations calls it any more.
--    get_league_invitee (anon, body of 20261014000000) adds, for a claimed
--    spot, what the reclaim step shows: claimed_at, the holder's league
--    handicap (holder_handicap) and their card count in the league
--    (holder_cards). Exposure: one spot's league handicap, a date and a count,
--    asked by (code, spot id) together, for a spot the code already lists.
--
-- 3) D2: a BEFORE INSERT trigger on league_cards refuses a row for the caller
--    themselves when the caller's JWT is anonymous ('account_required'). Every
--    path that starts a card of one's own inserts a league_cards row:
--    announce_league_card, add_unannounced_league_card (latest definitions),
--    so one guard covers them and any future one. Untouched: reads, marking
--    or confirming someone else's card, votes, announce_league_card_for (a
--    card for another player), and server-side moves with no JWT
--    (league_move_spot_cards, the service role).
--
-- 5) New accounts keep the name they typed: handle_new_user (body of
--    20260418000000) named every profile after the email's local part
--    ('lucia'), and join_league only fills an empty name, so the name typed
--    on the invite link never reached the profile. It now takes the sign-up
--    metadata first (display_name, full_name, then name: Google sends the
--    last two), else the local part, as before.
--
-- 4) D5: get_pending_league_board(code) — the public board's payload for a
--    signed-in user whose latest request in that league is PENDING or
--    REJECTED (the rejected requester still sees the league, read-only, with
--    the answer in place of their card); 42501 otherwise.
--    The public board's body moves into league_board_payload(league, salt);
--    get_public_league_board keeps its checks and calls it with the token as
--    the salt, so its output does not change.
-- ============================================================================

-- 1) Every spot of a league, claimed ones flagged (internal) -------------------------

CREATE OR REPLACE FUNCTION public.league_invitee_list(p_league uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT COALESCE(jsonb_agg(jsonb_build_object('id', i.id, 'name', i.name,
                                               'claimed', i.claimed_by IS NOT NULL)
                            ORDER BY lower(i.name), i.created_at, i.id), '[]'::jsonb)
    FROM public.league_invitees i
   WHERE i.league_id = p_league;
$$;
REVOKE EXECUTE ON FUNCTION public.league_invitee_list(uuid) FROM PUBLIC, anon, authenticated;

-- 2) join_league ----------------------------------------------------------------------

-- Body of 20261016000000 plus the gate (see the header).
DROP FUNCTION IF EXISTS public.join_league(text, numeric, text, uuid);
CREATE OR REPLACE FUNCTION public.join_league(
  p_code text, p_proposed_handicap numeric DEFAULT NULL, p_display_name text DEFAULT NULL,
  p_invitee uuid DEFAULT NULL, p_client int DEFAULT 1
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid     uuid := auth.uid();
  v_anon    boolean := COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false);
  v_name    text := NULLIF(btrim(COALESCE(p_display_name, '')), '');
  v_l       public.leagues%ROWTYPE;
  v_i       public.league_invitees%ROWTYPE;
  v_other   text;
  v_claim   boolean := false;   -- a spot newly claimed by this call
  v_spot    numeric(4,1);
  v_old     numeric(4,1);
  v_new     numeric(4,1);
  v_found   boolean;
  v_member  boolean;
  v_invited boolean;            -- an admin-invited friend (joined_at NULL, not left)
  v_left    boolean;            -- was in the league: left or was removed
  v_pending text;               -- 'new' | 'reclaim' when this call asks instead
  v_req     uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Must be signed in' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_l FROM public.leagues
   WHERE invite_code = upper(btrim(COALESCE(p_code, '')));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That invite code is not valid.' USING ERRCODE = 'P0001';
  END IF;
  IF v_l.archived_at IS NOT NULL THEN
    RAISE EXCEPTION 'This league has been archived.' USING ERRCODE = 'P0001';
  END IF;

  v_member := public.league_is_member(v_l.id, v_uid);
  v_invited := EXISTS (SELECT 1 FROM public.league_members
                        WHERE league_id = v_l.id AND user_id = v_uid
                          AND joined_at IS NULL AND left_at IS NULL);
  v_left := EXISTS (SELECT 1 FROM public.league_members
                     WHERE league_id = v_l.id AND user_id = v_uid AND left_at IS NOT NULL);
  -- D1: a league admits accounts only.
  IF v_anon AND NOT v_member THEN
    IF COALESCE(p_client, 1) < 2 THEN
      RAISE EXCEPTION 'Actualiza la app para unirte a esta liga. Update the app to join this league.'
        USING ERRCODE = 'P0001', HINT = 'update_required';
    END IF;
    RAISE EXCEPTION 'You need an account to play in a league.'
      USING ERRCODE = 'P0001', HINT = 'account_required';
  END IF;

  IF p_invitee IS NOT NULL THEN
    SELECT * INTO v_i FROM public.league_invitees
     WHERE id = p_invitee AND league_id = v_l.id
       FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'That spot is not in this league.' USING ERRCODE = 'P0001';
    END IF;
    IF v_i.claimed_by IS NOT NULL AND v_i.claimed_by <> v_uid THEN
      -- Someone else holds it (often the player's own lost account): ask.
      v_pending := 'reclaim';
    ELSIF v_i.claimed_by IS NULL THEN
      -- R15: a spot is for someone not in the league yet.
      IF v_member THEN
        RAISE EXCEPTION 'You are already in this league, so you can''t take %''s spot.', v_i.name
          USING ERRCODE = 'P0001', HINT = 'already_member';
      END IF;
      IF v_left THEN
        -- Was in the league (left, removed, or released from a spot): back
        -- in through an admin, with this spot.
        v_pending := 'new';
      ELSE
        SELECT name INTO v_other FROM public.league_invitees
         WHERE league_id = v_l.id AND claimed_by = v_uid AND id <> v_i.id;
        IF FOUND THEN
          RAISE EXCEPTION 'You already joined this league as %.', v_other USING ERRCODE = 'P0001';
        END IF;
        v_claim := true;
        v_spot  := LEAST(v_i.handicap, v_l.handicap_cap);
      END IF;
    ELSIF NOT v_member AND NOT v_invited THEN
      -- My own spot, but I left or was removed: back in through an admin.
      v_pending := 'new';
    END IF;
    -- A guest is named after the spot unless they typed a name.
    IF v_anon AND v_name IS NULL AND v_pending IS NULL THEN
      v_name := v_i.name;
    END IF;
  ELSIF NOT v_member AND NOT v_invited
        AND EXISTS (SELECT 1 FROM public.league_invitees WHERE league_id = v_l.id) THEN
    -- D4: a league with reserved spots lets newcomers in through an admin.
    v_pending := 'new';
  END IF;

  -- An app from before the gate can't show a request: it is told to update.
  IF v_pending IS NOT NULL AND COALESCE(p_client, 1) < 2 THEN
    RAISE EXCEPTION 'Actualiza la app para unirte a esta liga. Update the app to join this league.'
      USING ERRCODE = 'P0001', HINT = 'update_required';
  END IF;

  IF v_name IS NOT NULL THEN
    IF length(v_name) > 60 THEN
      RAISE EXCEPTION 'Keep your name under 60 characters.' USING ERRCODE = 'P0001';
    END IF;
    INSERT INTO public.profiles AS p (user_id, display_name)
    VALUES (v_uid, v_name)
    ON CONFLICT (user_id) DO UPDATE
       SET display_name = EXCLUDED.display_name, updated_at = now()
     WHERE v_anon OR NULLIF(btrim(COALESCE(p.display_name, '')), '') IS NULL;
  END IF;

  IF v_anon AND NOT EXISTS (
       SELECT 1 FROM public.profiles
        WHERE user_id = v_uid AND NULLIF(btrim(COALESCE(display_name, '')), '') IS NOT NULL) THEN
    RAISE EXCEPTION 'Add your name to join the league.' USING ERRCODE = 'P0001';
  END IF;

  IF v_pending IS NOT NULL THEN
    -- The picked spot goes with the request (a reclaim's, or a 'new' one's).
    v_req := public.league_open_join_request(v_l.id, v_uid, v_pending,
               v_i.id, v_name, p_proposed_handicap);
    RETURN jsonb_build_object('league_id', v_l.id, 'pending', true,
                              'request_id', v_req, 'kind', v_pending);
  END IF;

  v_new := CASE WHEN p_proposed_handicap IS NULL THEN NULL
                ELSE LEAST(p_proposed_handicap, v_l.handicap_cap) END;

  SELECT league_handicap, true INTO v_old, v_found
    FROM public.league_members WHERE league_id = v_l.id AND user_id = v_uid
     FOR UPDATE;

  IF v_found THEN
    UPDATE public.league_members
       SET joined_at = CASE WHEN joined_at IS NULL OR left_at IS NOT NULL THEN now() ELSE joined_at END,
           left_at = NULL
     WHERE league_id = v_l.id AND user_id = v_uid;
  ELSE
    INSERT INTO public.league_members (league_id, user_id, role, league_handicap, joined_at)
    VALUES (v_l.id, v_uid, 'member', NULL, now());
    v_old := NULL;
  END IF;

  -- The spot's handicap (the admin's value), recorded as set by the claimer:
  -- they are the one who took the spot.
  IF v_claim AND v_spot IS NOT NULL AND v_spot IS DISTINCT FROM v_old THEN
    UPDATE public.league_members SET league_handicap = v_spot
     WHERE league_id = v_l.id AND user_id = v_uid;
    INSERT INTO public.league_handicap_events (league_id, user_id, old, new, reason, by_user)
    VALUES (v_l.id, v_uid, v_old, v_spot, 'set', v_uid);
    v_old := v_spot;
  END IF;

  -- With no admin value yet, the member's own figure is used.
  IF v_old IS NULL AND v_new IS NOT NULL THEN
    UPDATE public.league_members SET league_handicap = v_new
     WHERE league_id = v_l.id AND user_id = v_uid;
  END IF;

  IF v_new IS NOT NULL AND v_new IS DISTINCT FROM v_old THEN
    INSERT INTO public.league_handicap_events (league_id, user_id, old, new, reason, by_user)
    VALUES (v_l.id, v_uid, v_old, v_new, 'proposed', v_uid);
  END IF;

  IF v_claim THEN
    UPDATE public.league_invitees SET claimed_by = v_uid, claimed_at = now()
     WHERE id = v_i.id;
    INSERT INTO public.league_member_events (league_id, kind, user_id, invitee_id, actor_user_id, data)
    VALUES (v_l.id, 'spot_claimed', v_uid, v_i.id, v_uid,
            jsonb_build_object('spot_name', v_i.name, 'name', public.league_user_name(v_uid),
                               'handicap', v_spot));
    INSERT INTO public.notifications (user_id, type, actor_id, entity_id, data)
    SELECT m.user_id, 'league_spot_claimed', v_uid, v_l.id,
           jsonb_build_object('league_id', v_l.id, 'league_name', v_l.name,
                              'actor_name', public.league_user_name(v_uid),
                              'spot_name', v_i.name, 'invitee_id', v_i.id)
      FROM public.league_members m
     WHERE m.league_id = v_l.id AND m.role = 'admin'
       AND m.joined_at IS NOT NULL AND m.left_at IS NULL AND m.user_id <> v_uid;
  END IF;

  -- In: a request still waiting here is moot.
  UPDATE public.league_join_requests
     SET status = 'cancelled', decided_at = now(), decided_by = v_uid
   WHERE league_id = v_l.id AND user_id = v_uid AND status = 'pending';

  RETURN jsonb_build_object('league_id', v_l.id, 'pending', false);
END;
$$;

-- 3) Previews: every spot, claimed ones flagged; my request ---------------------------

-- Body of 20261020000000 with every spot.
CREATE OR REPLACE FUNCTION public.get_league_invite_preview(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_l public.leagues%ROWTYPE;
BEGIN
  SELECT * INTO v_l FROM public.leagues
   WHERE invite_code = upper(btrim(COALESCE(p_code, '')));
  IF NOT FOUND THEN RETURN NULL; END IF;

  RETURN jsonb_build_object(
    'name',             v_l.name,
    'format',           v_l.format,
    'admin_first_name', split_part(btrim(public.league_user_name(v_l.created_by)), ' ', 1),
    'member_count',     (SELECT count(*) FROM public.league_members
                          WHERE league_id = v_l.id
                            AND joined_at IS NOT NULL AND left_at IS NULL),
    'entry_fee_cents',  v_l.entry_fee_cents,
    'handicap_cap',     v_l.handicap_cap,
    'archived',         v_l.archived_at IS NOT NULL,
    'invitees',         public.league_invitee_list(v_l.id));
END;
$$;

-- Body of 20261020000000 with every spot and the caller's latest request.
CREATE OR REPLACE FUNCTION public.get_league_by_code(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_l   public.leagues%ROWTYPE;
  v_me  public.league_members%ROWTYPE;
  v_req jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Must be signed in' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_l FROM public.leagues
   WHERE invite_code = upper(btrim(COALESCE(p_code, '')));
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO v_me FROM public.league_members
   WHERE league_id = v_l.id AND user_id = v_uid;
  SELECT jsonb_build_object('id', r.id, 'kind', r.kind, 'status', r.status, 'spot_name', i.name)
    INTO v_req
    FROM public.league_join_requests r
    LEFT JOIN public.league_invitees i ON i.id = r.invitee_id
   WHERE r.league_id = v_l.id AND r.user_id = v_uid
   ORDER BY r.created_at DESC, r.id DESC
   LIMIT 1;

  RETURN jsonb_build_object(
    'id',                v_l.id,
    'name',              v_l.name,
    'format',            v_l.format,
    'season_start',      v_l.season_start,
    'season_end',        v_l.season_end,
    'points_table',      to_jsonb(v_l.points_table),
    'handicap_cap',      v_l.handicap_cap,
    'entry_fee_cents',   v_l.entry_fee_cents,
    'archived',          v_l.archived_at IS NOT NULL,
    'admin_name',        public.league_user_name(v_l.created_by),
    'member_count',      (SELECT count(*) FROM public.league_members
                           WHERE league_id = v_l.id
                             AND joined_at IS NOT NULL AND left_at IS NULL),
    'proposed_handicap', v_me.league_handicap,
    'is_member',         (v_me.joined_at IS NOT NULL AND v_me.left_at IS NULL),
    'invitees',          public.league_invitee_list(v_l.id),
    'my_request',        v_req);
END;
$$;

-- 5) New accounts keep the typed name ------------------------------------------------

-- Body of 20260418000000 with the sign-up metadata first.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (user_id, display_name)
  VALUES (new.id, left(COALESCE(
            NULLIF(btrim(new.raw_user_meta_data ->> 'display_name'), ''),
            NULLIF(btrim(new.raw_user_meta_data ->> 'full_name'), ''),
            NULLIF(btrim(new.raw_user_meta_data ->> 'name'), ''),
            split_part(new.email, '@', 1)), 60))
  ON CONFLICT (user_id) DO NOTHING;
  RETURN new;
END;
$$;

-- One spot for the invite screens (anon). Body of 20261014000000 plus, for a
-- claimed spot, the holder's league handicap, card count and claim date.
CREATE OR REPLACE FUNCTION public.get_league_invitee(p_code text, p_invitee uuid)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_l public.leagues%ROWTYPE;
  v_i public.league_invitees%ROWTYPE;
BEGIN
  SELECT * INTO v_l FROM public.leagues
   WHERE invite_code = upper(btrim(COALESCE(p_code, '')));
  IF NOT FOUND THEN RETURN NULL; END IF;
  SELECT * INTO v_i FROM public.league_invitees
   WHERE id = p_invitee AND league_id = v_l.id;
  IF NOT FOUND THEN RETURN NULL; END IF;

  RETURN jsonb_build_object(
    'id',       v_i.id,
    'name',     v_i.name,
    'handicap', LEAST(v_i.handicap, v_l.handicap_cap),
    'claimed',  v_i.claimed_by IS NOT NULL)
    || CASE WHEN v_i.claimed_by IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
         'claimed_at',      v_i.claimed_at,
         'holder_handicap', (SELECT m.league_handicap FROM public.league_members m
                              WHERE m.league_id = v_l.id AND m.user_id = v_i.claimed_by),
         'holder_cards',    (SELECT count(*)::int FROM public.league_cards c
                              WHERE c.league_id = v_l.id AND c.user_id = v_i.claimed_by)) END;
END;
$$;

-- 4) D2: a guest member starts no card of their own -----------------------------------

CREATE OR REPLACE FUNCTION public.league_cards_account_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.user_id = auth.uid()
     AND COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false) THEN
    RAISE EXCEPTION 'You need an account to play in a league.'
      USING ERRCODE = 'P0001', HINT = 'account_required';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.league_cards_account_guard() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS league_cards_account_guard ON public.league_cards;
CREATE TRIGGER league_cards_account_guard
  BEFORE INSERT ON public.league_cards
  FOR EACH ROW EXECUTE FUNCTION public.league_cards_account_guard();

-- 5) The board payload, shared by the public and the pending board ----------------------

-- Body of get_public_league_board (20261020000000) from the league on. Member
-- keys are md5(salt || ':' || user_id): the public board salts with its token.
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
       AND NOT ((c.not_announced OR c.tee_verified IS FALSE) AND c.approved_at IS NULL)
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

-- Same checks as 20261020000000; the payload comes from league_board_payload.
CREATE OR REPLACE FUNCTION public.get_public_league_board(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_token IS NULL OR length(p_token) < 20 THEN
    RETURN NULL;
  END IF;
  SELECT id INTO v_id FROM public.leagues
   WHERE public_board_token = p_token AND public_board_enabled;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  RETURN public.league_board_payload(v_id, p_token);
END;
$$;

-- D5: the board, read-only, for someone waiting for an admin, or whose
-- latest request an admin turned down.
CREATE OR REPLACE FUNCTION public.get_pending_league_board(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_id  uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Must be signed in' USING ERRCODE = '42501';
  END IF;
  SELECT l.id INTO v_id FROM public.leagues l
   WHERE l.invite_code = upper(btrim(COALESCE(p_code, '')))
     AND (SELECT r.status FROM public.league_join_requests r
           WHERE r.league_id = l.id AND r.user_id = v_uid
           ORDER BY r.created_at DESC, r.id DESC
           LIMIT 1) IN ('pending', 'rejected');
  IF NOT FOUND THEN
    RAISE EXCEPTION 'You are not in this league.' USING ERRCODE = '42501';
  END IF;
  RETURN public.league_board_payload(v_id, 'pending:' || v_id::text);
END;
$$;

-- 6) Grants ------------------------------------------------------------------------------
-- CREATE OR REPLACE keeps the grants of join_league, the previews, the spot
-- read and the public board; repeated here so a re-run leaves them as intended.

REVOKE EXECUTE ON FUNCTION public.join_league(text, numeric, text, uuid, int) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.join_league(text, numeric, text, uuid, int) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.get_league_by_code(text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.get_league_by_code(text) TO authenticated;
REVOKE EXECUTE ON FUNCTION public.get_league_invite_preview(text) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_league_invite_preview(text) TO anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_league_invitee(text, uuid) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_league_invitee(text, uuid) TO anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_public_league_board(text) FROM PUBLIC;
GRANT  EXECUTE ON FUNCTION public.get_public_league_board(text) TO anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_pending_league_board(text) FROM PUBLIC, anon;
GRANT  EXECUTE ON FUNCTION public.get_pending_league_board(text) TO authenticated;

/* ===========================================================================
   VERIFY
   ---------------------------------------------------------------------------
   Smoke tests (BEGIN … ROLLBACK, never persist), after both migrations:
     supabase/tests/league_join_gate_smoke.sql
     supabase/tests/league_public_board_smoke.sql   (output unchanged)
   =========================================================================== */
