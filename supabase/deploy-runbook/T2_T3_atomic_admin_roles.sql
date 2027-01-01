-- =============================================================================
-- Friday Stall Manager — Atomic, Idempotent, Fail-Fast Admin Role Binding (T2-T3)
--
-- Run in Supabase SQL Editor AFTER 20260501_security_a2_roles_and_guards.sql.
-- Guarantees:
--   1. Both accounts exist in auth.users exactly once.
--   2. Zero conflicting rows in public.app_user_roles.
--   3. Idempotent no-op if already bound accurately (avoids firing super_admin guard).
--   4. Fails fast (ROLLBACK) if any unexpected/mismatched role exists.
--   5. Updates auth.users.raw_app_meta_data.role (NEVER user_metadata) atomically.
-- =============================================================================

BEGIN;

DO $$
DECLARE
  v_super_email constant text := 'eliav.ye@gmail.com';
  v_biz_email   constant text := 'eliyah@teimani.co.il';
  v_super_cnt   integer;
  v_biz_cnt     integer;
  v_super_uid   uuid;
  v_biz_uid     uuid;
  v_existing    public.app_user_roles%ROWTYPE;
  v_verified    integer;
BEGIN
  SELECT count(*), min(id::text)::uuid
    INTO v_super_cnt, v_super_uid
    FROM auth.users
   WHERE lower(email) = v_super_email;

  IF v_super_cnt <> 1 OR v_super_uid IS NULL THEN
    RAISE EXCEPTION 'STOP: Expected exactly 1 auth.users row for %, found %', v_super_email, v_super_cnt;
  END IF;

  SELECT count(*), min(id::text)::uuid
    INTO v_biz_cnt, v_biz_uid
    FROM auth.users
   WHERE lower(email) = v_biz_email;

  IF v_biz_cnt <> 1 OR v_biz_uid IS NULL THEN
    RAISE EXCEPTION 'STOP: Expected exactly 1 auth.users row for %, found %', v_biz_email, v_biz_cnt;
  END IF;

  IF v_super_uid = v_biz_uid THEN
    RAISE EXCEPTION 'STOP: super_admin and business_admin resolved to the same auth_uid';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.app_user_roles
     WHERE (local_user_id = 1 AND auth_uid <> v_super_uid)
        OR (lower(email) = v_super_email AND auth_uid <> v_super_uid)
  ) THEN
    RAISE EXCEPTION 'STOP: Conflicting row in app_user_roles for super_admin';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.app_user_roles
     WHERE (local_user_id = 2 AND auth_uid <> v_biz_uid)
        OR (lower(email) = v_biz_email AND auth_uid <> v_biz_uid)
  ) THEN
    RAISE EXCEPTION 'STOP: Conflicting row in app_user_roles for business_admin';
  END IF;

  SELECT * INTO v_existing FROM public.app_user_roles WHERE auth_uid = v_super_uid;
  IF NOT FOUND THEN
    INSERT INTO public.app_user_roles (auth_uid, email, app_role, local_user_id, is_active, is_protected)
    VALUES (v_super_uid, v_super_email, 'super_admin', 1, true, true);
  ELSIF lower(v_existing.email) <> v_super_email
     OR v_existing.app_role <> 'super_admin'
     OR v_existing.local_user_id IS DISTINCT FROM 1
     OR v_existing.is_active IS DISTINCT FROM true
     OR v_existing.is_protected IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'STOP: Unexpected existing app_user_roles row for %', v_super_email;
  END IF;

  SELECT * INTO v_existing FROM public.app_user_roles WHERE auth_uid = v_biz_uid;
  IF NOT FOUND THEN
    INSERT INTO public.app_user_roles (auth_uid, email, app_role, local_user_id, is_active, is_protected)
    VALUES (v_biz_uid, v_biz_email, 'business_admin', 2, true, false);
  ELSIF lower(v_existing.email) <> v_biz_email
     OR v_existing.app_role <> 'business_admin'
     OR v_existing.local_user_id IS DISTINCT FROM 2
     OR v_existing.is_active IS DISTINCT FROM true
     OR v_existing.is_protected IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'STOP: Unexpected existing app_user_roles row for %', v_biz_email;
  END IF;

  UPDATE auth.users
     SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb) || '{"role": "super_admin"}'::jsonb
   WHERE id = v_super_uid;

  UPDATE auth.users
     SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb) || '{"role": "business_admin"}'::jsonb
   WHERE id = v_biz_uid;

  SELECT count(*) INTO v_verified
    FROM public.app_user_roles r
    JOIN auth.users u ON u.id = r.auth_uid
   WHERE (
     r.auth_uid = v_super_uid
     AND lower(r.email) = v_super_email
     AND r.app_role = 'super_admin'
     AND r.local_user_id = 1
     AND r.is_active = true
     AND r.is_protected = true
     AND (u.raw_app_meta_data ->> 'role') = 'super_admin'
   ) OR (
     r.auth_uid = v_biz_uid
     AND lower(r.email) = v_biz_email
     AND r.app_role = 'business_admin'
     AND r.local_user_id = 2
     AND r.is_active = true
     AND r.is_protected = false
     AND (u.raw_app_meta_data ->> 'role') = 'business_admin'
   );

  IF v_verified <> 2 THEN
    RAISE EXCEPTION 'STOP: Post-update verification failed (verified=%/2)', v_verified;
  END IF;
END;
$$;

COMMIT;
