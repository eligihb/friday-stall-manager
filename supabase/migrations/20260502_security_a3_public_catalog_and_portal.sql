-- =============================================================================
-- Friday Stall Manager — Security Batch A3 (Part 1: Zero-Downtime Infrastructure)
-- Run THIS file FIRST (before deploying Edge Functions and BEFORE locking anon on stall_sync).
--
-- Creates:
--   1. public.public_catalog_snapshot + SECURITY DEFINER Whitelist Trigger on stall_sync
--   2. public.customer_portal_tokens (SHA-256 hash only, 1 active permanent link per customer)
--   3. public.revoked_portal_sessions (logout jti revocation)
--   4. public.payment_proof_assets (metadata for Private Storage Bucket)
--   5. public.order_idempotency_keys (sanitized response_json + request_fingerprint)
--   6. Private Storage Bucket: payment-proofs (public = false, 5MB, JPEG/PNG/WebP)
--   7. public.rpc_append_public_order (locked FOR UPDATE merge preserving tombstones & nextIds)
-- =============================================================================

BEGIN;

-- 1. Public Catalog Snapshot (strict public Whitelist ONLY — zero cost_price/PII/passwords)
CREATE TABLE IF NOT EXISTS public.public_catalog_snapshot (
  id text PRIMARY KEY,
  products jsonb NOT NULL DEFAULT '[]'::jsonb,
  business_public jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.public_catalog_snapshot ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.public_catalog_snapshot FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.public_catalog_snapshot FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.public_catalog_snapshot TO anon, authenticated;

DROP POLICY IF EXISTS "public_catalog_read_main" ON public.public_catalog_snapshot;
CREATE POLICY "public_catalog_read_main"
  ON public.public_catalog_snapshot
  FOR SELECT TO anon, authenticated
  USING (id = 'main_stall');

CREATE OR REPLACE FUNCTION public.sync_public_catalog_snapshot()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_db jsonb;
  v_storefront jsonb;
  v_hidden jsonb;
  v_products jsonb := '[]'::jsonb;
  v_business jsonb := '{}'::jsonb;
  v_settings jsonb;
BEGIN
  IF NEW.id <> 'main_stall' OR NEW.data IS NULL OR NOT (NEW.data ? 'rawStorage') THEN
    RETURN NEW;
  END IF;

  BEGIN
    v_db := (NEW.data -> 'rawStorage' ->> 'ht_static_db_v1')::jsonb;
  EXCEPTION WHEN others THEN
    RETURN NEW;
  END;

  BEGIN
    v_storefront := COALESCE((NEW.data -> 'rawStorage' ->> 'fsm_storefront_config_v1')::jsonb, '{}'::jsonb);
  EXCEPTION WHEN others THEN
    v_storefront := '{}'::jsonb;
  END;

  v_hidden := COALESCE(v_storefront -> 'hiddenProductIds', '{}'::jsonb);
  v_settings := COALESCE(v_db -> 'settings', '{}'::jsonb);

  -- Strict Whitelist per product (excludes cost_price, supplier_price, subsidized_price, waste_*)
  IF v_db IS NOT NULL AND jsonb_typeof(v_db -> 'products') = 'array' THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'id', (p ->> 'id')::integer,
          'name', p ->> 'name',
          'sale_format', COALESCE(p ->> 'sale_format', 'unit'),
          'base_product_id', CASE WHEN p ? 'base_product_id' AND p ->> 'base_product_id' IS NOT NULL THEN (p ->> 'base_product_id')::integer ELSE NULL END,
          'units_per_pack', CASE WHEN p ? 'units_per_pack' AND p ->> 'units_per_pack' IS NOT NULL THEN (p ->> 'units_per_pack')::integer ELSE NULL END,
          'preorder_price', COALESCE((p ->> 'preorder_price')::numeric, 0),
          'customer_price', COALESCE((p ->> 'customer_price')::numeric, 0),
          'image_url', p ->> 'image_url',
          'sort_order', COALESCE((p ->> 'sort_order')::integer, 999),
          'is_active', true,
          'flavors', COALESCE(p -> 'flavors', '[]'::jsonb)
        )
        ORDER BY COALESCE((p ->> 'sort_order')::integer, 999), (p ->> 'id')::integer
      ),
      '[]'::jsonb
    )
    INTO v_products
    FROM jsonb_array_elements(v_db -> 'products') p
    WHERE COALESCE((p ->> 'is_active')::boolean, false) = true
      AND COALESCE((v_hidden ->> (p ->> 'id'))::boolean, false) = false;
  END IF;

  -- Strict public business fields ONLY (paymentPhone / bitLink / payboxLink / bankTransferDetails excluded from open catalog)
  v_business := jsonb_build_object(
    'businessName', COALESCE(v_settings ->> 'business_name', 'דוכן שישי תימני'),
    'pickupHours', COALESCE(v_settings ->> 'pickup_hours', ''),
    'cutoffLabel', 'חמישי 23:59 (שעון ישראל)',
    'customerPriceMode', COALESCE(v_storefront ->> 'customerPriceMode', 'auto'),
    'catalogPricingMode', COALESCE(v_storefront ->> 'catalogPricingMode', 'standard_unit')
  );

  INSERT INTO public.public_catalog_snapshot (id, products, business_public, updated_at)
  VALUES ('main_stall', v_products, v_business, now())
  ON CONFLICT (id) DO UPDATE
    SET products = EXCLUDED.products,
        business_public = EXCLUDED.business_public,
        updated_at = EXCLUDED.updated_at;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_public_catalog_snapshot() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_sync_public_catalog_snapshot ON public.stall_sync;
