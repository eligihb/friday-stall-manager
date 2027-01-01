/**
 * Master Data Center — Strictly READ-ONLY Service Layer
 *
 * Reads from Supabase relational Master Data Center tables/views (20260510 / 20260511)
 * using the authenticated Admin Supabase JWT.
 * While 20260510/20260511 are awaiting cloud deployment, falls back cleanly to a
 * clearly labeled read-only projection of the current live admin state.
 *
 * ZERO write/mutation methods exist in this module.
 */

import { apiFetch } from './api';
import { computeUserLedger, getReversedTransactionRefs, isTransactionReversed } from './accountingEngine';
import { deriveOrderPaymentSummary } from './orderState';
import { getSavedCloudConfig, DEFAULT_SUPABASE_URL, DEFAULT_SUPABASE_ANON_KEY } from './cloudConfig';
import { getValidAdminAccessToken } from './supabaseAuth';
import { loadActivityLog } from './activityLog';
import { loadStorefrontConfig } from './storefrontConfig';
import type { AdminProduct, BusinessSettings, Order, Transaction, User } from '../types';

export type MdcDataSource = 'supabase_mdc' | 'legacy_projection';

export interface MdcSnapshot {
  source: MdcDataSource;
  loadedAt: string;
  customers: Array<{
    internalId: number;
    customerNumber: number;
    name: string;
    phone: string;
    role: string;
    status: string;
    currentBalance: number;
    openingBalance: number;
    totalDebits: number;
    totalCredits: number;
    notes: string;
  }>;
  orders: Array<{
    id: number;
    orderNumber: number;
    customerId: number;
    customerName: string;
    createdAt: string;
    deliveryDate: string;
    businessWeek: string;
    status: string;
    paymentStatus: string;
    totalAmount: number;
    approvedPaid: number;
    balanceDue: number;
    itemsSummary: string;
    auditCount: number;
  }>;
  ledger: Array<{
    id: number;
    customerId: number;
    customerName: string;
    entryType: string;
    direction: 'debit' | 'credit';
    amount: number;
    runningBalance: number;
    orderId: number | null;
    paymentMethod: string;
    reference: string;
    isReversal: boolean;
    reversalOfId: number | null;
    occurredAt: string;
  }>;
  payments: Array<{
    id: number;
    customerId: number;
    customerName: string;
    orderId: number | null;
    kind: string;
    method: string;
    amount: number;
    status: string;
    hasProof: boolean;
    isReversal: boolean;
    occurredAt: string;
  }>;
  statuses: Array<{
    orderId: number;
    customerName: string;
    orderStatus: string;
    paymentStatus: string;
    approvalState: string;
    cancelState: string;
    updatedAt: string;
  }>;
  products: Array<{
    id: number;
    name: string;
    saleFormat: string;
    customerPrice: number;
    preorderPrice: number;
    supplierPrice: number;
    costPrice: number;
    isActive: boolean;
    priceHistoryCount: number;
  }>;
  inventory: Array<{
    weekDate: string;
    productId: number;
    productName: string;
    openingQty: number;
    inQty: number;
    outQty: number;
    closingQty: number;
    isSnapshot: boolean;
  }>;
  cashClosings: Array<{
    weekDate: string;
    openingCash: number;
    expectedCash: number;
    countedCash: number;
    variance: number;
    closedAt: string;
    notes: string;
  }>;
  profits: Array<{
    weekDate: string;
    revenue: number;
    cogs: number;
    expenses: number;
    grossProfit: number;
    netProfit: number;
  }>;
  settings: Array<{
    scope: string;
    version: number;
    summary: string;
    updatedAt: string;
  }>;
  proofs: Array<{
    id: string;
    orderId: number | null;
    customerId: number;
    customerName: string;
    status: string;
    storageKind: 'private_bucket' | 'legacy_inline';
    uploadedAt: string;
  }>;
  auditLog: Array<{
    id: string;
    occurredAt: string;
    actor: string;
    action: string;
    entity: string;
    details: string;
  }>;
}

