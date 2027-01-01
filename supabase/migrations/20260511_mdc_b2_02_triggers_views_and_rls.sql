-- =============================================================================
-- Friday Stall Manager — MASTER DATA CENTER (Stage B2 — Part 2: Triggers, Views & RLS)
--
-- Prerequisite:
--   - 20260501_security_a2_roles_and_guards.sql (public.current_active_role())
--   - 20260502_security_a3_public_catalog_and_portal.sql (public.payment_proof_assets)
--   - 20260510_mdc_b2_01_tables_and_constraints.sql
--
-- Does NOT modify public.stall_sync, does NOT migrate data, does NOT lock anon on stall_sync.
-- =============================================================================

BEGIN;

-- =============================================================================
-- 1. PAYMENTS <-> LEDGER 1:1 INTEGRITY & AUTO-POSTING TRIGGERS
-- =============================================================================

-- 1.1 Validate reversal payments match original customer & amount
CREATE OR REPLACE FUNCTION public.guard_payment_reversal_invariants()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_orig public.payments%ROWTYPE;
BEGIN
  IF NEW.payment_kind = 'reversal' THEN
    SELECT * INTO v_orig
      FROM public.payments
     WHERE id = NEW.reversal_of_payment_id
     FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Original payment % not found for reversal', NEW.reversal_of_payment_id;
    END IF;
    IF v_orig.payment_kind NOT IN ('receipt', 'credit_grant') THEN
      RAISE EXCEPTION 'Cannot reverse payment % of kind %', v_orig.id, v_orig.payment_kind;
    END IF;
    IF NEW.customer_id <> v_orig.customer_id THEN
      RAISE EXCEPTION 'Reversal customer_id (%) must match original customer_id (%)', NEW.customer_id, v_orig.customer_id;
    END IF;
    IF NEW.amount <> v_orig.amount THEN
      RAISE EXCEPTION 'Reversal amount (%) must match original payment amount (%)', NEW.amount, v_orig.amount;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_payment_reversal_invariants() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_payment_reversal ON public.payments;
CREATE TRIGGER trg_guard_payment_reversal
  BEFORE INSERT ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.guard_payment_reversal_invariants();

-- 1.2 Auto-create EXACTLY ONE customer_ledger_entries row per inserted payment (receipt or reversal)
CREATE OR REPLACE FUNCTION public.auto_post_payment_to_ledger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_entry_type  text;
  v_direction   text;
  v_orig_entry  bigint;
BEGIN
  IF NEW.payment_kind IN ('receipt', 'credit_grant') THEN
    v_entry_type := 'payment_credit';
    v_direction  := 'credit';
    v_orig_entry := NULL;
  ELSIF NEW.payment_kind = 'reversal' THEN
    v_entry_type := 'payment_reversal';
    v_direction  := 'debit';
    SELECT id INTO v_orig_entry
      FROM public.customer_ledger_entries
     WHERE payment_id = NEW.reversal_of_payment_id;
    IF v_orig_entry IS NULL THEN
      RAISE EXCEPTION 'Original ledger entry for payment % not found', NEW.reversal_of_payment_id;
    END IF;
  ELSE
    -- refund
    v_entry_type := 'refund';
    v_direction  := 'debit';
    v_orig_entry := NULL;
  END IF;

  INSERT INTO public.customer_ledger_entries (
    customer_id,
    entry_type,
    direction,
    amount,
    payment_id,
    proof_asset_id,
    reversal_of_entry_id,
    reference_code,
    idempotency_key,
    notes,
    created_by,
    occurred_at
  ) VALUES (
    NEW.customer_id,
    v_entry_type,
    v_direction,
    NEW.amount,
    NEW.id,
    NEW.proof_asset_id,
    v_orig_entry,
    'PAY-' || NEW.id::text,
    'pay_led_' || NEW.id::text,
    NEW.notes,
    NEW.approved_by,
    NEW.approved_at
  );

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.auto_post_payment_to_ledger() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_payments_auto_ledger_entry ON public.payments;
CREATE TRIGGER trg_payments_auto_ledger_entry
  AFTER INSERT ON public.payments
  FOR EACH ROW EXECUTE FUNCTION public.auto_post_payment_to_ledger();