CREATE TRIGGER trg_sync_public_catalog_snapshot
  AFTER INSERT OR UPDATE ON public.stall_sync
  FOR EACH ROW EXECUTE FUNCTION public.sync_public_catalog_snapshot();

-- 2. Permanent Personal Customer Portal Tokens (SHA-256 hash only)
CREATE TABLE IF NOT EXISTS public.customer_portal_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id integer NOT NULL,
  customer_uid text,
  token_hash text NOT NULL UNIQUE,
  token_prefix text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz,
  revoked_at timestamptz,
  revoked_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_by uuid REFERENCES auth.users(id) ON DELETE SET NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_active_customer_portal_token
  ON public.customer_portal_tokens (customer_id)
  WHERE status = 'active';

ALTER TABLE public.customer_portal_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_portal_tokens FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.customer_portal_tokens FROM PUBLIC, anon, authenticated;

-- 3. Revoked Portal Sessions (for explicit logout jti revocation)
CREATE TABLE IF NOT EXISTS public.revoked_portal_sessions (
  jti text PRIMARY KEY,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.revoked_portal_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.revoked_portal_sessions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.revoked_portal_sessions FROM PUBLIC, anon, authenticated;

-- 4. Payment Proof Assets (Private Storage metadata)
CREATE TABLE IF NOT EXISTS public.payment_proof_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id integer NOT NULL,
  customer_id integer NOT NULL,
  storage_path text NOT NULL UNIQUE,
  mime_type text NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes integer NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 5242880),
  sha256 text NOT NULL,
  status text NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval', 'approved', 'deleted')),
  uploaded_at timestamptz NOT NULL DEFAULT now(),
  reviewed_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  reviewed_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_payment_proof_assets_customer_order
  ON public.payment_proof_assets (customer_id, order_id);

ALTER TABLE public.payment_proof_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_proof_assets FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.payment_proof_assets FROM PUBLIC, anon, authenticated;

-- 5. Order Idempotency Keys (sanitized response_json ONLY — never store tokens/secrets)
CREATE TABLE IF NOT EXISTS public.order_idempotency_keys (
  idempotency_key text PRIMARY KEY,
  request_fingerprint text NOT NULL,
  customer_id integer,
  order_id integer,
  response_json jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '48 hours')
);

ALTER TABLE public.order_idempotency_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.order_idempotency_keys FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.order_idempotency_keys FROM PUBLIC, anon, authenticated;

-- 6. Private Storage Bucket for Payment Proofs (public = false)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'payment-proofs',
  'payment-proofs',
  false,
  5242880,
  ARRAY['image/jpeg', 'image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE
  SET public = false,
      file_size_limit = 5242880,
      allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'image/webp'];