async function querySupabaseMdcTable<T>(tableOrView: string, query: string): Promise<T[] | null> {
  const token = await getValidAdminAccessToken();
  if (!token) return null;
  const cfg = getSavedCloudConfig();
  const url = ((cfg.supabaseUrl || '').trim() || DEFAULT_SUPABASE_URL).replace(/\/$/, '');
  const anonKey = (cfg.supabaseAnonKey || '').trim() || DEFAULT_SUPABASE_ANON_KEY;

  const res = await fetch(`${url}/rest/v1/${tableOrView}?${query}`, {
    method: 'GET',
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${token}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) return null;
  const data = await res.json().catch(() => null);
  return Array.isArray(data) ? (data as T[]) : null;
}

export async function loadMasterDataCenterSnapshot(): Promise<MdcSnapshot> {
  const loadedAt = new Date().toISOString();

  // 1. Try live Supabase Master Data Center relational tables/views first (20260510 + 20260511)
  try {
    const [sbCustomers, sbBalances, sbOrders, sbOrderSt, sbOrderPay, sbLedger, sbPayments, sbProducts, sbPrices, sbInvSnap, sbClosings, sbProfits, sbSettings, sbProofs, sbAudit] =
      await Promise.all([
        querySupabaseMdcTable<Record<string, unknown>>('customers', 'select=*&order=id.asc&limit=500'),
        querySupabaseMdcTable<Record<string, unknown>>('v_customer_balances', 'select=*&limit=500'),
        querySupabaseMdcTable<Record<string, unknown>>('orders', 'select=*&order=id.desc&limit=500'),
        querySupabaseMdcTable<Record<string, unknown>>('v_order_current_status', 'select=*&limit=500'),
        querySupabaseMdcTable<Record<string, unknown>>('v_order_payment_summary', 'select=*&limit=500'),
        querySupabaseMdcTable<Record<string, unknown>>('v_customer_ledger_running', 'select=*&order=occurred_at.desc,id.desc&limit=500'),
        querySupabaseMdcTable<Record<string, unknown>>('payments', 'select=*&order=approved_at.desc&limit=500'),
        querySupabaseMdcTable<Record<string, unknown>>('products', 'select=*&order=sort_order.asc,id.asc&limit=500'),
        querySupabaseMdcTable<Record<string, unknown>>('v_product_current_prices', 'select=*&limit=500'),
        querySupabaseMdcTable<Record<string, unknown>>('weekly_inventory_snapshots', 'select=*&order=locked_at.desc&limit=500'),
        querySupabaseMdcTable<Record<string, unknown>>('cash_register_closings', 'select=*&order=closed_at.desc&limit=200'),
        querySupabaseMdcTable<Record<string, unknown>>('v_weekly_profit_summary', 'select=*&order=friday_date.desc&limit=100'),
        querySupabaseMdcTable<Record<string, unknown>>('business_settings_versions', 'select=*&order=created_at.desc&limit=100'),
        querySupabaseMdcTable<Record<string, unknown>>('payment_proof_assets', 'select=id,order_id,customer_id,status,uploaded_at&order=uploaded_at.desc&limit=300'),
        querySupabaseMdcTable<Record<string, unknown>>('business_audit_log', 'select=*&order=occurred_at.desc&limit=300'),
      ]);

    if (sbCustomers && sbOrders && sbProducts && sbCustomers.length > 0) {
      const balMap = new Map((sbBalances || []).map((b) => [Number(b.customer_id), b]));
      const custNameMap = new Map(sbCustomers.map((c) => [Number(c.id), String(c.name || '')]));
      const stMap = new Map((sbOrderSt || []).map((s) => [Number(s.order_id), s]));
      const payMap = new Map((sbOrderPay || []).map((p) => [Number(p.order_id), p]));
      const priceMap = new Map((sbPrices || []).map((p) => [Number(p.product_id), p]));

      return {
        source: 'supabase_mdc',
        loadedAt,
        customers: sbCustomers.map((c) => {
          const cid = Number(c.id);
          const bal = balMap.get(cid);
          return {
            internalId: cid,
            customerNumber: Number(c.customer_number || cid),
            name: String(c.name || ''),
            phone: String(c.phone || ''),
            role: String(c.role || 'customer'),
            status: String(c.status || 'active'),
            currentBalance: Number(bal?.current_balance || 0),
            openingBalance: Number(bal?.opening_balance || 0),
            totalDebits: Number(bal?.total_debits || 0),
            totalCredits: Number(bal?.total_credits || 0),
            notes: String(c.notes || ''),
          };
        }),
        orders: sbOrders.map((o) => {
          const oid = Number(o.id);
          const st = stMap.get(oid);
          const ps = payMap.get(oid);
          return {
            id: oid,
            orderNumber: Number(o.order_number || oid),
            customerId: Number(o.customer_id),
            customerName: custNameMap.get(Number(o.customer_id)) || String(o.recipient_name || ''),
            createdAt: String(o.created_at || ''),
            deliveryDate: String(o.delivery_date || ''),
            businessWeek: String(o.business_week_id || ''),
            status: String(st?.current_status || 'pending'),
            paymentStatus: String(ps?.derived_payment_status || 'unpaid'),
            totalAmount: Number(o.total_amount || 0),
            approvedPaid: Number(ps?.approved_paid || 0),
            balanceDue: Number(ps?.balance_due || 0),
            itemsSummary: `הזמנה #${o.order_number || oid}`,
            auditCount: 0,
          };
        }),
        ledger: (sbLedger || []).map((e) => ({
          id: Number(e.id),
          customerId: Number(e.customer_id),
          customerName: custNameMap.get(Number(e.customer_id)) || `#${e.customer_id}`,
          entryType: String(e.entry_type || ''),
          direction: e.direction === 'debit' ? 'debit' : 'credit',
          amount: Number(e.amount || 0),
          runningBalance: Number(e.running_balance || 0),
          orderId: e.order_id ? Number(e.order_id) : null,
          paymentMethod: '',
          reference: String(e.reference_code || ''),
          isReversal: e.entry_type === 'payment_reversal',
          reversalOfId: e.reversal_of_entry_id ? Number(e.reversal_of_entry_id) : null,
          occurredAt: String(e.occurred_at || ''),
        })),
        payments: (sbPayments || []).map((p) => ({
          id: Number(p.id),
          customerId: Number(p.customer_id),
          customerName: custNameMap.get(Number(p.customer_id)) || `#${p.customer_id}`,
          orderId: null,
          kind: String(p.payment_kind || 'receipt'),
          method: String(p.payment_method || ''),
          amount: Number(p.amount || 0),
          status: p.payment_kind === 'reversal' ? 'reversed' : 'approved',
          hasProof: Boolean(p.proof_asset_id),
          isReversal: p.payment_kind === 'reversal',
          occurredAt: String(p.approved_at || ''),
        })),
        statuses: sbOrders.map((o) => {
          const oid = Number(o.id);
          const st = stMap.get(oid);
          const ps = payMap.get(oid);
          const ordSt = String(st?.current_status || 'pending');
          return {
            orderId: oid,
            customerName: custNameMap.get(Number(o.customer_id)) || String(o.recipient_name || ''),
            orderStatus: ordSt,
            paymentStatus: String(ps?.derived_payment_status || 'unpaid'),
            approvalState: ordSt === 'awaiting_approval' ? 'ממתין לאישור' : 'מאושר',
            cancelState: String(st?.cancel_kind || (ordSt.includes('cancel') ? ordSt : 'פעיל')),
            updatedAt: String(st?.changed_at || o.updated_at || ''),
          };
        }),
        products: sbProducts.map((p) => {
          const pid = Number(p.id);
          const pr = priceMap.get(pid);
          return {
            id: pid,
            name: String(p.name || ''),
            saleFormat: String(p.sale_format || 'unit'),
            customerPrice: Number(pr?.customer_price || 0),
            preorderPrice: Number(pr?.preorder_price || 0),
            supplierPrice: Number(pr?.supplier_price || 0),
            costPrice: Number(pr?.cost_price || 0),
            isActive: Boolean(p.is_active),
            priceHistoryCount: 1,
          };
        }),
        inventory: (sbInvSnap || []).map((inv) => ({
          weekDate: String(inv.business_week_id || ''),
          productId: Number(inv.product_id),
          productName: `#${inv.product_id}`,
          openingQty: Number(inv.opening_qty || 0),
          inQty: Number(inv.bakery_in_qty || 0),
          outQty: Number(inv.order_out_qty || 0) + Number(inv.stall_sale_out_qty || 0),
          closingQty: Number(inv.closing_qty || 0),
          isSnapshot: true,
        })),
        cashClosings: (sbClosings || []).map((c) => ({
          weekDate: String(c.business_week_id || ''),
          openingCash: Number(c.opening_cash || 0),
          expectedCash: Number(c.expected_cash || 0),
          countedCash: Number(c.counted_cash || 0),
          variance: Number(c.variance || 0),
          closedAt: String(c.closed_at || ''),
          notes: String(c.notes || ''),
        })),
        profits: (sbProfits || []).map((pr) => ({
          weekDate: String(pr.friday_date || ''),
          revenue: Number(pr.revenue_total || 0),
          cogs: Number(pr.cogs_total || 0),
          expenses: Number(pr.expenses_total || 0),
          grossProfit: Number(pr.gross_profit || 0),
          netProfit: Number(pr.net_profit || 0),
        })),
        settings: (sbSettings || []).map((s) => ({
          scope: String(s.setting_scope || ''),
          version: Number(s.version_number || 1),
          summary: String(s.change_reason || 'גרסה פעילה'),
          updatedAt: String(s.created_at || ''),
        })),
        proofs: (sbProofs || []).map((pf) => ({
          id: String(pf.id),
          orderId: pf.order_id ? Number(pf.order_id) : null,
          customerId: Number(pf.customer_id),
          customerName: custNameMap.get(Number(pf.customer_id)) || `#${pf.customer_id}`,
          status: String(pf.status || ''),
          storageKind: 'private_bucket',
          uploadedAt: String(pf.uploaded_at || ''),
        })),
        auditLog: (sbAudit || []).map((a) => ({
          id: String(a.id),
          occurredAt: String(a.occurred_at || ''),
          actor: `${a.actor_role || 'system'}`,
          action: String(a.action || ''),
          entity: `${a.entity_table || ''}#${a.entity_id || ''}`,
          details: String(a.reason || ''),
        })),
      };
    }
  } catch {
    // Fall through cleanly to read-only legacy projection until 20260510/20260511 are deployed
  }

  // 2. Read-Only Projection of current live admin state (pre-B2 cloud deployment)
  const [usersRes, ordersRes, productsRes, txRes, settingsRes] = await Promise.all([
    apiFetch<{ users: User[] }>('/api/users').catch(() => ({ users: [] as User[] })),
    apiFetch<{ orders: Order[] }>('/api/orders').catch(() => ({ orders: [] as Order[] })),
    apiFetch<{ products: AdminProduct[] }>('/api/products').catch(() => ({ products: [] as AdminProduct[] })),
    apiFetch<{ transactions: Transaction[] }>('/api/transactions').catch(() => ({ transactions: [] as Transaction[] })),
    apiFetch<{ settings: BusinessSettings | null }>('/api/settings').catch(() => ({ settings: null })),
  ]);

  const users = usersRes.users || [];
  const orders = ordersRes.orders || [];
  const products = productsRes.products || [];
  const transactions = txRes.transactions || [];
  const userMap = new Map(users.map((u) => [u.id, u]));
  const reversedRefs = getReversedTransactionRefs(transactions);

  const customers = users.map((u) => {
    const ledger = computeUserLedger({
      userId: u.id,
      users,
      orders,
      transactions,
      products,
    });
    return {
      internalId: u.id,
      customerNumber: Number(u.customerNumber || u.id),
      name: u.name,
      phone: u.phone || '',
      role: u.role,
      status: 'active',
      currentBalance: ledger.balance,
      openingBalance: 0,
      totalDebits: ledger.totalDebit,
      totalCredits: ledger.totalCredit,
      notes: u.notes || '',
    };
  });

  const mdcOrders = [...orders]
    .sort((a, b) => b.id - a.id)
    .map((o) => {
      const derived = deriveOrderPaymentSummary(o, transactions);
      return {
        id: o.id,
        orderNumber: o.id,
        customerId: Number(o.user_id || 0),
        customerName: (o.user_id && userMap.get(o.user_id)?.name) || o.recipient_name || '',
        createdAt: o.created_at || '',
        deliveryDate: o.delivery_date || o.friday_date || '',
        businessWeek: o.friday_date || '',
        status: o.status,
        paymentStatus: derived.badge,
        totalAmount: Number(o.total_amount || 0),
        approvedPaid: derived.approvedPaid,
        balanceDue: derived.balanceDue,
        itemsSummary: (o.items || []).map((it) => `${it.quantity}× ${it.product_name}`).join(', '),
        auditCount: Array.isArray(o.auditLog) ? o.auditLog.length : 0,
      };
    });

  const ledgerRows = [...transactions]
    .sort((a, b) => b.id - a.id)
    .map((tx) => {
      const rev = Boolean(tx.is_reversal);
      const wasReversed = isTransactionReversed(tx, reversedRefs);
      return {
        id: tx.id,
        customerId: Number(tx.user_id || 0),
        customerName: (tx.user_id && userMap.get(tx.user_id)?.name) || 'כללי',
        entryType: rev ? 'payment_reversal' : tx.type === 'income' ? 'payment_credit' : 'expense',
        direction: (rev || tx.type === 'expense' ? 'debit' : 'credit') as 'debit' | 'credit',
        amount: Math.abs(Number(tx.amount || 0)),
        runningBalance: 0,
        orderId: tx.order_id ? Number(tx.order_id) : null,
        paymentMethod: tx.payment_method || '',
        reference: wasReversed ? 'התהפך' : tx.notes || '',
        isReversal: rev,
        reversalOfId: tx.reversal_of_tx_id ? Number(tx.reversal_of_tx_id) : null,
        occurredAt: tx.date || tx.friday_date || '',
      };
    });

  const paymentsRows = ledgerRows.map((l) => ({
    id: l.id,
    customerId: l.customerId,
    customerName: l.customerName,
    orderId: l.orderId,
    kind: l.isReversal ? 'reversal' : 'receipt',
    method: l.paymentMethod,
    amount: l.amount,
    status: l.isReversal ? 'היפוך' : 'מאושר',
    hasProof: false,
    isReversal: l.isReversal,
    occurredAt: l.occurredAt,
  }));

  const statusRows = mdcOrders.map((o) => ({
    orderId: o.id,
    customerName: o.customerName,
    orderStatus: o.status,
    paymentStatus: o.paymentStatus,
    approvalState: o.status === 'awaiting_approval' ? 'ממתין לאישור' : 'מאושר',
    cancelState: o.status.includes('cancel') ? o.status : 'פעיל',
    updatedAt: o.deliveryDate,
  }));

  const productRows = products.map((p) => ({
    id: p.id,
    name: p.name,
    saleFormat: p.sale_format || 'unit',
    customerPrice: Number(p.customer_price || 0),
    preorderPrice: Number(p.preorder_price || 0),
    supplierPrice: Number(p.supplier_price || 0),
    costPrice: Number(p.cost_price || 0),
    isActive: Boolean(p.is_active),
    priceHistoryCount: 1,
  }));

  const weekMap = new Map<string, { revenue: number; cogs: number; expenses: number }>();
  for (const o of orders) {
    if (o.status === 'cancelled' || o.status === 'deleted_by_vendor') continue;
    const wk = o.friday_date || 'לא משויך';
    const cur = weekMap.get(wk) || { revenue: 0, cogs: 0, expenses: 0 };
    cur.revenue += Number(o.total_amount || 0);
    for (const it of o.items || []) {
      const prod = products.find((p) => p.id === it.product_id);
      cur.cogs += Number(it.quantity || 0) * Number(prod?.cost_price || 0);
    }
    weekMap.set(wk, cur);
  }
  const profitRows = [...weekMap.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([weekDate, v]) => ({
      weekDate,
      revenue: Math.round(v.revenue * 100) / 100,
      cogs: Math.round(v.cogs * 100) / 100,
      expenses: Math.round(v.expenses * 100) / 100,
      grossProfit: Math.round((v.revenue - v.cogs) * 100) / 100,
      netProfit: Math.round((v.revenue - v.cogs - v.expenses) * 100) / 100,
    }));

  const proofRows: MdcSnapshot['proofs'] = [];
  for (const o of orders) {
    if (o.payment_proof_image) {
      proofRows.push({
        id: `legacy_ord_${o.id}`,
        orderId: o.id,
        customerId: Number(o.user_id || 0),
        customerName: (o.user_id && userMap.get(o.user_id)?.name) || o.recipient_name || '',
        status: 'legacy_inline',
        storageKind: 'legacy_inline',
        uploadedAt: o.created_at || '',
      });
    }
    for (const sub of o.paymentSubmissions || []) {
      proofRows.push({
        id: String(sub.id || `sub_${o.id}`),
        orderId: o.id,
        customerId: Number(o.user_id || 0),
        customerName: (o.user_id && userMap.get(o.user_id)?.name) || o.recipient_name || '',
        status: sub.status || 'pending_approval',
        storageKind: 'legacy_inline',
        uploadedAt: sub.createdAt || '',
      });
    }
  }

  const sfCfg = loadStorefrontConfig();
  const actLog = loadActivityLog();

  return {
    source: 'legacy_projection',
    loadedAt,
    customers,
    orders: mdcOrders,
    ledger: ledgerRows,
    payments: paymentsRows,
    statuses: statusRows,
    products: productRows,
    inventory: [],
    cashClosings: [],
    profits: profitRows,
    settings: [
      {
        scope: 'general',
        version: 1,
        summary: settingsRes.settings?.business_name || 'הגדרות עסק פעילות',
        updatedAt: loadedAt,
      },
      {
        scope: 'storefront',
        version: 1,
        summary: `מצב תמחור: ${sfCfg.customerPriceMode || 'auto'}`,
        updatedAt: loadedAt,
      },
    ],
    proofs: proofRows,
    auditLog: actLog.slice(0, 200).map((a) => ({
      id: a.id,
      occurredAt: a.timestamp,
      actor: a.actorName || a.actorRole || 'מערכת',
      action: a.action,
      entity: a.targetLabel || '',
      details: a.details || '',
    })),
  };
}
