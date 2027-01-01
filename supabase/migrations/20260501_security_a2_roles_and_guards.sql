-- =============================================================================
-- Friday Stall Manager — Security Batch A2 Migration
-- Tables: public.app_user_roles, public.security_audit_log
-- Functions & Triggers:
--   - public.current_active_role() (with T1 temporary exception for eliav.ye@gmail.com ONLY)
--   - public.protect_super_admin_role_row()
--   - public.guard_stall_sync_dml() (BEFORE INSERT OR UPDATE OR DELETE, Fail Closed)
--   - public.audit_security_event() (Append-Only, non-spoofable actor_uid/actor_role)
--   - public.rpc_manage_user_role() (super_admin ONLY)
--
-- IMPORTANT:
--   - This migration does NOT lock anon on public.stall_sync yet (that is Batch A3).
--   - Run ONLY after explicit approval in Supabase SQL Editor.
-- =============================================================================

BEGIN;

-- 1. Authoritative server-side roles table
CREATE TABLE IF NOT EXISTS public.app_user_roles (
  auth_uid uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE RESTRICT,
  email text NOT NULL UNIQUE,
  app_role text NOT NULL CHECK (
    app_role IN ('super_admin', 'business_admin', 'staff_ops', 'staff_orders', 'staff_payments')
  ),
  local_user_id integer UNIQUE,
  is_active boolean NOT NULL DEFAULT true,
  is_protected boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  CONSTRAINT chk_super_admin_protected CHECK (
    app_role <> 'super_admin' OR (is_protected = true AND is_active = true)
  )
);

CREATE INDEX IF NOT EXISTS idx_app_user_roles_role_active
  ON public.app_user_roles (app_role, is_active);

ALTER TABLE public.app_user_roles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_user_roles FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.app_user_roles FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.app_user_roles TO authenticated;

