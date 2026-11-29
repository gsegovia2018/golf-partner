-- ============================================================================
-- League join requests: a player asks, an admin approves or rejects.
-- Builds on 20261014000000_league_invitees.sql, 20261016000000_league_integrity.sql
-- and 20261024000000_league_spot_cards.sql.
-- Idempotent; safe to re-run.
-- ============================================================================
--
-- WHY
-- ---
-- A league player lost their account, signed in with a new one and joined
-- again: the board showed them twice, the old account holding their spot,
-- league handicap and cards, the new one empty. The fix was a hand-written SQL
-- merge. Now a player asks to join and an admin decides:
--
-- 1) league_join_requests — one row per request. kind 'reclaim' asks for a
--    reserved spot someone already claimed (usually the player's own lost
--    account); kind 'new' asks to join, without a spot or (someone coming
--    back after leaving or being removed) with the spot they picked, free or
--    still theirs, which approval gives them. RPC-only, like
--    league_invitees: RLS on, no policies, no table privileges for
--    anon/authenticated. One pending request per (league, user).
--    spot_holder is who held the spot when the request was made, so an
--    approval can tell that the spot changed hands meanwhile.
--
-- 2) league_open_join_request(league, user, kind, invitee, name, handicap) —
--    internal. join_league will call it (not in this migration). It
--    validates, upserts the user's pending request (a second call replaces
--    kind, spot and handicap), logs 'join_requested' and tells every active
--    admin (league_join_requested) — only when the request is new or its
--    kind or spot changed: an identical re-send just refreshes name and
--    handicap, quietly.
--
-- 3) get_league_join_requests(league) — admins: the pending requests, and for
--    a reclaim who holds the spot now (name, cards in this league, league
--    handicap, guest or not).
--    get_my_league_join_request(code) — the caller's latest request there,
--    with the deciding admin's name once approved or rejected.
--    cancel_league_join_request(id) — the requester withdraws a pending one.
--
-- 4) decide_league_join_request(id, approve, handicap) — admins. Reject marks
--    it. Approve 'new' makes the requester a member with the league handicap
--    (the admin's figure, else the proposed one, capped). Approve 'reclaim'
--    runs league_transfer_member, the hand merge made a function:
--      the target gets a member row (or comes back from having left) with the
--      old account's league handicap ('set' event by the admin); the old
--      account's league_cards, moved spot cards (league_spot_cards.moved_to)
--      and the spot itself (league_invitees.claimed_by) move to the target —
--      the claim trigger only fires on NULL -> user, so the spot's held cards
--      are not moved twice; the old account leaves (left_at, role 'member')
--      and its marker requests / open votes end (league_member_cleanup).
--      What else is the player's moves too: fee_paid, and their extra strokes
--      in the league Final (league_finals.strokes, keyed by user id) when the
--      target has none. Left with the old account, as history: handicap
--      events, closed votes and ballots, marker / confirmer / approver ids on
--      other players' cards, card and member events. The 'member_transferred'
--      event carries name, from_name and handicap: Members reads it as the
--      new holder's claim (with Release) and words it as a transfer.
--    Approve 'new' with a spot also claims it for the requester ('spot_claimed'
--    logged by the admin), refusing 'spot_changed' if someone else holds it
--    by then and 'has_spot' if the requester holds another.
--    A reclaim refuses, changing nothing: 'card_conflict' (both accounts have a card
--    taking the same month), 'spot_changed' (the spot was released or
--    re-claimed since the request), 'last_admin' (the old account is the only
--    admin), 'has_spot' (the target already holds another spot here).
--    The requester is told either way (league_join_decided).
--
-- Every refusal is SQLSTATE P0001 with a HINT the client maps; permission
-- failures are 42501.
-- ============================================================================

-- 1) Table ----------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.league_join_requests (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  league_id          uuid NOT NULL REFERENCES public.leagues(id) ON DELETE CASCADE,
  user_id            uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  kind               text NOT NULL CHECK (kind IN ('new','reclaim')),
  invitee_id         uuid REFERENCES public.league_invitees(id) ON DELETE CASCADE,
  spot_holder        uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  display_name       text,
  proposed_handicap  numeric(4,1),
  status             text NOT NULL DEFAULT 'pending'
                       CHECK (status IN ('pending','approved','rejected','cancelled')),
  created_at         timestamptz NOT NULL DEFAULT now(),
  decided_at         timestamptz,
  decided_by         uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

-- A reclaim names its spot; a new request may (the spot picked on coming back).
ALTER TABLE public.league_join_requests DROP CONSTRAINT IF EXISTS league_join_requests_spot_check;
ALTER TABLE public.league_join_requests ADD CONSTRAINT league_join_requests_spot_check
  CHECK (kind <> 'reclaim' OR invitee_id IS NOT NULL);

CREATE INDEX IF NOT EXISTS league_join_requests_league_idx
  ON public.league_join_requests (league_id, status, created_at);
-- One pending request per (league, user).
CREATE UNIQUE INDEX IF NOT EXISTS league_join_requests_one_pending
  ON public.league_join_requests (league_id, user_id) WHERE status = 'pending';

ALTER TABLE public.league_join_requests ENABLE ROW LEVEL SECURITY;   -- no policy: RPC-only
REVOKE ALL ON public.league_join_requests FROM PUBLIC, anon, authenticated;

-- 2) The membership log learns the new kinds ------------------------------------------

