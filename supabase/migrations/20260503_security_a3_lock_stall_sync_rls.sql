-- =============================================================================
-- Friday Stall Manager — Security Batch A3 (Part 2: FINAL RLS LOCK & Password Strip)
--
-- CRITICAL ZERO-DOWNTIME GATE:
--   Run THIS file ONLY AFTER:
--   1. Batch A2 (app_user_roles, current_active_role, Guard Triggers) is live & verified.
--   2. Batch A3 Part 1 (public_catalog_snapshot, Private Bucket, portal tables) is live.
--   3. All Edge Functions are deployed and verified (public-catalog, public-create-order,
--      customer-portal, customer-upload-proof, get-proof-signed-url, admin-manage-portal-token).
--   4. Both super_admin (eliav.ye@gmail.com) and business_admin (if linked) pass JWT sync tests.
--   5. Full backup of public.stall_sync (main_stall) has been exported!
-- =============================================================================

BEGIN;

-- 1. Lock public.stall_sync strictly to super_admin & business_admin (block anon completely!)
ALTER TABLE public.stall_sync ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stall_sync FORCE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.stall_sync FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.stall_sync TO authenticated;

DROP POLICY IF EXISTS "stall_sync_admin_select" ON public.stall_sync;
CREATE POLICY "stall_sync_admin_select"
  ON public.stall_sync
  FOR SELECT TO authenticated
  USING (
    id = 'main_stall'
    AND public.current_active_role() IN ('super_admin', 'business_admin')
  );

DROP POLICY IF EXISTS "stall_sync_admin_insert" ON public.stall_sync;
CREATE POLICY "stall_sync_admin_insert"
  ON public.stall_sync
  FOR INSERT TO authenticated
  WITH CHECK (
    id = 'main_stall'
    AND public.current_active_role() IN ('super_admin', 'business_admin')
  );

DROP POLICY IF EXISTS "stall_sync_admin_update" ON public.stall_sync;
CREATE POLICY "stall_sync_admin_update"
  ON public.stall_sync
  FOR UPDATE TO authenticated
  USING (
    id = 'main_stall'
    AND public.current_active_role() IN ('super_admin', 'business_admin')
  )
  WITH CHECK (
    id = 'main_stall'
    AND public.current_active_role() IN ('super_admin', 'business_admin')
  );

-- 2. Strip legacy plaintext "password" field from db.users inside main_stall (preserving all users & data!)
DO $$
DECLARE
  v_row public.stall_sync%ROWTYPE;
  v_db jsonb;
  v_clean_users jsonb;
  v_new_raw jsonb;
BEGIN
  SELECT * INTO v_row FROM public.stall_sync WHERE id = 'main_stall' FOR UPDATE;
  IF FOUND AND v_row.data IS NOT NULL AND v_row.data ? 'rawStorage' THEN
    BEGIN
      v_db := (v_row.data -> 'rawStorage' ->> 'ht_static_db_v1')::jsonb;
    EXCEPTION WHEN others THEN
      v_db := NULL;
    END;

    IF v_db IS NOT NULL AND jsonb_typeof(v_db -> 'users') = 'array' THEN
      SELECT COALESCE(jsonb_agg(u - 'password'), '[]'::jsonb)
        INTO v_clean_users
        FROM jsonb_array_elements(v_db -> 'users') u;

      v_db := jsonb_set(v_db, '{users}', v_clean_users);
      v_new_raw := jsonb_set(v_row.data -> 'rawStorage', '{ht_static_db_v1}', to_jsonb(v_db::text));

      UPDATE public.stall_sync
         SET data = jsonb_set(v_row.data, '{rawStorage}', v_new_raw),
             updated_at = now()
       WHERE id = 'main_stall';
    END IF;
  END IF;
END;
$$;

COMMIT;

-- =============================================================================
-- STEP T5 CONTRACT (Run ONLY AFTER verifying eliav.ye@gmail.com JWT has app_metadata.role='super_admin'):
--
-- CREATE OR REPLACE FUNCTION public.current_active_role()
-- RETURNS text LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, public AS $$
-- DECLARE
--   v_uid uuid := auth.uid();
--   v_jwt_role text := auth.jwt() -> 'app_metadata' ->> 'role';
--   v_db_role text;
-- BEGIN
--   IF v_uid IS NULL OR v_jwt_role IS NULL THEN RETURN NULL; END IF;
--   SELECT r.app_role INTO v_db_role FROM public.app_user_roles r
--    WHERE r.auth_uid = v_uid AND r.is_active = true;
--   IF v_db_role IS NOT NULL AND v_db_role = v_jwt_role THEN RETURN v_db_role; END IF;
--   RETURN NULL;
-- END;
-- $$;
-- =============================================================================