-- 2. Append-only security audit log
CREATE TABLE IF NOT EXISTS public.security_audit_log (
  id bigserial PRIMARY KEY,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  actor_uid uuid,
  actor_role text NOT NULL,
  target_table text NOT NULL,
  action text NOT NULL,
  details jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_security_audit_log_occurred_at
  ON public.security_audit_log (occurred_at DESC);

ALTER TABLE public.security_audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_audit_log FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.security_audit_log FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.security_audit_log TO authenticated;

-- Prevent UPDATE / DELETE on security_audit_log at trigger level too
CREATE OR REPLACE FUNCTION public.prevent_security_audit_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  RAISE EXCEPTION 'security_audit_log is strictly append-only and immutable';
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_security_audit_mutation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_security_audit_immutable ON public.security_audit_log;
CREATE TRIGGER trg_security_audit_immutable
  BEFORE UPDATE OR DELETE ON public.security_audit_log
  FOR EACH ROW EXECUTE FUNCTION public.prevent_security_audit_mutation();

-- 3. RLS-recursion-safe active role resolver (with T1 temporary transition exception for eliav.ye@gmail.com ONLY)
CREATE OR REPLACE FUNCTION public.current_active_role()
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_jwt_role text := auth.jwt() -> 'app_metadata' ->> 'role';
  v_jwt_email text := lower(COALESCE(auth.jwt() ->> 'email', ''));
  v_db_role text;
BEGIN
  IF v_uid IS NULL OR v_jwt_role IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT r.app_role
    INTO v_db_role
    FROM public.app_user_roles r
   WHERE r.auth_uid = v_uid
     AND r.is_active = true;

  IF v_db_role IS NULL THEN
    RETURN NULL;
  END IF;

  -- Exact match OR temporary T1 transition exception scoped EXCLUSIVELY to eliav.ye@gmail.com
  IF v_db_role = v_jwt_role
     OR (
       v_db_role = 'super_admin'
       AND v_jwt_role = 'admin'
       AND v_jwt_email = 'eliav.ye@gmail.com'
     ) THEN
    RETURN v_db_role;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.current_active_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.current_active_role() TO authenticated;

-- RLS SELECT policies for app_user_roles & security_audit_log
DROP POLICY IF EXISTS "app_user_roles_select_own_or_super" ON public.app_user_roles;
CREATE POLICY "app_user_roles_select_own_or_super"
  ON public.app_user_roles
  FOR SELECT TO authenticated
  USING (auth_uid = auth.uid() OR public.current_active_role() = 'super_admin');

DROP POLICY IF EXISTS "security_audit_log_select_super_only" ON public.security_audit_log;
CREATE POLICY "security_audit_log_select_super_only"
  ON public.security_audit_log
  FOR SELECT TO authenticated
  USING (public.current_active_role() = 'super_admin');

-- 4. Protect super_admin rows in app_user_roles against mutation or deletion
CREATE OR REPLACE FUNCTION public.protect_super_admin_role_row()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  IF OLD.is_protected = true OR OLD.app_role = 'super_admin' THEN
    RAISE EXCEPTION 'super_admin role record is protected and cannot be modified or deleted';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

REVOKE ALL ON FUNCTION public.protect_super_admin_role_row() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_protect_super_admin_role ON public.app_user_roles;
CREATE TRIGGER trg_protect_super_admin_role
  BEFORE UPDATE OR DELETE ON public.app_user_roles
  FOR EACH ROW EXECUTE FUNCTION public.protect_super_admin_role_row();

-- Audit trigger for app_user_roles
CREATE OR REPLACE FUNCTION public.audit_app_user_roles_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  INSERT INTO public.security_audit_log (actor_uid, actor_role, target_table, action, details)
  VALUES (
    auth.uid(),
    COALESCE(public.current_active_role(), current_user),
    'app_user_roles',
    TG_OP,
    jsonb_build_object(
      'target_uid', COALESCE(NEW.auth_uid, OLD.auth_uid),
      'old_role', CASE WHEN TG_OP IN ('UPDATE','DELETE') THEN OLD.app_role ELSE NULL END,
      'new_role', CASE WHEN TG_OP IN ('INSERT','UPDATE') THEN NEW.app_role ELSE NULL END,
      'old_active', CASE WHEN TG_OP IN ('UPDATE','DELETE') THEN OLD.is_active ELSE NULL END,
      'new_active', CASE WHEN TG_OP IN ('INSERT','UPDATE') THEN NEW.is_active ELSE NULL END
    )
  );
  RETURN COALESCE(NEW, OLD);
END;
$$;

REVOKE ALL ON FUNCTION public.audit_app_user_roles_change() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_audit_app_user_roles ON public.app_user_roles;
CREATE TRIGGER trg_audit_app_user_roles
  AFTER INSERT OR UPDATE OR DELETE ON public.app_user_roles
  FOR EACH ROW EXECUTE FUNCTION public.audit_app_user_roles_change();

-- 5. Guard Trigger on public.stall_sync (BEFORE INSERT OR UPDATE OR DELETE — covers UPSERT, Fail Closed)
CREATE OR REPLACE FUNCTION public.guard_stall_sync_dml()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_role text := public.current_active_role();
  v_new_db jsonb;
  v_old_db jsonb;
  v_new_users jsonb;
  v_old_users jsonb;
  v_old_sa jsonb;
  v_new_sa jsonb;
  v_del_ids jsonb;
  v_del_uids jsonb;
  v_bad_promo boolean := false;
BEGIN
  -- Block DELETE of main_stall unconditionally
  IF TG_OP = 'DELETE' THEN
    IF OLD.id = 'main_stall' THEN
      RAISE EXCEPTION 'Deleting main_stall from stall_sync is forbidden';
    END IF;
    RETURN OLD;
  END IF;

  -- Restrict INSERT to main_stall only
  IF TG_OP = 'INSERT' AND NEW.id <> 'main_stall' THEN
    RAISE EXCEPTION 'Inserting arbitrary stall_sync rows is forbidden';
  END IF;

  -- Validate ht_static_db_v1 JSON structure (Fail Closed on malformed JSON)
  IF NEW.id = 'main_stall' AND NEW.data IS NOT NULL AND NEW.data ? 'rawStorage' THEN
    BEGIN
      v_new_db := (NEW.data -> 'rawStorage' ->> 'ht_static_db_v1')::jsonb;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Invalid JSON in stall_sync rawStorage.ht_static_db_v1';
    END;

    IF v_new_db IS NULL OR jsonb_typeof(v_new_db -> 'users') <> 'array' THEN
      RAISE EXCEPTION 'stall_sync payload missing valid users array';
    END IF;
    v_new_users := v_new_db -> 'users';

    -- Enforce super_admin (id=1) immutability when writer is business_admin
    IF TG_OP = 'UPDATE' AND v_role = 'business_admin' AND OLD.data IS NOT NULL AND OLD.data ? 'rawStorage' THEN
      BEGIN
        v_old_db := (OLD.data -> 'rawStorage' ->> 'ht_static_db_v1')::jsonb;
      EXCEPTION WHEN others THEN
        v_old_db := NULL;
      END;

      IF v_old_db IS NOT NULL AND jsonb_typeof(v_old_db -> 'users') = 'array' THEN
        v_old_users := v_old_db -> 'users';

        SELECT elem INTO v_old_sa
          FROM jsonb_array_elements(v_old_users) elem
         WHERE (elem ->> 'id') = '1'
         LIMIT 1;

        SELECT elem INTO v_new_sa
          FROM jsonb_array_elements(v_new_users) elem
         WHERE (elem ->> 'id') = '1'
         LIMIT 1;

        IF v_old_sa IS NOT NULL THEN
          IF v_new_sa IS NULL THEN
            RAISE EXCEPTION 'business_admin cannot delete super_admin record (id=1)';
          END IF;
          IF COALESCE(v_new_sa ->> 'role', '') <> COALESCE(v_old_sa ->> 'role', '')
             OR COALESCE(v_new_sa ->> 'uid', '') <> COALESCE(v_old_sa ->> 'uid', '')
             OR COALESCE(v_new_sa ->> 'email', '') <> COALESCE(v_old_sa ->> 'email', '')
             OR COALESCE(v_new_sa ->> 'phone', '') <> COALESCE(v_old_sa ->> 'phone', '') THEN
            RAISE EXCEPTION 'business_admin cannot modify protected super_admin fields (id=1)';
          END IF;

          v_del_ids := COALESCE(v_new_db -> 'deleted_user_ids', '[]'::jsonb);
          v_del_uids := COALESCE(v_new_db -> 'deleted_uids', '[]'::jsonb);
          IF v_del_ids @> '[1]'::jsonb
             OR (v_old_sa ? 'uid' AND v_del_uids @> jsonb_build_array(v_old_sa ->> 'uid')) THEN
            RAISE EXCEPTION 'business_admin cannot tombstone super_admin (id=1)';
          END IF;
        END IF;

        -- Prevent business_admin from promoting any other user to admin / super_admin
        SELECT EXISTS (
          SELECT 1
            FROM jsonb_array_elements(v_new_users) nu
           WHERE (nu ->> 'id') NOT IN ('1', '2')
             AND lower(COALESCE(nu ->> 'role', '')) IN ('admin', 'super_admin')
             AND NOT EXISTS (
               SELECT 1
                 FROM jsonb_array_elements(v_old_users) ou
                WHERE (ou ->> 'id') = (nu ->> 'id')
                  AND lower(COALESCE(ou ->> 'role', '')) = lower(COALESCE(nu ->> 'role', ''))
             )
        ) INTO v_bad_promo;

        IF v_bad_promo THEN
          RAISE EXCEPTION 'business_admin cannot promote users to admin or super_admin';
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_stall_sync_dml() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_stall_sync_dml ON public.stall_sync;
CREATE TRIGGER trg_guard_stall_sync_dml
  BEFORE INSERT OR UPDATE OR DELETE ON public.stall_sync
  FOR EACH ROW EXECUTE FUNCTION public.guard_stall_sync_dml();

-- Revoke DELETE on stall_sync from non-admin roles right away (safe, never used by app)
REVOKE DELETE ON TABLE public.stall_sync FROM PUBLIC, anon, authenticated;

-- Audit trigger for stall_sync mutations (non-spoofable actor_uid/actor_role)
CREATE OR REPLACE FUNCTION public.audit_stall_sync_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
BEGIN
  INSERT INTO public.security_audit_log (actor_uid, actor_role, target_table, action, details)
  VALUES (
    auth.uid(),
    COALESCE(public.current_active_role(), current_user),
    'stall_sync',
    TG_OP,
    jsonb_build_object(
      'row_id', NEW.id,
      'updated_at', NEW.updated_at
    )
  );
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.audit_stall_sync_write() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_audit_stall_sync_write ON public.stall_sync;
CREATE TRIGGER trg_audit_stall_sync_write
  AFTER INSERT OR UPDATE ON public.stall_sync
  FOR EACH ROW EXECUTE FUNCTION public.audit_stall_sync_write();

-- 6. Server-side role management RPC (super_admin ONLY)
CREATE OR REPLACE FUNCTION public.rpc_manage_user_role(
  p_action text,
  p_target_uid uuid,
  p_email text DEFAULT NULL,
  p_new_role text DEFAULT NULL,
  p_local_user_id integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_caller_role text := public.current_active_role();
  v_target public.app_user_roles%ROWTYPE;
BEGIN
  IF v_caller_role <> 'super_admin' THEN
    RAISE EXCEPTION 'Forbidden: super_admin role required';
  END IF;

  IF p_action = 'add_user' THEN
    IF p_new_role IS NULL OR p_new_role = 'super_admin' THEN
      RAISE EXCEPTION 'Invalid role for add_user';
    END IF;
    INSERT INTO public.app_user_roles (auth_uid, email, app_role, local_user_id, is_active, is_protected, updated_by)
    VALUES (p_target_uid, lower(trim(p_email)), p_new_role, p_local_user_id, true, false, auth.uid());

    UPDATE auth.users
       SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('role', p_new_role)
     WHERE id = p_target_uid;

  ELSIF p_action = 'change_role' THEN
    SELECT * INTO v_target FROM public.app_user_roles WHERE auth_uid = p_target_uid;
    IF NOT FOUND THEN RAISE EXCEPTION 'User role row not found'; END IF;
    IF v_target.is_protected OR v_target.app_role = 'super_admin' THEN
      RAISE EXCEPTION 'Cannot modify protected super_admin';
    END IF;
    IF p_new_role IS NULL OR p_new_role = 'super_admin' THEN
      RAISE EXCEPTION 'Invalid target role';
    END IF;
    UPDATE public.app_user_roles
       SET app_role = p_new_role, updated_at = now(), updated_by = auth.uid()
     WHERE auth_uid = p_target_uid;

    UPDATE auth.users
       SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb) || jsonb_build_object('role', p_new_role)
     WHERE id = p_target_uid;

  ELSIF p_action IN ('suspend_user', 'restore_user') THEN
    SELECT * INTO v_target FROM public.app_user_roles WHERE auth_uid = p_target_uid;
    IF NOT FOUND THEN RAISE EXCEPTION 'User role row not found'; END IF;
    IF v_target.is_protected OR v_target.app_role = 'super_admin' THEN
      RAISE EXCEPTION 'Cannot suspend or modify protected super_admin';
    END IF;
    UPDATE public.app_user_roles
       SET is_active = (p_action = 'restore_user'), updated_at = now(), updated_by = auth.uid()
     WHERE auth_uid = p_target_uid;
  ELSE
    RAISE EXCEPTION 'Unsupported action: %', p_action;
  END IF;

  RETURN jsonb_build_object('ok', true, 'action', p_action, 'target_uid', p_target_uid);
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_manage_user_role(text, uuid, text, text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_manage_user_role(text, uuid, text, text, integer) TO authenticated;

COMMIT;

-- =============================================================================
-- MANUAL STEPS T2 & T3 (Run separately in Supabase SQL Editor AFTER eliav.ye@gmail.com exists in auth.users):
--
-- -- T2: Register eliav.ye@gmail.com as protected super_admin (local_user_id = 1)
-- INSERT INTO public.app_user_roles (auth_uid, email, app_role, local_user_id, is_active, is_protected)
-- SELECT id, lower(email), 'super_admin', 1, true, true
--   FROM auth.users
--  WHERE lower(email) = 'eliav.ye@gmail.com'
-- ON CONFLICT (auth_uid) DO NOTHING;
--
-- -- T3: Upgrade raw_app_meta_data.role to 'super_admin'
-- UPDATE auth.users
--    SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb) || '{"role": "super_admin"}'::jsonb
--  WHERE lower(email) = 'eliav.ye@gmail.com';
--
-- -- T4 VERIFY: Sign out & sign back in with eliav.ye@gmail.com, verify JWT has app_metadata.role = 'super_admin'
-- -- T5 CONTRACT (ONLY AFTER T4 PASSES): Remove the temporary T1 'admin' exception from current_active_role()!
--
-- -- business_admin (Eliyah — eliyah@teimani.co.il):
-- INSERT INTO public.app_user_roles (auth_uid, email, app_role, local_user_id, is_active, is_protected)
-- SELECT id, lower(email), 'business_admin', 2, true, false
--   FROM auth.users
--  WHERE lower(email) = 'eliyah@teimani.co.il'
-- ON CONFLICT (auth_uid) DO NOTHING;
-- UPDATE auth.users
--    SET raw_app_meta_data = COALESCE(raw_app_meta_data, '{}'::jsonb) || '{"role": "business_admin"}'::jsonb
--  WHERE lower(email) = 'eliyah@teimani.co.il';
-- =============================================================================