ALTER TABLE public.league_member_events DROP CONSTRAINT IF EXISTS league_member_events_kind_check;
ALTER TABLE public.league_member_events ADD CONSTRAINT league_member_events_kind_check CHECK (kind IN (
  'removed','spot_claimed','spot_released','invite_code_rotated','promoted','demoted',
  'join_requested','join_approved','join_rejected','member_transferred'));

-- 3) Open (or replace) a request (internal) --------------------------------------------

CREATE OR REPLACE FUNCTION public.league_open_join_request(
  p_league uuid, p_user uuid, p_kind text, p_invitee uuid,
  p_display_name text, p_proposed_handicap numeric
) RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_l     public.leagues%ROWTYPE;
  v_i     public.league_invitees%ROWTYPE;
  v_name  text := NULLIF(btrim(COALESCE(p_display_name, '')), '');
  v_id    uuid;
  v_prev  public.league_join_requests%ROWTYPE;
BEGIN
  IF p_user IS NULL THEN
    RAISE EXCEPTION 'Must be signed in' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_l FROM public.leagues WHERE id = p_league;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'That invite code is not valid.' USING ERRCODE = 'P0001';
  END IF;
  PERFORM public.league_assert_open(p_league);
  IF COALESCE(p_kind, '') NOT IN ('new','reclaim') THEN
    RAISE EXCEPTION 'A join request is new or reclaim.' USING ERRCODE = 'P0001';
  END IF;
  IF public.league_is_member(p_league, p_user) THEN
    RAISE EXCEPTION 'You are already in this league.' USING ERRCODE = 'P0001', HINT = 'already_member';
  END IF;
  IF v_name IS NOT NULL AND length(v_name) > 60 THEN
    RAISE EXCEPTION 'Keep your name under 60 characters.' USING ERRCODE = 'P0001';
  END IF;

  IF p_kind = 'reclaim' OR p_invitee IS NOT NULL THEN
    SELECT * INTO v_i FROM public.league_invitees
     WHERE id = p_invitee AND league_id = p_league;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'That spot is not in this league.' USING ERRCODE = 'P0001';
    END IF;
  END IF;
  -- A new request with a spot: one that is free, or still the requester's.
  IF p_kind = 'new' AND p_invitee IS NOT NULL
     AND v_i.claimed_by IS NOT NULL AND v_i.claimed_by <> p_user THEN
    RAISE EXCEPTION 'That spot has changed since the request was made.'
      USING ERRCODE = 'P0001', HINT = 'spot_changed';
  END IF;
  IF p_kind = 'reclaim' THEN
    IF v_i.claimed_by IS NULL THEN
      RAISE EXCEPTION 'Nobody has claimed that spot.' USING ERRCODE = 'P0001', HINT = 'not_claimed';
    END IF;
    IF v_i.claimed_by = p_user THEN
      RAISE EXCEPTION 'That spot is already yours.' USING ERRCODE = 'P0001', HINT = 'own_spot';
    END IF;
  END IF;

  -- The name the admin reads: the one typed, else the profile's (a request
  -- re-sent from the app after a cancel has no typed name).
  v_name := COALESCE(v_name, public.league_user_name(p_user));

  -- The same request again (same kind and spot): refresh it, tell nobody.
  SELECT * INTO v_prev FROM public.league_join_requests
   WHERE league_id = p_league AND user_id = p_user AND status = 'pending'
     FOR UPDATE;
  IF FOUND AND v_prev.kind = p_kind AND v_prev.invitee_id IS NOT DISTINCT FROM v_i.id THEN
    UPDATE public.league_join_requests
       SET display_name = v_name, proposed_handicap = p_proposed_handicap,
           spot_holder = CASE WHEN p_kind = 'reclaim' THEN v_i.claimed_by END
     WHERE id = v_prev.id;
    RETURN v_prev.id;
  END IF;

  INSERT INTO public.league_join_requests AS r
    (league_id, user_id, kind, invitee_id, spot_holder, display_name, proposed_handicap)
  VALUES
    (p_league, p_user, p_kind,
     v_i.id,
     CASE WHEN p_kind = 'reclaim' THEN v_i.claimed_by END,
     v_name, p_proposed_handicap)
  ON CONFLICT (league_id, user_id) WHERE status = 'pending' DO UPDATE
     SET kind = EXCLUDED.kind,
         invitee_id = EXCLUDED.invitee_id,
         spot_holder = EXCLUDED.spot_holder,
         display_name = EXCLUDED.display_name,
         proposed_handicap = EXCLUDED.proposed_handicap
  RETURNING r.id INTO v_id;

  v_name := COALESCE(v_name, public.league_user_name(p_user));

  INSERT INTO public.league_member_events (league_id, kind, user_id, invitee_id, actor_user_id, data)
  VALUES (p_league, 'join_requested', p_user, v_i.id, p_user,
          jsonb_build_object('name', v_name, 'kind', p_kind, 'spot_name', v_i.name,
                             'handicap', p_proposed_handicap, 'request_id', v_id));

  INSERT INTO public.notifications (user_id, type, actor_id, entity_id, data)
  SELECT m.user_id, 'league_join_requested', p_user, p_league,
         jsonb_build_object('league_id', p_league, 'league_name', v_l.name,
                            'actor_name', v_name, 'kind', p_kind,
                            'spot_name', v_i.name, 'invitee_id', v_i.id, 'request_id', v_id)
    FROM public.league_members m
   WHERE m.league_id = p_league AND m.role = 'admin'
     AND m.joined_at IS NOT NULL AND m.left_at IS NULL AND m.user_id <> p_user;

  RETURN v_id;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.league_open_join_request(uuid, uuid, text, uuid, text, numeric)
  FROM PUBLIC, anon, authenticated;