-- 7. Atomic locked RPC to append a server-validated public order into main_stall (service_role ONLY)
CREATE OR REPLACE FUNCTION public.rpc_append_public_order(
  p_customer_name text,
  p_customer_phone text,
  p_friday_date text,
  p_payment_preference text,
  p_notes text,
  p_items jsonb,
  p_server_total numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_row public.stall_sync%ROWTYPE;
  v_db jsonb;
  v_users jsonb;
  v_orders jsonb;
  v_order_items jsonb;
  v_del_order_ids jsonb;
  v_customer_id integer;
  v_next_user_id integer;
  v_next_order_id integer;
  v_next_item_id integer;
  v_norm_phone text := regexp_replace(COALESCE(p_customer_phone, ''), '\D', '', 'g');
  v_now_iso text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_new_order jsonb;
  v_item jsonb;
  v_new_items jsonb := '[]'::jsonb;
  v_new_raw_storage jsonb;
BEGIN
  -- Acquire row lock on main_stall to prevent race conditions with concurrent admin sync
  SELECT * INTO v_row
    FROM public.stall_sync
   WHERE id = 'main_stall'
   FOR UPDATE;

  IF NOT FOUND OR v_row.data IS NULL OR NOT (v_row.data ? 'rawStorage') THEN
    RAISE EXCEPTION 'main_stall row not initialized';
  END IF;

  v_db := (v_row.data -> 'rawStorage' ->> 'ht_static_db_v1')::jsonb;
  v_users := COALESCE(v_db -> 'users', '[]'::jsonb);
  v_orders := COALESCE(v_db -> 'orders', '[]'::jsonb);
  v_order_items := COALESCE(v_db -> 'order_items', '[]'::jsonb);
  v_del_order_ids := COALESCE(v_db -> 'deleted_order_ids', '[]'::jsonb);

  -- Match existing customer by last 9 phone digits or create new customer
  IF length(v_norm_phone) >= 7 THEN
    SELECT (u ->> 'id')::integer INTO v_customer_id
      FROM jsonb_array_elements(v_users) u
     WHERE right(regexp_replace(COALESCE(u ->> 'phone', ''), '\D', '', 'g'), 9) = right(v_norm_phone, 9)
       AND COALESCE(u ->> 'role', 'customer') = 'customer'
     LIMIT 1;
  END IF;

  IF v_customer_id IS NULL THEN
    SELECT GREATEST(
      COALESCE((v_db -> 'nextIds' ->> 'users')::integer, 1),
      COALESCE((SELECT max((u ->> 'id')::integer) + 1 FROM jsonb_array_elements(v_users) u), 1)
    ) INTO v_next_user_id;

    v_customer_id := v_next_user_id;
    v_users := v_users || jsonb_build_array(
      jsonb_build_object(
        'id', v_customer_id,
        'uid', 'usr_' || replace(gen_random_uuid()::text, '-', ''),
        'name', trim(p_customer_name),
        'phone', trim(p_customer_phone),
        'email', '',
        'role', 'customer',
        'balance', 0,
        'notes', '',
        'created_at', substring(v_now_iso from 1 for 10)
      )
    );
    v_db := jsonb_set(v_db, '{users}', v_users);
    v_db := jsonb_set(v_db, '{nextIds,users}', to_jsonb(v_next_user_id + 1));
  END IF;

  -- Compute safe nextOrderId respecting existing orders AND deleted_order_ids tombstones
  SELECT GREATEST(
    COALESCE((v_db -> 'nextIds' ->> 'orders')::integer, 1),
    COALESCE((SELECT max((o ->> 'id')::integer) + 1 FROM jsonb_array_elements(v_orders) o), 1),
    COALESCE((SELECT max((d)::integer) + 1 FROM jsonb_array_elements_text(v_del_order_ids) d WHERE d ~ '^\d+$'), 1)
  ) INTO v_next_order_id;

  SELECT GREATEST(
    COALESCE((v_db -> 'nextIds' ->> 'order_items')::integer, 1),
    COALESCE((SELECT max((oi ->> 'id')::integer) + 1 FROM jsonb_array_elements(v_order_items) oi), 1)
  ) INTO v_next_item_id;

  FOR v_item IN SELECT * FROM jsonb_array_elements(p_items) LOOP
    v_new_items := v_new_items || jsonb_build_array(
      jsonb_build_object(
        'id', v_next_item_id,
        'order_id', v_next_order_id,
        'product_id', (v_item ->> 'product_id')::integer,
        'product_name', v_item ->> 'product_name',
        'quantity', (v_item ->> 'quantity')::numeric,
        'unit_price_snapshot', (v_item ->> 'unit_price_snapshot')::numeric
      )
    );
    v_next_item_id := v_next_item_id + 1;
  END LOOP;

  v_new_order := jsonb_build_object(
    'id', v_next_order_id,
    'uid', 'ord_' || replace(gen_random_uuid()::text, '-', ''),
    'user_id', v_customer_id,
    'order_type', 'customer',
    'friday_date', p_friday_date,
    'recipient_name', trim(p_customer_name),
    'phone', trim(p_customer_phone),
    'status', 'pending',
    'total_amount', p_server_total,
    'paid_amount', 0,
    'payment_status', 'unpaid',
    'selectedPaymentMethod', CASE WHEN p_payment_preference = 'pay_at_stall' THEN 'pay_at_stall' ELSE 'bit' END,
    'notes', COALESCE(trim(p_notes), ''),
    'created_at', v_now_iso,
    'updated_at', v_now_iso
  );

  v_db := jsonb_set(v_db, '{orders}', v_orders || jsonb_build_array(v_new_order));
  v_db := jsonb_set(v_db, '{order_items}', v_order_items || v_new_items);
  v_db := jsonb_set(v_db, '{nextIds,orders}', to_jsonb(v_next_order_id + 1));
  v_db := jsonb_set(v_db, '{nextIds,order_items}', to_jsonb(v_next_item_id));

  v_new_raw_storage := jsonb_set(v_row.data -> 'rawStorage', '{ht_static_db_v1}', to_jsonb(v_db::text));

  UPDATE public.stall_sync
     SET data = jsonb_set(v_row.data, '{rawStorage}', v_new_raw_storage),
         updated_at = now()
   WHERE id = 'main_stall';

  RETURN jsonb_build_object(
    'orderId', v_next_order_id,
    'customerId', v_customer_id,
    'serverTotal', p_server_total,
    'createdAt', v_now_iso
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_append_public_order(text, text, text, text, text, jsonb, numeric) FROM PUBLIC, anon, authenticated;

-- 8. Atomic locked RPC for authenticated customer portal mutations (service_role ONLY)
-- Supports: 'update_profile', 'whatsapp_sent', 'request_cancel'
-- Strictly enforces customer ownership (p_customer_id from verified JWT claims.sub ONLY)
-- and never performs system delete or modifies other customers' records.
CREATE OR REPLACE FUNCTION public.rpc_customer_portal_action(
  p_action text,
  p_customer_id integer,
  p_payload jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_row public.stall_sync%ROWTYPE;
  v_db jsonb;
  v_users jsonb;
  v_orders jsonb;
  v_now_iso text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');
  v_new_raw_storage jsonb;

  -- update_profile vars
  v_next_name text;
  v_next_phone text;
  v_next_notes text;
  v_norm_name text;
  v_norm_digits text;
  v_norm_tail text;
  v_has_collision boolean := false;
  v_found_user boolean := false;
  v_updated_user jsonb;
  v_new_users jsonb := '[]'::jsonb;
  v_u jsonb;

  -- order action vars
  v_order_id integer;
  v_found_order boolean := false;
  v_order_owner integer;
  v_order_status text;
  v_reason text;
  v_updated_order jsonb;
  v_new_orders jsonb := '[]'::jsonb;
  v_o jsonb;
  v_audit jsonb;
BEGIN
  IF p_customer_id IS NULL OR p_customer_id <= 0 THEN
    RAISE EXCEPTION 'Invalid customer_id';
  END IF;

  -- Acquire row lock on main_stall to prevent race conditions with concurrent admin sync
  SELECT * INTO v_row
    FROM public.stall_sync
   WHERE id = 'main_stall'
   FOR UPDATE;

  IF NOT FOUND OR v_row.data IS NULL OR NOT (v_row.data ? 'rawStorage') THEN
    RAISE EXCEPTION 'main_stall row not initialized';
  END IF;

  v_db := (v_row.data -> 'rawStorage' ->> 'ht_static_db_v1')::jsonb;
  v_users := COALESCE(v_db -> 'users', '[]'::jsonb);
  v_orders := COALESCE(v_db -> 'orders', '[]'::jsonb);

  IF p_action = 'update_profile' THEN
    v_next_name := trim(regexp_replace(COALESCE(p_payload ->> 'name', ''), '\s+', ' ', 'g'));
    v_next_phone := trim(COALESCE(p_payload ->> 'phone', ''));
    v_next_notes := CASE WHEN p_payload ? 'notes' THEN trim(COALESCE(p_payload ->> 'notes', '')) ELSE NULL END;

    IF v_next_name = '' THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'יש להזין שם מלא');
    END IF;

    v_norm_name := lower(v_next_name);
    v_norm_digits := regexp_replace(v_next_phone, '\D', '', 'g');
    v_norm_tail := CASE WHEN length(v_norm_digits) >= 9 THEN right(v_norm_digits, 9) ELSE v_norm_digits END;

    -- Check name collision against OTHER non-admin users (same rule as localApi.ts)
    SELECT EXISTS (
      SELECT 1
        FROM jsonb_array_elements(v_users) u
       WHERE COALESCE(u ->> 'role', 'customer') <> 'admin'
         AND (u ->> 'id')::integer <> p_customer_id
         AND lower(trim(regexp_replace(COALESCE(u ->> 'name', ''), '\s+', ' ', 'g'))) = v_norm_name
         AND (
           length(v_norm_digits) < 9
           OR (
             length(regexp_replace(COALESCE(u ->> 'phone', ''), '\D', '', 'g')) >= 9
             AND right(regexp_replace(COALESCE(u ->> 'phone', ''), '\D', '', 'g'), 9) = v_norm_tail
           )
         )
    ) INTO v_has_collision;

    IF v_has_collision THEN
      RETURN jsonb_build_object(
        'ok', false,
        'status', 409,
        'error', 'השם הזה כבר קיים במערכת — הוסיפו שם משפחה או מספר טלפון לזיהוי'
      );
    END IF;

    FOR v_u IN SELECT * FROM jsonb_array_elements(v_users) LOOP
      IF (v_u ->> 'id')::integer = p_customer_id AND COALESCE(v_u ->> 'role', 'customer') = 'customer' THEN
        v_found_user := true;
        v_u := v_u || jsonb_build_object('name', v_next_name, 'phone', v_next_phone);
        IF v_next_notes IS NOT NULL THEN
          v_u := v_u || jsonb_build_object('notes', v_next_notes);
        END IF;
        v_updated_user := v_u;
      END IF;
      v_new_users := v_new_users || jsonb_build_array(v_u);
    END LOOP;

    IF NOT v_found_user THEN
      RETURN jsonb_build_object('ok', false, 'status', 404, 'error', 'לקוח לא נמצא');
    END IF;

    v_db := jsonb_set(v_db, '{users}', v_new_users);
    v_new_raw_storage := jsonb_set(v_row.data -> 'rawStorage', '{ht_static_db_v1}', to_jsonb(v_db::text));
    UPDATE public.stall_sync
       SET data = jsonb_set(v_row.data, '{rawStorage}', v_new_raw_storage),
           updated_at = now()
     WHERE id = 'main_stall';

    RETURN jsonb_build_object(
      'ok', true,
      'status', 200,
      'customer', jsonb_build_object(
        'id', (v_updated_user ->> 'id')::integer,
        'customerNumber', COALESCE((v_updated_user ->> 'customerNumber')::integer, (v_updated_user ->> 'id')::integer),
        'name', v_updated_user ->> 'name',
        'phone', COALESCE(v_updated_user ->> 'phone', ''),
        'notes', COALESCE(v_updated_user ->> 'notes', '')
      )
    );

  ELSIF p_action = 'whatsapp_sent' THEN
    v_order_id := COALESCE((p_payload ->> 'orderId')::integer, 0);
    IF v_order_id <= 0 THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'מזהה הזמנה לא תקין');
    END IF;

    FOR v_o IN SELECT * FROM jsonb_array_elements(v_orders) LOOP
      IF (v_o ->> 'id')::integer = v_order_id THEN
        v_found_order := true;
        v_order_owner := COALESCE((v_o ->> 'user_id')::integer, 0);
        IF v_order_owner <> p_customer_id THEN
          RETURN jsonb_build_object('ok', false, 'status', 403, 'error', 'אין הרשאה להזמנה זו');
        END IF;
        v_o := v_o || jsonb_build_object(
          'whatsapp_sent_at', COALESCE(NULLIF(v_o ->> 'whatsapp_sent_at', ''), v_now_iso),
          'whatsappMarkedSentAt', COALESCE(NULLIF(v_o ->> 'whatsappMarkedSentAt', ''), v_now_iso),
          'status', CASE WHEN (v_o ->> 'status') = 'awaiting_approval' THEN 'pending' ELSE (v_o ->> 'status') END,
          'updated_at', v_now_iso
        );
        v_updated_order := v_o;
      END IF;
      v_new_orders := v_new_orders || jsonb_build_array(v_o);
    END LOOP;

    IF NOT v_found_order THEN
      RETURN jsonb_build_object('ok', false, 'status', 404, 'error', 'הזמנה לא נמצאה');
    END IF;

    v_db := jsonb_set(v_db, '{orders}', v_new_orders);
    v_new_raw_storage := jsonb_set(v_row.data -> 'rawStorage', '{ht_static_db_v1}', to_jsonb(v_db::text));
    UPDATE public.stall_sync
       SET data = jsonb_set(v_row.data, '{rawStorage}', v_new_raw_storage),
           updated_at = now()
     WHERE id = 'main_stall';

    RETURN jsonb_build_object(
      'ok', true,
      'status', 200,
      'whatsapp_sent_at', v_updated_order ->> 'whatsapp_sent_at',
      'order_status', v_updated_order ->> 'status'
    );

  ELSIF p_action = 'request_cancel' THEN
    v_order_id := COALESCE((p_payload ->> 'orderId')::integer, 0);
    v_reason := COALESCE(NULLIF(trim(COALESCE(p_payload ->> 'reason', '')), ''), 'בוטלה על ידי הלקוח');
    IF v_order_id <= 0 THEN
      RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'מזהה הזמנה לא תקין');
    END IF;

    FOR v_o IN SELECT * FROM jsonb_array_elements(v_orders) LOOP
      IF (v_o ->> 'id')::integer = v_order_id THEN
        v_found_order := true;
        v_order_owner := COALESCE((v_o ->> 'user_id')::integer, 0);
        IF v_order_owner <> p_customer_id THEN
          RETURN jsonb_build_object('ok', false, 'status', 403, 'error', 'אין הרשאה להזמנה זו');
        END IF;

        v_order_status := COALESCE(v_o ->> 'status', '');
        IF v_order_status IN ('cancelled', 'deleted_by_vendor', 'delivered') THEN
          RETURN jsonb_build_object('ok', false, 'status', 409, 'error', 'לא ניתן לבקש ביטול עבור הזמנה שכבר בוטלה או נמסרה');
        END IF;

        IF v_order_status IN ('cancel_pending', 'cancel_requested') THEN
          RETURN jsonb_build_object(
            'ok', true,
            'status', 200,
            'order_status', 'cancel_pending',
            'customer_message', 'בקשת הביטול כבר נשלחה וממתינה לאישור המוכר.'
          );
        END IF;

        -- Document customer cancel request WITHOUT system delete or financial mutation
        v_audit := CASE WHEN jsonb_typeof(v_o -> 'auditLog') = 'array' THEN v_o -> 'auditLog' ELSE '[]'::jsonb END;
        v_audit := v_audit || jsonb_build_array(
          jsonb_build_object(
            'at', v_now_iso,
            'action', 'customer_cancel_request',
            'actor', 'customer',
            'customerId', p_customer_id,
            'reason', v_reason
          )
        );

        v_o := v_o || jsonb_build_object(
          'status', 'cancel_pending',
          'pre_cancel_status', COALESCE(NULLIF(v_o ->> 'pre_cancel_status', ''), v_order_status),
          'cancelKind', 'customer_request',
          'cancelReason', v_reason,
          'cancel_requested_at', v_now_iso,
          'auditLog', v_audit,
          'updated_at', v_now_iso
        );
        v_updated_order := v_o;
      END IF;
      v_new_orders := v_new_orders || jsonb_build_array(v_o);
    END LOOP;

    IF NOT v_found_order THEN
      RETURN jsonb_build_object('ok', false, 'status', 404, 'error', 'הזמנה לא נמצאה');
    END IF;

    v_db := jsonb_set(v_db, '{orders}', v_new_orders);
    v_new_raw_storage := jsonb_set(v_row.data -> 'rawStorage', '{ht_static_db_v1}', to_jsonb(v_db::text));
    UPDATE public.stall_sync
       SET data = jsonb_set(v_row.data, '{rawStorage}', v_new_raw_storage),
           updated_at = now()
     WHERE id = 'main_stall';

    RETURN jsonb_build_object(
      'ok', true,
      'status', 200,
      'order_status', 'cancel_pending',
      'customer_message', 'בקשת הביטול נשלחה ותועדה, וממתינה לאישור המוכר.'
    );
  ELSE
    RETURN jsonb_build_object('ok', false, 'status', 400, 'error', 'פעולה לא נתמכת');
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_customer_portal_action(text, integer, jsonb) FROM PUBLIC, anon, authenticated;

COMMIT;