-- 1.3 Enforce ledger entry matches payment (customer_id, amount, direction) whenever payment_id IS NOT NULL
CREATE OR REPLACE FUNCTION public.guard_ledger_payment_match()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_pay public.payments%ROWTYPE;
BEGIN
  IF NEW.payment_id IS NOT NULL THEN
    SELECT * INTO v_pay FROM public.payments WHERE id = NEW.payment_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Referenced payment % does not exist', NEW.payment_id;
    END IF;
    IF NEW.customer_id <> v_pay.customer_id OR NEW.amount <> v_pay.amount THEN
      RAISE EXCEPTION 'Ledger entry customer/amount mismatch with payment %', NEW.payment_id;
    END IF;
    IF v_pay.payment_kind IN ('receipt', 'credit_grant') AND NEW.direction <> 'credit' THEN
      RAISE EXCEPTION 'Receipt payment % must post as credit ledger entry', NEW.payment_id;
    END IF;
    IF v_pay.payment_kind IN ('reversal', 'refund') AND NEW.direction <> 'debit' THEN
      RAISE EXCEPTION 'Reversal/refund payment % must post as debit ledger entry', NEW.payment_id;
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_ledger_payment_match() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_ledger_payment_match ON public.customer_ledger_entries;
CREATE TRIGGER trg_guard_ledger_payment_match
  BEFORE INSERT ON public.customer_ledger_entries
  FOR EACH ROW EXECUTE FUNCTION public.guard_ledger_payment_match();

-- =============================================================================
-- 2. PAYMENT ALLOCATIONS ATOMIC GUARD (Cross-Customer, Over-Allocation, Concurrency)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.guard_payment_allocation_invariants()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_pay                public.payments%ROWTYPE;
  v_ord                public.orders%ROWTYPE;
  v_orig_alloc         public.payment_allocations%ROWTYPE;
  v_net_payment_alloc  numeric(12, 2);
  v_net_order_alloc    numeric(12, 2);
BEGIN
  -- Consistent lock ordering (payments THEN orders) prevents deadlocks & serializes concurrent allocations
  SELECT * INTO v_pay FROM public.payments WHERE id = NEW.payment_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment % not found', NEW.payment_id;
  END IF;

  SELECT * INTO v_ord FROM public.orders WHERE id = NEW.order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order % not found', NEW.order_id;
  END IF;

  -- Strictly forbid cross-customer allocation
  IF v_pay.customer_id <> v_ord.customer_id THEN
    RAISE EXCEPTION 'Cross-customer payment allocation forbidden (payment customer %, order customer %)',
      v_pay.customer_id, v_ord.customer_id;
  END IF;

  IF NEW.allocation_kind = 'allocation' THEN
    IF v_pay.payment_kind NOT IN ('receipt', 'credit_grant') THEN
      RAISE EXCEPTION 'Cannot allocate from non-receipt payment % (kind=%)', v_pay.id, v_pay.payment_kind;
    END IF;
    IF EXISTS (SELECT 1 FROM public.payments r WHERE r.reversal_of_payment_id = v_pay.id) THEN
      RAISE EXCEPTION 'Cannot allocate from reversed payment %', v_pay.id;
    END IF;

    SELECT COALESCE(SUM(
      CASE WHEN allocation_kind = 'allocation' THEN allocated_amount ELSE -allocated_amount END
    ), 0)
      INTO v_net_payment_alloc
      FROM public.payment_allocations
     WHERE payment_id = NEW.payment_id;

    IF v_net_payment_alloc + NEW.allocated_amount > v_pay.amount THEN
      RAISE EXCEPTION 'Payment % over-allocation blocked: allocated % + % exceeds payment amount %',
        v_pay.id, v_net_payment_alloc, NEW.allocated_amount, v_pay.amount;
    END IF;

    SELECT COALESCE(SUM(
      CASE WHEN allocation_kind = 'allocation' THEN allocated_amount ELSE -allocated_amount END
    ), 0)
      INTO v_net_order_alloc
      FROM public.payment_allocations
     WHERE order_id = NEW.order_id;

    IF v_net_order_alloc + NEW.allocated_amount > v_ord.total_amount THEN
      RAISE EXCEPTION 'Order % over-allocation blocked: allocated % + % exceeds order total %',
        v_ord.id, v_net_order_alloc, NEW.allocated_amount, v_ord.total_amount;
    END IF;
  ELSE
    -- allocation_kind = 'reversal'
    SELECT * INTO v_orig_alloc
      FROM public.payment_allocations
     WHERE id = NEW.reversal_of_allocation_id;
    IF NOT FOUND OR v_orig_alloc.allocation_kind <> 'allocation' THEN
      RAISE EXCEPTION 'Valid original allocation % required for reversal', NEW.reversal_of_allocation_id;
    END IF;
    IF NEW.payment_id <> v_orig_alloc.payment_id
       OR NEW.order_id <> v_orig_alloc.order_id
       OR NEW.allocated_amount <> v_orig_alloc.allocated_amount THEN
      RAISE EXCEPTION 'Allocation reversal must match original payment_id, order_id, and amount';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_payment_allocation_invariants() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_guard_payment_allocation_invariants ON public.payment_allocations;