-- 4) Reads ---------------------------------------------------------------------------

-- Admins: the pending requests, oldest first. For a reclaim, who holds the
-- spot now and what they have in the league (cards, league handicap), so the
-- admin sees what moves. A changed column list needs the old function gone.
DROP FUNCTION IF EXISTS public.get_league_join_requests(uuid);
CREATE OR REPLACE FUNCTION public.get_league_join_requests(p_league uuid)
RETURNS TABLE (
  id uuid, kind text, user_id uuid, name text, proposed_handicap numeric,
  invitee_id uuid, spot_name text, spot_handicap numeric, created_at timestamptz,
  holder_user_id uuid, holder_name text, holder_cards int, holder_is_guest boolean,
  holder_handicap numeric
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
BEGIN
  IF NOT public.league_is_admin(p_league, auth.uid()) THEN
    RAISE EXCEPTION 'Only the league admin can do that.' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT r.id, r.kind, r.user_id,
         COALESCE(r.display_name, public.league_user_name(r.user_id)),
         r.proposed_handicap::numeric,
         r.invitee_id, i.name, LEAST(i.handicap, l.handicap_cap)::numeric, r.created_at,
         i.claimed_by,
         CASE WHEN i.claimed_by IS NOT NULL THEN public.league_user_name(i.claimed_by) END,
         CASE WHEN i.claimed_by IS NOT NULL THEN
           (SELECT count(*)::int FROM public.league_cards c
             WHERE c.league_id = r.league_id AND c.user_id = i.claimed_by) END,
         CASE WHEN i.claimed_by IS NOT NULL THEN
           (SELECT COALESCE(u.is_anonymous, false) FROM auth.users u WHERE u.id = i.claimed_by) END,
         (SELECT hm.league_handicap::numeric FROM public.league_members hm
           WHERE hm.league_id = r.league_id AND hm.user_id = i.claimed_by)
    FROM public.league_join_requests r
    JOIN public.leagues l ON l.id = r.league_id
    LEFT JOIN public.league_invitees i ON i.id = r.invitee_id
   WHERE r.league_id = p_league AND r.status = 'pending'
   ORDER BY r.created_at, r.id;
END;
$$;

-- The caller's latest request in the league of that invite code, or NULL.
-- decided_by_name: the admin who approved or rejected it (null otherwise).
CREATE OR REPLACE FUNCTION public.get_my_league_join_request(p_code text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_r   jsonb;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Must be signed in' USING ERRCODE = '42501';
  END IF;
  SELECT jsonb_build_object(
           'id',         r.id,
           'kind',       r.kind,
           'status',     r.status,
           'spot_name',  i.name,
           'created_at', r.created_at,
           'decided_at', r.decided_at,
           'decided_by_name', CASE WHEN r.status IN ('approved','rejected') AND r.decided_by IS NOT NULL
                                   THEN public.league_user_name(r.decided_by) END)
    INTO v_r
    FROM public.leagues l
    JOIN public.league_join_requests r ON r.league_id = l.id AND r.user_id = v_uid
    LEFT JOIN public.league_invitees i ON i.id = r.invitee_id
   WHERE l.invite_code = upper(btrim(COALESCE(p_code, '')))
   ORDER BY r.created_at DESC, r.id DESC
   LIMIT 1;
  RETURN v_r;
END;
$$;

-- 5) The requester withdraws ---------------------------------------------------------

CREATE OR REPLACE FUNCTION public.cancel_league_join_request(p_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_r   public.league_join_requests%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Must be signed in' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_r FROM public.league_join_requests WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR v_r.user_id <> v_uid THEN
    RAISE EXCEPTION 'That request is not yours.' USING ERRCODE = '42501';
  END IF;
  IF v_r.status <> 'pending' THEN
    RAISE EXCEPTION 'That request has already been decided.' USING ERRCODE = 'P0001', HINT = 'not_pending';
  END IF;
  UPDATE public.league_join_requests
     SET status = 'cancelled', decided_at = now(), decided_by = v_uid
   WHERE id = p_id;
END;
$$;

-- 6) The merge: one account takes over another's spot (internal) ----------------------

-- Moves p_from's spot (p_invitee), league handicap and league cards to p_to,
-- and p_from leaves. Every check runs before the first write. Returns the
-- number of league cards moved.
CREATE OR REPLACE FUNCTION public.league_transfer_member(
  p_league uuid, p_from uuid, p_to uuid, p_invitee uuid, p_actor uuid
) RETURNS int
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_i         public.league_invitees%ROWTYPE;
  v_from      public.league_members%ROWTYPE;
  v_from_on   boolean;
  v_hcp       numeric(4,1);
  v_to_hcp    numeric(4,1);
  v_to_found  boolean := false;
  v_month     date;
  v_cards     int;
  v_other     text;
BEGIN
  IF p_from IS NULL OR p_to IS NULL OR p_from = p_to THEN
    RAISE EXCEPTION 'That spot has changed since the request was made.'
      USING ERRCODE = 'P0001', HINT = 'spot_changed';
  END IF;

  SELECT * INTO v_i FROM public.league_invitees
   WHERE id = p_invitee AND league_id = p_league
     FOR UPDATE;
  IF NOT FOUND OR v_i.claimed_by IS DISTINCT FROM p_from THEN
    RAISE EXCEPTION 'That spot has changed since the request was made.'
      USING ERRCODE = 'P0001', HINT = 'spot_changed';
  END IF;

  SELECT name INTO v_other FROM public.league_invitees
   WHERE league_id = p_league AND claimed_by = p_to AND id <> p_invitee;
  IF FOUND THEN
    RAISE EXCEPTION 'That player already holds % in this league.', v_other
      USING ERRCODE = 'P0001', HINT = 'has_spot';
  END IF;

  SELECT * INTO v_from FROM public.league_members
   WHERE league_id = p_league AND user_id = p_from
     FOR UPDATE;
  v_from_on := FOUND AND v_from.joined_at IS NOT NULL AND v_from.left_at IS NULL;
  v_hcp := v_from.league_handicap;

  -- Never a league without an admin (see remove_league_member).
  IF v_from_on AND v_from.role = 'admin' AND NOT EXISTS (
       SELECT 1 FROM public.league_members
        WHERE league_id = p_league AND user_id NOT IN (p_from, p_to) AND role = 'admin'
          AND joined_at IS NOT NULL AND left_at IS NULL) THEN
    RAISE EXCEPTION '% is the league''s only admin. Make someone else admin first.',
      public.league_user_name(p_from)
      USING ERRCODE = 'P0001', HINT = 'last_admin';
  END IF;

  -- Both accounts with a card taking the same month (one_card_per_month).
  SELECT o.month INTO v_month
    FROM public.league_cards o
    JOIN public.league_cards n
      ON n.league_id = o.league_id AND n.month = o.month AND n.user_id = p_to
     AND public.league_takes_month(n.status, n.void_kind)
   WHERE o.league_id = p_league AND o.user_id = p_from
     AND public.league_takes_month(o.status, o.void_kind)
   ORDER BY o.month
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Both accounts have a card for %. Void one of them first.', to_char(v_month, 'FMMonth YYYY')
      USING ERRCODE = 'P0001', HINT = 'card_conflict';
  END IF;

  -- The target: a member (back, if it had left) with the old league handicap.
  SELECT league_handicap, true INTO v_to_hcp, v_to_found
    FROM public.league_members WHERE league_id = p_league AND user_id = p_to
     FOR UPDATE;
  IF v_to_found THEN
    UPDATE public.league_members
       SET joined_at = CASE WHEN joined_at IS NULL OR left_at IS NOT NULL THEN now() ELSE joined_at END,
           left_at = NULL,
           league_handicap = COALESCE(v_hcp, league_handicap),
           fee_paid = fee_paid OR COALESCE(v_from.fee_paid, false)
     WHERE league_id = p_league AND user_id = p_to;
  ELSE
    INSERT INTO public.league_members (league_id, user_id, role, league_handicap, fee_paid, joined_at)
    VALUES (p_league, p_to, 'member', v_hcp, COALESCE(v_from.fee_paid, false), now());
    v_to_hcp := NULL;
  END IF;
  IF v_hcp IS NOT NULL THEN
    INSERT INTO public.league_handicap_events (league_id, user_id, old, new, reason, by_user)
    VALUES (p_league, p_to, v_to_hcp, v_hcp, 'set', p_actor);
  END IF;

  UPDATE public.league_cards SET user_id = p_to, updated_at = now()
   WHERE league_id = p_league AND user_id = p_from;
  GET DIAGNOSTICS v_cards = ROW_COUNT;

  UPDATE public.league_spot_cards SET moved_to = p_to
   WHERE league_id = p_league AND moved_to = p_from;

  -- The Final's extra strokes are the player's (keyed by user id).
  UPDATE public.league_finals
     SET strokes = (strokes - p_from::text) || jsonb_build_object(p_to::text, strokes -> p_from::text)
   WHERE league_id = p_league AND strokes ? p_from::text AND NOT strokes ? p_to::text;

  -- claimed_by user -> user: the claim trigger (NULL -> user) does not run.
  UPDATE public.league_invitees SET claimed_by = p_to, claimed_at = now()
   WHERE id = p_invitee AND claimed_by = p_from;

  IF v_from_on THEN
    UPDATE public.league_members SET left_at = now(), role = 'member'
     WHERE league_id = p_league AND user_id = p_from;
  END IF;
  PERFORM public.league_member_cleanup(p_league, p_from);

  INSERT INTO public.league_member_events (league_id, kind, user_id, invitee_id, actor_user_id, data)
  VALUES (p_league, 'member_transferred', p_to, p_invitee, p_actor,
          jsonb_build_object('from', p_from, 'to', p_to, 'spot_name', v_i.name, 'cards', v_cards,
                             'name', public.league_user_name(p_to),
                             'from_name', public.league_user_name(p_from),
                             'handicap', v_hcp));

  RETURN v_cards;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.league_transfer_member(uuid, uuid, uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated;

-- 7) The admin decides -----------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.decide_league_join_request(
  p_id uuid, p_approve boolean, p_handicap numeric DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid     uuid := auth.uid();
  v_league  uuid;
  v_r       public.league_join_requests%ROWTYPE;
  v_l       public.leagues%ROWTYPE;
  v_spot    text;
  v_name    text;
  v_status  text;
  v_hcp     numeric(4,1);
  v_old     numeric(4,1);
  v_found   boolean := false;
  v_cards   int;
  v_i       public.league_invitees%ROWTYPE;
  v_other   text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Must be signed in' USING ERRCODE = '42501';
  END IF;
  SELECT league_id INTO v_league FROM public.league_join_requests WHERE id = p_id;
  IF NOT FOUND OR NOT public.league_is_admin(v_league, v_uid) THEN
    RAISE EXCEPTION 'Only the league admin can do that.' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_l FROM public.leagues WHERE id = v_league FOR UPDATE;   -- see leave_league
  PERFORM public.league_assert_open(v_l.id);

  SELECT * INTO v_r FROM public.league_join_requests WHERE id = p_id FOR UPDATE;
  IF v_r.status <> 'pending' THEN
    RAISE EXCEPTION 'That request has already been decided.' USING ERRCODE = 'P0001', HINT = 'not_pending';
  END IF;

  SELECT name INTO v_spot FROM public.league_invitees WHERE id = v_r.invitee_id;
  v_name   := COALESCE(v_r.display_name, public.league_user_name(v_r.user_id));
  v_status := CASE WHEN p_approve THEN 'approved' ELSE 'rejected' END;

  IF p_approve AND v_r.kind = 'reclaim' THEN
    v_cards := public.league_transfer_member(v_l.id, v_r.spot_holder, v_r.user_id, v_r.invitee_id, v_uid);
    SELECT league_handicap INTO v_hcp FROM public.league_members
     WHERE league_id = v_l.id AND user_id = v_r.user_id;
  ELSIF p_approve THEN
    IF public.league_is_member(v_l.id, v_r.user_id) THEN
      RAISE EXCEPTION '% is already in this league.', v_name USING ERRCODE = 'P0001', HINT = 'already_member';
    END IF;
    -- The spot picked on coming back: still free (or theirs), and their only one.
    IF v_r.invitee_id IS NOT NULL THEN
      SELECT * INTO v_i FROM public.league_invitees
       WHERE id = v_r.invitee_id AND league_id = v_l.id
         FOR UPDATE;
      IF NOT FOUND OR (v_i.claimed_by IS NOT NULL AND v_i.claimed_by <> v_r.user_id) THEN
        RAISE EXCEPTION 'That spot has changed since the request was made.'
          USING ERRCODE = 'P0001', HINT = 'spot_changed';
      END IF;
      SELECT name INTO v_other FROM public.league_invitees
       WHERE league_id = v_l.id AND claimed_by = v_r.user_id AND id <> v_i.id;
      IF FOUND THEN
        RAISE EXCEPTION 'That player already holds % in this league.', v_other
          USING ERRCODE = 'P0001', HINT = 'has_spot';
      END IF;
    END IF;
    v_hcp := CASE WHEN COALESCE(p_handicap, v_r.proposed_handicap) IS NULL THEN NULL
                  ELSE LEAST(COALESCE(p_handicap, v_r.proposed_handicap), v_l.handicap_cap) END;
    SELECT league_handicap, true INTO v_old, v_found
      FROM public.league_members WHERE league_id = v_l.id AND user_id = v_r.user_id
       FOR UPDATE;
    IF v_found THEN
      UPDATE public.league_members
         SET role = 'member', joined_at = now(), left_at = NULL,
             league_handicap = COALESCE(v_hcp, league_handicap)
       WHERE league_id = v_l.id AND user_id = v_r.user_id;
    ELSE
      INSERT INTO public.league_members (league_id, user_id, role, league_handicap, joined_at)
      VALUES (v_l.id, v_r.user_id, 'member', v_hcp, now());
      v_old := NULL;
    END IF;
    IF v_hcp IS NOT NULL THEN
      INSERT INTO public.league_handicap_events (league_id, user_id, old, new, reason, by_user)
      VALUES (v_l.id, v_r.user_id, v_old, v_hcp, 'set', v_uid);
    END IF;
    IF v_r.invitee_id IS NOT NULL AND v_i.claimed_by IS NULL THEN
      UPDATE public.league_invitees SET claimed_by = v_r.user_id, claimed_at = now()
       WHERE id = v_i.id;
      INSERT INTO public.league_member_events (league_id, kind, user_id, invitee_id, actor_user_id, data)
      VALUES (v_l.id, 'spot_claimed', v_r.user_id, v_i.id, v_uid,
              jsonb_build_object('spot_name', v_i.name, 'name', public.league_user_name(v_r.user_id),
                                 'handicap', v_hcp));
    END IF;
  END IF;

  UPDATE public.league_join_requests
     SET status = v_status, decided_at = now(), decided_by = v_uid
   WHERE id = p_id;

  INSERT INTO public.league_member_events (league_id, kind, user_id, invitee_id, actor_user_id, data)
  VALUES (v_l.id, CASE WHEN p_approve THEN 'join_approved' ELSE 'join_rejected' END,
          v_r.user_id, v_r.invitee_id, v_uid,
          jsonb_build_object('name', v_name, 'kind', v_r.kind, 'spot_name', v_spot,
                             'handicap', v_hcp, 'request_id', p_id));

  PERFORM public.create_notification(v_r.user_id, 'league_join_decided', v_uid, v_l.id,
    jsonb_build_object('league_id', v_l.id, 'league_name', v_l.name,
                       'actor_name', public.league_user_name(v_uid),
                       'approved', p_approve, 'kind', v_r.kind, 'spot_name', v_spot,
                       'invite_code', v_l.invite_code));

  RETURN jsonb_build_object('id', p_id, 'status', v_status, 'kind', v_r.kind,
                            'user_id', v_r.user_id, 'league_handicap', v_hcp, 'cards', v_cards);
END;
$$;

-- 8) Grants ------------------------------------------------------------------------------
-- Supabase's default privileges grant EXECUTE on new public functions to anon.

DO $$
DECLARE
  v_sig text;
BEGIN
  FOREACH v_sig IN ARRAY ARRAY[
    'public.get_league_join_requests(uuid)',
    'public.get_my_league_join_request(text)',
    'public.cancel_league_join_request(uuid)',
    'public.decide_league_join_request(uuid, boolean, numeric)'
  ] LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon', v_sig);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', v_sig);
  END LOOP;
END $$;

/* ===========================================================================
   VERIFY
   ---------------------------------------------------------------------------
   Smoke test (BEGIN … ROLLBACK, never persists):
     supabase/tests/league_join_requests_smoke.sql

   -- The table is RPC-only:
   SELECT has_table_privilege('anon', 'public.league_join_requests', 'SELECT'),
          has_table_privilege('authenticated', 'public.league_join_requests', 'SELECT');
   -- f, f

   -- The internal functions are nobody's:
   SELECT has_function_privilege('authenticated',
            'public.league_open_join_request(uuid, uuid, text, uuid, text, numeric)', 'EXECUTE'),
          has_function_privilege('authenticated',
            'public.league_transfer_member(uuid, uuid, uuid, uuid, uuid)', 'EXECUTE');
   -- f, f
   =========================================================================== */