CREATE TRIGGER trg_guard_payment_allocation_invariants
  BEFORE INSERT ON public.payment_allocations
  FOR EACH ROW EXECUTE FUNCTION public.guard_payment_allocation_invariants();

-- =============================================================================
-- 3. AUTHORIZED DELIVERY DATE CHANGE RPC (Updates business_week_id + Logs History)
-- =============================================================================

CREATE OR REPLACE FUNCTION public.rpc_change_order_delivery_date(
  p_order_id          bigint,
  p_new_delivery_date date,
  p_reason            text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public
AS $$
DECLARE
  v_role       text := public.current_active_role();
  v_ord        public.orders%ROWTYPE;
  v_new_friday date;
  v_new_week   public.business_weeks%ROWTYPE;
BEGIN
  IF v_role NOT IN ('super_admin', 'business_admin') THEN
    RAISE EXCEPTION 'Forbidden: admin role required to change delivery_date';
  END IF;
  IF p_new_delivery_date IS NULL OR length(trim(COALESCE(p_reason, ''))) = 0 THEN
    RAISE EXCEPTION 'new_delivery_date and non-empty reason are required';
  END IF;

  SELECT * INTO v_ord FROM public.orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Order % not found', p_order_id;
  END IF;

  v_new_friday := public.resolve_business_week_friday(p_new_delivery_date);

  INSERT INTO public.business_weeks (friday_date, cutoff_at, week_status)
  VALUES (v_new_friday, public.compute_week_cutoff_israel(v_new_friday), 'open')
  ON CONFLICT (friday_date) DO NOTHING;

  SELECT * INTO v_new_week FROM public.business_weeks WHERE friday_date = v_new_friday FOR UPDATE;
  IF v_new_week.week_status = 'closed' AND v_role <> 'super_admin' THEN
    RAISE EXCEPTION 'Cannot move order into closed business week %', v_new_friday;
  END IF;

  UPDATE public.orders
     SET delivery_date    = p_new_delivery_date,
         business_week_id = v_new_week.id,
         updated_at       = now()
   WHERE id = p_order_id;

  INSERT INTO public.order_change_history (
    order_id, change_kind, old_delivery_date, new_delivery_date,
    old_business_week_id, new_business_week_id,
    before_json, after_json, changed_by, reason
  ) VALUES (
    p_order_id, 'delivery_date_change', v_ord.delivery_date, p_new_delivery_date,
    v_ord.business_week_id, v_new_week.id,
    jsonb_build_object('delivery_date', v_ord.delivery_date, 'business_week_id', v_ord.business_week_id),
    jsonb_build_object('delivery_date', p_new_delivery_date, 'business_week_id', v_new_week.id, 'friday_date', v_new_friday),
    auth.uid(), trim(p_reason)
  );

  INSERT INTO public.business_audit_log (
    actor_uid, actor_role, entity_table, entity_id, action, before_json, after_json, reason
  ) VALUES (
    auth.uid(), v_role, 'orders', p_order_id::text, 'delivery_date_change',
    jsonb_build_object('delivery_date', v_ord.delivery_date, 'business_week_id', v_ord.business_week_id),
    jsonb_build_object('delivery_date', p_new_delivery_date, 'business_week_id', v_new_week.id),
    trim(p_reason)
  );

  RETURN jsonb_build_object(
    'ok', true,
    'order_id', p_order_id,
    'delivery_date', p_new_delivery_date,
    'business_week_id', v_new_week.id,
    'friday_date', v_new_friday
  );
END;
$$;

REVOKE ALL ON FUNCTION public.rpc_change_order_delivery_date(bigint, date, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.rpc_change_order_delivery_date(bigint, date, text) TO authenticated;

-- =============================================================================
-- 4. APPEND-ONLY / IMMUTABLE TRIGGERS ON ALL 16 HISTORICAL & LEDGER TABLES
-- =============================================================================

DO $$
DECLARE
  v_tbl text;
  v_immutable_tables text[] := ARRAY[
    'customer_audit_history',
    'legacy_balance_reconciliation',
    'order_change_history',
    'order_status_history',
    'payment_status_history',
    'payments',
    'payment_allocations',
    'payment_allocation_history',
    'customer_ledger_entries',
    'product_price_versions',
    'inventory_movements',
    'weekly_inventory_snapshots',
    'cash_register_closings',
    'cash_register_closing_links',
    'financial_report_snapshots',
    'business_settings_versions',
    'business_audit_log'
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_immutable_tables LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS trg_immutable_%I ON public.%I', v_tbl, v_tbl);
    EXECUTE format(
      'CREATE TRIGGER trg_immutable_%I BEFORE UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.prevent_immutable_mutation()',
      v_tbl, v_tbl
    );
  END LOOP;

  -- Block unauthorized DELETE on payment_proof_assets (metadata must never be hard-deleted)
  IF to_regclass('public.payment_proof_assets') IS NOT NULL THEN
    DROP TRIGGER IF EXISTS trg_protect_payment_proof_assets_delete ON public.payment_proof_assets;
    CREATE TRIGGER trg_protect_payment_proof_assets_delete
      BEFORE DELETE ON public.payment_proof_assets
      FOR EACH ROW EXECUTE FUNCTION public.prevent_immutable_mutation();
  END IF;
END;
$$;

-- =============================================================================
-- 5. CANONICAL DERIVED VIEWS (Single Source of Truth Read Layer)
-- =============================================================================

-- 5.1 Customer Ledger with Running Balance
CREATE OR REPLACE VIEW public.v_customer_ledger_running
WITH (security_invoker = true) AS
SELECT
  e.id,
  e.customer_id,
  e.entry_type,
  e.direction,
  e.amount,
  e.signed_amount,
  e.order_id,
  e.payment_id,
  e.proof_asset_id,
  e.reversal_of_entry_id,
  e.reference_code,
  e.notes,
  e.occurred_at,
  SUM(e.signed_amount) OVER (
    PARTITION BY e.customer_id
    ORDER BY e.occurred_at ASC, e.id ASC
    ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW
  ) AS running_balance
FROM public.customer_ledger_entries e;

-- 5.2 Customer Final Balances (Single Canonical Source)
CREATE OR REPLACE VIEW public.v_customer_balances
WITH (security_invoker = true) AS
SELECT
  c.id AS customer_id,
  c.customer_number,
  c.name,
  COALESCE(SUM(CASE WHEN e.entry_type = 'opening_balance' THEN e.signed_amount ELSE 0 END), 0) AS opening_balance,
  COALESCE(SUM(CASE WHEN e.direction = 'debit'  THEN e.amount ELSE 0 END), 0) AS total_debits,
  COALESCE(SUM(CASE WHEN e.direction = 'credit' THEN e.amount ELSE 0 END), 0) AS total_credits,
  COALESCE(SUM(e.signed_amount), 0) AS current_balance
FROM public.customers c
LEFT JOIN public.customer_ledger_entries e ON e.customer_id = c.id
GROUP BY c.id, c.customer_number, c.name;

-- 5.3 Canonical Current Order Status (Latest row from order_status_history)
CREATE OR REPLACE VIEW public.v_order_current_status
WITH (security_invoker = true) AS
SELECT DISTINCT ON (h.order_id)
  h.order_id,
  h.to_status AS current_status,
  h.cancel_kind,
  h.reason AS status_reason,
  h.changed_by,
  h.changed_at
FROM public.order_status_history h
ORDER BY h.order_id, h.id DESC;

-- 5.4 Canonical Order Payment Summary (Derived strictly from active payment_allocations + pending reports)
CREATE OR REPLACE VIEW public.v_order_payment_summary
WITH (security_invoker = true) AS
WITH alloc_agg AS (
  SELECT
    pa.order_id,
    COALESCE(SUM(
      CASE WHEN pa.allocation_kind = 'allocation' THEN pa.allocated_amount ELSE -pa.allocated_amount END
    ), 0) AS approved_paid
  FROM public.payment_allocations pa
  GROUP BY pa.order_id
),
rep_agg AS (
  SELECT
    pr.order_id,
    COUNT(*) FILTER (WHERE pr.report_status = 'pending_approval') AS pending_reports_count,
    COALESCE(SUM(pr.declared_amount) FILTER (WHERE pr.report_status = 'pending_approval'), 0) AS pending_declared_amount
  FROM public.payment_reports pr
  WHERE pr.order_id IS NOT NULL
  GROUP BY pr.order_id
)
SELECT
  o.id AS order_id,
  o.order_number,
  o.customer_id,
  o.total_amount,
  COALESCE(a.approved_paid, 0) AS approved_paid,
  GREATEST(0, o.total_amount - COALESCE(a.approved_paid, 0)) AS balance_due,
  COALESCE(r.pending_reports_count, 0) AS pending_reports_count,
  COALESCE(r.pending_declared_amount, 0) AS pending_declared_amount,
  o.exclude_from_auto_credit_coverage,
  o.selected_payment_method,
  CASE
    WHEN o.total_amount > 0 AND COALESCE(a.approved_paid, 0) >= o.total_amount THEN 'paid_full'
    WHEN COALESCE(a.approved_paid, 0) > 0 THEN 'paid_partial'
    WHEN COALESCE(r.pending_reports_count, 0) > 0 THEN 'pending_approval'
    WHEN o.selected_payment_method = 'pay_at_stall' THEN 'pay_at_stall'
    ELSE 'unpaid'
  END AS derived_payment_status
FROM public.orders o
LEFT JOIN alloc_agg a ON a.order_id = o.id
LEFT JOIN rep_agg   r ON r.order_id = o.id;

-- 5.5 Canonical Current Product Prices
CREATE OR REPLACE VIEW public.v_product_current_prices
WITH (security_invoker = true) AS
SELECT DISTINCT ON (pv.product_id)
  pv.product_id,
  pv.id AS price_version_id,
  pv.effective_from,
  pv.cost_price,
  pv.supplier_price,
  pv.preorder_price,
  pv.customer_price,
  pv.subsidized_price
FROM public.product_price_versions pv
WHERE pv.effective_from <= now()
ORDER BY pv.product_id, pv.effective_from DESC, pv.id DESC;

-- 5.6 Canonical Weekly Profit Summary
CREATE OR REPLACE VIEW public.v_weekly_profit_summary
WITH (security_invoker = true) AS
WITH ord_rev AS (
  SELECT
    o.business_week_id,
    COALESCE(SUM(o.total_amount), 0) AS revenue_total,
    COALESCE(SUM(oi.cogs), 0) AS cogs_total
  FROM public.orders o
  LEFT JOIN public.v_order_current_status st ON st.order_id = o.id
  LEFT JOIN (
    SELECT order_id, SUM(round(quantity * cost_price_snapshot, 2)) AS cogs
      FROM public.order_items
     GROUP BY order_id
  ) oi ON oi.order_id = o.id
  WHERE COALESCE(st.current_status, 'pending') NOT IN ('cancelled', 'deleted_by_vendor')
  GROUP BY o.business_week_id
),
exp_tot AS (
  SELECT business_week_id, COALESCE(SUM(amount), 0) AS expenses_total
    FROM public.expenses
   WHERE business_week_id IS NOT NULL
   GROUP BY business_week_id
),
bak_tot AS (
  SELECT business_week_id, COALESCE(SUM(amount), 0) AS bakery_total
    FROM public.bakery_invoices
   WHERE business_week_id IS NOT NULL
   GROUP BY business_week_id
)
SELECT
  bw.id AS business_week_id,
  bw.friday_date,
  bw.week_status,
  COALESCE(r.revenue_total, 0) AS revenue_total,
  COALESCE(r.cogs_total, 0) AS cogs_total,
  COALESCE(e.expenses_total, 0) AS expenses_total,
  COALESCE(b.bakery_total, 0) AS bakery_invoices_total,
  COALESCE(r.revenue_total, 0) - COALESCE(r.cogs_total, 0) AS gross_profit,
  COALESCE(r.revenue_total, 0) - COALESCE(r.cogs_total, 0) - COALESCE(e.expenses_total, 0) AS net_profit
FROM public.business_weeks bw
LEFT JOIN ord_rev r ON r.business_week_id = bw.id
LEFT JOIN exp_tot e ON e.business_week_id = bw.id
LEFT JOIN bak_tot b ON b.business_week_id = bw.id;

-- =============================================================================
-- 6. RLS & ROLE-BASED PERMISSIONS (anon BLOCKED; super_admin & business_admin READ)
-- =============================================================================

DO $$
DECLARE
  v_tbl text;
  v_all_tables text[] := ARRAY[
    'business_weeks',
    'business_settings',
    'business_settings_versions',
    'subsidized_entities',
    'customers',
    'customer_audit_history',
    'legacy_balance_reconciliation',
    'products',
    'product_price_versions',
    'orders',
    'order_items',
    'order_change_history',
    'order_status_history',
    'payment_status_history',
    'payment_reports',
    'payments',
    'payment_allocations',
    'payment_allocation_history',
    'customer_ledger_entries',
    'inventory_movements',
    'weekly_inventory_snapshots',
    'expenses',
    'bakery_invoices',
    'settlements',
    'cash_register_closings',
    'cash_register_closing_links',
    'financial_report_snapshots',
    'recurring_templates',
    'shift_handoffs',
    'weekly_ops_checklist',
    'business_audit_log'
  ];
BEGIN
  FOREACH v_tbl IN ARRAY v_all_tables LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_tbl);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', v_tbl);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC, anon, authenticated', v_tbl);
    -- Admin READ-ONLY SELECT for Master Data Center & service layer (writes go via SECURITY DEFINER RPCs)
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated', v_tbl);
    EXECUTE format('DROP POLICY IF EXISTS "mdc_admin_select_%I" ON public.%I', v_tbl, v_tbl);
    EXECUTE format(
      'CREATE POLICY "mdc_admin_select_%I" ON public.%I FOR SELECT TO authenticated USING (public.current_active_role() IN (''super_admin'', ''business_admin''))',
      v_tbl, v_tbl
    );
  END LOOP;
END;
$$;

-- Grant SELECT on Canonical Views strictly to authenticated (enforced by security_invoker + underlying RLS)
REVOKE ALL ON
  public.v_customer_ledger_running,
  public.v_customer_balances,
  public.v_order_current_status,
  public.v_order_payment_summary,
  public.v_product_current_prices,
  public.v_weekly_profit_summary
FROM PUBLIC, anon, authenticated;

GRANT SELECT ON
  public.v_customer_ledger_running,
  public.v_customer_balances,
  public.v_order_current_status,
  public.v_order_payment_summary,
  public.v_product_current_prices,
  public.v_weekly_profit_summary
TO authenticated;

COMMIT;
