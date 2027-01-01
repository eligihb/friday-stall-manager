import { getIsraelTodayISO } from './israelDate';
import { resolveListPrice } from './pricing';
import { normalizePaymentMethod } from './paymentMethods';
import { canCustomerSelfCancel, isBeforePreorderCutoff } from './orderCutoff';
import { appendDeletionAuditLog } from './deletionAuditLog';
import { CANCELLATION_REASON_LABELS } from './businessConfig';
import { toLocalISODate } from './format';
import { ORDERS_WHATSAPP_LOCAL_PHONE } from './constants';
import { isBakeryOrderProduct, isFalafelPitaPack } from './productUtils';
import { buildOrderAuditEntry, isCancelPendingStatus } from './orderState';
import type {
  AdminProduct,
  BusinessSettings,
  CustomerType,
  FixedExpense,
  Order,
  OrderItem,
  OrderStatus,
  OrderType,
  PaymentMethod,
  ProductPriceHistoryEntry,
  SaleFormat,
  SpecialSaleHistorySuggestion,
  SupplierPaymentReport,
  Transaction,
  User,
  UserRole,
} from '../types';
import { getActiveWeekRange, getNextFridayISO, isBeforeFridayCancelCutoff } from './format';
import { buildOrderDisplayCode, generateUniqueId } from './id';
import { CUSTOMER_LOCKED_MESSAGE, isOrderBillableInLedger } from './orderLifecycle';
import { computeUserLedger, getReversedTransactionRefs, isTransactionReversed, resolveAccountingFriday } from './accountingEngine';
import { buildTransactionBusinessSignature, deduplicateTransactionsDefensive } from './dedupTransactions';
import { getFridayPricingStatus } from './pricingCutoff';
import { isTrayAllowedForProduct } from './storefrontConfig';
import { loadImportedOrdersBackup, removeImportedOrderBackup } from './orderLinkCodec';
import { loadAllCashRegisters } from './cashRegisterStore';
import { computeRecurringExpensesForRange, getDefaultWastePercentage } from './stallOpsStore';
import { appendActivityLog } from './activityLog';
import {
  ensureInitialCloudHydration,
  pushLocalStateToCloud,
  registerDbCacheInvalidator,
  scheduleCloudPush,
} from './supabaseSync';

const STORAGE_KEY = 'ht_static_db_v1';
const SESSION_KEY = 'ht_static_session_uid';
const SESSION_ROLE_KEY = 'ht_static_session_role';
const DEFAULT_TEMP_PASSWORD = '20272027';

interface StoredUser extends User {
  /** שדה מורשת אופציונלי — אינו נשמר יותר ב-localStorage או ב-stall_sync (אימות דרך Supabase Auth בלבד) */
  password?: string;
}

interface StoredOrder extends Omit<Order, 'items' | 'estimated_cost' | 'user_name'> {}

interface StoredInventory {
  friday_date: string;
  product_id: number;
  extra_stall_qty: number;
  bakery_order_qty?: number;
}

interface StoredSubsidizedEntity {
  id: number;
  name: string;
  phone: string;
  notes: string;
  is_active: boolean;
}

interface StoredSubsidizedPayment {
  id: number;
  entity_id: number;
  date: string;
  amount: number;
  payment_method: PaymentMethod;
  notes: string;
  created_at: string;
}

interface StoredWasteLog {
  friday_date: string;
  product_id: number;
  quantity: number;
  unit_cost: number;
  notes: string;
}

interface DeletedOrderNotice {
  id: number;
  user_id: number | null;
  recipient_name: string;
  friday_date: string;
  cancelled_by: 'vendor' | 'customer';
  deleted_at: string;
}

interface LocalDb {
  nextIds: {
    users: number;
    products: number;
    price_history?: number;
    orders: number;
    order_items: number;
    transactions: number;
    fixed_expenses: number;
    subsidized_entities?: number;
    subsidized_payments?: number;
    supplier_payment_reports?: number;
  };
  users: StoredUser[];
  products: AdminProduct[];
  product_price_history?: ProductPriceHistoryEntry[];
  orders: StoredOrder[];
  order_items: Array<Omit<OrderItem, 'product_name'> & { cost_price_snapshot: number }>;
  transactions: Array<Omit<Transaction, 'user_name'>>;
  fixed_expenses: FixedExpense[];
  friday_inventory: StoredInventory[];
  subsidized_entities?: StoredSubsidizedEntity[];
  subsidized_payments?: StoredSubsidizedPayment[];
  supplier_payment_reports?: SupplierPaymentReport[];
  waste_logs?: StoredWasteLog[];
  deleted_order_notices?: DeletedOrderNotice[];
  deleted_order_ids?: number[];
  deleted_user_ids?: number[];
  deleted_transaction_ids?: number[];
  deleted_product_ids?: number[];
  deleted_fixed_expense_ids?: number[];
  deleted_uids?: string[];
  cleanupDuplicateGiatV1?: boolean;
  trioDefsSeededV1?: boolean;
  uuidBackfillV325?: boolean;
  demoPurgedV191?: boolean;
  catalogUpdatedV228?: boolean;
  wastePctV229?: boolean;
  supplierGiatV234?: boolean;
  catalogUnifiedV236?: boolean;
  catalogRulesV237?: boolean;
  wasteRulesV238?: boolean;
  catalogExactV239?: boolean;
  catalogPricesV258?: boolean;
  accountsOrderV243?: boolean;
  catalogCleanOrderV248?: boolean;
  catalogFrenaPacksV249?: boolean;
  legacyPayerPaymentsMigratedV310?: boolean;
  settings: BusinessSettings;
}

function normalizePM(raw: unknown, fallback: PaymentMethod = 'cash'): PaymentMethod {
  return normalizePaymentMethod(raw, fallback);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function createInitialDb(): LocalDb {
  const today = getIsraelTodayISO();

  const products: AdminProduct[] = [
    { id: 1, name: 'לחוח', cost_price: 2.5, supplier_price: 3.7, preorder_price: 6.0, customer_price: 6.0, is_active: true },
    { id: 2, name: 'סאלוף', cost_price: 2.5, supplier_price: 3.7, preorder_price: 6.0, customer_price: 6.0, is_active: true },
    { id: 3, name: 'לאפה', cost_price: 2.5, supplier_price: 3.5, preorder_price: 4.0, customer_price: 5.0, is_active: true },
    { id: 4, name: 'קובנה', cost_price: 20.0, supplier_price: 23.0, preorder_price: 30.0, customer_price: 35.0, is_active: true },
    { id: 5, name: 'קובנית', cost_price: 18.0, supplier_price: 18.0, preorder_price: 30.0, customer_price: 30.0, is_active: true },
    { id: 6, name: 'זלביה', cost_price: 7.0, supplier_price: 9.5, preorder_price: 10.0, customer_price: 12.0, is_active: true },
    { id: 7, name: 'פיתה זעתר', cost_price: 2.2, supplier_price: 3.33, preorder_price: 10.0, customer_price: 1.6, is_active: true },
    { id: 8, name: "פיתה פלאפל 10 יח'", cost_price: 10.0, supplier_price: 14.0, preorder_price: 18.0, customer_price: 18.0, is_active: true },
    { id: 9, name: "ג'חנון", cost_price: 5.0, supplier_price: 7.0, preorder_price: 9.0, customer_price: 9.0, is_active: true },
    { id: 10, name: 'פרנה', cost_price: 2.3, supplier_price: 2.3, preorder_price: 5.0, customer_price: 5.0, is_active: true },
    { id: 11, name: 'פרנה גדולה', cost_price: 5.0, supplier_price: 9.0, preorder_price: 12.0, customer_price: 12.0, is_active: true },
    { id: 12, name: 'פרנה שום', cost_price: 3.0, supplier_price: 5.0, preorder_price: 6.0, customer_price: 7.0, is_active: true },
    { id: 13, name: 'סחוג', cost_price: 8.0, supplier_price: 15.0, preorder_price: 15.0, customer_price: 15.0, is_active: true },
    { id: 14, name: "חילבה 250 ג'", cost_price: 5.0, supplier_price: 8.0, preorder_price: 12.0, customer_price: 12.0, is_active: true },
    { id: 15, name: "חילבה 500 ג'", cost_price: 8.0, supplier_price: 8.0, preorder_price: 20.0, customer_price: 20.0, is_active: true },
    { id: 16, name: 'מארז זלביה', cost_price: 7.0, supplier_price: 9.5, preorder_price: 12.0, customer_price: 12.0, is_active: true },
    { id: 17, name: 'מארז לחם שום', cost_price: 6.5, supplier_price: 9.5, preorder_price: 12.0, customer_price: 12.0, is_active: true },
    { id: 18, name: 'מארז פיתה זעתר', cost_price: 6.6, supplier_price: 9.99, preorder_price: 12.0, customer_price: 12.0, is_active: true },
    { id: 19, name: 'מארז פיתה שומשום', cost_price: 6.6, supplier_price: 9.99, preorder_price: 12.0, customer_price: 12.0, is_active: true },
  ];

  const users: StoredUser[] = [
    {
      id: 1,
      name: 'אליאב מנהל',
      phone: '0542452100',
      email: 'admin@teimani.co.il',
      password: DEFAULT_TEMP_PASSWORD,
      role: 'admin',
      roleLabel: 'מנהל ראשי',
      mustChangePassword: true,
      balance: 0,
      notes: 'מנהל ראשי — דוכן שישי תימני (מוגן)',
      created_at: today,
    },
    {
      id: 2,
      name: 'אליה מנהל',
      phone: '0543362775',
      email: 'eliyah@teimani.co.il',
      password: DEFAULT_TEMP_PASSWORD,
      role: 'admin',
      roleLabel: 'מנהל',
      mustChangePassword: true,
      balance: 0,
      notes: 'מנהל דוכן — הרשאות מלאות (למעט מחיקה/שינוי של המנהל הראשי)',
      created_at: today,
    },
    {
      id: 4,
      name: 'יאיר שרפי',
      phone: '',
      email: 'yair@supplier.local',
      password: DEFAULT_TEMP_PASSWORD,
      role: 'supplier',
      mustChangePassword: true,
      balance: 0,
      notes: 'לקוח גדול — כולל ומשפחות',
      created_at: today,
    },
  ];

  return {
    nextIds: {
      users: 4,
      products: 20,
      price_history: 20,
      orders: 1,
      order_items: 1,
      transactions: 1,
      fixed_expenses: 1,
      subsidized_entities: 4,
      subsidized_payments: 1,
    },
    users,
    products,
    product_price_history: products.map((p, idx) => ({
      id: idx + 1,
      product_id: p.id,
      effective_date: '2020-01-01',
      cost_price: p.cost_price,
      supplier_price: p.supplier_price,
      preorder_price: p.preorder_price,
      customer_price: p.customer_price,
      created_at: today,
    })),
    subsidized_entities: [
      { id: 1, name: 'כולל', phone: '', notes: 'חלוקה שבועית קבועה (10 אברכים) ותשלום חודשי', is_active: true },
      { id: 2, name: 'יאיר שרפי', phone: '', notes: 'משפחת מעיין (שרפי 1) ומשפחת בן שלמה (שרפי 2) — תשלום חודשי', is_active: true },
    ],
    subsidized_payments: [],
    waste_logs: [],
    orders: [],
    order_items: [],
    transactions: [],
    fixed_expenses: [],
    friday_inventory: [],
    demoPurgedV191: true,
    catalogUpdatedV228: true,
    settings: {
      business_name: 'דוכן שישי תימני',
      admin_whatsapp_phone: ORDERS_WHATSAPP_LOCAL_PHONE,
      default_delivery_fee: 0,
      whatsapp_footer: 'שבת שלום ומבורכת! 🕯️',
    },
  };
}

let memoryDbFallback: LocalDb | null = null;
let memorySessionUid: string | null = null;

export function invalidateLocalDbCache(): void {
  memoryDbFallback = null;
}

registerDbCacheInvalidator(invalidateLocalDbCache);

function safeGetItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return key === SESSION_KEY ? memorySessionUid : null;
  }
}

function safeSetItem(key: string, val: string): void {
  try {
    localStorage.setItem(key, val);
  } catch {
    if (key === SESSION_KEY) memorySessionUid = val;
  }
}

function safeRemoveItem(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    if (key === SESSION_KEY) memorySessionUid = null;
  }
}

function mergeImportedBackupIntoDb(db: LocalDb): boolean {
  const backups = loadImportedOrdersBackup();
  if (!backups.length) return false;
  let mutated = false;
  const normTail = (p: string) => {
    const d = String(p || '').replace(/\D/g, '');
    return d.length >= 9 ? d.slice(-9) : d;
  };
  const pMap = new Map(db.products.map((p) => [p.id, p]));

  const deletedOrderIds = new Set((db.deleted_order_ids || []).map((id) => Number(id)));
  const deletedUserIds = new Set((db.deleted_user_ids || []).map((id) => Number(id)));
  const deletedUids = new Set((db.deleted_uids || []).map((u) => String(u)));
  const deletedOrderRecipients = new Set((db.deleted_order_notices || []).map((n) => String(n.recipient_name || '').trim().toLowerCase()));

  for (const rec of backups) {
    const pl = rec.payload;
    if (pl.id && deletedOrderIds.has(Number(pl.id))) continue;
    const normRecName = String(pl.n || '').trim().toLowerCase();
    const phoneTail = normTail(pl.p);
    let cust =
      (phoneTail.length >= 7
        ? db.users.find((u) => u.role !== 'admin' && !deletedUserIds.has(Number(u.id)) && (!u.uid || !deletedUids.has(u.uid)) && normTail(u.phone || '') === phoneTail)
        : null) ||
      db.users.find((u) => u.role !== 'admin' && !deletedUserIds.has(Number(u.id)) && (!u.uid || !deletedUids.has(u.uid)) && u.name.trim().toLowerCase() === normRecName) ||
      null;

    if (!cust) {
      if (deletedOrderRecipients.has(normRecName)) continue;
      if (deletedUserIds.size > 0 && pl.id && !db.orders.some((o) => Number(o.id) === Number(pl.id))) continue;
      const uid = db.nextIds.users++;
      cust = {
        id: uid,
        name: pl.n || 'לקוח',
        phone: pl.p || '',
        email: `customer${uid}@teimani.local`,
        password: '',
        role: 'customer',
        balance: 0,
        notes: 'יובא אוטומטית מקישור הזמנה בוואטסאפ',
        created_at: getIsraelTodayISO(),
      };
      db.users.push(cust);
      mutated = true;
    }

    const existing =
      (pl.id ? db.orders.find((o) => o.id === pl.id) : null) ||
      db.orders.find(
        (o) =>
          o.user_id === cust!.id &&
          o.friday_date === pl.f &&
          o.status !== 'cancelled' &&
          o.status !== 'delivered'
      ) ||
      null;

    if (existing) {
      if (pl.t > 0 && Math.abs(existing.total_amount - pl.t) > 0.01) {
        existing.total_amount = round2(pl.t);
        if (Array.isArray(pl.i) && pl.i.length > 0) {
          db.order_items = db.order_items.filter((oi) => oi.order_id !== existing.id);
          for (const it of pl.i) {
            const prod = pMap.get(Number(it.pid)) || db.products[0];
            if (!prod) continue;
            db.order_items.push({
              id: db.nextIds.order_items++,
              order_id: existing.id,
              product_id: prod.id,
              quantity: Math.max(1, Number(it.q) || 1),
              unit_price_snapshot: Math.max(0, Number(it.u) || prod.customer_price),
              cost_price_snapshot: prod.cost_price,
            });
          }
        }
        mutated = true;
      }
      if (rec.status === 'received' && (existing.status === 'awaiting_approval' || existing.status === 'pending')) {
        existing.status = 'received';
        mutated = true;
      }
      continue;
    }

    const orderId = pl.id && !db.orders.some((o) => o.id === pl.id) ? pl.id : db.nextIds.orders++;
    if (orderId >= db.nextIds.orders) db.nextIds.orders = orderId + 1;

    for (const it of pl.i || []) {
      const prod = pMap.get(Number(it.pid)) || db.products[0];
      if (!prod) continue;
      db.order_items.push({
        id: db.nextIds.order_items++,
        order_id: orderId,
        product_id: prod.id,
        quantity: Math.max(1, Number(it.q) || 1),
        unit_price_snapshot: Math.max(0, Number(it.u) || prod.customer_price),
        cost_price_snapshot: prod.cost_price,
      });
    }

    const combinedNotes = [pl.p ? `טלפון: ${pl.p}` : '', pl.nt || ''].filter(Boolean).join(' | ');
    db.orders.push({
      id: orderId,
      user_id: cust.id,
      recipient_name: cust.name || pl.n || 'לקוח',
      friday_date: pl.f || getNextFridayISO(),
      order_type: 'customer',
      delivery_fee: 0,
      credit_discount: 0,
      total_amount: round2(pl.t),
      paid_amount: 0,
      status: rec.status,
      notes: combinedNotes,
      created_at: getIsraelTodayISO(),
    });
    mutated = true;
  }
  return mutated;
}

function loadDb(): LocalDb {
  if (memoryDbFallback) {
    if (mergeImportedBackupIntoDb(memoryDbFallback)) {
      saveDb(memoryDbFallback, false, false);
    }
    return memoryDbFallback;
  }
  try {
    const raw = safeGetItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as LocalDb;
      let mutated = false;
      for (const u of parsed.users || []) {
        if (u.role === 'admin' && u.name === 'יגאל מנהל') {
          u.name = 'אליאב מנהל';
          mutated = true;
        }
      }
      if (mergeImportedBackupIntoDb(parsed)) {
        mutated = true;
      }
      memoryDbFallback = parsed;
      if (mutated) saveDb(parsed, false, false);
      return memoryDbFallback;
    }
  } catch {}
  const fresh = createInitialDb();
  mergeImportedBackupIntoDb(fresh);
  saveDb(fresh, false, false);
  return fresh;
}

function saveDb(db: LocalDb, immediateCloudSync = false, shouldSyncToCloud = true) {
  // ניקוי מפתח password מרשומות users לפני שמירה (ללא פגיעה במשתמשים או בנתונים קיימים)
  if (Array.isArray(db.users)) {
    for (const u of db.users) {
      if (u && 'password' in u) {
        delete u.password;
      }
    }
  }
  memoryDbFallback = db;
  safeSetItem(STORAGE_KEY, JSON.stringify(db));
  if (shouldSyncToCloud) {
    scheduleCloudPush(immediateCloudSync);
  }
}

function sanitizeUser(u: StoredUser): User {
  const { password, ...rest } = u;
  if (u.role === 'customer') {
    const { mustChangePassword: _m, ...customerRest } = rest;
    return { ...customerRest, email: '' };
  }
  const mustChange = Boolean(u.mustChangePassword || password === DEFAULT_TEMP_PASSWORD);
  return {
    ...rest,
    mustChangePassword: mustChange,
  };
}

const IMPERSONATE_UID_SESSION_KEY = 'fsm_impersonated_uid';

function getRealSessionUser(db: LocalDb): StoredUser | null {
  const uid = Number(safeGetItem(SESSION_KEY) || 0);
  if (!uid) return null;
  return db.users.find((u) => u.id === uid) || null;
}

function getSessionUser(db: LocalDb): StoredUser | null {
  const realUser = getRealSessionUser(db);
  if (!realUser) return null;
  if (realUser.role === 'admin') {
    try {
      const impUid = Number(window.sessionStorage.getItem(IMPERSONATE_UID_SESSION_KEY) || 0);
      if (impUid && impUid !== realUser.id) {
        const target = db.users.find((u) => u.id === impUid);
        if (target) return target;
      }
    } catch {
      // ignore
    }
  }
  return realUser;
}

/**
 * מגשר סשן מקומי עבור מנהל שאומת בצד השרת ע"י Supabase Auth (super_admin / business_admin).
 * המיפוי מתבצע לפי התפקיד המאומת בלבד (super_admin -> id:1, business_admin -> id:2),
 * בלי לשנות או למחוק נתונים או StoredUser.password.
 */
export function activateVerifiedAdminSession(
  verifiedEmail?: string | null,
  verifiedRole: 'super_admin' | 'business_admin' = 'super_admin'
): User | null {
  const db = loadDb();
  const cleanEmail = String(verifiedEmail || '').trim().toLowerCase();
  const matched =
    verifiedRole === 'business_admin'
      ? db.users.find((u) => u.id === 2 && u.role === 'admin') || null
      : db.users.find((u) => u.id === 1 && u.role === 'admin') || null;

  if (!matched) return null;
  safeSetItem(SESSION_KEY, String(matched.id));
  safeSetItem(SESSION_ROLE_KEY, 'admin');
  const sanitized = sanitizeUser(matched);
  return {
    ...sanitized,
    email: cleanEmail || sanitized.email,
    // המנהל כבר אומת ב-Supabase Auth עם סיסמה חדשה — אין להציג מסך החלפת סיסמת ברירת מחדל ישנה
    mustChangePassword: false,
  };
}

function throwErr(message: string, status: number): never {
  const err = new Error(message) as Error & { status: number };
  err.status = status;
  throw err;
}

function getMonthBounds(ym: string) {
  const [yStr, mStr] = ym.split('-');
  const y = Number(yStr) || new Date().getFullYear();
  const m = Number(mStr) || new Date().getMonth() + 1;
  const lastDay = new Date(y, m, 0).getDate();
  const from = `${y}-${String(m).padStart(2, '0')}-01`;
  const to = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  let fridays = 0;
  for (let d = 1; d <= lastDay; d++) {
    if (new Date(y, m - 1, d).getDay() === 5) fridays++;
  }
  return { from, to, fridays: Math.max(1, fridays) };
}

const recentTxInsertWindow = new Map<string, { id: number; at: number }>();

/**
 * מוסיף או מעדכן תנועה באופן אידמפוטנטי (מונע כפילויות מרענון, לחיצה כפולה, עריכה או מיזוג):
 * - אם נשלח idempotency_key / client_request_id או recurring_key שכבר קיים — מעדכן במקום (upsert) במקום לדחוף כפילות.
 * - אם זו לחיצה כפולה תוך 8 שניות עם אותה חתימה עסקית (ללא client_request_id נפרד) — מחזיר את הרשומה הקיימת.
 * - תשלומים חלקיים לגיטימיים ונפרדים על אותה הזמנה מקבלים idempotency_key ייחודי משלהם ונשמרים בנפרד!
 */
function upsertTransactionSafe(
  targetDb: { transactions: Transaction[]; nextIds: { transactions: number } },
  txPayload: Omit<Transaction, 'id'>,
  explicitIdempotencyKey?: string | null
): number {
  const cleanKey = explicitIdempotencyKey ? String(explicitIdempotencyKey).trim() : '';
  if (cleanKey) {
    const existingByKey = targetDb.transactions.find(
      (t) => t.idempotency_key === cleanKey || t.recurring_key === cleanKey
    );
    if (existingByKey) {
      Object.assign(existingByKey, txPayload, { id: existingByKey.id, idempotency_key: cleanKey });
      return existingByKey.id;
    }
  }
  if (txPayload.recurring_key) {
    const existingByRec = targetDb.transactions.find(
      (t) => t.recurring_key === txPayload.recurring_key || t.uid === txPayload.recurring_key
    );
    if (existingByRec) {
      return existingByRec.id;
    }
  }

  // הגנת לחיצה כפולה מהירה (תוך 8 שניות) — לא חוסמת תשלום חלקי נפרד לאחר מכן או עם מפתח נפרד
  const probeTx = { id: 0, ...txPayload } as Transaction;
  const sig = `${buildTransactionBusinessSignature(probeTx)}|${txPayload.payment_method}`;
  const nowMs = Date.now();
  const prev = recentTxInsertWindow.get(sig);
  if (!cleanKey && prev && nowMs - prev.at < 8000) {
    const existingRecent = targetDb.transactions.find((t) => t.id === prev.id);
    if (existingRecent) {
      return existingRecent.id;
    }
  }

  const id = targetDb.nextIds.transactions++;
  const finalKey = cleanKey || `op_${nowMs}_${id}`;
  targetDb.transactions.push({
    ...txPayload,
    id,
    idempotency_key: finalKey,
  });
  recentTxInsertWindow.set(sig, { id, at: nowMs });
  return id;
}

/** מחלץ מזהה הזמנה מקושר מתנועה (order_id מפורש או #id בהערה) */
function extractLinkedOrderIdFromTx(tx: Pick<Transaction, 'order_id' | 'notes'>): number | null {
  if (tx.order_id != null && Number(tx.order_id) > 0) return Number(tx.order_id);
  const m = String(tx.notes || '').match(/#(\d+)/);
  return m ? Number(m[1]) : null;
}

/**
 * מסנכרן את paid_amount של הזמנה אך ורק מתוך התנועות הפעילות מסוג income ב-db.transactions
 * המקושרות לאותו order_id (לאחר דה-דופליקציה לפי uid/חתימה, תוך שימור תשלומים חלקיים נפרדים עם idempotency_key שונה).
 */
function recalculateOrderPaymentFromTransactions(
  targetDb: { orders: Array<{ id: number; user_id: number | null; paid_amount: number }>; transactions: Transaction[] },
  orderId: number
): boolean {
  const oid = Number(orderId);
  if (!oid || oid <= 0) return false;
  const ord = targetDb.orders.find((o) => Number(o.id) === oid);
  if (!ord) return false;

  const safeTxs = deduplicateTransactionsDefensive(targetDb.transactions);
  const reversed = getReversedTransactionRefs(safeTxs);
  const linkedSum = round2(
    safeTxs
      .filter((t) => {
        if (t.type !== 'income' || t.status === 'pending' || t.status === 'refunded' || isTransactionReversed(t, reversed) || (Number(t.amount) || 0) <= 0) return false;
        if (t.order_id != null && Number(t.order_id) === oid) return true;
        if (
          t.order_id == null &&
          (ord.user_id == null || t.user_id == null || Number(t.user_id) === Number(ord.user_id)) &&
          extractLinkedOrderIdFromTx(t) === oid
        ) {
          return true;
        }
        return false;
      })
      .reduce((s, t) => s + (Number(t.amount) || 0), 0)
  );

  if (Math.abs((Number(ord.paid_amount) || 0) - linkedSum) > 0.005) {
    ord.paid_amount = linkedSum;
    return true;
  }
  return false;
}

/** מחזיר תאריך ושעה נוכחיים בשעון ישראל (Asia/Jerusalem) לצורך רישום אוטומטי ב-06:00 */
function getIsraelNowDateAndTime(): { date: string; time: string } {
  const now = new Date();
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jerusalem',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);
    const get = (t: string) => parts.find((p) => p.type === t)?.value || '00';
    const hh = get('hour') === '24' ? '00' : get('hour');
    return {
      date: `${get('year')}-${get('month')}-${get('day')}`,
      time: `${hh}:${get('minute')}`,
    };
  } catch {
    return {
      date: toLocalISODate(now),
      time: `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`,
    };
  }
}

export async function localApiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  let db = loadDb();
  const method = (options.method || 'GET').toUpperCase();
  const body = options.body ? JSON.parse(String(options.body)) : {};
  const parsedUrl = new URL(url, window.location.origin);
  const path = parsedUrl.pathname;
  const q = parsedUrl.searchParams;

  // תמיכה במיגרציה אוטומטית ובטוחה להגדרות, מארזי שלישייה, היסטוריית מחירים ו-v1.7.0 ב-localStorage
  if (!db.settings) {
    db.settings = {
      business_name: 'דוכן שישי תימני',
      admin_whatsapp_phone: ORDERS_WHATSAPP_LOCAL_PHONE,
      seller_whatsapp_phone: ORDERS_WHATSAPP_LOCAL_PHONE,
      default_delivery_fee: 0,
      whatsapp_footer: 'שבת שלום ומבורכת! 🕯️',
    };
  }
  if (db.settings.business_name === 'המטבח התימני') {
    db.settings.business_name = 'דוכן שישי תימני';
  }
  if (!Array.isArray(db.products)) db.products = createInitialDb().products;
  if (!Array.isArray(db.users)) db.users = createInitialDb().users;
  if (!Array.isArray(db.orders)) db.orders = [];
  if (!Array.isArray(db.order_items)) db.order_items = [];
  if (!Array.isArray(db.transactions)) db.transactions = [];
  if (!Array.isArray(db.fixed_expenses)) db.fixed_expenses = [];
  if (!Array.isArray(db.friday_inventory)) db.friday_inventory = [];
  // תיקון אוטומטי של מזהים כפולים במוצרים (אם נוצרו במיגרציה קודמת) וסנכרון כל מוני ה-nextIds
  let dbMutated = false;
  const seenProdIds = new Set<number>();
  let maxProdId = db.products.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0);
  for (const p of db.products) {
    const pid = Number(p.id) || 0;
    if (pid <= 0 || seenProdIds.has(pid)) {
      maxProdId += 1;
      p.id = maxProdId;
      dbMutated = true;
    }
    seenProdIds.add(p.id);
  }
  const safeNextProdId = Math.max(Number(db.nextIds.products) || 1, maxProdId + 1);
  if (db.nextIds.products !== safeNextProdId) {
    db.nextIds.products = safeNextProdId;
    dbMutated = true;
  }

  if (!db.product_price_history) {
    db.product_price_history = [];
    db.nextIds.price_history = 1;
    dbMutated = true;
  }
  db.nextIds.price_history = Math.max(
    Number(db.nextIds.price_history) || 1,
    db.product_price_history.reduce((m, h) => Math.max(m, Number(h.id) || 0), 0) + 1
  );

  // מיגרציה חד-פעמית בלבד עבור trioDefs והיסטוריית מחירים התחלתית — לא מוזרק שוב לאחר מחיקה/שינוי שם
  if (!db.trioDefsSeededV1) {
    const trioDefs: Array<Omit<AdminProduct, 'id' | 'is_active'>> = [
      { name: 'מארז זלביה', cost_price: 7.0, supplier_price: 9.5, preorder_price: 12.0, customer_price: 12.0 },
      { name: 'מארז לחם שום', cost_price: 6.5, supplier_price: 9.5, preorder_price: 12.0, customer_price: 12.0 },
      { name: 'מארז פיתה זעתר', cost_price: 6.6, supplier_price: 9.99, preorder_price: 12.0, customer_price: 12.0 },
      { name: 'מארז פיתה שומשום', cost_price: 6.6, supplier_price: 9.99, preorder_price: 12.0, customer_price: 12.0 },
    ];
    for (const tp of trioDefs) {
      if (!db.products.some((p) => p.name === tp.name)) {
        db.products.push({ id: db.nextIds.products++, ...tp, is_active: true });
      }
    }
    for (const p of db.products) {
      if (!db.product_price_history.some((h) => h.product_id === p.id)) {
        db.product_price_history.push({
          id: db.nextIds.price_history++,
          product_id: p.id,
          effective_date: '2020-01-01',
          cost_price: p.cost_price,
          supplier_price: p.supplier_price,
          preorder_price: p.preorder_price,
          customer_price: p.customer_price,
          created_at: getIsraelTodayISO(),
        });
      }
    }
    db.trioDefsSeededV1 = true;
    dbMutated = true;
  }
  // מיגרציות v1.7.0 ב-localStorage: פייבוקס, הזמנות מסובסדות ופחת
  if (!db.subsidized_entities) {
    db.subsidized_entities = [
      { id: 1, name: 'הכולל', phone: '', notes: 'חלוקה שבועית קבועה ותשלום חודשי במזומן', is_active: true },
      { id: 2, name: 'משפחה 1', phone: '', notes: 'חבילת שישי מסובסדת', is_active: true },
      { id: 3, name: 'משפחה 2', phone: '', notes: 'חבילת שישי מסובסדת', is_active: true },
    ];
    db.nextIds.subsidized_entities = 4;
    dbMutated = true;
  }
  db.nextIds.subsidized_entities = Math.max(
    Number(db.nextIds.subsidized_entities) || 1,
    db.subsidized_entities.reduce((m, e) => Math.max(m, Number(e.id) || 0), 0) + 1
  );
  if (!db.subsidized_payments) {
    db.subsidized_payments = [];
    db.nextIds.subsidized_payments = 1;
    dbMutated = true;
  }
  db.nextIds.subsidized_payments = Math.max(
    Number(db.nextIds.subsidized_payments) || 1,
    db.subsidized_payments.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0) + 1
  );
  if (!db.waste_logs) {
    db.waste_logs = [];
    dbMutated = true;
  }
  // סנכרון מוני nextIds נוספים למניעת התנגשות מזהים
  db.nextIds.users = Math.max(Number(db.nextIds.users) || 1, db.users.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1);
  db.nextIds.orders = Math.max(
    Number(db.nextIds.orders) || 1,
    db.orders.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1,
    (db.deleted_order_ids || []).reduce((m, x) => Math.max(m, Number(x) || 0), 0) + 1,
    (db.deleted_order_notices || []).reduce((m, x) => Math.max(m, Number(x?.id) || 0), 0) + 1
  );
  db.nextIds.order_items = Math.max(Number(db.nextIds.order_items) || 1, db.order_items.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1);
  db.nextIds.transactions = Math.max(Number(db.nextIds.transactions) || 1, db.transactions.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1);
  db.nextIds.fixed_expenses = Math.max(Number(db.nextIds.fixed_expenses) || 1, db.fixed_expenses.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1);

  // מיגרציה חד-פעמית v1.9.1: ניקוי מלא של נתוני דמו (הזמנות, לקוחות דמו, תנועות, מלאי ופחת)
  // תוך שמירה מלאה על קטלוג המוצרים, היסטוריית המחירים, חשבון המנהל וחשבונות הספקים
  if (!db.demoPurgedV191) {
    db.orders = [];
    db.order_items = [];
    db.transactions = [];
    db.friday_inventory = [];
    db.waste_logs = [];
    db.subsidized_payments = [];
    db.fixed_expenses = [];
    db.users = db.users
      .filter((u) => u.role === 'admin' || u.role === 'supplier')
      .map((u) => ({
        ...u,
        balance: 0,
        notes: String(u.notes || '').replace(/המטבח התימני/g, 'דוכן שישי תימני'),
      }));
    const currentSessionUid = Number(safeGetItem(SESSION_KEY) || 0);
    if (currentSessionUid && !db.users.some((u) => u.id === currentSessionUid)) {
      safeRemoveItem(SESSION_KEY);
    }
    db.nextIds.orders = 1;
    db.nextIds.order_items = 1;
    db.nextIds.transactions = 1;
    db.nextIds.fixed_expenses = 1;
    db.nextIds.subsidized_payments = 1;
    db.nextIds.users = Math.max(1, db.users.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1);
    db.demoPurgedV191 = true;
    dbMutated = true;
  }

  // מיגרציה חד-פעמית v2.28.0: עדכון מחירון מלא + הוספת גוף משלם "יאיר שרפי" ו"כולל"
  if (!db.catalogUpdatedV228) {
    const updatedCatalog: Array<{
      name: string;
      aliases?: string[];
      cost_price: number;
      supplier_price: number;
      customer_price: number;
      preorder_price: number;
    }> = [
      { name: 'לחוח', cost_price: 2.5, supplier_price: 3.7, customer_price: 5.0, preorder_price: 4.0 },
      { name: 'סאלוף', cost_price: 2.5, supplier_price: 3.7, customer_price: 5.0, preorder_price: 4.0 },
      { name: 'לאפה', cost_price: 2.5, supplier_price: 3.5, customer_price: 5.0, preorder_price: 4.0 },
      { name: 'קובנה', cost_price: 20.0, supplier_price: 23.0, customer_price: 35.0, preorder_price: 30.0 },
      { name: 'קובנית', aliases: ['כובנית'], cost_price: 18.0, supplier_price: 18.0, customer_price: 30.0, preorder_price: 30.0 },
      { name: 'זלביה', cost_price: 7.0, supplier_price: 9.5, customer_price: 12.0, preorder_price: 10.0 },
      { name: 'פיתה זעתר', aliases: ['שלישיית זעתר', 'זעתר'], cost_price: 2.2, supplier_price: 3.33, customer_price: 1.6, preorder_price: 10.0 },
      { name: "פיתה פלאפל 10 יח'", cost_price: 10.0, supplier_price: 14.0, customer_price: 18.0, preorder_price: 18.0 },
      { name: "ג'חנון", aliases: ['גחנון'], cost_price: 5.0, supplier_price: 7.0, customer_price: 9.0, preorder_price: 9.0 },
      { name: 'פרנה', aliases: ['פרנה קטנה'], cost_price: 2.3, supplier_price: 2.3, customer_price: 5.0, preorder_price: 5.0 },
      { name: 'סחוג', cost_price: 8.0, supplier_price: 13.5, customer_price: 15.0, preorder_price: 15.0 },
      { name: "חילבה 250 ג'", cost_price: 5.0, supplier_price: 8.0, customer_price: 12.0, preorder_price: 12.0 },
      { name: "חילבה 500 ג'", cost_price: 8.0, supplier_price: 8.0, customer_price: 20.0, preorder_price: 20.0 },
      { name: 'פרנה גדולה', cost_price: 5.0, supplier_price: 9.0, customer_price: 12.0, preorder_price: 12.0 },
    ];
    const todayStr = getIsraelTodayISO();
    for (const item of updatedCatalog) {
      const matchNames = [item.name, ...(item.aliases || [])];
      let prod = db.products.find((p) => matchNames.includes(p.name.trim()));
      if (prod) {
        prod.name = item.name;
        prod.cost_price = item.cost_price;
        prod.supplier_price = item.supplier_price;
        prod.customer_price = item.customer_price;
        prod.preorder_price = item.preorder_price;
        prod.is_active = true;
      } else {
        const nextId = Math.max(
          Number(db.nextIds.products) || 1,
          db.products.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0) + 1
        );
        db.nextIds.products = nextId + 1;
        prod = {
          id: nextId,
          name: item.name,
          cost_price: item.cost_price,
          supplier_price: item.supplier_price,
          customer_price: item.customer_price,
          preorder_price: item.preorder_price,
          is_active: true,
        };
        db.products.push(prod);
      }
      if (!db.product_price_history) db.product_price_history = [];
      const latestHist = db.product_price_history.find(
        (h) => h.product_id === prod!.id && h.effective_date === todayStr
      );
      if (latestHist) {
        latestHist.cost_price = item.cost_price;
        latestHist.supplier_price = item.supplier_price;
        latestHist.customer_price = item.customer_price;
        latestHist.preorder_price = item.preorder_price;
      } else {
        db.product_price_history.push({
          id: db.nextIds.price_history!++,
          product_id: prod.id,
          effective_date: todayStr,
          cost_price: item.cost_price,
          supplier_price: item.supplier_price,
          customer_price: item.customer_price,
          preorder_price: item.preorder_price,
          created_at: todayStr,
        });
      }
    }

    if (!db.subsidized_entities) db.subsidized_entities = [];
    if (!db.subsidized_entities.some((e) => e.name.includes('יאיר שרפי'))) {
      const nextEntId = Math.max(
        Number(db.nextIds.subsidized_entities) || 1,
        db.subsidized_entities.reduce((m, e) => Math.max(m, Number(e.id) || 0), 0) + 1
      );
      db.nextIds.subsidized_entities = nextEntId + 1;
      db.subsidized_entities.push({
        id: nextEntId,
        name: 'יאיר שרפי',
        phone: '',
        notes: 'משפחת מעיין (שרפי 1) ומשפחת בן שלמה (שרפי 2) — תשלום חודשי',
        is_active: true,
      });
    }
    if (!db.subsidized_entities.some((e) => e.name.includes('כולל'))) {
      const nextEntId = Math.max(
        Number(db.nextIds.subsidized_entities) || 1,
        db.subsidized_entities.reduce((m, e) => Math.max(m, Number(e.id) || 0), 0) + 1
      );
      db.nextIds.subsidized_entities = nextEntId + 1;
      db.subsidized_entities.push({
        id: nextEntId,
        name: 'כולל',
        phone: '',
        notes: 'חלוקה שבועית קבועה (10 אברכים) ותשלום חודשי',
        is_active: true,
      });
    }

    db.catalogUpdatedV228 = true;
    dbMutated = true;
  }

  if (!db.wastePctV229) {
    for (const p of db.products) {
      if (p.waste_percentage === undefined || p.waste_percentage === null) {
        p.waste_percentage = getDefaultWastePercentage(p.name);
      }
    }
    db.wastePctV229 = true;
    dbMutated = true;
  }

  if (!db.supplier_payment_reports) {
    db.supplier_payment_reports = [];
    dbMutated = true;
  }
  db.nextIds.supplier_payment_reports = Math.max(
    Number(db.nextIds.supplier_payment_reports) || 1,
    db.supplier_payment_reports.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0) + 1
  );

  if (!db.supplierGiatV234) {
    // בוטלה הזרקה אוטומטית של "פיצוחי גיאת" כדי למנוע חזרת רשומה כפולה
    db.supplierGiatV234 = true;
    dbMutated = true;
  }

  // מיגרציה v2.36.0: מקור אמת יחיד למוצרים ומחירון — SKU, תצורת מכירה (יחידה/מארז/מגש), base_product_id, units_per_pack, 4 רמות מחיר ומארזים
  if (!db.catalogUnifiedV236) {
    let legacySubPrices: Record<string, number> = {};
    try {
      const rawSub = safeGetItem('fsm_product_subsidized_prices');
      if (rawSub) legacySubPrices = JSON.parse(rawSub) || {};
    } catch {
      // ignore
    }

    const findBase = (pred: (n: string) => boolean) =>
      db.products.find((p) => !p.base_product_id && pred(p.name.trim())) || null;

    const lahohBase = findBase((n) => n === 'לחוח');
    const salufBase = findBase((n) => n === 'סאלוף' || n === 'סלוף');
    const lafaBase = findBase((n) => n === 'לאפה');
    const kubaneBase = findBase((n) => n === 'קובנה');
    const kubanitBase = findBase((n) => n === 'קובנית' || n === 'כובנית');
    const zalabiaBase = findBase((n) => n === 'זלביה');
    const pitaZaatarBase = findBase((n) => n === 'פיתה זעתר');
    const falafelBase = findBase((n) => n.includes('פלאפל'));
    const jachnunBase = findBase((n) => n === "ג'חנון" || n === 'גחנון');
    const frenaSmallBase = findBase((n) => n === 'פרנה' || n === 'פרנה קטנה');
    const frenaLargeBase = findBase((n) => n === 'פרנה גדולה');
    const frenaGarlicBase = findBase((n) => n === 'פרנה שום' || n === 'פיתה שום');
    const shugBase = findBase((n) => n === 'סחוג');
    const hilbe250Base = findBase((n) => n.includes('חילבה') && n.includes('250'));
    const hilbe500Base = findBase((n) => n.includes('חילבה') && n.includes('500'));

    const assignBaseMeta = (p: AdminProduct | null, sku: string, format: SaleFormat = 'unit', units = 1) => {
      if (!p) return;
      if (!p.sku) p.sku = sku;
      if (!p.sale_format) p.sale_format = format;
      if (!p.units_per_pack) p.units_per_pack = units;
      if (p.base_product_id === undefined) p.base_product_id = null;
      if (p.waste_percentage === undefined || p.waste_percentage === null) {
        p.waste_percentage = getDefaultWastePercentage(p.name);
      }
      if (p.subsidized_price === undefined || p.subsidized_price === null) {
        const leg = legacySubPrices[String(p.id)];
        p.subsidized_price = leg !== undefined && !Number.isNaN(Number(leg)) ? Number(leg) : p.cost_price;
      }
    };

    assignBaseMeta(lahohBase, 'LAH-1');
    assignBaseMeta(salufBase, 'SAL-1');
    assignBaseMeta(lafaBase, 'LAF-1');
    assignBaseMeta(kubaneBase, 'KUB-1');
    assignBaseMeta(kubanitBase, 'KUBN-1');
    assignBaseMeta(zalabiaBase, 'ZAL-1');
    assignBaseMeta(pitaZaatarBase, 'PITA-Z-1');
    assignBaseMeta(falafelBase, 'FAL-P10', 'pack', 10);
    assignBaseMeta(jachnunBase, 'JAC-1');
    assignBaseMeta(frenaSmallBase, 'FRN-S-1');
    assignBaseMeta(frenaLargeBase, 'FRN-L-1');
    assignBaseMeta(frenaGarlicBase, 'PITA-G-1');
    assignBaseMeta(shugBase, 'SHUG-1');
    assignBaseMeta(hilbe250Base, 'HIL-250');
    assignBaseMeta(hilbe500Base, 'HIL-500');

    // שיוך או יצירה של כל מארזי המחירון העתידי (מקושרים למוצר הבסיס עם units_per_pack מדויק)
    const packDefinitions: Array<{
      sku: string;
      name: string;
      aliases?: string[];
      sale_format: SaleFormat;
      base: AdminProduct | null;
      units_per_pack: number;
      cost_price: number;
      supplier_price: number;
      preorder_price: number;
      customer_price: number;
      subsidized_price: number;
    }> = [
      {
        sku: 'SAL-P3',
        name: 'סאלוף — מארז 3',
        sale_format: 'pack',
        base: salufBase,
        units_per_pack: 3,
        cost_price: 7.5,
        supplier_price: 11.1,
        preorder_price: 18,
        customer_price: 18,
        subsidized_price: 7.5,
      },
      {
        sku: 'SAL-P5',
        name: 'סאלוף — מארז 5',
        sale_format: 'pack',
        base: salufBase,
        units_per_pack: 5,
        cost_price: 12.5,
        supplier_price: 18.5,
        preorder_price: 22,
        customer_price: 27,
        subsidized_price: 12.5,
      },
      {
        sku: 'LAH-P3',
        name: 'לחוח — מארז 3',
        sale_format: 'pack',
        base: lahohBase,
        units_per_pack: 3,
        cost_price: 7.5,
        supplier_price: 11.1,
        preorder_price: 18,
        customer_price: 18,
        subsidized_price: 7.5,
      },
      {
        sku: 'LAH-P5',
        name: 'לחוח — מארז 5',
        sale_format: 'pack',
        base: lahohBase,
        units_per_pack: 5,
        cost_price: 12.5,
        supplier_price: 18.5,
        preorder_price: 22,
        customer_price: 27,
        subsidized_price: 12.5,
      },
      {
        sku: 'JAC-T5',
        name: "ג'חנון — מגש 5",
        sale_format: 'tray',
        base: jachnunBase,
        units_per_pack: 5,
        cost_price: 25,
        supplier_price: 35,
        preorder_price: 40,
        customer_price: 45,
        subsidized_price: 25,
      },
      {
        sku: 'ZAL-P3',
        name: 'זלביה — מארז 3',
        aliases: ['מארז זלביה'],
        sale_format: 'pack',
        base: zalabiaBase,
        units_per_pack: 3,
        cost_price: 7.0,
        supplier_price: 9.5,
        preorder_price: 12,
        customer_price: 12,
        subsidized_price: 7.0,
      },
      {
        sku: 'FRN-S-P3',
        name: 'פרנה קטנה — מארז 3',
        sale_format: 'pack',
        base: frenaSmallBase,
        units_per_pack: 3,
        cost_price: 6.9,
        supplier_price: 6.9,
        preorder_price: 12,
        customer_price: 12,
        subsidized_price: 6.9,
      },
      {
        sku: 'FRN-L-P2',
        name: 'פרנה גדולה — מארז 2',
        sale_format: 'pack',
        base: frenaLargeBase,
        units_per_pack: 2,
        cost_price: 10.0,
        supplier_price: 18.0,
        preorder_price: 25,
        customer_price: 25,
        subsidized_price: 10.0,
      },
      {
        sku: 'PITA-Z-P3',
        name: 'פיתה זעתר — מארז 3',
        aliases: ['מארז פיתה זעתר'],
        sale_format: 'pack',
        base: pitaZaatarBase,
        units_per_pack: 3,
        cost_price: 6.6,
        supplier_price: 9.99,
        preorder_price: 12,
        customer_price: 12,
        subsidized_price: 6.6,
      },
      {
        sku: 'PITA-G-P3',
        name: 'פיתה שום — מארז 3',
        aliases: ['מארז לחם שום'],
        sale_format: 'pack',
        base: frenaGarlicBase || pitaZaatarBase,
        units_per_pack: 3,
        cost_price: 6.5,
        supplier_price: 9.5,
        preorder_price: 12,
        customer_price: 12,
        subsidized_price: 6.5,
      },
      {
        sku: 'PITA-S-P3',
        name: 'פיתה שומשום — מארז 3',
        aliases: ['מארז פיתה שומשום'],
        sale_format: 'pack',
        base: pitaZaatarBase,
        units_per_pack: 3,
        cost_price: 6.6,
        supplier_price: 9.99,
        preorder_price: 12,
        customer_price: 12,
        subsidized_price: 6.6,
      },
    ];

    const todayStr = getIsraelTodayISO();
    for (const def of packDefinitions) {
      const namesToMatch = [def.name, ...(def.aliases || [])];
      const existing = db.products.find(
        (p) => p.sku === def.sku || namesToMatch.includes(p.name.trim())
      );
      if (existing) {
        if (!existing.sku) existing.sku = def.sku;
        existing.sale_format = def.sale_format;
        existing.base_product_id = def.base ? def.base.id : null;
        existing.units_per_pack = def.units_per_pack;
        if (existing.waste_percentage === undefined || existing.waste_percentage === null) {
          existing.waste_percentage = def.base?.waste_percentage ?? getDefaultWastePercentage(existing.name);
        }
        if (existing.subsidized_price === undefined || existing.subsidized_price === null) {
          existing.subsidized_price = def.subsidized_price;
        }
      } else {
        const nextId = Math.max(
          Number(db.nextIds.products) || 1,
          db.products.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0) + 1
        );
        db.nextIds.products = nextId + 1;
        const nextSort =
          db.products.reduce((m, p) => Math.max(m, Number(p.sort_order ?? p.id) || 0), 0) + 1;
        const createdPack: AdminProduct = {
          id: nextId,
          sku: def.sku,
          name: def.name,
          sale_format: def.sale_format,
          base_product_id: def.base ? def.base.id : null,
          units_per_pack: def.units_per_pack,
          cost_price: def.cost_price,
          supplier_price: def.supplier_price,
          preorder_price: def.preorder_price,
          customer_price: def.customer_price,
          subsidized_price: def.subsidized_price,
          waste_percentage: def.base?.waste_percentage ?? getDefaultWastePercentage(def.name),
          sort_order: nextSort,
          is_active: true,
        };
        db.products.push(createdPack);
        db.product_price_history!.push({
          id: db.nextIds.price_history!++,
          product_id: createdPack.id,
          effective_date: '2020-01-01',
          cost_price: createdPack.cost_price,
          supplier_price: createdPack.supplier_price,
          preorder_price: createdPack.preorder_price,
          subsidized_price: createdPack.subsidized_price,
          customer_price: createdPack.customer_price,
          created_at: todayStr,
        });
      }
    }

    // השלמת שדות חסרים לכל מוצר מותאם אישית אחר שקיים במאגר
    for (const p of db.products) {
      if (!p.sku) p.sku = `PRD-${p.id}`;
      if (!p.sale_format) {
        p.sale_format = p.name.includes('מגש') ? 'tray' : p.name.includes('מארז') ? 'pack' : 'unit';
      }
      if (!p.units_per_pack || p.units_per_pack < 1) {
        p.units_per_pack = 1;
      }
      if (p.base_product_id === undefined) p.base_product_id = null;
      if (p.waste_percentage === undefined || p.waste_percentage === null) {
        p.waste_percentage = getDefaultWastePercentage(p.name);
      }
      if (p.subsidized_price === undefined || p.subsidized_price === null) {
        const leg = legacySubPrices[String(p.id)];
        p.subsidized_price = leg !== undefined && !Number.isNaN(Number(leg)) ? Number(leg) : p.cost_price;
      }
    }

    db.catalogUnifiedV236 = true;
    dbMutated = true;
  }

  // מיגרציה v2.37.0:
  // 1) תצורת "מגש" קיימת רק עבור ג'חנון
  // 2) מחירון מפורש לסאלוף ולחוח: יחידה בודדת ₪6 | מארז שלישייה ₪18 (₪6 ליח') | מארז חמישייה ₪27 רגיל / ₪22 מוקדמת
  if (!db.catalogRulesV237) {
    const todayStr = getIsraelTodayISO();
    const byId = new Map(db.products.map((p) => [p.id, p]));
    for (const p of db.products) {
      if (p.sale_format === 'tray') {
        const baseP = p.base_product_id ? byId.get(p.base_product_id) : null;
        if (!isTrayAllowedForProduct(p.name, baseP?.name)) {
          p.sale_format = (p.units_per_pack || 1) > 1 ? 'pack' : 'unit';
        }
      }
    }

    const applyProductPricing = (
      pred: (p: AdminProduct) => boolean,
      customerPrice: number,
      preorderPrice: number
    ) => {
      const target = db.products.find(pred);
      if (!target) return;
      target.customer_price = customerPrice;
      target.preorder_price = preorderPrice;
      if (!db.product_price_history) db.product_price_history = [];
      const existingHist = db.product_price_history.find(
        (h) => h.product_id === target.id && h.effective_date === todayStr
      );
      if (existingHist) {
        existingHist.customer_price = customerPrice;
        existingHist.preorder_price = preorderPrice;
      } else {
        db.product_price_history.push({
          id: db.nextIds.price_history!++,
          product_id: target.id,
          effective_date: todayStr,
          cost_price: target.cost_price,
          supplier_price: target.supplier_price,
          preorder_price: preorderPrice,
          subsidized_price: target.subsidized_price ?? target.cost_price,
          customer_price: customerPrice,
          created_at: todayStr,
        });
      }
    };

    // יחידה בודדת: ₪6
    applyProductPricing((p) => !p.base_product_id && (p.sku === 'SAL-1' || p.name.trim() === 'סאלוף' || p.name.trim() === 'סלוף'), 6, 6);
    applyProductPricing((p) => !p.base_product_id && (p.sku === 'LAH-1' || p.name.trim() === 'לחוח'), 6, 6);
    // מארז שלישייה (3 יח'): ₪18 (₪6 ליחידה)
    applyProductPricing((p) => p.sku === 'SAL-P3' || (p.name.includes('סאלוף') && (p.units_per_pack === 3 || p.name.includes('3'))), 18, 18);
    applyProductPricing((p) => p.sku === 'LAH-P3' || (p.name.includes('לחוח') && (p.units_per_pack === 3 || p.name.includes('3'))), 18, 18);
    // מארז חמישייה (5 יח'): ₪27 רגיל / ₪22 מוקדמת
    applyProductPricing((p) => p.sku === 'SAL-P5' || (p.name.includes('סאלוף') && (p.units_per_pack === 5 || p.name.includes('5'))), 27, 22);
    applyProductPricing((p) => p.sku === 'LAH-P5' || (p.name.includes('לחוח') && (p.units_per_pack === 5 || p.name.includes('5'))), 27, 22);

    db.catalogRulesV237 = true;
    dbMutated = true;
  }

  // מיגרציה v2.38.0: עדכון אחוזי פחת לרווח והפסד בלבד (0% קובנה/ג'חנון/סחוג | 50% סאלוף/חילבה | 100% כל השאר)
  if (!db.wasteRulesV238) {
    for (const p of db.products) {
      p.waste_percentage = getDefaultWastePercentage(p.name);
    }
    db.wasteRulesV238 = true;
    dbMutated = true;
  }

  // מיגרציה v2.39.0: מחירון מדויק וסדר תצוגה קבוע (מקור אמת אחד sort_order) + העברת אליה כהן ממסובסדות למכירות מיוחדות
  if (!db.catalogExactV239) {
    const todayStr = getIsraelTodayISO();

    const ensureProduct = (spec: {
      sku: string;
      name: string;
      matchPred: (p: AdminProduct) => boolean;
      sort_order: number;
      sale_format: SaleFormat;
      baseSku?: string;
      units_per_pack: number;
      cost_price: number;
      supplier_price: number;
      customer_price: number;
      preorder_price: number;
    }): AdminProduct => {
      let prod =
        db.products.find((p) => (p.sku || '').toUpperCase() === spec.sku) ||
        db.products.find(spec.matchPred);
      const baseProd = spec.baseSku
        ? db.products.find((p) => (p.sku || '').toUpperCase() === spec.baseSku) || null
        : null;

      if (!prod) {
        const nextId = Math.max(
          Number(db.nextIds.products) || 1,
          db.products.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0) + 1
        );
        db.nextIds.products = nextId + 1;
        prod = {
          id: nextId,
          sku: spec.sku,
          name: spec.name,
          sale_format: spec.sale_format,
          base_product_id: baseProd ? baseProd.id : null,
          units_per_pack: spec.units_per_pack,
          cost_price: spec.cost_price,
          supplier_price: spec.supplier_price,
          customer_price: spec.customer_price,
          preorder_price: spec.preorder_price,
          subsidized_price: spec.cost_price,
          waste_percentage: getDefaultWastePercentage(spec.name),
          sort_order: spec.sort_order,
          is_active: true,
        };
        db.products.push(prod);
      } else {
        prod.sku = spec.sku;
        prod.name = spec.name;
        prod.sale_format = spec.sale_format;
        prod.base_product_id = baseProd ? baseProd.id : null;
        prod.units_per_pack = spec.units_per_pack;
        prod.cost_price = spec.cost_price;
        prod.supplier_price = spec.supplier_price;
        prod.customer_price = spec.customer_price;
        prod.preorder_price = spec.preorder_price;
        prod.subsidized_price = spec.cost_price;
        prod.waste_percentage = getDefaultWastePercentage(spec.name);
        prod.sort_order = spec.sort_order;
        prod.is_active = true;
      }

      if (!db.catalogPricesV258) {
        const exactPrices: Array<{ name: string; supplier_price: number; preorder_price: number; customer_price: number }> = [
          { name: 'סחוג ירוק / אדום', supplier_price: 15, preorder_price: 15, customer_price: 15 },
          { name: "חילבה 250 ג'", supplier_price: 12, preorder_price: 12, customer_price: 12 },
          { name: "חילבה 500 ג'", supplier_price: 20, preorder_price: 20, customer_price: 20 },
        ];
        for (const pricing of exactPrices) {
          const product = db.products.find((candidate) =>
            candidate.name.includes(pricing.name.includes('סחוג') ? 'סחוג' : pricing.name)
          );
          if (product) {
            product.supplier_price = pricing.supplier_price;
            product.preorder_price = pricing.preorder_price;
            product.customer_price = pricing.customer_price;
          }
        }
        db.catalogPricesV258 = true;
        dbMutated = true;
      }

      if (!db.product_price_history) db.product_price_history = [];
      const existingHist = db.product_price_history.find(
        (h) => h.product_id === prod!.id && h.effective_date === todayStr
      );
      if (existingHist) {
        existingHist.cost_price = spec.cost_price;
        existingHist.supplier_price = spec.supplier_price;
        existingHist.customer_price = spec.customer_price;
        existingHist.preorder_price = spec.preorder_price;
        existingHist.subsidized_price = spec.cost_price;
      } else {
        db.product_price_history.push({
          id: db.nextIds.price_history!++,
          product_id: prod.id,
          effective_date: todayStr,
          cost_price: spec.cost_price,
          supplier_price: spec.supplier_price,
          customer_price: spec.customer_price,
          preorder_price: spec.preorder_price,
          subsidized_price: spec.cost_price,
          created_at: todayStr,
        });
      }
      return prod;
    };

    const canonicalSpecs = [
      // 1) סאלוף: יח' + מארז 5
      {
        sku: 'SAL-1',
        name: 'סאלוף',
        matchPred: (p: AdminProduct) => !p.base_product_id && (p.name.trim() === 'סאלוף' || p.name.trim() === 'סלוף'),
        sort_order: 1,
        sale_format: 'unit' as SaleFormat,
        units_per_pack: 1,
        cost_price: 2.5,
        supplier_price: 3.7,
        customer_price: 6,
        preorder_price: 4,
      },
      {
        sku: 'SAL-P5',
        name: 'סאלוף — מארז 5',
        matchPred: (p: AdminProduct) => p.name.includes('סאלוף') && (p.units_per_pack === 5 || p.name.includes('5')),
        sort_order: 2,
        sale_format: 'pack' as SaleFormat,
        baseSku: 'SAL-1',
        units_per_pack: 5,
        cost_price: 12.5,
        supplier_price: 18.5,
        customer_price: 27,
        preorder_price: 22,
      },
      // 2) לחוח: יח' + מארז 5
      {
        sku: 'LAH-1',
        name: 'לחוח',
        matchPred: (p: AdminProduct) => !p.base_product_id && p.name.trim() === 'לחוח',
        sort_order: 3,
        sale_format: 'unit' as SaleFormat,
        units_per_pack: 1,
        cost_price: 2.5,
        supplier_price: 3.7,
        customer_price: 6,
        preorder_price: 4,
      },
      {
        sku: 'LAH-P5',
        name: 'לחוח — מארז 5',
        matchPred: (p: AdminProduct) => p.name.includes('לחוח') && (p.units_per_pack === 5 || p.name.includes('5')),
        sort_order: 4,
        sale_format: 'pack' as SaleFormat,
        baseSku: 'LAH-1',
        units_per_pack: 5,
        cost_price: 12.5,
        supplier_price: 18.5,
        customer_price: 27,
        preorder_price: 22,
      },
      // 3) לאפה
      {
        sku: 'LAF-1',
        name: 'לאפה',
        matchPred: (p: AdminProduct) => !p.base_product_id && p.name.trim() === 'לאפה',
        sort_order: 5,
        sale_format: 'unit' as SaleFormat,
        units_per_pack: 1,
        cost_price: 2.5,
        supplier_price: 3.5,
        customer_price: 6,
        preorder_price: 4,
      },
      // 4) קובנה
      {
        sku: 'KUB-1',
        name: 'קובנה',
        matchPred: (p: AdminProduct) => !p.base_product_id && p.name.trim() === 'קובנה',
        sort_order: 6,
        sale_format: 'unit' as SaleFormat,
        units_per_pack: 1,
        cost_price: 20,
        supplier_price: 29,
        customer_price: 35,
        preorder_price: 30,
      },
      // 5) קובנית
      {
        sku: 'KUBN-1',
        name: 'קובנית',
        matchPred: (p: AdminProduct) => !p.base_product_id && (p.name.trim() === 'קובנית' || p.name.trim() === 'כובנית'),
        sort_order: 7,
        sale_format: 'unit' as SaleFormat,
        units_per_pack: 1,
        cost_price: 18,
        supplier_price: 28,
        customer_price: 30,
        preorder_price: 28,
      },
      // 6) פיתה זעתר / שום: יח' + מארז שלישייה
      {
        sku: 'PITA-Z-1',
        name: 'פיתה זעתר / שום',
        matchPred: (p: AdminProduct) => !p.base_product_id && (p.name.includes('פיתה זעתר') || p.sku === 'PITA-Z-1'),
        sort_order: 8,
        sale_format: 'unit' as SaleFormat,
        units_per_pack: 1,
        cost_price: 2.2,
        supplier_price: 3.3,
        customer_price: 6,
        preorder_price: 5,
      },
      {
        sku: 'PITA-Z-P3',
        name: 'פיתה זעתר / שום — מארז 3',
        matchPred: (p: AdminProduct) => p.sku === 'PITA-Z-P3' || (p.name.includes('זעתר') && (p.units_per_pack === 3 || p.name.includes('מארז'))),
        sort_order: 9,
        sale_format: 'pack' as SaleFormat,
        baseSku: 'PITA-Z-1',
        units_per_pack: 3,
        cost_price: 6.6,
        supplier_price: 10,
        customer_price: 15,
        preorder_price: 12,
      },
      // 7) פרנה קטנה
      {
        sku: 'FRN-S-1',
        name: 'פרנה קטנה',
        matchPred: (p: AdminProduct) => !p.base_product_id && (p.name.trim() === 'פרנה' || p.name.trim() === 'פרנה קטנה'),
        sort_order: 10,
        sale_format: 'unit' as SaleFormat,
        units_per_pack: 1,
        cost_price: 2.3,
        supplier_price: 4,
        customer_price: 6,
        preorder_price: 4,
      },
      // 8) פרנה גדולה (שום / זעתר / שומשום)
      {
        sku: 'FRN-L-1',
        name: 'פרנה גדולה',
        matchPred: (p: AdminProduct) => !p.base_product_id && p.name.includes('פרנה גדולה'),
        sort_order: 11,
        sale_format: 'unit' as SaleFormat,
        units_per_pack: 1,
        cost_price: 6,
        supplier_price: 9,
        customer_price: 14,
        preorder_price: 12,
      },
      // 9) זלביה (מארז שלישייה)
      {
        sku: 'ZAL-P3',
        name: 'זלביה (מארז שלישייה)',
        matchPred: (p: AdminProduct) => p.sku === 'ZAL-P3' || p.name.includes('מארז זלביה') || p.name.trim() === 'זלביה',
        sort_order: 12,
        sale_format: 'pack' as SaleFormat,
        units_per_pack: 3,
        cost_price: 7,
        supplier_price: 9.5,
        customer_price: 15,
        preorder_price: 12,
      },
      // 10) ג'חנון: יח' + מגש 5
      {
        sku: 'JAC-1',
        name: "ג'חנון",
        matchPred: (p: AdminProduct) => !p.base_product_id && (p.name.trim() === "ג'חנון" || p.name.trim() === 'גחנון'),
        sort_order: 13,
        sale_format: 'unit' as SaleFormat,
        units_per_pack: 1,
        cost_price: 5,
        supplier_price: 7,
        customer_price: 10,
        preorder_price: 8,
      },
      {
        sku: 'JAC-T5',
        name: "ג'חנון — מגש 5",
        matchPred: (p: AdminProduct) => p.sku === 'JAC-T5' || (p.name.includes("ג'חנון") && p.name.includes('מגש')),
        sort_order: 14,
        sale_format: 'tray' as SaleFormat,
        baseSku: 'JAC-1',
        units_per_pack: 5,
        cost_price: 25,
        supplier_price: 35,
        customer_price: 45,
        preorder_price: 40,
      },
      // 11) סחוג ירוק / אדום
      {
        sku: 'SHUG-1',
        name: 'סחוג ירוק / אדום',
        matchPred: (p: AdminProduct) => !p.base_product_id && p.name.includes('סחוג'),
        sort_order: 15,
        sale_format: 'unit' as SaleFormat,
        units_per_pack: 1,
        cost_price: 8,
        supplier_price: 15,
        customer_price: 15,
        preorder_price: 15,
      },
      // 12) חילבה 250 ג' + 500 ג'
      {
        sku: 'HIL-250',
        name: "חילבה 250 ג'",
        matchPred: (p: AdminProduct) => p.name.includes('חילבה') && p.name.includes('250'),
        sort_order: 16,
        sale_format: 'unit' as SaleFormat,
        units_per_pack: 1,
        cost_price: 5,
        supplier_price: 12,
        customer_price: 12,
        preorder_price: 12,
      },
      {
        sku: 'HIL-500',
        name: "חילבה 500 ג'",
        matchPred: (p: AdminProduct) => p.name.includes('חילבה') && p.name.includes('500'),
        sort_order: 17,
        sale_format: 'unit' as SaleFormat,
        units_per_pack: 1,
        cost_price: 8,
        supplier_price: 20,
        customer_price: 20,
        preorder_price: 20,
      },
      // 13) פיתות פלאפל (מארז 10 יח')
      {
        sku: 'FAL-P10',
        name: "פיתות פלאפל (מארז 10 יח')",
        matchPred: (p: AdminProduct) => p.name.includes('פלאפל'),
        sort_order: 18,
        sale_format: 'pack' as SaleFormat,
        units_per_pack: 10,
        cost_price: 10,
        supplier_price: 18,
        customer_price: 18,
        preorder_price: 18,
      },
    ];

    const keptIds = new Set<number>();
    for (const spec of canonicalSpecs) {
      const p = ensureProduct(spec);
      keptIds.add(p.id);
    }

    // השבתת מארזים כפולים/ישנים שאינם חלק מ-13 פריטי המחירון הקנוני (מבלי למחוק שורות היסטוריות)
    const legacySkusToDeactivate = new Set([
      'SAL-P3',
      'LAH-P3',
      'ZAL-1',
      'FRN-S-P3',
      'FRN-L-P2',
      'PITA-G-1',
      'PITA-G-P3',
      'PITA-S-P3',
    ]);
    for (const p of db.products) {
      if (!keptIds.has(p.id) && (legacySkusToDeactivate.has((p.sku || '').toUpperCase()) || p.name.includes('מארז פיתה שומשום') || p.name.includes('מארז לחם שום'))) {
        p.is_active = false;
        p.sort_order = 900 + p.id;
      }
    }

    // העברת הזמנות "אליה כהן" מהקטגוריה "מסובסדות" אל "מכירות מיוחדות" (חשבון חודשי נפרד ללא סבסוד)
    for (const ord of db.orders) {
      const rName = String(ord.recipient_name || '').trim();
      if (ord.order_type === 'charity' && rName.includes('אליה כהן')) {
        ord.order_type = 'special';
        ord.special_event_label = 'חשבון חודשי — אליה כהן';
        ord.subsidized_entity_id = null;
      }
    }

    db.catalogExactV239 = true;
    dbMutated = true;
  }

  if (!db.accountsOrderV243) {
    const todayIso = getIsraelTodayISO();
    const normTail9 = (p?: string) => String(p || '').replace(/\D/g, '').slice(-9);
    const allocUserId = () => {
      const next = Math.max(
        Number(db.nextIds.users) || 1,
        db.users.reduce((m, u) => Math.max(m, Number(u.id) || 0), 0) + 1
      );
      db.nextIds.users = next + 1;
      return next;
    };

    // 1) המנהל הראשי (id: 1) — אליאב מנהל, טלפון 0542452100 (בלעדי ומוגן)
    let superAdmin = db.users.find((u) => u.id === 1);
    if (!superAdmin) {
      superAdmin = {
        id: 1,
        name: 'אליאב מנהל',
        phone: '0542452100',
        email: 'admin@teimani.co.il',
        password: DEFAULT_TEMP_PASSWORD,
        role: 'admin',
        roleLabel: 'מנהל ראשי',
        mustChangePassword: true,
        balance: 0,
        notes: 'מנהל ראשי — דוכן שישי תימני (מוגן)',
        created_at: todayIso,
      };
      db.users.unshift(superAdmin);
    } else {
      superAdmin.name = 'אליאב מנהל';
      superAdmin.phone = '0542452100';
      superAdmin.email = 'admin@teimani.co.il';
      superAdmin.role = 'admin';
      superAdmin.roleLabel = 'מנהל ראשי';
      if (!superAdmin.password || superAdmin.password === '123456') {
        superAdmin.password = DEFAULT_TEMP_PASSWORD;
        superAdmin.mustChangePassword = true;
      }
    }

    // ודא שאף משתמש אחר לא מחזיק בטלפון של המנהל הראשי (0542452100)
    for (const u of db.users) {
      if (u.id !== 1 && normTail9(u.phone) === '542452100') {
        u.phone = u.name.includes('אליה') ? '0543362775' : '';
      }
    }

    // 2) אליה מנהל — הרשאות ניהול מלאות (למעט מחיקה/שינוי של המנהל הראשי), טלפון 0543362775
    let eliyah = db.users.find(
      (u) =>
        u.id !== 1 &&
        (normTail9(u.phone) === '543362775' ||
          (u.email || '').toLowerCase() === 'eliyah@teimani.co.il' ||
          ((u.role === 'admin' || u.role === 'staff') && u.name.includes('אליה')))
    );
    if (!eliyah) {
      eliyah = {
        id: allocUserId(),
        name: 'אליה מנהל',
        phone: '0543362775',
        email: 'eliyah@teimani.co.il',
        password: DEFAULT_TEMP_PASSWORD,
        role: 'admin',
        roleLabel: 'מנהל',
        mustChangePassword: true,
        balance: 0,
        notes: 'מנהל דוכן — הרשאות מלאות (למעט מחיקה/שינוי של המנהל הראשי)',
        created_at: todayIso,
      };
      db.users.push(eliyah);
    } else {
      eliyah.name = 'אליה מנהל';
      eliyah.phone = '0543362775';
      eliyah.email = 'eliyah@teimani.co.il';
      eliyah.role = 'admin';
      eliyah.roleLabel = 'מנהל';
      if (!eliyah.password || eliyah.password === '123456') {
        eliyah.password = DEFAULT_TEMP_PASSWORD;
        eliyah.mustChangePassword = true;
      }
    }

    // 3) בוטלה הזרקה/דריסת שם אוטומטית של "נחמה גיאת (פיצוחי גיאת פרדס חנה)" כדי למנוע כפילות רפאים

    // 4) לקוח גדול — יאיר שרפי (כולל ומשפחות)
    const yairEntity = (db.subsidized_entities || []).find((e) => e.name.includes('יאיר שרפי'));
    let yair = db.users.find(
      (u) =>
        u.role === 'supplier' &&
        (u.name.includes('יאיר שרפי') || (u.email || '').toLowerCase() === 'yair@supplier.local')
    );
    if (!yair) {
      yair = {
        id: allocUserId(),
        name: 'יאיר שרפי',
        phone: String(yairEntity?.phone || '').trim(),
        email: 'yair@supplier.local',
        password: DEFAULT_TEMP_PASSWORD,
        role: 'supplier',
        mustChangePassword: true,
        balance: 0,
        notes: 'לקוח גדול — כולל ומשפחות',
        created_at: todayIso,
      };
      db.users.push(yair);
    } else {
      if (!yair.phone && yairEntity?.phone) yair.phone = String(yairEntity.phone).trim();
      if (!yair.email) yair.email = 'yair@supplier.local';
      if (!yair.password || yair.password === '123456') {
        yair.password = DEFAULT_TEMP_PASSWORD;
        yair.mustChangePassword = true;
      }
    }

    db.accountsOrderV243 = true;
    dbMutated = true;
  }

  if (!db.catalogCleanOrderV248) {
    // סדר מחירון נקי של 18 שורות בדיוק לפי גיליון המחירון החדש (כל מארז מיד מתחת לבודד שלו),
    // והשבתה גורפת של כל שורה כפולה/ישנה (כולל "מארז פיתה זעתר" ו-"מארז זלביה" כפולים).
    const orderedSpecs: Array<{
      sku: string;
      name: string;
      match: (p: AdminProduct) => boolean;
      sort_order: number;
    }> = [
      { sku: 'LAH-1', name: 'לחוח', sort_order: 1, match: (p) => (p.sku || '').toUpperCase() === 'LAH-1' || (!p.base_product_id && p.name.trim() === 'לחוח') },
      { sku: 'LAH-P5', name: 'לחוח — מארז 5', sort_order: 2, match: (p) => (p.sku || '').toUpperCase() === 'LAH-P5' || (p.name.includes('לחוח') && p.name.includes('5')) },
      { sku: 'SAL-1', name: 'סאלוף', sort_order: 3, match: (p) => (p.sku || '').toUpperCase() === 'SAL-1' || (!p.base_product_id && p.name.trim() === 'סאלוף') },
      { sku: 'SAL-P5', name: 'סאלוף — מארז 5', sort_order: 4, match: (p) => (p.sku || '').toUpperCase() === 'SAL-P5' || (p.name.includes('סאלוף') && p.name.includes('5')) },
      { sku: 'LAF-1', name: 'לאפה', sort_order: 5, match: (p) => (p.sku || '').toUpperCase() === 'LAF-1' || p.name.trim() === 'לאפה' },
      { sku: 'KUB-1', name: 'קובנה', sort_order: 6, match: (p) => (p.sku || '').toUpperCase() === 'KUB-1' || p.name.trim() === 'קובנה' },
      { sku: 'KBN-1', name: 'קובנית', sort_order: 7, match: (p) => (p.sku || '').toUpperCase() === 'KBN-1' || p.name.trim() === 'קובנית' },
      { sku: 'ZAL-P3', name: 'זלביה (מארז שלישייה)', sort_order: 8, match: (p) => (p.sku || '').toUpperCase() === 'ZAL-P3' || p.name.includes('זלביה') },
      { sku: 'PITA-Z-1', name: 'פיתה זעתר / שום', sort_order: 9, match: (p) => (p.sku || '').toUpperCase() === 'PITA-Z-1' || (!p.base_product_id && p.name.includes('פיתה זעתר') && !p.name.includes('מארז')) },
      { sku: 'PITA-Z-P3', name: 'פיתה זעתר / שום — מארז 3', sort_order: 10, match: (p) => (p.sku || '').toUpperCase() === 'PITA-Z-P3' || (p.name.includes('פיתה זעתר') && p.name.includes('מארז')) },
      { sku: 'FAL-P10', name: "פיתות פלאפל (מארז 10 יח')", sort_order: 11, match: (p) => (p.sku || '').toUpperCase() === 'FAL-P10' || p.name.includes('פלאפל') },
      { sku: 'JAC-1', name: "ג'חנון", sort_order: 12, match: (p) => (p.sku || '').toUpperCase() === 'JAC-1' || (!p.base_product_id && (p.name.trim() === "ג'חנון" || p.name.trim() === 'גחנון')) },
      { sku: 'JAC-T5', name: "ג'חנון — מגש 5", sort_order: 13, match: (p) => (p.sku || '').toUpperCase() === 'JAC-T5' || (p.name.includes("ג'חנון") && p.name.includes('מגש')) },
      { sku: 'FRN-S-1', name: 'פרנה קטנה', sort_order: 14, match: (p) => (p.sku || '').toUpperCase() === 'FRN-S-1' || (!p.base_product_id && (p.name.trim() === 'פרנה קטנה' || p.name.trim() === 'פרנה')) },
      { sku: 'FRN-L-1', name: 'פרנה גדולה', sort_order: 15, match: (p) => (p.sku || '').toUpperCase() === 'FRN-L-1' || (!p.base_product_id && p.name.includes('פרנה גדולה')) },
      { sku: 'SKH-1', name: 'סחוג ירוק / אדום', sort_order: 16, match: (p) => (p.sku || '').toUpperCase() === 'SKH-1' || p.name.includes('סחוג') },
      { sku: 'HLB-250', name: "חילבה 250 ג'", sort_order: 17, match: (p) => (p.sku || '').toUpperCase() === 'HLB-250' || (p.name.includes('חילבה') && p.name.includes('250')) },
      { sku: 'HLB-500', name: "חילבה 500 ג'", sort_order: 18, match: (p) => (p.sku || '').toUpperCase() === 'HLB-500' || (p.name.includes('חילבה') && p.name.includes('500')) },
    ];

    const keptIds = new Set<number>();
    for (const spec of orderedSpecs) {
      // עדיפות להתאמה מדויקת לפי SKU, אח״כ לפי match
      const exactSku = db.products.find((p) => !keptIds.has(p.id) && (p.sku || '').toUpperCase() === spec.sku);
      const found = exactSku || db.products.find((p) => !keptIds.has(p.id) && spec.match(p));
      if (found) {
        found.sku = spec.sku;
        found.name = spec.name;
        found.sort_order = spec.sort_order;
        found.is_active = true;
        keptIds.add(found.id);
      }
    }

    // השבתה מוחלטת של כל מוצר כפול או ישן שלא נכלל ב-18 הקנוניים (בלי למחוק הזמנות עבר)
    for (const p of db.products) {
      if (!keptIds.has(p.id)) {
        p.is_active = false;
        p.sort_order = 900 + p.id;
      }
    }

    db.catalogCleanOrderV248 = true;
    dbMutated = true;
  }

  if (!db.catalogFrenaPacksV249) {
    const allocProdId = () => {
      const next = Math.max(
        Number(db.nextIds.products) || 1,
        db.products.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0) + 1
      );
      db.nextIds.products = next + 1;
      return next;
    };

    const frenaSmall = db.products.find(
      (p) => (p.sku || '').toUpperCase() === 'FRN-S-1' || (!p.base_product_id && p.name.trim() === 'פרנה קטנה')
    );
    const frenaLarge = db.products.find(
      (p) => (p.sku || '').toUpperCase() === 'FRN-L-1' || (!p.base_product_id && p.name.trim() === 'פרנה גדולה')
    );

    // 1) עדכון מחיר פרנה גדולה ל-15 ₪
    if (frenaLarge) {
      frenaLarge.customer_price = 15;
      frenaLarge.is_active = true;
    }

    // 2) מארז פרנה קטנה 3 יח' ב-15 ₪ (צמוד מתחת לפרנה קטנה)
    let frenaSmallPack = db.products.find(
      (p) => (p.sku || '').toUpperCase() === 'FRN-S-P3' || (p.name.includes('פרנה קטנה') && p.name.includes('3'))
    );
    if (frenaSmallPack) {
      frenaSmallPack.sku = 'FRN-S-P3';
      frenaSmallPack.name = 'פרנה קטנה — מארז 3';
      frenaSmallPack.sale_format = 'pack';
      frenaSmallPack.base_product_id = frenaSmall?.id ?? null;
      frenaSmallPack.units_per_pack = 3;
      frenaSmallPack.cost_price = 6.9;
      frenaSmallPack.supplier_price = 12;
      frenaSmallPack.customer_price = 15;
      frenaSmallPack.preorder_price = 12;
      frenaSmallPack.waste_percentage = 100;
      frenaSmallPack.is_active = true;
    } else {
      frenaSmallPack = {
        id: allocProdId(),
        sku: 'FRN-S-P3',
        name: 'פרנה קטנה — מארז 3',
        sale_format: 'pack',
        base_product_id: frenaSmall?.id ?? null,
        units_per_pack: 3,
        cost_price: 6.9,
        supplier_price: 12,
        customer_price: 15,
        preorder_price: 12,
        waste_percentage: 100,
        is_active: true,
        sort_order: 15,
      };
      db.products.push(frenaSmallPack);
    }

    // 3) מארז פרנה גדולה 2 יח' ב-25 ₪ (צמוד מתחת לפרנה גדולה)
    let frenaLargePack = db.products.find(
      (p) => (p.sku || '').toUpperCase() === 'FRN-L-P2' || (p.name.includes('פרנה גדולה') && p.name.includes('2'))
    );
    if (frenaLargePack) {
      frenaLargePack.sku = 'FRN-L-P2';
      frenaLargePack.name = 'פרנה גדולה — מארז 2';
      frenaLargePack.sale_format = 'pack';
      frenaLargePack.base_product_id = frenaLarge?.id ?? null;
      frenaLargePack.units_per_pack = 2;
      frenaLargePack.cost_price = 12;
      frenaLargePack.supplier_price = 18;
      frenaLargePack.customer_price = 25;
      frenaLargePack.preorder_price = 24;
      frenaLargePack.waste_percentage = 100;
      frenaLargePack.is_active = true;
    } else {
      frenaLargePack = {
        id: allocProdId(),
        sku: 'FRN-L-P2',
        name: 'פרנה גדולה — מארז 2',
        sale_format: 'pack',
        base_product_id: frenaLarge?.id ?? null,
        units_per_pack: 2,
        cost_price: 12,
        supplier_price: 18,
        customer_price: 25,
        preorder_price: 24,
        waste_percentage: 100,
        is_active: true,
        sort_order: 17,
      };
      db.products.push(frenaLargePack);
    }

    // סידור מחדש נקי של sort_order ל-20 המוצרים הפעילים (כל מארז מיד מתחת לבודד)
    const skuOrder = [
      'LAH-1',
      'LAH-P5',
      'SAL-1',
      'SAL-P5',
      'LAF-1',
      'KUB-1',
      'KBN-1',
      'ZAL-P3',
      'PITA-Z-1',
      'PITA-Z-P3',
      'FAL-P10',
      'JAC-1',
      'JAC-T5',
      'FRN-S-1',
      'FRN-S-P3',
      'FRN-L-1',
      'FRN-L-P2',
      'SKH-1',
      'HLB-250',
      'HLB-500',
    ];
    skuOrder.forEach((code, idx) => {
      const prod = db.products.find((p) => p.is_active && (p.sku || '').toUpperCase() === code);
      if (prod) prod.sort_order = idx + 1;
    });

    db.catalogFrenaPacksV249 = true;
    dbMutated = true;
  }

  // מיגרציה חד-פעמית בטוחה: ניקוי כפילות הרפאים "נחמה גיאת (פיצוחי גיאת פרדס חנה)" + תנועת זכות יתומה (0 הזמנות בלבד)
  let cleanedDuplicateGiat = false;
  if (!db.cleanupDuplicateGiatV1) {
    if (!Array.isArray(db.deleted_user_ids)) db.deleted_user_ids = [];
    if (!Array.isArray(db.deleted_transaction_ids)) db.deleted_transaction_ids = [];

    const ghostGiats = db.users.filter((u) => {
      if (u.role === 'admin' || Number(u.id) === 1) return false;
      const nm = String(u.name || '');
      const isGhostName = /פיצוחי\s*גיאת|פרדס\s*חנה/.test(nm);
      if (!isGhostName) return false;
      // בטיחות מוחלטת: מוחק רק רשומה שיש לה 0 הזמנות פעילות/היסטוריות (לעולם לא נוגע בנחמה גיאת האמיתית)
      const hasAnyOrder = db.orders.some(
        (o) =>
          o.status !== 'deleted_by_vendor' &&
          (Number(o.user_id) === Number(u.id) || Number(o.payer_id) === Number(u.id))
      );
      return !hasAnyOrder;
    });

    if (ghostGiats.length > 0) {
      const ghostIds = new Set(ghostGiats.map((u) => Number(u.id)));
      const orphanTxs = db.transactions.filter((t) => t.user_id != null && ghostIds.has(Number(t.user_id)));
      for (const uid of ghostIds) {
        if (!db.deleted_user_ids.includes(uid)) db.deleted_user_ids.push(uid);
      }
      for (const t of orphanTxs) {
        const tid = Number(t.id);
        if (tid && !db.deleted_transaction_ids.includes(tid)) db.deleted_transaction_ids.push(tid);
      }
      db.transactions = db.transactions.filter((t) => !(t.user_id != null && ghostIds.has(Number(t.user_id))));
      db.users = db.users.filter((u) => !ghostIds.has(Number(u.id)));
      cleanedDuplicateGiat = true;
    }

    db.cleanupDuplicateGiatV1 = true;
    dbMutated = true;
  }

  // מיגרציה שקטה חד-פעמית (v3.2.5): הצמדת UUID קבוע (uid) ו-display_code לכל רשומה היסטורית ללא שינוי נתונים
  if (!db.uuidBackfillV325) {
    const userUidById = new Map<number, string>();
    for (const u of db.users) {
      if (!u.uid) u.uid = generateUniqueId('usr');
      userUidById.set(Number(u.id), u.uid);
    }
    for (const o of db.orders) {
      if (!o.uid) o.uid = generateUniqueId('ord');
      if (!o.display_code) o.display_code = buildOrderDisplayCode(o.id);
      if (o.user_id != null && !o.customer_uid) {
        o.customer_uid = userUidById.get(Number(o.user_id)) || null;
      }
    }
    for (const t of db.transactions) {
      if (!t.uid) t.uid = generateUniqueId(t.type === 'expense' ? 'exp' : 'pay');
      if (t.user_id != null && !t.customer_uid) {
        t.customer_uid = userUidById.get(Number(t.user_id)) || null;
      }
    }
    for (const f of db.fixed_expenses) {
      if (!f.uid) f.uid = generateUniqueId('exp');
    }
    if (!Array.isArray(db.deleted_uids)) db.deleted_uids = [];
    db.uuidBackfillV325 = true;
    dbMutated = true;
  }
  {
    let maxCustNum = 1000;
    for (const u of db.users) {
      if (typeof u.customerNumber === 'number' && u.customerNumber > maxCustNum) {
        maxCustNum = u.customerNumber;
      }
    }
    const missingNumUsers = db.users
      .filter((u) => u.role !== 'admin' && u.role !== 'staff' && !(typeof u.customerNumber === 'number' && u.customerNumber >= 1001))
      .sort((a, b) => Number(a.id) - Number(b.id));
    if (missingNumUsers.length > 0) {
      for (const u of missingNumUsers) {
        maxCustNum += 1;
        u.customerNumber = maxCustNum;
      }
      dbMutated = true;
    }
  }

  if (dbMutated) {
    saveDb(db, false, false);
    if (cleanedDuplicateGiat) {
      // דחיפה יזומה של המצב הנקי כולל tombstones ל-stall_sync כדי שהכפילות לא תחזור
      void pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
    }
  }

  // --- PUBLIC STOREFRONT (ללא התחברות — מחיר עלות ומחיר סבסוד חסויים לחלוטין) ---
  const sortProducts = (list: AdminProduct[]) =>
    [...list].sort((a, b) => (a.sort_order ?? a.id) - (b.sort_order ?? b.id) || a.id - b.id);

  if (path === '/api/public/storefront' && method === 'GET') {
    db = loadDb();
    const hasLocalActive = db.products.some((p) => p.is_active);
    if (hasLocalActive) {
      // החזרה מיידית מהמטמון המקומי + רענון רקע בטוח מ-Supabase ללא חסימת מסך הטעינה
      void ensureInitialCloudHydration(false).catch(() => false);
    } else {
      await Promise.race([
        ensureInitialCloudHydration(false).catch(() => false),
        new Promise((resolve) => globalThis.setTimeout(resolve, 4500)),
      ]);
      db = loadDb();
    }
    const resolvedSellerWa =
      db.settings.seller_whatsapp_phone ||
      db.settings.admin_whatsapp_phone ||
      ORDERS_WHATSAPP_LOCAL_PHONE;
    return {
      business_name: db.settings.business_name || 'דוכן שישי תימני',
      business_address: db.settings.business_address || '',
      pickup_hours: db.settings.pickup_hours || '08:00–13:00',
      admin_whatsapp_phone: resolvedSellerWa,
      seller_whatsapp_phone: resolvedSellerWa,
      whatsapp_footer: db.settings.whatsapp_footer || 'שבת שלום ומבורכת! 🕯️',
      settings: {
        business_name: db.settings.business_name || 'דוכן שישי תימני',
        business_address: db.settings.business_address || '',
        pickup_hours: db.settings.pickup_hours || '08:00–13:00',
        admin_whatsapp_phone: resolvedSellerWa,
        seller_whatsapp_phone: resolvedSellerWa,
        enabled_payment_methods: db.settings.enabled_payment_methods,
        default_delivery_fee: db.settings.default_delivery_fee || 0,
        free_delivery_threshold: db.settings.free_delivery_threshold || 0,
        whatsapp_footer: db.settings.whatsapp_footer || 'שבת שלום ומבורכת! 🕯️',
      },
      products: sortProducts(db.products)
        .filter((p) => p.is_active)
        .map((p) => ({
          id: p.id,
          sku: p.sku || `PRD-${p.id}`,
          name: p.name,
          sale_format: p.sale_format || 'unit',
          base_product_id: p.base_product_id ?? null,
          units_per_pack: p.units_per_pack ?? 1,
          preorder_price: p.preorder_price,
          customer_price: p.customer_price,
          image_url: p.image_url || null,
          sort_order: p.sort_order ?? p.id,
          is_active: true,
        })),
    } as T;
  }

  // ייבוא / אישור הזמנה מקישור וואטסאפ מקודד (?d=...) כאשר הלקוח הזמין ממכשיר אחר
  if (path === '/api/public/import-order' && method === 'POST') {
    const externalId = Number(body.id || 0);
    const recipient_name = String(body.recipient_name || body.n || '').trim() || 'לקוח';
    const phone = String(body.phone || body.p || '').trim();
    const friday_date = String(body.friday_date || body.f || getActiveWeekRange().fridayDate).slice(0, 10);
    const notesRaw = String(body.notes || body.nt || '').trim();
    const targetStatus = (body.status === 'received' ? 'received' : 'pending') as OrderStatus;
    const rawItems = (Array.isArray(body.items) ? body.items : []) as Array<{
      product_id?: number;
      pid?: number;
      quantity?: number;
      q?: number;
      unit_price?: number;
      u?: number;
      name?: string;
      nm?: string;
    }>;

    // 1. איתור או יצירת לקוח לפי מספר טלפון מנורמל (ללא כפילויות)
    const normTail = (p: string) => {
      const d = p.replace(/\D/g, '');
      return d.length >= 9 ? d.slice(-9) : d;
    };
    const phoneTail = normTail(phone);
    let matchedCustomer =
      (phoneTail.length >= 7
        ? db.users.find((u) => u.role !== 'admin' && normTail(u.phone || '') === phoneTail)
        : null) ||
      db.users.find((u) => u.role !== 'admin' && u.name.trim().toLowerCase() === recipient_name.toLowerCase()) ||
      null;

    if (!matchedCustomer) {
      const newUid = db.nextIds.users++;
      matchedCustomer = {
        id: newUid,
        name: recipient_name,
        phone,
        email: `customer${newUid}@teimani.local`,
        password: '',
        role: 'customer',
        balance: 0,
        notes: 'יובא אוטומטית מקישור הזמנה בוואטסאפ',
        created_at: getIsraelTodayISO(),
      };
      db.users.push(matchedCustomer);
    }

    // 2. בדיקה אם ההזמנה כבר קיימת לפי ID או לפי אותו לקוח + תאריך שישי פעיל (למניעת כפילויות ומיזוג תוספות)
    const incomingTotal = round2(Number(body.total_amount ?? body.t ?? 0));
    const existingOrder =
      (externalId ? db.orders.find((o) => o.id === externalId) : null) ||
      db.orders.find(
        (o) =>
          o.user_id === matchedCustomer!.id &&
          o.friday_date === friday_date &&
          o.status !== 'cancelled' &&
          o.status !== 'delivered'
      ) ||
      null;

    const pMap = new Map(db.products.map((p) => [p.id, p]));

    if (existingOrder) {
      if (incomingTotal > 0) {
        existingOrder.total_amount = incomingTotal;
      }
      if (rawItems.length > 0) {
        db.order_items = db.order_items.filter((oi) => oi.order_id !== existingOrder.id);
        for (const it of rawItems) {
          const pid = Number(it.product_id ?? it.pid ?? 0);
          const qty = Math.max(1, Number(it.quantity ?? it.q ?? 1));
          const prod = pMap.get(pid) || db.products[0];
          const unitPrice = Math.max(0, Number(it.unit_price ?? it.u ?? prod?.customer_price ?? 0));
          if (prod) {
            db.order_items.push({
              id: db.nextIds.order_items++,
              order_id: existingOrder.id,
              product_id: prod.id,
              quantity: qty,
              unit_price_snapshot: unitPrice,
              cost_price_snapshot: prod.cost_price,
            });
          }
        }
      }
      if (notesRaw) {
        existingOrder.notes = [phone ? `טלפון: ${phone}` : '', notesRaw].filter(Boolean).join(' | ');
      }
      if (targetStatus === 'received') {
        existingOrder.status = 'received';
      }
      saveDb(db);
      return { id: existingOrder.id, order: existingOrder, imported: false, updated: true } as T;
    }

    // 3. יצירת ההזמנה במאגר המנהל
    const orderId = externalId && !db.orders.some((o) => o.id === externalId) ? externalId : db.nextIds.orders++;
    if (orderId >= db.nextIds.orders) db.nextIds.orders = orderId + 1;

    let calcTotal = 0;
    for (const it of rawItems) {
      const pid = Number(it.product_id ?? it.pid ?? 0);
      const qty = Math.max(1, Number(it.quantity ?? it.q ?? 1));
      const prod = pMap.get(pid) || db.products[0];
      const unitPrice = Math.max(0, Number(it.unit_price ?? it.u ?? prod?.customer_price ?? 0));
      calcTotal += qty * unitPrice;
      if (prod) {
        db.order_items.push({
          id: db.nextIds.order_items++,
          order_id: orderId,
          product_id: prod.id,
          quantity: qty,
          unit_price_snapshot: unitPrice,
          cost_price_snapshot: prod.cost_price,
        });
      }
    }

    const finalTotal = incomingTotal > 0 ? incomingTotal : round2(calcTotal);
    const combinedNotes = [phone ? `טלפון: ${phone}` : '', notesRaw].filter(Boolean).join(' | ');
    const newOrder: StoredOrder = {
      id: orderId,
      user_id: matchedCustomer.id,
      recipient_name: matchedCustomer.name || recipient_name,
      friday_date,
      order_type: 'customer',
      source: 'auto',
      delivery_fee: 0,
      credit_discount: 0,
      total_amount: finalTotal,
      paid_amount: 0,
      status: targetStatus,
      notes: combinedNotes,
      created_at: getIsraelTodayISO(),
    };
    db.orders.push(newOrder);
    saveDb(db);

    return { id: orderId, order: newOrder, imported: true } as T;
  }

  // ביטול הזמנה מצד הלקוח (עד שישי 06:00 בלבד — מעדכן מיד את ההזמנה, הדוכן והענן)
  if ((path === '/api/public/request-cancel' || path === '/api/public/cancel-order') && method === 'POST') {
    const orderId = Number(body.order_id || body.id || 0);
    const order = db.orders.find((o) => String(o.id) === String(orderId));
    if (!order) throwErr('ההזמנה לא נמצאה', 404);
    if (order.status === 'cancelled') {
      return { ok: true, order } as T;
    }
    if (!isBeforeFridayCancelCutoff(order.friday_date, new Date(), Boolean(order.allow_late_override))) {
      throwErr(CUSTOMER_LOCKED_MESSAGE, 400);
    }
    if (body.direct_cancel !== false) {
      order.pre_cancel_total = order.total_amount;
      order.pre_cancel_paid = order.paid_amount;
      order.pre_cancel_status = order.status;
      if (order.user_id && order.order_type !== 'charity') {
        const cust = db.users.find((u) => u.id === order.user_id);
        if (cust) {
          cust.balance = round2((cust.balance || 0) + (order.total_amount - order.paid_amount));
        }
      }
      order.status = 'cancelled';
      order.cancelled_by = 'customer';
      order.cancelled_at = new Date().toISOString();
      order.total_amount = 0;
      order.paid_amount = 0;
      order.delivery_fee = 0;
      order.credit_discount = 0;
      removeImportedOrderBackup(order.id, order.recipient_name, order.friday_date);
    } else {
      order.status = 'cancel_pending';
    }
    saveDb(db, true);
    await pushLocalStateToCloud({ mergeWithRemoteFirst: true }).catch(() => false);
    return { ok: true, order } as T;
  }

  // אישור או דחיית בקשת ביטול הזמנה ע"י המנהל (תומך גם בייבוא מקישור ?d= ממכשיר אחר)
  if (path === '/api/public/resolve-cancel' && method === 'POST') {
    const orderId = Number(body.order_id || body.id || 0);
    const action: 'approve' | 'reject' = body.action === 'reject' ? 'reject' : 'approve';
    let order = db.orders.find((o) => o.id === orderId) || null;

    if (!order && body.decoded && typeof body.decoded === 'object') {
      const dec = body.decoded as {
        id?: number;
        n?: string;
        p?: string;
        f?: string;
        t?: number;
        nt?: string;
        i?: Array<{ pid?: number; q?: number; u?: number; nm?: string }>;
      };
      const recipient_name = String(dec.n || 'לקוח').trim();
      const phone = String(dec.p || '').trim();
      const friday_date = String(dec.f || getNextFridayISO()).slice(0, 10);
      const normTail = (p: string) => {
        const d = p.replace(/\D/g, '');
        return d.length >= 9 ? d.slice(-9) : d;
      };
      const phoneTail = normTail(phone);
      let matchedCustomer =
        (phoneTail.length >= 7
          ? db.users.find((u) => u.role !== 'admin' && normTail(u.phone || '') === phoneTail)
          : null) ||
        db.users.find((u) => u.role !== 'admin' && u.name.trim().toLowerCase() === recipient_name.toLowerCase()) ||
        null;
      if (!matchedCustomer) {
        const newUid = db.nextIds.users++;
        matchedCustomer = {
          id: newUid,
          name: recipient_name,
          phone,
          email: `customer${newUid}@teimani.local`,
          password: '',
          role: 'customer',
          balance: 0,
          notes: 'יובא אוטומטית מקישור ביטול בוואטסאפ',
          created_at: getIsraelTodayISO(),
        };
        db.users.push(matchedCustomer);
      }
      const assignedId = orderId && !db.orders.some((o) => o.id === orderId) ? orderId : db.nextIds.orders++;
      if (assignedId >= db.nextIds.orders) db.nextIds.orders = assignedId + 1;

      const pMap = new Map(db.products.map((p) => [p.id, p]));
      for (const it of dec.i || []) {
        const prod = pMap.get(Number(it.pid || 0)) || db.products[0];
        if (prod) {
          db.order_items.push({
            id: db.nextIds.order_items++,
            order_id: assignedId,
            product_id: prod.id,
            quantity: Math.max(1, Number(it.q || 1)),
            unit_price_snapshot: Math.max(0, Number(it.u ?? prod.customer_price)),
            cost_price_snapshot: prod.cost_price,
          });
        }
      }
      order = {
        id: assignedId,
        user_id: matchedCustomer.id,
        recipient_name: matchedCustomer.name || recipient_name,
        friday_date,
        order_type: 'customer',
        delivery_fee: 0,
        credit_discount: 0,
        total_amount: round2(Number(dec.t || 0)),
        paid_amount: 0,
        status: 'cancel_pending',
        notes: [phone ? `טלפון: ${phone}` : '', dec.nt || ''].filter(Boolean).join(' | '),
        created_at: getIsraelTodayISO(),
      };
      db.orders.push(order);
    }

    if (!order) throwErr('ההזמנה לא נמצאה', 404);

    if (action === 'approve') {
      order.status = 'cancelled';
      order.total_amount = 0;
      order.paid_amount = 0;
      order.delivery_fee = 0;
      order.credit_discount = 0;
    } else {
      order.status = 'received';
    }
    saveDb(db);
    return { ok: true, action, order } as T;
  }

  if (path === '/api/public/customer-history' && method === 'GET') {
    const cid = Number(q.get('customer_id') || 0);
    const phoneParam = String(q.get('phone') || '').replace(/\D/g, '');
    const normTail = (p: string) => {
      const d = p.replace(/\D/g, '');
      return d.length >= 9 ? d.slice(-9) : d;
    };
    const targetTail = normTail(phoneParam);

    let found = cid ? db.users.find((u) => u.id === cid && u.role === 'customer') || null : null;
    if (!found && targetTail.length >= 7) {
      found = db.users.find((u) => u.role === 'customer' && normTail(u.phone || '') === targetTail) || null;
    }
    if (!found) {
      return { customer: null, orders: [] } as T;
    }

    const pMap = new Map(db.products.map((p) => [p.id, p]));
    const allCustOrders = db.orders
      .filter((o) => o.user_id === found!.id && (!o.order_type || o.order_type === 'customer'))
      .sort((a, b) => b.friday_date.localeCompare(a.friday_date) || b.id - a.id);

    // סינון קפדני: לעולם לא לחשוף נתוני עלות, רווח, הנחות מנהל או פרטי מערכת ללקוח
    const custOrders = allCustOrders.map((o) => {
      const items = db.order_items
        .filter((it) => it.order_id === o.id)
        .map((it) => ({
          id: it.id,
          order_id: it.order_id,
          product_id: it.product_id,
          product_name: pMap.get(it.product_id)?.name || `#${it.product_id}`,
          quantity: it.quantity,
          unit_price_snapshot: it.unit_price_snapshot,
        }));
      const itemsSum = round2(
        items.reduce((s, it) => s + (Number(it.unit_price_snapshot) || 0) * (Number(it.quantity) || 0), 0)
      );
      const isCancelledOrDeleted = o.status === 'cancelled' || o.status === 'deleted_by_vendor';
      const effectiveTotal = isCancelledOrDeleted
        ? 0
        : Number(o.total_amount) > 0
        ? Number(o.total_amount)
        : itemsSum;
      return {
        id: o.id,
        user_id: o.user_id,
        recipient_name: o.recipient_name,
        friday_date: o.friday_date,
        order_type: 'customer' as const,
        delivery_fee: o.delivery_fee || 0,
        credit_discount: 0,
        total_amount: effectiveTotal,
        paid_amount: o.paid_amount || 0,
        status: o.status,
        whatsapp_sent_at: o.whatsapp_sent_at ?? null,
        ...(o.sentChannel ? { sentChannel: o.sentChannel } : {}),
        payment_proof_image: o.payment_proof_image ?? null,
        payment_reference: o.payment_reference ?? null,
        allow_late_override: Boolean(o.allow_late_override),
        cancelled_by: o.cancelled_by ?? null,
        cancelled_at: o.cancelled_at ?? null,
        cancellation_reason: o.cancellation_reason ?? null,
        cancellationReason: o.cancellationReason ?? null,
        cancellationVisibility: o.cancellationVisibility ?? null,
        cancellation_payment_resolution: o.cancellation_payment_resolution ?? null,
        notes: o.notes || '',
        created_at: o.created_at,
        items,
      };
    });

    // צירוף רשומות סטטוס מינימליות של הזמנות שנמחקו סופית אצל המוכר כדי שהלקוח תמיד יראה שבוטלו
    const existingIds = new Set(custOrders.map((o) => o.id));
    const noticesForCust = (db.deleted_order_notices || [])
      .filter((n) => n.user_id === found!.id && !existingIds.has(n.id))
      .map((n) => ({
        id: n.id,
        user_id: n.user_id,
        recipient_name: n.recipient_name,
        friday_date: n.friday_date,
        order_type: 'customer' as const,
        delivery_fee: 0,
        credit_discount: 0,
        total_amount: 0,
        paid_amount: 0,
        status: 'deleted_by_vendor' as const,
        cancelled_by: n.cancelled_by,
        cancelled_at: n.deleted_at,
        notes: '',
        created_at: n.deleted_at.slice(0, 10),
        items: [],
      }));

    const mergedCustOrders = [...custOrders, ...noticesForCust].sort(
      (a, b) => b.friday_date.localeCompare(a.friday_date) || b.id - a.id
    );

    const activeOrders = mergedCustOrders.filter(
      (o) => o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
    );
    const computedTotal = round2(activeOrders.reduce((s, o) => s + (Number(o.total_amount) || 0), 0));
    const computedPaid = round2(activeOrders.reduce((s, o) => s + (Number(o.paid_amount) || 0), 0));
    const computedBalance = round2(computedPaid - computedTotal);

    const custTransactions = (db.transactions || [])
      .filter((t) => t.status !== 'refunded' && t.type === 'income' && t.user_id === found!.id)
      .map((t) => ({
        id: t.id,
        user_id: t.user_id,
        order_id: t.order_id ?? null,
        type: 'income' as const,
        amount: Number(t.amount) || 0,
        payment_method: t.payment_method,
        status: t.status || 'approved',
        date: t.date,
        payment_proof_image: t.payment_proof_image ?? null,
        payment_reference: t.payment_reference ?? null,
      }));

    return {
      customer: {
        id: found.id,
        customerNumber: found.customerNumber || found.id,
        name: found.name,
        phone: found.phone || '',
        notes: found.notes || '',
        balance: computedBalance,
      },
      orders: mergedCustOrders.map((o) => ({
        ...o,
        recipient_name: found!.name || o.recipient_name,
      })),
      transactions: custTransactions,
    } as T;
  }

  const normalizeCustomerName = (raw: string) =>
    String(raw || '').trim().replace(/\s+/g, ' ').toLowerCase();
  const normalizePhoneDigits = (raw: string) => String(raw || '').replace(/\D/g, '');
  const normalizePhoneTail = (raw: string) => {
    const d = normalizePhoneDigits(raw);
    return d.length >= 9 ? d.slice(-9) : d;
  };
  const hasCustomerNameCollision = (
    name: string,
    phone: string,
    excludeUserId?: number | null
  ): boolean => {
    const normName = normalizeCustomerName(name);
    if (!normName) return false;
    const sameNameUsers = db.users.filter(
      (u) =>
        u.role !== 'admin' &&
        (!excludeUserId || u.id !== excludeUserId) &&
        normalizeCustomerName(u.name) === normName
    );
    if (sameNameUsers.length === 0) return false;
    const incomingDigits = normalizePhoneDigits(phone);
    if (incomingDigits.length < 9) return true;
    const incomingTail = normalizePhoneTail(phone);
    // אם המספר זהה לאחד הלקוחות עם אותו שם — קיימת התנגשות; אם הוא מספר תקין שונה — מותר ליצור לקוח נפרד
    return sameNameUsers.some((u) => {
      const existingTail = normalizePhoneTail(u.phone || '');
      return existingTail.length >= 9 && existingTail === incomingTail;
    });
  };
  const NAME_COLLISION_ERROR =
    'השם הזה כבר קיים במערכת — הוסיפו שם משפחה או מספר טלפון לזיהוי';

  // אחידות אלפון כמקור אמת יחיד: הבטחת customerNumber לכל לקוח ושיוך הזמנות יתומות (ללא user_id) לרשומת אלפון
  {
    const normNameKey = (raw: string) =>
      String(raw || '').trim().replace(/\s+/g, ' ').toLowerCase();
    let dirMutated = false;
    let maxCustNum = Math.max(
      1000,
      ...db.users.map((u) => Number(u.customerNumber) || 0)
    );
    for (const u of db.users) {
      if (u.role !== 'admin' && (!u.customerNumber || Number(u.customerNumber) <= 0)) {
        maxCustNum += 1;
        u.customerNumber = maxCustNum;
        dirMutated = true;
      }
      if (!u.uid) {
        u.uid = generateUniqueId('usr');
        dirMutated = true;
      }
    }
    const existingUserIds = new Set(db.users.map((u) => u.id));
    for (const o of db.orders) {
      if (o.is_test_order || o.order_type === 'charity') continue;
      if (o.user_id && existingUserIds.has(o.user_id)) continue;
      const rName = String(o.recipient_name || '').trim();
      if (!rName) continue;
      const rKey = normNameKey(rName);
      let dirUser = db.users.find(
        (u) => u.role !== 'admin' && normNameKey(u.name) === rKey
      );
      if (!dirUser) {
        const maxUid = Math.max(0, ...db.users.map((u) => Number(u.id) || 0));
        const newUid = Math.max(Number(db.nextIds.users) || 1, maxUid + 1);
        db.nextIds.users = newUid + 1;
        maxCustNum += 1;
        dirUser = {
          id: newUid,
          uid: generateUniqueId('usr'),
          customerNumber: maxCustNum,
          name: rName,
          phone: '',
          email: `customer${newUid}@teimani.local`,
          password: '',
          role: o.order_type === 'supplier' ? 'supplier' : 'customer',
          balance: 0,
          notes: 'אוחד אוטומטית מהזמנה קיימת לאלפון',
          created_at: (o.created_at || new Date().toISOString()).slice(0, 10),
        };
        db.users.push(dirUser);
        existingUserIds.add(dirUser.id);
      }
      o.user_id = dirUser.id;
      o.customer_uid = dirUser.uid || null;
      dirMutated = true;
    }
    if (dirMutated) {
      saveDb(db, false, false);
    }
  }

  // בדיקת התנגשות שם פרטית (מחזירה boolean בלבד — לעולם לא חושפת טלפון או פרטי לקוח קיים)
  if (path === '/api/public/check-customer-name' && method === 'GET') {
    const nameParam = String(q.get('name') || '');
    const phoneParam = String(q.get('phone') || '');
    const excludeId = Number(q.get('exclude_id') || 0) || null;
    return {
      conflict: hasCustomerNameCollision(nameParam, phoneParam, excludeId),
    } as T;
  }

  // זיהוי שם אך ורק מול האלפון (db.users) — מחזיר שם, customerNumber ורמז טלפון מוסתר (***XXXX) בלבד
  if (path === '/api/public/directory-lookup' && method === 'GET') {
    const normQuery = normalizeCustomerName(String(q.get('name') || ''));
    if (!normQuery) return { matches: [] } as T;
    const matches = db.users
      .filter((u) => u.role !== 'admin' && normalizeCustomerName(u.name) === normQuery)
      .map((u) => {
        const digits = normalizePhoneDigits(u.phone || '');
        const maskedPhone = digits.length >= 4 ? `***${digits.slice(-4)}` : null;
        return {
          id: u.id,
          name: u.name,
          customerNumber: u.customerNumber || u.id,
          maskedPhone,
        };
      });
    return { matches } as T;
  }

  // יצירת משתמש חדש ישירות באלפון (db.users) עם customerNumber קבוע וסנכרון ל-Supabase
  if (path === '/api/public/directory-create' && method === 'POST') {
    const cleanName = String(body.name || '').trim().replace(/\s+/g, ' ');
    const cleanPhone = String(body.phone || '').trim();
    if (!cleanName) throwErr('יש להזין שם מלא', 400);
    if (hasCustomerNameCollision(cleanName, cleanPhone, null)) {
      throwErr(NAME_COLLISION_ERROR, 409);
    }
    const maxUserId = Math.max(0, ...db.users.map((u) => Number(u.id) || 0));
    const newUid = Math.max(Number(db.nextIds.users) || 1, maxUserId + 1);
    const maxCustNum = Math.max(
      1000,
      ...db.users.map((u) => Number(u.customerNumber) || 0)
    );
    db.nextIds.users = newUid + 1;
    const createdUser: StoredUser = {
      id: newUid,
      uid: generateUniqueId('usr'),
      customerNumber: maxCustNum + 1,
      name: cleanName,
      phone: cleanPhone,
      email: `customer${newUid}@teimani.local`,
      password: '',
      role: 'customer',
      balance: 0,
      notes: 'נוצר מתפריט הלקוחות (אלפון)',
      created_at: getIsraelTodayISO(),
    };
    db.users.push(createdUser);
    saveDb(db, false);
    void pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
    return {
      customer: {
        id: createdUser.id,
        name: createdUser.name,
        phone: createdUser.phone || '',
        customerNumber: createdUser.customerNumber,
      },
    } as T;
  }

  // עדכון פרטי לקוח אורח על אותו customer_id ללא יצירת כפילות
  if (path === '/api/public/customer-profile' && method === 'PUT') {
    const cid = Number(body.customer_id || 0);
    const nextName = String(body.name || '').trim();
    const nextPhone = String(body.phone || '').trim();
    const nextNotes = body.notes !== undefined ? String(body.notes || '').trim() : undefined;
    if (!cid) throwErr('מזהה לקוח חסר', 400);
    if (!nextName) throwErr('יש להזין שם מלא', 400);
    const target = db.users.find((u) => u.id === cid && u.role === 'customer');
    if (!target) throwErr('לקוח לא נמצא', 404);
    if (hasCustomerNameCollision(nextName, nextPhone, cid)) {
      throwErr(NAME_COLLISION_ERROR, 409);
    }
    target.name = nextName;
    target.phone = nextPhone;
    if (nextNotes !== undefined) target.notes = nextNotes;
    saveDb(db, false);
    void pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
    return {
      ok: true,
      customer: {
        id: target.id,
        name: target.name,
        phone: target.phone || '',
        notes: target.notes || '',
      },
    } as T;
  }

  // סימון שליחה בוואטסאפ להזמנת אורח (מאומת לפי customer_id)
  const pubWaMatch = path.match(/^\/api\/public\/orders\/(\d+)\/whatsapp-sent$/);
  if (pubWaMatch && method === 'POST') {
    const orderId = Number(pubWaMatch[1]);
    const cid = Number(body.customer_id || 0);
    const ord = db.orders.find((o) => o.id === orderId);
    if (!ord) throwErr('הזמנה לא נמצאה', 404);
    if (cid && ord.user_id !== cid) throwErr('אין הרשאה להזמנה זו', 403);
    const nowIso = new Date().toISOString();
    ord.whatsapp_sent_at = ord.whatsapp_sent_at || nowIso;
    if (ord.status === 'awaiting_approval') ord.status = 'pending';
    ord.updated_at = nowIso;
    saveDb(db, false);
    void pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
    return { ok: true, whatsapp_sent_at: ord.whatsapp_sent_at, status: ord.status } as T;
  }

  // העלאת אסמכתא/תשלום להזמנת אורח (ממתין לאישור מנהל, מאומת לפי customer_id)
  const pubProofMatch = path.match(/^\/api\/public\/orders\/(\d+)\/payment-proof$/);
  if (pubProofMatch && method === 'POST') {
    const orderId = Number(pubProofMatch[1]);
    const cid = Number(body.customer_id || 0);
    const ord = db.orders.find((o) => o.id === orderId);
    if (!ord) throwErr('הזמנה לא נמצאה', 404);
    if (cid && ord.user_id !== cid) throwErr('אין הרשאה להזמנה זו', 403);
    const proofImage = body.payment_proof_image ? String(body.payment_proof_image) : undefined;
    const proofRef = body.payment_reference ? String(body.payment_reference).trim() : undefined;
    const pm = normalizePaymentMethod(body.payment_method, 'bit');
    const amount = Math.max(0, round2(Number(body.amount ?? ord.total_amount ?? 0)));
    const noteText = body.notes ? String(body.notes).trim() : '';
    const nowIso = new Date().toISOString();
    if (proofImage) ord.payment_proof_image = proofImage;
    if (proofRef) ord.payment_reference = proofRef;
    ord.updated_at = nowIso;

    const appendAdditional = Boolean(body.append_additional);
    const existingPending = appendAdditional
      ? undefined
      : db.transactions.find(
          (t) => t.order_id === orderId && t.type === 'income' && t.status === 'pending'
        );
    if (appendAdditional || !Array.isArray(ord.paymentSubmissions)) {
      if (!Array.isArray(ord.paymentSubmissions)) ord.paymentSubmissions = [];
      ord.paymentSubmissions.push({
        id: generateUniqueId('sub'),
        orderId,
        customerId: String(ord.user_id || cid || ''),
        method: pm === 'transfer' ? 'bank_transfer' : pm === 'cash' ? 'cash' : 'bit',
        declaredAmount: amount,
        receiptUrlOrData: proofImage,
        status: 'pending_approval',
        createdAt: nowIso,
        note: noteText || undefined,
      });
    }
    if (existingPending) {
      if (proofImage) existingPending.payment_proof_image = proofImage;
      if (proofRef) existingPending.payment_reference = proofRef;
      existingPending.payment_method = pm;
      if (amount > 0) existingPending.amount = amount;
      if (noteText) existingPending.notes = noteText;
    } else if (amount > 0) {
      db.transactions.push({
        id: db.nextIds.transactions++,
        uid: generateUniqueId('pay'),
        user_id: ord.user_id,
        order_id: orderId,
        friday_date: ord.friday_date,
        category: 'customer_payment',
        type: 'income',
        amount,
        payment_method: pm,
        status: 'pending',
        date: getIsraelTodayISO(),
        payment_proof_image: proofImage || null,
        payment_reference: proofRef || null,
        notes: noteText || `דיווח תשלום להזמנה #${orderId}`,
      });
    }
    saveDb(db, false);
    void pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
    return { ok: true } as T;
  }

  // מסך / קישור ספק משותף ללא חשיפת מחירי עלות פנימיים
  if (path === '/api/public/supplier-portal' && method === 'GET') {
    const sid = Number(q.get('supplier_id') || 0);
    const found = sid ? db.users.find((u) => u.id === sid && u.role === 'supplier') || null : null;
    if (!found) {
      return { supplier: null, orders: [] } as T;
    }
    const pMap = new Map(db.products.map((p) => [p.id, p]));
    const supOrders = db.orders
      .filter((o) => o.user_id === found.id && o.status !== 'cancelled')
      .sort((a, b) => b.friday_date.localeCompare(a.friday_date) || b.id - a.id)
      .map((o) => ({
        id: o.id,
        user_id: o.user_id,
        recipient_name: o.recipient_name,
        friday_date: o.friday_date,
        order_type: o.order_type,
        delivery_fee: o.delivery_fee,
        credit_discount: o.credit_discount,
        total_amount: o.total_amount,
        paid_amount: o.paid_amount,
        status: o.status,
        notes: o.notes,
        created_at: o.created_at,
        items: db.order_items
          .filter((it) => it.order_id === o.id)
          .map((it) => ({
            id: it.id,
            order_id: it.order_id,
            product_id: it.product_id,
            product_name: pMap.get(it.product_id)?.name || `#${it.product_id}`,
            quantity: it.quantity,
            unit_price_snapshot: 0,
            cost_price_snapshot: 0,
          })),
      }));

    const totalOrdered = round2(supOrders.reduce((s, o) => s + (Number(o.total_amount) || 0), 0));
    const totalPaid = round2(supOrders.reduce((s, o) => s + (Number(o.paid_amount) || 0), 0));
    const openBalance = round2(totalOrdered - totalPaid);

    return {
      supplier: {
        id: found.id,
        name: found.name,
        phone: found.phone,
        notes: found.notes,
        total_ordered: totalOrdered,
        total_paid: totalPaid,
        open_balance: openBalance,
      },
      orders: supOrders,
    } as T;
  }

  if (path === '/api/public/orders' && method === 'POST') {
    // Fetch -> Merge -> Save: מושכים קודם את המצב העדכני מ-Supabase כדי לא לדרוס נתונים ולייצר מספר הזמנה עוקב אמיתי
    await ensureInitialCloudHydration(true).catch(() => false);
    db = loadDb();

    const friday_date = String(body.friday_date || getActiveWeekRange().fridayDate).slice(0, 10);
    const recipient_name = String(body.recipient_name || '').trim();
    const phone = String(body.phone || '').trim();
    const incomingUserId = Number(body.user_id || body.customer_id || 0);
    const notesRaw = String(body.notes || '').trim();
    const rawItems = (Array.isArray(body.items) ? body.items : []) as Array<{
      product_id: number;
      quantity: number;
    }>;
    const validItems = rawItems.filter((i) => i.product_id && i.quantity > 0);
    if (!recipient_name) throwErr('יש להזין שם מלא', 400);
    if (!validItems.length) throwErr('יש לבחור לפחות מוצר אחד להזמנה', 400);

    // התאמה אך ורק לפי incomingUserId מפורש או טלפון תקין (9+ ספרות) — לעולם לא לפי טלפון ריק או שם בלבד!
    const phoneDigitsOnly = normalizePhoneDigits(phone);
    const phoneTail = normalizePhoneTail(phone);

    let matchedCustomer =
      (incomingUserId ? db.users.find((u) => u.id === incomingUserId && u.role !== 'admin') : null) ||
      (phoneDigitsOnly.length >= 9
        ? db.users.find(
            (u) =>
              u.role !== 'admin' &&
              normalizePhoneDigits(u.phone || '').length >= 9 &&
              normalizePhoneTail(u.phone || '') === phoneTail
          )
        : null) ||
      null;

    if (!matchedCustomer) {
      if (hasCustomerNameCollision(recipient_name, phone, null)) {
        throwErr(NAME_COLLISION_ERROR, 409);
      }
      const maxUserId = Math.max(0, ...db.users.map((u) => Number(u.id) || 0));
      const newUid = Math.max(Number(db.nextIds.users) || 1, maxUserId + 1);
      const maxCustNum = Math.max(
        0,
        ...db.users.map((u) => Number(u.customerNumber) || 0)
      );
      db.nextIds.users = newUid + 1;
      matchedCustomer = {
        id: newUid,
        uid: generateUniqueId('usr'),
        customerNumber: maxCustNum + 1,
        name: recipient_name,
        phone,
        email: `customer${newUid}@teimani.local`,
        password: '',
        role: 'customer',
        balance: 0,
        notes: 'נרשם אוטומטית מתפריט הלקוחות',
        created_at: getIsraelTodayISO(),
      };
      db.users.push(matchedCustomer);
    }

    const pMap = new Map(db.products.map((p) => [p.id, p]));
    const pricing = getFridayPricingStatus(friday_date);
    const payPrefMap: Record<string, string> = {
      cash_pickup: 'תשלום במזומן בעת האיסוף',
      bank_transfer: 'תשלום בהעברה בנקאית',
      bit: 'תשלום מראש ב-Bit',
      paybox: 'תשלום מראש ב-PayBox',
    };
    const payPrefNote = payPrefMap[String(body.payment_preference || '')] || '';

    // בדיקה אם התבקשה עריכה/החלפה מלאה של הזמנה קיימת (✏️ עדכן הזמנה) לפני שישי 06:00
    const replaceOrderId = Number(body.replace_order_id || 0);
    const existingToReplace = replaceOrderId
      ? db.orders.find(
          (o) =>
            String(o.id) === String(replaceOrderId) &&
            o.status !== 'cancelled' &&
            o.status !== 'delivered'
        ) || null
      : null;

    if (existingToReplace) {
      if (!isBeforeFridayCancelCutoff(existingToReplace.friday_date, new Date(), Boolean(existingToReplace.allow_late_override))) {
        throwErr(CUSTOMER_LOCKED_MESSAGE, 400);
      }
      // שמירת צילום מצב הפריטים והסכום שלפני עריכת הלקוח לצורך כפתור "הצג שינויים" אצל המוכר
      const prevItemsSnapshot = db.order_items
        .filter((oi) => String(oi.order_id) === String(existingToReplace.id))
        .map((oi) => ({
          product_id: oi.product_id,
          product_name: pMap.get(oi.product_id)?.name || `מוצר #${oi.product_id}`,
          quantity: oi.quantity,
          unit_price: oi.unit_price_snapshot,
        }));
      existingToReplace.previous_items = prevItemsSnapshot;
      existingToReplace.previous_total = existingToReplace.total_amount;
      existingToReplace.last_edited_by_customer_at = new Date().toISOString();

      db.order_items = db.order_items.filter(
        (oi) => String(oi.order_id) !== String(existingToReplace.id)
      );
      let replacedCalcTotal = 0;
      const resultItems: Array<{
        product_id: number;
        product_name: string;
        quantity: number;
        unit_price: number;
      }> = [];

      for (const it of validItems) {
        const prod = pMap.get(Number(it.product_id));
        if (!prod || !prod.is_active) throwErr('אחד המוצרים שנבחרו אינו זמין', 400);
        const unitPrice = pricing.isPreorder ? prod.preorder_price : prod.customer_price;
        replacedCalcTotal += unitPrice * it.quantity;
        db.order_items.push({
          id: db.nextIds.order_items++,
          order_id: existingToReplace.id,
          product_id: prod.id,
          quantity: it.quantity,
          unit_price_snapshot: unitPrice,
          cost_price_snapshot: prod.cost_price,
        });
        resultItems.push({
          product_id: prod.id,
          product_name: prod.name,
          quantity: it.quantity,
          unit_price: unitPrice,
        });
      }

      const oldTotal = existingToReplace.total_amount;
      const clientReplacedTotal = Number(body.total_amount ?? 0);
      const nextTotal =
        clientReplacedTotal > 0 ? round2(clientReplacedTotal) : round2(replacedCalcTotal);

      existingToReplace.total_amount = nextTotal;
      existingToReplace.status = 'pending';
      existingToReplace.updated_at = new Date().toISOString();
      existingToReplace.order_type = existingToReplace.order_type || 'customer';
      if (body.bitClickedAt !== undefined) {
        existingToReplace.bitClickedAt = body.bitClickedAt ? String(body.bitClickedAt) : null;
      }
      if (body.selectedPaymentMethod !== undefined) {
        existingToReplace.selectedPaymentMethod = body.selectedPaymentMethod || null;
      }
      if (!Array.isArray(existingToReplace.auditLog)) existingToReplace.auditLog = [];
      existingToReplace.auditLog.push(
        buildOrderAuditEntry({
          orderId: existingToReplace.id,
          actor: 'customer',
          actorName: matchedCustomer.name || recipient_name,
          prevItems: prevItemsSnapshot.map((i) => ({ product_name: i.product_name, quantity: i.quantity })),
          nextItems: resultItems.map((i) => ({ product_name: i.product_name, quantity: i.quantity })),
          priceBefore: oldTotal,
          priceAfter: nextTotal,
        })
      );
      existingToReplace.notes = [phone ? `טלפון: ${phone}` : '', payPrefNote, notesRaw]
        .filter(Boolean)
        .join(' | ');
      matchedCustomer.balance = round2(
        (matchedCustomer.balance || 0) - (nextTotal - oldTotal)
      );
      saveDb(db, false);
      const pushed = await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
      if (!pushed) {
        throwErr('לא הצלחנו לשמור את ההזמנה בענן. בדקו את החיבור לאינטרנט ולחצו על "נסה שוב".', 503);
      }

      return {
        id: existingToReplace.id,
        replaced: true,
        customer_id: matchedCustomer.id,
        user_id: matchedCustomer.id,
        friday_date: existingToReplace.friday_date,
        recipient_name: matchedCustomer.name || recipient_name,
        phone,
        pricing_mode: pricing.mode,
        total_amount: nextTotal,
        status: 'awaiting_approval',
        items: resultItems,
        business_name: db.settings.business_name || 'דוכן שישי תימני',
        admin_whatsapp_phone: ORDERS_WHATSAPP_LOCAL_PHONE,
        whatsapp_footer: db.settings.whatsapp_footer || 'שבת שלום ומבורכת! 🕯️',
      } as T;
    }

    // בדיקה אם התבקש מיזוג להזמנה קיימת לאותו יום שישי
    const mergeOrderId = Number(body.merge_order_id || 0);
    const existingToMerge = mergeOrderId
      ? db.orders.find(
          (o) =>
            o.id === mergeOrderId &&
            o.status !== 'cancelled' &&
            o.status !== 'delivered'
        ) || null
      : null;

    if (existingToMerge) {
      // שמירת צילום מצב הפריטים והסכום שלפני ההוספה לצורך כפתור "הצג שינויים"
      const prevItemsSnapshot = db.order_items
        .filter((oi) => String(oi.order_id) === String(existingToMerge.id))
        .map((oi) => ({
          product_id: oi.product_id,
          product_name: pMap.get(oi.product_id)?.name || `מוצר #${oi.product_id}`,
          quantity: oi.quantity,
          unit_price: oi.unit_price_snapshot,
        }));
      existingToMerge.previous_items = prevItemsSnapshot;
      existingToMerge.previous_total = existingToMerge.total_amount;
      existingToMerge.last_edited_by_customer_at = new Date().toISOString();

      let addedCalcTotal = 0;
      const resultItems: Array<{
        product_id: number;
        product_name: string;
        quantity: number;
        unit_price: number;
      }> = [];

      for (const it of validItems) {
        const prod = pMap.get(Number(it.product_id));
        if (!prod || !prod.is_active) throwErr('אחד המוצרים שנבחרו אינו זמין', 400);
        const unitPrice = pricing.isPreorder ? prod.preorder_price : prod.customer_price;
        addedCalcTotal += unitPrice * it.quantity;

        const existingItem = db.order_items.find(
          (oi) => oi.order_id === existingToMerge.id && oi.product_id === prod.id
        );
        if (existingItem) {
          existingItem.quantity += it.quantity;
        } else {
          db.order_items.push({
            id: db.nextIds.order_items++,
            order_id: existingToMerge.id,
            product_id: prod.id,
            quantity: it.quantity,
            unit_price_snapshot: unitPrice,
            cost_price_snapshot: prod.cost_price,
          });
        }
        resultItems.push({
          product_id: prod.id,
          product_name: prod.name,
          quantity: it.quantity,
          unit_price: unitPrice,
        });
      }

      const oldTotal = existingToMerge.total_amount;
      const clientMergedTotal = Number(body.total_amount ?? 0);
      const nextTotal =
        clientMergedTotal > 0 ? round2(clientMergedTotal) : round2(oldTotal + addedCalcTotal);

      existingToMerge.total_amount = nextTotal;
      existingToMerge.status = 'pending';
      existingToMerge.updated_at = new Date().toISOString();
      existingToMerge.order_type = existingToMerge.order_type || 'customer';
      const additionNote = [payPrefNote, notesRaw ? `תוספת: ${notesRaw}` : '']
        .filter(Boolean)
        .join(' | ');
      if (additionNote) {
        existingToMerge.notes = [existingToMerge.notes, additionNote].filter(Boolean).join(' | ');
      }
      matchedCustomer.balance = round2((matchedCustomer.balance || 0) - Math.max(0, nextTotal - oldTotal));
      saveDb(db, false);
      const pushed = await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
      if (!pushed) {
        throwErr('לא הצלחנו לשמור את ההזמנה בענן. בדקו את החיבור לאינטרנט ולחצו על "נסה שוב".', 503);
      }

      return {
        id: existingToMerge.id,
        merged: true,
        customer_id: matchedCustomer.id,
        user_id: matchedCustomer.id,
        friday_date,
        recipient_name: matchedCustomer.name || recipient_name,
        phone,
        pricing_mode: pricing.mode,
        total_amount: nextTotal,
        status: 'awaiting_approval',
        items: resultItems,
        business_name: db.settings.business_name || 'דוכן שישי תימני',
        admin_whatsapp_phone: ORDERS_WHATSAPP_LOCAL_PHONE,
        whatsapp_footer: db.settings.whatsapp_footer || 'שבת שלום ומבורכת! 🕯️',
      } as T;
    }

    const maxOrderNumber = Math.max(
      0,
      ...db.orders.map((o) => Number(o.id) || 0),
      ...(db.deleted_order_notices || []).map((n) => Number(n.id) || 0)
    );
    const orderId = Math.max(Number(db.nextIds.orders) || 1, maxOrderNumber + 1);
    db.nextIds.orders = orderId + 1;
    let total_amount = 0;
    const resultItems: Array<{
      product_id: number;
      product_name: string;
      quantity: number;
      unit_price: number;
    }> = [];

    for (const it of validItems) {
      const prod = pMap.get(Number(it.product_id));
      if (!prod || !prod.is_active) throwErr('אחד המוצרים שנבחרו אינו זמין', 400);
      const unitPrice = pricing.isPreorder ? prod.preorder_price : prod.customer_price;
      total_amount += unitPrice * it.quantity;
      db.order_items.push({
        id: db.nextIds.order_items++,
        order_id: orderId,
        product_id: prod.id,
        quantity: it.quantity,
        unit_price_snapshot: unitPrice,
        cost_price_snapshot: prod.cost_price,
      });
      resultItems.push({
        product_id: prod.id,
        product_name: prod.name,
        quantity: it.quantity,
        unit_price: unitPrice,
      });
    }

    const clientTotal = Number(body.total_amount ?? 0);
    total_amount = clientTotal > 0 ? round2(clientTotal) : round2(total_amount);
    const specialEventLabel = String(body.special_event_label || '').trim() || null;
    const isDirectChannel = body.sent_channel === 'direct' || body.sentChannel === 'direct';
    const sentChannelVal: 'whatsapp' | 'direct' = isDirectChannel ? 'direct' : 'whatsapp';
    const directNote =
      isDirectChannel && !notesRaw.includes('נשלח מהאתר ללא וואטסאפ')
        ? 'נשלח מהאתר ללא וואטסאפ'
        : '';
    const combinedNotes = [
      specialEventLabel ? `אירוע: ${specialEventLabel}` : '',
      phone ? `טלפון: ${phone}` : '',
      payPrefNote,
      directNote,
      notesRaw,
    ]
      .filter(Boolean)
      .join(' | ');
    const nowIsoOrder = new Date().toISOString();
    const resolvedSelectedPm =
      body.selectedPaymentMethod ||
      (body.payment_preference === 'bit'
        ? 'bit'
        : body.payment_preference === 'bank_transfer'
        ? 'bank_transfer'
        : body.payment_preference === 'cash_pickup'
        ? 'pay_at_stall'
        : null);
    db.orders.push({
      id: orderId,
      user_id: matchedCustomer.id,
      recipient_name: matchedCustomer.name || recipient_name,
      friday_date,
      order_type: specialEventLabel ? 'special' : 'customer',
      price_tier: pricing.isPreorder ? 'preorder_price' : 'customer_price',
      ...(specialEventLabel ? { special_event_label: specialEventLabel } : {}),
      source: 'auto',
      sentChannel: sentChannelVal,
      bitClickedAt: body.bitClickedAt ? String(body.bitClickedAt) : null,
      selectedPaymentMethod: resolvedSelectedPm,
      visibility: 'visible_to_customer',
      stockDeducted: true,
      delivery_fee: 0,
      credit_discount: 0,
      total_amount,
      paid_amount: 0,
      status: 'pending',
      notes: combinedNotes,
      created_at: nowIsoOrder,
      updated_at: nowIsoOrder,
    });
    matchedCustomer.balance = round2((matchedCustomer.balance || 0) - total_amount);
    saveDb(db, false);
    const pushed = await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
    if (!pushed) {
      throwErr('לא הצלחנו לשמור את ההזמנה בענן. בדקו את החיבור לאינטרנט ולחצו על "נסה שוב".', 503);
    }

    return {
      id: orderId,
      customer_id: matchedCustomer.id,
      user_id: matchedCustomer.id,
      friday_date,
      recipient_name: matchedCustomer.name || recipient_name,
      phone,
      pricing_mode: pricing.mode,
      total_amount,
      status: 'pending',
      sentChannel: sentChannelVal,
      items: resultItems,
      business_name: db.settings.business_name || 'דוכן שישי תימני',
      admin_whatsapp_phone: ORDERS_WHATSAPP_LOCAL_PHONE,
      whatsapp_footer: db.settings.whatsapp_footer || 'שבת שלום ומבורכת! 🕯️',
    } as T;
  }

  // --- AUTH ---
  if (path === '/api/auth/login' && method === 'POST') {
    throwErr('התחברות למערכת מתבצעת באמצעות Supabase Auth בלבד', 403);
  }

  if (path === '/api/auth/signup' && method === 'POST') {
    throwErr('הרשמה עצמית סגורה — פנה למנהל הראשי לפתיחת חשבון', 403);
  }

  if (path === '/api/auth/logout' && method === 'POST') {
    safeRemoveItem(SESSION_KEY);
    safeRemoveItem(SESSION_ROLE_KEY);
    try {
      window.sessionStorage.removeItem(IMPERSONATE_UID_SESSION_KEY);
      window.sessionStorage.removeItem('fsm_impersonated_user');
    } catch {
      // ignore
    }
    return { ok: true } as T;
  }

  const realMe = getRealSessionUser(db);
  if (!realMe || realMe.role === 'customer') {
    if (realMe?.role === 'customer') {
      safeRemoveItem(SESSION_KEY);
      safeRemoveItem(SESSION_ROLE_KEY);
    }
    throwErr('נדרשת התחברות למערכת', 401);
  }

  if (path === '/api/auth/me' && method === 'GET') {
    safeSetItem(SESSION_ROLE_KEY, realMe.role);
    return { user: sanitizeUser(realMe) } as T;
  }

  const me = getSessionUser(db) || realMe;

  // החלפת סיסמת חובה בכניסה ראשונה (עבור משתמשים קבועים)
  if (path === '/api/auth/change-password' && method === 'POST') {
    const newPassword = String(body.newPassword || '').trim();
    const confirmPassword = String(body.confirmPassword || '').trim();
    if (newPassword.length < 4) {
      throwErr('הסיסמה החדשה חייבת להכיל לפחות 4 תווים או ספרות', 400);
    }
    if (newPassword === DEFAULT_TEMP_PASSWORD) {
      throwErr(`אסור לבחור שוב את סיסמת ברירת המחדל (${DEFAULT_TEMP_PASSWORD})`, 400);
    }
    if (newPassword !== confirmPassword) {
      throwErr('הסיסמאות שהוזנו אינן תואמות', 400);
    }

    const prevRawDb = safeGetItem(STORAGE_KEY);
    me.password = newPassword;
    me.mustChangePassword = false;
    saveDb(db, false);
    const pushed = await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(
      () => false
    );
    if (!pushed) {
      if (prevRawDb) {
        safeSetItem(STORAGE_KEY, prevRawDb);
        invalidateLocalDbCache();
      }
      throwErr('שגיאה בשמירת הסיסמה החדשה בענן Supabase. נסה שוב.', 503);
    }
    return { ok: true, user: sanitizeUser(me) } as T;
  }

  const isOperator = me.role === 'admin' || me.role === 'staff';
  const requireAdmin = () => {
    if (!isOperator) throwErr('אין לך הרשאה לביצוע פעולה זו', 403);
  };
  const requireSuperAdmin = () => {
    if (me.role !== 'admin') throwErr('פעולה זו מותרת למנהל ראשי בלבד', 403);
  };

  // --- SETTINGS ---
  if (path === '/api/settings' && method === 'GET') {
    return { settings: db.settings } as T;
  }
  if (path === '/api/settings/bakery-profile' && method === 'PUT') {
    requireAdmin();
    const bp = body && typeof body === 'object' ? body : {};
    db.settings = {
      ...db.settings,
      bakeryProfile: {
        bakeryName: String(bp.bakeryName ?? db.settings.bakeryProfile?.bakeryName ?? '').trim(),
        contactName: String(bp.contactName ?? db.settings.bakeryProfile?.contactName ?? '').trim(),
        phone: String(bp.phone ?? db.settings.bakeryProfile?.phone ?? '').trim(),
        address: String(bp.address ?? db.settings.bakeryProfile?.address ?? '').trim(),
        paymentTerms: String(bp.paymentTerms ?? db.settings.bakeryProfile?.paymentTerms ?? '').trim(),
      },
    };
    appendActivityLog({
      actorId: me.id,
      actorName: me.name,
      actorRole: me.role,
      action: 'עדכון פרופיל מאפייה',
      targetLabel: db.settings.bakeryProfile?.bakeryName || 'מאפייה',
    }, false);
    saveDb(db, false);
    await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
    return { settings: db.settings, bakeryProfile: db.settings.bakeryProfile } as T;
  }

  if (path === '/api/settings/bakery-invoice' && method === 'PUT') {
    requireAdmin();
    const fri = String(body.friday_date || '').slice(0, 10);
    if (!fri) throwErr('תאריך שישי חסר', 400);
    const inv = String(body.invoice_number || '').trim();
    const nextMap = { ...(db.settings.bakeryInvoices || {}) };
    if (inv) nextMap[fri] = inv;
    else delete nextMap[fri];
    db.settings = { ...db.settings, bakeryInvoices: nextMap };
    saveDb(db, false);
    await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
    return { ok: true, bakeryInvoices: nextMap } as T;
  }

  if (path === '/api/settings' && method === 'PUT') {
    requireSuperAdmin();
    const incomingBp = body.bakeryProfile && typeof body.bakeryProfile === 'object' ? body.bakeryProfile as Record<string, unknown> : null;
    const nextSellerWa =
      body.seller_whatsapp_phone !== undefined
        ? String(body.seller_whatsapp_phone || '').trim()
        : body.admin_whatsapp_phone !== undefined
        ? String(body.admin_whatsapp_phone || '').trim()
        : String(db.settings.seller_whatsapp_phone || db.settings.admin_whatsapp_phone || '').trim();
    db.settings = {
      ...db.settings,
      business_name: String(body.business_name ?? db.settings.business_name ?? 'דוכן שישי תימני').trim(),
      ...(body.business_address !== undefined
        ? { business_address: String(body.business_address || '').trim() }
        : {}),
      ...(body.pickup_hours !== undefined
        ? { pickup_hours: String(body.pickup_hours || '').trim() }
        : {}),
      admin_whatsapp_phone: nextSellerWa,
      seller_whatsapp_phone: nextSellerWa,
      ...(Array.isArray(body.enabled_payment_methods)
        ? { enabled_payment_methods: body.enabled_payment_methods }
        : {}),
      default_delivery_fee: Math.max(0, Number(body.default_delivery_fee ?? db.settings.default_delivery_fee ?? 0)),
      ...(body.free_delivery_threshold !== undefined
        ? { free_delivery_threshold: Math.max(0, Number(body.free_delivery_threshold) || 0) }
        : {}),
      whatsapp_footer: String(body.whatsapp_footer ?? db.settings.whatsapp_footer ?? '').trim(),
      ...(incomingBp
        ? {
            bakeryProfile: {
              bakeryName: String(incomingBp.bakeryName ?? '').trim(),
              contactName: String(incomingBp.contactName ?? '').trim(),
              phone: String(incomingBp.phone ?? '').trim(),
              address: String(incomingBp.address ?? '').trim(),
              paymentTerms: String(incomingBp.paymentTerms ?? '').trim(),
            },
          }
        : {}),
    };
    appendActivityLog({
      actorId: me.id,
      actorName: me.name,
      actorRole: me.role,
      action: 'עדכון הגדרות עסק',
      targetLabel: db.settings.business_name,
    }, false);
    saveDb(db, false);
    await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
    return { settings: db.settings } as T;
  }

  // --- PRODUCTS ---
  if (path === '/api/products' && method === 'GET') {
    const sorted = sortProducts(db.products);
    if (isOperator) return { products: sorted } as T;
    const active = sorted.filter((p) => p.is_active);
    if (me.role === 'supplier') {
      const customMap = me.custom_prices || {};
      return {
        products: active.map((p) => {
          const customVal = customMap[p.id];
          const effectiveVendorPrice =
            customVal !== undefined && !Number.isNaN(Number(customVal)) && Number(customVal) >= 0
              ? Number(customVal)
              : Number(p.supplier_price) > 0
              ? Number(p.supplier_price)
              : Number(p.customer_price) || 0;
          return {
            id: p.id,
            sku: p.sku || `PRD-${p.id}`,
            name: p.name,
            sale_format: p.sale_format || 'unit',
            base_product_id: p.base_product_id ?? null,
            units_per_pack: p.units_per_pack ?? 1,
            supplier_price: effectiveVendorPrice,
            image_url: p.image_url || null,
            sort_order: p.sort_order ?? p.id,
            is_active: true,
          };
        }),
      } as T;
    }
    return {
      products: active.map((p) => ({
        id: p.id,
        sku: p.sku || `PRD-${p.id}`,
        name: p.name,
        sale_format: p.sale_format || 'unit',
        base_product_id: p.base_product_id ?? null,
        units_per_pack: p.units_per_pack ?? 1,
        preorder_price: p.preorder_price,
        customer_price: p.customer_price,
        image_url: p.image_url || null,
        sort_order: p.sort_order ?? p.id,
        is_active: true,
      })),
    } as T;
  }

  if (path === '/api/products/reorder' && method === 'PUT') {
    requireAdmin();
    const orderedIds = Array.isArray(body.ordered_ids)
      ? body.ordered_ids.map((v: unknown) => Number(v)).filter((n: number) => Number.isInteger(n) && n > 0)
      : [];
    if (orderedIds.length === 0) throwErr('יש לספק רשימת מוצרים לסידור', 400);
    const byId = new Map(db.products.map((p) => [p.id, p]));
    orderedIds.forEach((pid: number, idx: number) => {
      const p = byId.get(pid);
      if (p) p.sort_order = idx + 1;
    });
    saveDb(db);
    return { ok: true, products: sortProducts(db.products) } as T;
  }

  if (path === '/api/products' && method === 'POST') {
    requireAdmin();
    const name = String(body.name || '').trim();
    if (!name) throwErr('יש להזין שם מוצר', 400);
    if (db.products.some((p) => p.name.trim() === name)) {
      throwErr('מוצר בשם זה כבר קיים במחירון', 409);
    }
    const effective_date = String(body.effective_date || getIsraelTodayISO()).slice(0, 10);
    const nextUniqueId = Math.max(
      Number(db.nextIds.products) || 1,
      db.products.reduce((m, p) => Math.max(m, Number(p.id) || 0), 0) + 1
    );
    db.nextIds.products = nextUniqueId + 1;
    const rawSku = String(body.sku || '').trim().toUpperCase();
    const sku = rawSku || `PRD-${nextUniqueId}`;
    if (rawSku && db.products.some((p) => (p.sku || '').toUpperCase() === rawSku)) {
      throwErr(`מזהה מוצר (SKU) "${rawSku}" כבר קיים במערכת`, 409);
    }
    const sale_format: SaleFormat =
      body.sale_format === 'pack' || body.sale_format === 'tray' ? body.sale_format : 'unit';
    const rawBaseId = body.base_product_id ? Number(body.base_product_id) : null;
    const baseProdForCheck = rawBaseId ? db.products.find((p) => p.id === rawBaseId) : null;
    if (sale_format === 'tray' && !isTrayAllowedForProduct(name, baseProdForCheck?.name)) {
      throwErr("תצורת \"מגש\" קיימת רק עבור ג'חנון", 400);
    }
    const base_product_id =
      sale_format !== 'unit' && rawBaseId && db.products.some((p) => p.id === rawBaseId)
        ? rawBaseId
        : null;
    const units_per_pack =
      sale_format === 'unit' ? 1 : Math.max(1, Math.round(Number(body.units_per_pack) || 1));
    const cost_price = Math.max(0, Number(body.cost_price || 0));
    const supplier_price = Math.max(0, Number(body.supplier_price || 0));
    const customer_price = Math.max(0, Number(body.customer_price ?? body.preorder_price ?? 0));
    const preorder_price = Math.max(0, Number(body.preorder_price ?? customer_price));
    const subsidized_price =
      body.subsidized_price !== undefined
        ? Math.max(0, Number(body.subsidized_price || 0))
        : cost_price;
    const waste_percentage =
      body.waste_percentage !== undefined
        ? Math.max(0, Math.min(100, Math.round(Number(body.waste_percentage) || 0)))
        : getDefaultWastePercentage(name);
    const nextSortOrder = db.products.reduce((m, p) => Math.max(m, Number(p.sort_order ?? p.id) || 0), 0) + 1;
    const prod: AdminProduct = {
      id: nextUniqueId,
      sku,
      name,
      sale_format,
      base_product_id,
      units_per_pack,
      cost_price,
      supplier_price,
      preorder_price,
      subsidized_price,
      customer_price,
      waste_percentage,
      image_url: body.image_url ? String(body.image_url).trim() : null,
      sort_order: nextSortOrder,
      is_active: body.is_active !== undefined ? Boolean(body.is_active) : true,
    };
    db.products.push(prod);
    db.product_price_history!.push({
      id: db.nextIds.price_history!++,
      product_id: prod.id,
      effective_date,
      cost_price: prod.cost_price,
      supplier_price: prod.supplier_price,
      preorder_price: prod.preorder_price,
      subsidized_price: prod.subsidized_price,
      customer_price: prod.customer_price,
      created_at: getIsraelTodayISO(),
    });
    appendActivityLog(
      {
        actorId: me.id,
        actorName: me.name,
        actorRole: me.role,
        action: 'הוספת מוצר למחירון',
        targetLabel: `${prod.name} (${prod.sku})`,
      },
      false
    );
    saveDb(db, false);
    await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
    return { product: prod } as T;
  }

  const prodMatch = path.match(/^\/api\/products\/(\d+)(\/toggle|\/history)?$/);
  if (prodMatch) {
    requireAdmin();
    const pid = Number(prodMatch[1]);
    const prod = db.products.find((p) => p.id === pid);
    if (!prod) throwErr('המוצר לא נמצא', 404);
    if (prodMatch[2] === '/history' && method === 'GET') {
      const history = db.product_price_history!
        .filter((h) => h.product_id === pid)
        .sort((a, b) => b.effective_date.localeCompare(a.effective_date) || b.id - a.id);
      return { history } as T;
    }
    if (prodMatch[2] === '/toggle' && method === 'PATCH') {
      prod.is_active = !prod.is_active;
      saveDb(db, false);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      return { product: prod } as T;
    }
    if (method === 'PUT') {
      const today = getIsraelTodayISO();
      const effective_date = String(body.effective_date || today).slice(0, 10);
      const nextCost = body.cost_price !== undefined ? Math.max(0, Number(body.cost_price)) : prod.cost_price;
      const nextSup = body.supplier_price !== undefined ? Math.max(0, Number(body.supplier_price)) : prod.supplier_price;
      const nextCust = body.customer_price !== undefined ? Math.max(0, Number(body.customer_price)) : prod.customer_price;
      const nextPre = body.preorder_price !== undefined ? Math.max(0, Number(body.preorder_price)) : prod.preorder_price;
      const nextSub =
        body.subsidized_price !== undefined
          ? Math.max(0, Number(body.subsidized_price))
          : prod.subsidized_price ?? prod.cost_price;
      const pricesChanged =
        nextCost !== prod.cost_price ||
        nextSup !== prod.supplier_price ||
        nextPre !== prod.preorder_price ||
        nextSub !== (prod.subsidized_price ?? prod.cost_price) ||
        nextCust !== prod.customer_price;

      if (pricesChanged) {
        const existingHist = db.product_price_history!.find(
          (h) => h.product_id === pid && h.effective_date === effective_date
        );
        if (existingHist) {
          existingHist.cost_price = nextCost;
          existingHist.supplier_price = nextSup;
          existingHist.preorder_price = nextPre;
          existingHist.subsidized_price = nextSub;
          existingHist.customer_price = nextCust;
        } else {
          db.product_price_history!.push({
            id: db.nextIds.price_history!++,
            product_id: pid,
            effective_date,
            cost_price: nextCost,
            supplier_price: nextSup,
            preorder_price: nextPre,
            subsidized_price: nextSub,
            customer_price: nextCust,
            created_at: today,
          });
        }
      }

      if (body.sku !== undefined) {
        const nextSku = String(body.sku).trim().toUpperCase() || `PRD-${prod.id}`;
        if (db.products.some((p) => p.id !== pid && (p.sku || '').toUpperCase() === nextSku)) {
          throwErr(`מזהה מוצר (SKU) "${nextSku}" כבר בשימוש במוצר אחר`, 409);
        }
        prod.sku = nextSku;
      }
      if (body.name !== undefined) {
        const cleanName = String(body.name).trim();
        if (!cleanName) throwErr('יש להזין שם מוצר', 400);
        if (db.products.some((p) => p.id !== pid && p.name.trim() === cleanName)) {
          throwErr('מוצר אחר בשם זה כבר קיים במחירון', 409);
        }
        prod.name = cleanName;
      }
      if (body.sale_format !== undefined) {
        prod.sale_format =
          body.sale_format === 'pack' || body.sale_format === 'tray' ? body.sale_format : 'unit';
      }
      if (body.base_product_id !== undefined || prod.sale_format === 'unit') {
        if (prod.sale_format === 'unit') {
          prod.base_product_id = null;
          prod.units_per_pack = 1;
        } else {
          const bId = body.base_product_id ? Number(body.base_product_id) : null;
          prod.base_product_id =
            bId && bId !== pid && db.products.some((p) => p.id === bId) ? bId : null;
        }
      }
      if (prod.sale_format === 'tray') {
        const baseForTray = prod.base_product_id ? db.products.find((p) => p.id === prod.base_product_id) : null;
        if (!isTrayAllowedForProduct(prod.name, baseForTray?.name)) {
          throwErr("תצורת \"מגש\" קיימת רק עבור ג'חנון", 400);
        }
      }
      if (body.units_per_pack !== undefined && prod.sale_format !== 'unit') {
        prod.units_per_pack = Math.max(1, Math.round(Number(body.units_per_pack) || 1));
      }
      if (body.image_url !== undefined) prod.image_url = String(body.image_url || '').trim() || null;
      if (body.is_active !== undefined) prod.is_active = Boolean(body.is_active);
      if (body.waste_percentage !== undefined) {
        prod.waste_percentage = Math.max(0, Math.min(100, Number(body.waste_percentage) || 0));
      }
      const applyNow = effective_date <= today || !pricesChanged;
      if (applyNow) {
        prod.cost_price = nextCost;
        prod.supplier_price = nextSup;
        prod.preorder_price = nextPre;
        prod.subsidized_price = nextSub;
        prod.customer_price = nextCust;
      }
      appendActivityLog(
        {
          actorId: me.id,
          actorName: me.name,
          actorRole: me.role,
          action: 'עדכון מוצר במחירון',
          targetLabel: `${prod.name} (${prod.sku || pid})`,
        },
        false
      );
      saveDb(db, false);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      return { product: prod, scheduled: !applyNow, effective_date } as T;
    }
    if (method === 'DELETE' && !prodMatch[2]) {
      const orderRefs = db.order_items.filter((oi) => oi.product_id === pid).length;
      if (orderRefs > 0) {
        throwErr(
          `לא ניתן למחוק את "${prod.name}" לצמיתות כי הוא מופיע ב-${orderRefs} שורות הזמנה היסטוריות. ניתן להשבית אותו כדי להסיר מהתפריט.`,
          409
        );
      }
      for (const child of db.products) {
        if (child.base_product_id === pid) child.base_product_id = null;
      }
      if (!Array.isArray(db.deleted_product_ids)) db.deleted_product_ids = [];
      if (!db.deleted_product_ids.includes(pid)) db.deleted_product_ids.push(pid);
      db.products = db.products.filter((p) => p.id !== pid);
      db.product_price_history = (db.product_price_history || []).filter((h) => h.product_id !== pid);
      db.friday_inventory = db.friday_inventory.filter((fi) => fi.product_id !== pid);
      db.waste_logs = (db.waste_logs || []).filter((w) => w.product_id !== pid);
      saveDb(db, false);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      return { ok: true } as T;
    }
  }

  // --- TEST ORDERS (הזמנת בדיקה / דמה ממצב צפה כמשתמש — מוחרגת לחלוטין מכספים ומאפייה) ---
  if (path === '/api/test-orders' && method === 'POST') {
    if (realMe.role !== 'admin') throwErr('הרשאת מנהל ראשי נדרשת ליצירת הזמנת בדיקה', 403);
    const activeProds = db.products.filter((p) => p.is_active);
    const sampleProd = activeProds[0] || db.products[0];
    if (!sampleProd) throwErr('אין מוצרים במחירון', 400);
    const fri = String(body.friday_date || getNextFridayISO()).slice(0, 10);
    const orderId = Math.max(
      Number(db.nextIds.orders) || 1,
      db.orders.reduce((m, o) => Math.max(m, Number(o.id) || 0), 0) + 1,
      ...(db.deleted_order_notices || []).map((n) => Number(n.id) || 0)
    );
    db.nextIds.orders = orderId + 1;
    const qty = Math.max(1, Number(body.quantity) || 2);
    const unitPrice = me.role === 'supplier' ? sampleProd.supplier_price : sampleProd.preorder_price;
    const total = round2(unitPrice * qty);
    db.order_items.push({
      id: db.nextIds.order_items++,
      order_id: orderId,
      product_id: sampleProd.id,
      quantity: qty,
      unit_price_snapshot: unitPrice,
      cost_price_snapshot: sampleProd.cost_price,
    });
    db.orders.push({
      id: orderId,
      user_id: me.id,
      recipient_name: `${me.name} (בדיקה)`,
      friday_date: fri,
      order_type: me.role === 'supplier' ? 'supplier' : 'customer',
      price_tier: me.role === 'supplier' ? 'supplier_price' : 'preorder_price',
      source: 'manual',
      is_test_order: true,
      delivery_fee: 0,
      credit_discount: 0,
      total_amount: total,
      paid_amount: 0,
      status: 'pending',
      notes: '🧪 הזמנת בדיקה (דמה) — לא נכנסת למאפייה, לכרטסות או ל-P&L',
      created_at: new Date().toISOString(),
      created_by: { id: realMe.id, name: realMe.name, role: realMe.role },
      updated_at: new Date().toISOString(),
    });
    saveDb(db);
    return { id: orderId, ok: true } as T;
  }

  const testDelMatch = path.match(/^\/api\/test-orders\/(\d+)\/?$/);
  if (testDelMatch && method === 'DELETE') {
    if (realMe.role !== 'admin') throwErr('הרשאת מנהל ראשי נדרשת', 403);
    const tid = Number(testDelMatch[1]);
    const target = db.orders.find((o) => Number(o.id) === tid);
    if (!target || !target.is_test_order) throwErr('הזמנת הבדיקה לא נמצאה', 404);
    db.orders = db.orders.filter((o) => Number(o.id) !== tid);
    db.order_items = db.order_items.filter((it) => Number(it.order_id) !== tid);
    if (!db.deleted_order_notices) db.deleted_order_notices = [];
    if (!db.deleted_order_notices.some((n) => Number(n.id) === tid)) {
      db.deleted_order_notices.push({
        id: tid,
        user_id: target.user_id,
        recipient_name: target.recipient_name,
        friday_date: target.friday_date,
        cancelled_by: 'vendor',
        deleted_at: new Date().toISOString(),
      });
    }
    saveDb(db, false);
    await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
    return { ok: true } as T;
  }

  // --- ORDERS ---
  const prodMap = new Map(db.products.map((p) => [p.id, p]));
  const userMap = new Map(db.users.map((u) => [u.id, u]));

  const hydrateOrder = (o: StoredOrder): Order => {
    const items: OrderItem[] = db.order_items
      .filter((it) => it.order_id === o.id)
      .map((it) => ({
        ...it,
        product_name: prodMap.get(it.product_id)?.name || `מוצר #${it.product_id}`,
        cost_price_snapshot: isOperator ? it.cost_price_snapshot : 0,
      }));
    const itemsSum = round2(
      items.reduce((s, it) => s + (Number(it.unit_price_snapshot) || 0) * (Number(it.quantity) || 0), 0)
    );
    const effectiveTotal =
      o.status === 'cancelled' || o.order_type === 'charity'
        ? 0
        : Number(o.total_amount) > 0
        ? Number(o.total_amount)
        : itemsSum;
    const estimated_cost =
      isOperator
        ? round2(items.reduce((s, it) => s + it.quantity * (it.cost_price_snapshot ?? 0), 0))
        : undefined;
    const inferredSource: 'manual' | 'auto' =
      o.source ||
      (o.recurring_template_id ||
      String(o.notes || '').includes('הזמנה קבועה') ||
      (!o.created_by && (o.order_type === 'customer' || !o.order_type))
        ? 'auto'
        : 'manual');

    const linkedDirUser = o.user_id ? userMap.get(o.user_id) || null : null;
    const resolvedRecipientName =
      linkedDirUser && (o.order_type === 'customer' || !o.order_type || o.order_type === 'supplier')
        ? linkedDirUser.name
        : o.recipient_name;

    return {
      ...o,
      recipient_name: resolvedRecipientName,
      order_type: o.order_type || 'customer',
      source: inferredSource,
      recurring_template_id: o.recurring_template_id || null,
      friday_date: o.friday_date || getActiveWeekRange().fridayDate,
      total_amount: effectiveTotal,
      user_name: linkedDirUser?.name || null,
      user_phone: linkedDirUser?.phone || null,
      items,
      ...(isOperator ? { estimated_cost } : {}),
      ...(me.role === 'admin'
        ? { created_by: o.created_by || null, updated_by: o.updated_by || null, updated_at: o.updated_at || null }
        : { created_by: null, updated_by: null, updated_at: null }),
    };
  };

  if (path === '/api/orders' && method === 'GET') {
    let list = [...db.orders];
    if (!isOperator) {
      list = list.filter((o) => o.user_id === me.id);
    } else if (q.get('user_id')) {
      list = list.filter((o) => o.user_id === Number(q.get('user_id')));
    }
    const targetFriday = q.get('friday_date');
    if (targetFriday) {
      const activeFriday = getActiveWeekRange().fridayDate;
      list = list.filter((o) =>
        targetFriday === activeFriday
          ? !o.friday_date || o.friday_date === targetFriday
          : o.friday_date === targetFriday
      );
    }
    if (q.get('order_type') && isOperator) {
      list = list.filter((o) => (o.order_type || 'customer') === q.get('order_type'));
    }
    const statusParam = q.get('status');
    const includeDeleted = q.get('include_deleted') === 'true';
    if (statusParam) {
      list = list.filter((o) => o.status === statusParam);
    } else if (!includeDeleted) {
      // הסתרת הזמנות שבסל המחזור ("הזמנות שנמחקו") מרשימת ההזמנות הרגילות
      list = list.filter((o) => o.status !== 'deleted_by_vendor');
    }
    list.sort((a, b) => (b.friday_date || '').localeCompare(a.friday_date || '') || b.id - a.id);
    return { orders: list.map(hydrateOrder) } as T;
  }

  if (path === '/api/orders/special-price-history' && method === 'GET') {
    requireAdmin();
    const targetProductId = q.get('product_id') ? Number(q.get('product_id')) : null;
    const targetQuantity = q.get('quantity') ? Math.max(1, Number(q.get('quantity')) || 1) : null;
    const targetProd = targetProductId ? prodMap.get(targetProductId) : null;
    const targetBaseId = targetProd?.base_product_id || targetProductId;
    const targetUnitsPerItem = targetProd?.base_product_id ? Math.max(1, Number(targetProd.units_per_pack) || 1) : 1;
    const targetTotalUnits = targetQuantity ? targetQuantity * targetUnitsPerItem : null;

    const specialOrders = db.orders.filter(
      (o) =>
        o.order_type === 'special' &&
        o.status !== 'cancelled' &&
        o.status !== 'deleted_by_vendor'
    );
    const specialOrderMap = new Map(specialOrders.map((o) => [o.id, o]));
    const matches: SpecialSaleHistorySuggestion[] = [];

    for (const oi of db.order_items) {
      const ord = specialOrderMap.get(oi.order_id);
      if (!ord || oi.quantity <= 0) continue;
      const itemProd = prodMap.get(oi.product_id);
      const itemBaseId = itemProd?.base_product_id || oi.product_id;

      if (targetProductId) {
        if (oi.product_id !== targetProductId && itemBaseId !== targetBaseId) continue;
      }

      const itemUnitsPerPack = itemProd?.base_product_id ? Math.max(1, Number(itemProd.units_per_pack) || 1) : 1;
      const itemTotalUnits = oi.quantity * itemUnitsPerPack;
      const effectiveUnitPerSingle = oi.unit_price_snapshot / itemUnitsPerPack;
      const normalizedUnitPrice =
        targetProductId && oi.product_id !== targetProductId
          ? round2(effectiveUnitPerSingle * targetUnitsPerItem)
          : round2(oi.unit_price_snapshot);

      let similarityScore = 100;
      if (targetTotalUnits && targetTotalUnits > 0) {
        const ratioDiff = Math.abs(itemTotalUnits - targetTotalUnits) / Math.max(itemTotalUnits, targetTotalUnits);
        similarityScore = Math.max(0, Math.round((1 - ratioDiff) * 100));
        if (oi.product_id === targetProductId) similarityScore += 10;
      }

      matches.push({
        order_id: ord.id,
        friday_date: ord.friday_date,
        recipient_name: ord.recipient_name,
        event_label: ord.special_event_label || 'מכירה מיוחדת',
        product_id: oi.product_id,
        product_name: itemProd?.name || `מוצר #${oi.product_id}`,
        quantity: oi.quantity,
        unit_price: normalizedUnitPrice,
        total_line_price: round2(oi.quantity * oi.unit_price_snapshot),
        order_discount_percent: ord.discount_percent || 0,
        order_fixed_discount: ord.fixed_discount || 0,
        similarity_score: similarityScore,
      });
    }

    matches.sort(
      (a, b) =>
        b.similarity_score - a.similarity_score ||
        (b.friday_date || '').localeCompare(a.friday_date || '') ||
        b.order_id - a.order_id
    );

    const best = matches[0] || null;
    const recommended_unit_price = best ? best.unit_price : null;
    const recommended_total =
      recommended_unit_price !== null && targetQuantity
        ? round2(recommended_unit_price * targetQuantity)
        : null;

    return {
      matches: matches.slice(0, 12),
      recommended_unit_price,
      recommended_total,
    } as T;
  }

  if (path === '/api/orders' && method === 'POST') {
    const delivery_date = body.delivery_date ? String(body.delivery_date).slice(0, 10) : null;
    const friday_date = delivery_date
      ? resolveAccountingFriday(delivery_date)
      : String(body.friday_date || getActiveWeekRange().fridayDate).slice(0, 10);
    const recurringTplId = body.recurring_template_id ? String(body.recurring_template_id).trim() : null;
    if (recurringTplId) {
      const existingRecurring = db.orders.find(
        (o) =>
          o.friday_date === friday_date &&
          o.recurring_template_id === recurringTplId &&
          o.status !== 'cancelled' &&
          o.status !== 'deleted_by_vendor'
      );
      if (existingRecurring) {
        return { id: existingRecurring.id, total_amount: existingRecurring.total_amount, duplicateSkipped: true } as T;
      }
    }
    const itemsInput = (Array.isArray(body.items) ? body.items : []) as Array<{
      product_id: number;
      quantity: number;
      unit_price?: number;
      subsidy_amount_per_unit?: number;
    }>;
    const validItems = itemsInput.filter((i) => i.product_id && i.quantity > 0);
    if (!validItems.length) throwErr('יש לבחור לפחות מוצר אחד', 400);

    let order_type: OrderType = 'customer';
    let user_id: number | null = null;
    let recipient_name = '';
    let delivery_fee = 0;
    let fixed_discount = 0;
    let paid_amount = 0;
    let payment_method: PaymentMethod = 'cash';
    let tier: 'supplier_price' | 'preorder_price' | 'customer_price' | 'charity' = 'preorder_price';

    if (me.role === 'supplier') {
      order_type = 'supplier';
      user_id = me.id;
      recipient_name = me.name;
      tier = 'supplier_price';
    } else if (me.role === 'customer') {
      order_type = 'customer';
      user_id = me.id;
      recipient_name = String(body.recipient_name || me.name || '').trim();
      if (!recipient_name) throwErr('יש להזין שם מקבל ההזמנה', 400);
      tier = isBeforePreorderCutoff(friday_date) ? 'preorder_price' : 'customer_price';
    } else {
      const wantsAdminOverrides =
        Number(body.delivery_fee || 0) > 0 ||
        Number(body.discount_percent || 0) > 0 ||
        Number(body.fixed_discount || 0) > 0 ||
        Number(body.credit_discount || 0) > 0 ||
        Boolean(body.include_vat) ||
        validItems.some(
          (it: { unit_price?: unknown }) => it.unit_price !== undefined && it.unit_price !== null
        );
      if (wantsAdminOverrides && me.role !== 'admin') {
        throwErr('הגדרות תמחור, הנחות ודריסת מחיר מותרות למנהל ראשי בלבד', 403);
      }
      order_type =
        body.order_type === 'supplier' || body.order_type === 'charity' || body.order_type === 'special'
          ? body.order_type
          : 'customer';
      user_id = body.user_id ? Number(body.user_id) : null;
      const subEntId =
        order_type === 'charity' && body.subsidized_entity_id ? Number(body.subsidized_entity_id) : null;
      const matchedEnt = subEntId
        ? db.subsidized_entities?.find((e) => e.id === subEntId)
        : order_type === 'charity' && body.recipient_name
        ? db.subsidized_entities?.find((e) => e.name === String(body.recipient_name).trim())
        : undefined;
      recipient_name = String(
        body.recipient_name || matchedEnt?.name || (user_id ? userMap.get(user_id)?.name : '') || ''
      ).trim();
      if (!recipient_name) throwErr('יש להזין שם מקבל ההזמנה', 400);
      delivery_fee = order_type === 'charity' ? 0 : Math.max(0, Number(body.delivery_fee || 0));
      fixed_discount =
        order_type === 'charity'
          ? 0
          : Math.max(0, Number(body.fixed_discount !== undefined ? body.fixed_discount : body.credit_discount || 0));
      paid_amount = order_type === 'charity' ? 0 : Math.max(0, Number(body.paid_amount || 0));
      payment_method = normalizePM(body.payment_method, 'cash');
      tier =
        order_type === 'charity'
          ? 'charity'
          : order_type === 'supplier'
          ? 'supplier_price'
          : body.price_tier === 'customer_price'
          ? 'customer_price'
          : 'preorder_price';
      (body as Record<string, unknown>).__resolvedSubEntId = matchedEnt?.id ?? subEntId ?? null;
    }

    let subtotal = 0;
    const maxOrderNumber = Math.max(
      0,
      ...db.orders.map((o) => Number(o.id) || 0),
      ...(db.deleted_order_notices || []).map((n) => Number(n.id) || 0)
    );
    const orderId = Math.max(Number(db.nextIds.orders) || 1, maxOrderNumber + 1);
    db.nextIds.orders = orderId + 1;
    const userCustomPrices = user_id ? userMap.get(user_id)?.custom_prices || {} : {};
    const discountPercent =
      order_type === 'charity'
        ? 0
        : isOperator
        ? Math.max(0, Math.min(100, Number(body.discount_percent || 0)))
        : Number(me.discount_percent || 0);
    const includeVat = order_type === 'charity' ? false : Boolean(body.include_vat);

    for (const it of validItems) {
      const p = prodMap.get(Number(it.product_id));
      if (!p) throwErr('מוצר לא נמצא', 400);
      const hist = (db.product_price_history || [])
        .filter((h) => h.product_id === p.id && h.effective_date <= friday_date)
        .sort((a, b) => b.effective_date.localeCompare(a.effective_date) || b.id - a.id)[0];
      const eff = hist || p;
      const listPrice = resolveListPrice(eff, tier, userCustomPrices, p.id);
      const hasManagerLineOverride =
        me.role === 'admin' &&
        tier !== 'charity' &&
        it.unit_price !== undefined &&
        it.unit_price !== null &&
        !Number.isNaN(Number(it.unit_price)) &&
        Number(it.unit_price) >= 0;
      const unitPrice = hasManagerLineOverride ? round2(Number(it.unit_price)) : listPrice;
      const subsidyPerUnit =
        tier === 'charity'
          ? it.subsidy_amount_per_unit !== undefined && !Number.isNaN(Number(it.subsidy_amount_per_unit))
            ? Math.max(0, round2(Number(it.subsidy_amount_per_unit)))
            : eff.cost_price
          : undefined;
      subtotal += unitPrice * it.quantity;
      db.order_items.push({
        id: db.nextIds.order_items++,
        order_id: orderId,
        product_id: p.id,
        quantity: it.quantity,
        unit_price_snapshot: unitPrice,
        list_price_snapshot: listPrice,
        cost_price_snapshot: eff.cost_price,
        ...(subsidyPerUnit !== undefined ? { subsidy_amount_per_unit: subsidyPerUnit } : {}),
      });
    }

    const totalSubsidyAmount =
      order_type === 'charity'
        ? round2(
            db.order_items
              .filter((oi) => oi.order_id === orderId)
              .reduce((s, oi) => s + oi.quantity * (oi.subsidy_amount_per_unit ?? oi.cost_price_snapshot), 0)
          )
        : undefined;

    const pctDisc = discountPercent > 0 ? round2((subtotal * discountPercent) / 100) : 0;
    const finalDiscount = order_type === 'charity' ? 0 : round2(fixed_discount + pctDisc);
    const preVat = order_type === 'charity' ? 0 : Math.max(0, round2(subtotal + delivery_fee - finalDiscount));
    const vat_amount = includeVat ? round2(preVat * 0.18) : 0;
    const total_amount = order_type === 'charity' ? 0 : round2(preVat + vat_amount);
    const specialEventLabel =
      order_type === 'special' ? String(body.special_event_label || '').trim() || 'אירוע / בית כנסת' : null;
    const managerDiscountNote =
      order_type !== 'charity' && body.manager_discount_note
        ? String(body.manager_discount_note).trim()
        : '';
    const resolvedPayerId = body.payer_id ? Number(body.payer_id) : null;
    const isDirectOrderChannel = body.sent_channel === 'direct' || body.sentChannel === 'direct';
    const resolvedStatus: OrderStatus =
      !isDirectOrderChannel && body.status === 'awaiting_approval' ? 'awaiting_approval' : 'pending';
    const isTestOrder = Boolean(body.is_test_order);
    const linkedCustomerUid = user_id ? userMap.get(user_id)?.uid || null : null;
    db.orders.push({
      id: orderId,
      uid: generateUniqueId('ord'),
      display_code: buildOrderDisplayCode(orderId),
      user_id,
      ...(linkedCustomerUid ? { customer_uid: linkedCustomerUid } : {}),
      subsidized_entity_id:
        order_type === 'charity'
          ? ((body as Record<string, unknown>).__resolvedSubEntId as number | null) ?? null
          : null,
      recipient_name,
      friday_date,
      ...(delivery_date ? { delivery_date } : {}),
      order_type,
      price_tier: tier,
      special_event_label: specialEventLabel,
      source: body.source === 'auto' || me.role === 'supplier' ? 'auto' : 'manual',
      ...(isDirectOrderChannel ? { sentChannel: 'direct' as const } : {}),
      recurring_template_id: recurringTplId,
      ...(body.bundle_id !== undefined ? { bundle_id: body.bundle_id ? String(body.bundle_id).trim() : null } : {}),
      ...(body.bundle_name !== undefined ? { bundle_name: body.bundle_name ? String(body.bundle_name).trim() : null } : {}),
      ...(body.allow_late_override !== undefined ? { allow_late_override: Boolean(body.allow_late_override) } : {}),
      ...(body.payer_id !== undefined ? { payer_id: resolvedPayerId } : {}),
      ...(body.payer_name !== undefined ? { payer_name: String(body.payer_name || '').trim() || null } : {}),
      ...(isTestOrder ? { is_test_order: true } : {}),
      ...(body.payment_proof_image ? { payment_proof_image: String(body.payment_proof_image) } : {}),
      ...(body.payment_reference ? { payment_reference: String(body.payment_reference).trim() } : {}),
      ...(body.included_in_stall_closing
        ? {
            included_in_stall_closing: true,
            stall_closing_date: String(body.stall_closing_date || friday_date).slice(0, 10),
          }
        : {}),
      delivery_fee,
      credit_discount: finalDiscount,
      fixed_discount,
      discount_percent: discountPercent,
      manager_discount_note: managerDiscountNote,
      ...(totalSubsidyAmount !== undefined ? { total_subsidy_amount: totalSubsidyAmount } : {}),
      include_vat: includeVat,
      vat_amount,
      total_amount,
      paid_amount,
      status: resolvedStatus,
      notes: String(body.notes || '').trim(),
      created_at: new Date().toISOString(),
      created_by: { id: me.id, name: me.name, role: me.role },
      updated_by: { id: me.id, name: me.name, role: me.role },
      updated_at: new Date().toISOString(),
    });
    appendActivityLog({
      actorId: me.id,
      actorName: me.name,
      actorRole: me.role,
      action: isTestOrder ? 'יצירת הזמנת בדיקה (דמה)' : order_type === 'special' ? 'יצירת מכירה מיוחדת' : 'יצירת הזמנה',
      targetLabel: `הזמנה #${orderId} — ${recipient_name}`,
      details: isTestOrder ? 'בדיקה / דמה' : order_type === 'charity' ? 'מסובסד' : `₪${total_amount}`,
    }, false);

    if (!isTestOrder && resolvedStatus !== 'awaiting_approval' && order_type !== 'charity') {
      const chargeTargetId = resolvedPayerId || user_id;
      if (chargeTargetId) {
        const u = userMap.get(chargeTargetId);
        if (u) u.balance = round2(u.balance - (total_amount - paid_amount));
      }
    }
    if (paid_amount > 0) {
      const incClosing = Boolean(body.included_in_stall_closing);
      const closingDt = incClosing
        ? String(body.stall_closing_date || friday_date || '').slice(0, 10) || null
        : null;
      upsertTransactionSafe(
        db,
        {
          uid: generateUniqueId('pay'),
          date: getIsraelTodayISO(),
          friday_date,
          type: 'income',
          category:
            order_type === 'supplier'
              ? 'תשלום הזמנת ספק'
              : order_type === 'special'
              ? 'תשלום מכירה מיוחדת'
              : 'תשלום הזמנת לקוח',
          payment_method,
          amount: paid_amount,
          user_id,
          ...(user_id && userMap.get(user_id)?.uid ? { customer_uid: userMap.get(user_id)!.uid } : {}),
          order_id: orderId,
          notes: `הזמנה #${orderId} — ${recipient_name}`,
          ...(body.payment_reference ? { reference: String(body.payment_reference).trim() } : {}),
          ...(body.payment_proof_image ? { payment_proof_image: String(body.payment_proof_image) } : {}),
          ...(incClosing ? { included_in_stall_closing: true, stall_closing_date: closingDt } : {}),
        },
        body.client_request_id || body.idempotency_key || `ord_init_${orderId}`
      );
    }

    saveDb(db);
    return { id: orderId, total_amount } as T;
  }

  if (path === '/api/orders/cleanup-stuck' && method === 'POST') {
    requireSuperAdmin();
    const prevRawDb = safeGetItem(STORAGE_KEY);
    await ensureInitialCloudHydration(true).catch(() => false);
    db = loadDb();
    const freshUserMap = new Map(db.users.map((u) => [u.id, u]));
    const isValidDate = (d: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(d || ''));
    const validItemOrderIds = new Set<string>();
    for (const oi of db.order_items) {
      if (Number(oi.quantity) > 0 && oi.order_id !== undefined && oi.order_id !== null) {
        validItemOrderIds.add(String(oi.order_id));
      }
    }

    const stuckOrders: StoredOrder[] = [];
    const keptOrders: StoredOrder[] = [];
    for (const o of db.orders) {
      const hasValidId = o && o.id !== undefined && o.id !== null && !Number.isNaN(Number(o.id)) && Number(o.id) > 0;
      const hasValidDate = isValidDate(o?.friday_date);
      const hasName = Boolean(String(o?.recipient_name || '').trim());
      const hasItems = hasValidId && validItemOrderIds.has(String(o.id));
      const isStuck = !hasValidId || !hasValidDate || !hasName || !hasItems;
      if (isStuck) {
        stuckOrders.push(o);
      } else {
        keptOrders.push(o);
      }
    }

    for (const ord of stuckOrders) {
      if (
        ord?.user_id &&
        ord.order_type !== 'charity' &&
        ord.status !== 'cancelled' &&
        ord.status !== 'deleted_by_vendor'
      ) {
        const u = freshUserMap.get(ord.user_id);
        if (u) u.balance = round2(u.balance + ((Number(ord.total_amount) || 0) - (Number(ord.paid_amount) || 0)));
      }
      if (ord?.id !== undefined) {
        removeImportedOrderBackup(ord.id, ord.recipient_name || '', ord.friday_date || '');
      }
    }

    const keptIds = new Set(keptOrders.map((o) => String(o.id)));
    db.orders = keptOrders;
    db.order_items = db.order_items.filter((oi) => keptIds.has(String(oi.order_id)));

    saveDb(db, false);
    const pushed = await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
    if (!pushed && prevRawDb) {
      safeSetItem(STORAGE_KEY, prevRawDb);
      invalidateLocalDbCache();
      throwErr('שגיאה בשמירת הניקוי בענן Supabase. המצב הקודם שוחזר — נסה שוב.', 503);
    }
    return { ok: true, removedCount: stuckOrders.length } as T;
  }

  const orderMatch = path.match(/^\/api\/orders\/([^/]+)$/);
  if (orderMatch) {
    if (method !== 'PUT') {
      requireAdmin();
    }
    const oidRaw = decodeURIComponent(orderMatch[1]);
    const oid = Number(oidRaw);
    let ordIndex = db.orders.findIndex((o) => o && String(o.id) === String(oidRaw));
    if (ordIndex === -1 && q.get('recipient')) {
      const rec = String(q.get('recipient') || '').trim();
      const fri = String(q.get('friday') || '').trim();
      ordIndex = db.orders.findIndex(
        (o) =>
          o &&
          String(o.recipient_name || '').trim() === rec &&
          (!fri || String(o.friday_date || '').trim() === fri)
      );
    }
    if (ordIndex === -1 && q.get('index') !== null) {
      const idx = Number(q.get('index'));
      if (Number.isInteger(idx) && idx >= 0 && idx < db.orders.length) {
        ordIndex = idx;
      }
    }
    const ord = ordIndex >= 0 ? db.orders[ordIndex] : undefined;
    if (!ord) throwErr('ההזמנה לא נמצאה', 404);
    if (method === 'PUT' && !isOperator) {
      const isOwner =
        Number(ord.user_id) === Number(me.id) || Number(ord.payer_id) === Number(me.id);
      if (!isOwner) throwErr('אין הרשאה לעריכת הזמנה זו', 403);
      if (ord.status === 'cancelled' || ord.status === 'deleted_by_vendor' || ord.status === 'delivered') {
        throwErr('לא ניתן לערוך הזמנה שכבר נמסרה או בוטלה', 400);
      }
    }

    if (method === 'PATCH') {
      if (body.status) {
        const prevStatus = ord.status;
        const nextStatus = body.status as OrderStatus;
        const wasInactive = prevStatus === 'cancelled' || prevStatus === 'deleted_by_vendor';
        const willBeInactive = nextStatus === 'cancelled' || nextStatus === 'deleted_by_vendor';
        ord.status = nextStatus;

        if (willBeInactive && !wasInactive) {
          ord.pre_cancel_total = ord.total_amount;
          ord.pre_cancel_paid = ord.paid_amount;
          ord.pre_cancel_status = prevStatus;
          ord.cancelled_by = body.cancelled_by === 'customer' ? 'customer' : 'vendor';
          ord.cancelled_at = new Date().toISOString();
          if (ord.user_id && ord.order_type !== 'charity') {
            const u = userMap.get(ord.user_id);
            if (u) u.balance = round2(u.balance + (ord.total_amount - ord.paid_amount));
          }
          ord.total_amount = 0;
          ord.paid_amount = 0;
          ord.delivery_fee = 0;
          ord.credit_discount = 0;
        } else if (wasInactive && !willBeInactive) {
          // שחזור הזמנה שבוטלה או הועברה לסל המחזור: החזרת הסכום המקורי (או חישוב מתוך הפריטים)
          const itemsTotal = round2(
            db.order_items
              .filter((it) => String(it.order_id) === String(ord.id))
              .reduce((s, it) => s + (Number(it.unit_price_snapshot) || 0) * (Number(it.quantity) || 0), 0)
          );
          const restoredTotal =
            ord.order_type === 'charity'
              ? 0
              : (Number(ord.pre_cancel_total) || 0) > 0
              ? Number(ord.pre_cancel_total)
              : itemsTotal;
          const restoredPaid = Number(ord.pre_cancel_paid) || 0;
          ord.total_amount = restoredTotal;
          ord.paid_amount = restoredPaid;
          ord.cancelled_by = null;
          ord.cancelled_at = null;
          if (ord.user_id && ord.order_type !== 'charity') {
            const u = userMap.get(ord.user_id);
            if (u) u.balance = round2(u.balance - (restoredTotal - restoredPaid));
          }
        }
      }
      if (body.notes !== undefined) ord.notes = String(body.notes);
      if (body.payment_proof_image !== undefined) {
        ord.payment_proof_image = body.payment_proof_image ? String(body.payment_proof_image) : null;
      }
      if (body.payment_reference !== undefined) {
        ord.payment_reference = body.payment_reference ? String(body.payment_reference).trim() : null;
      }
      if (body.included_in_stall_closing !== undefined) {
        const nextInc = Boolean(body.included_in_stall_closing);
        const nextCloseDt = nextInc
          ? String(body.stall_closing_date || ord.friday_date || '').slice(0, 10) || null
          : null;
        ord.included_in_stall_closing = nextInc;
        ord.stall_closing_date = nextCloseDt;
        // סנכרון הדגל גם על תנועות תשלום קיימות המקושרות להזמנה זו (כולל בהזמנה שכבר שולמה)
        for (const tx of db.transactions) {
          if (
            tx.type === 'income' &&
            (tx.order_id === ord.id ||
              (tx.user_id === ord.user_id && String(tx.notes || '').includes(`הזמנה #${oid}`)))
          ) {
            tx.included_in_stall_closing = nextInc;
            tx.stall_closing_date = nextCloseDt;
          }
        }
      }
      if (body.excludeFromAutoCreditCoverage !== undefined) {
        requireAdmin();
        const prevExclude = Boolean(ord.excludeFromAutoCreditCoverage);
        const nextExclude = Boolean(body.excludeFromAutoCreditCoverage);
        if (prevExclude !== nextExclude) {
          const flagNowIso = new Date().toISOString();
          const reason =
            String(body.exclude_reason || '').trim() ||
            (nextExclude
              ? 'החרגה מפורשת מכיסוי FIFO אוטומטי ע"י מנהל'
              : 'הסרת החרגה מכיסוי FIFO אוטומטי ע"י מנהל');
          ord.excludeFromAutoCreditCoverage = nextExclude;
          if (!Array.isArray(ord.auditLog)) ord.auditLog = [];
          ord.auditLog.push({
            id: generateUniqueId('aud'),
            orderId: ord.id,
            at: flagNowIso,
            actor: 'admin',
            actorName: `${me.name} (#${me.id})`,
            addedItems: [],
            removedItems: [],
            priceBefore: ord.total_amount,
            priceAfter: ord.total_amount,
            summary: `excludeFromAutoCreditCoverage: ${String(prevExclude)} → ${String(nextExclude)} · מנהל: ${me.name} (#${me.id}) · סיבה: ${reason}`,
          });
          appendActivityLog({
            actorId: me.id,
            actorName: me.name,
            actorRole: me.role,
            action: nextExclude ? 'הפעלת החרגה מיתרת זכות' : 'הסרת החרגה מיתרת זכות',
            targetLabel: `הזמנה #${ord.id} (${ord.recipient_name})`,
            details: `${String(prevExclude)} -> ${String(nextExclude)} · ${reason}`,
          }, false);
        }
      }
      if (body.paid_amount !== undefined) {
        const rawPaid = Number(body.paid_amount);
        if (Number.isNaN(rawPaid) || rawPaid < 0) {
          throwErr('סכום תשלום לא תקין', 400);
        }
        const nextPaid = round2(rawPaid);
        if (ord.order_type !== 'charity' && nextPaid > ord.total_amount + 0.005) {
          throwErr(`לא ניתן להזין סכום גבוה מסך הכל ההזמנה (₪${ord.total_amount.toFixed(2)})`, 400);
        }
        const pm: PaymentMethod = normalizePM(body.payment_method, 'cash');
        const editExistingPayment = Boolean(body.edit_existing_payment);

        if (!ord.is_test_order) {
          const reversedRefs = getReversedTransactionRefs(db.transactions);
          const linkedActiveTxs = db.transactions.filter((tx) => {
            if (tx.type !== 'income') return false;
            const st = String(tx.status || '').toLowerCase();
            if (st === 'pending' || st === 'refunded' || st === 'rejected' || st === 'cancelled') return false;
            if (isTransactionReversed(tx, reversedRefs)) return false;
            return (
              (tx.order_id != null && Number(tx.order_id) === ord.id) ||
              (tx.order_id == null &&
                (ord.user_id == null || tx.user_id == null || Number(tx.user_id) === Number(ord.user_id)) &&
                extractLinkedOrderIdFromTx(tx) === ord.id)
            );
          });
          const existingSum = round2(
            linkedActiveTxs.reduce((s, t) => s + (Number(t.amount) || 0), 0)
          );
          const incClosing = Boolean(
            body.included_in_stall_closing !== undefined
              ? body.included_in_stall_closing
              : ord.included_in_stall_closing
          );
          const closingDt = incClosing
            ? String(body.stall_closing_date || ord.stall_closing_date || ord.friday_date || '').slice(0, 10) || null
            : null;

          const payDateIso =
            typeof body.paymentDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.paymentDate.slice(0, 10))
              ? body.paymentDate.slice(0, 10)
              : typeof body.payment_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.payment_date.slice(0, 10))
              ? body.payment_date.slice(0, 10)
              : null;
          const todayIsraelIso = getIsraelNowDateAndTime().date;
          const cleanFriDisp =
            ord.friday_date && /^\d{4}-\d{2}-\d{2}$/.test(ord.friday_date.slice(0, 10))
              ? `${ord.friday_date.slice(8, 10)}/${ord.friday_date.slice(5, 7)}/${ord.friday_date.slice(0, 4)}`
              : '';
          const cleanOrderAllocNote = cleanFriDisp
            ? `הזמנה #${oid} · שישי ${cleanFriDisp}`
            : `הזמנה #${oid}`;

          if (nextPaid <= 0.005) {
            const unpaidNowIso = new Date().toISOString();
            const prevExcludeFlag = Boolean(ord.excludeFromAutoCreditCoverage);
            // Append-Only: תנועות תשלום מקוריות שאושרו נשמרות ללא שינוי! יוצרים תנועת היפוך נפרדת ומקושרת (עם מניעת היפוך כפול)
            let createdReversals = 0;
            for (const tx of linkedActiveTxs) {
              const revKey = `rev_tx_${tx.id}`;
              const alreadyReversed = db.transactions.some(
                (r) =>
                  r &&
                  (Number(r.reversal_of_tx_id) === Number(tx.id) ||
                    (tx.uid && r.reversal_of_tx_uid === tx.uid) ||
                    r.idempotency_key === revKey)
              );
              if (alreadyReversed) continue;
              const revTx: Transaction = {
                id: db.nextIds.transactions++,
                uid: generateUniqueId('rev'),
                idempotency_key: revKey,
                date: todayIsraelIso,
                paymentDate: todayIsraelIso,
                friday_date: tx.friday_date ?? ord.friday_date,
                type: 'income',
                is_reversal: true,
                reversal_of_tx_id: tx.id,
                reversal_of_tx_uid: tx.uid || null,
                category: 'ביטול תשלום (היפוך)',
                payment_method: tx.payment_method || pm,
                amount: -round2(Math.abs(Number(tx.amount) || 0)),
                user_id: tx.user_id ?? ord.user_id,
                ...(tx.customer_uid || ord.customer_uid
                  ? { customer_uid: tx.customer_uid || ord.customer_uid }
                  : {}),
                order_id: tx.order_id ?? ord.id,
                status: 'refunded',
                is_paid: false,
                reversed_by: `${me.name} (#${me.id})`,
                reversed_at: unpaidNowIso,
                notes: `היפוך תנועה #${tx.id} · הזמנה #${ord.id} (סומן לא שולם ע"י ${me.name})`,
              };
              db.transactions.push(revTx);
              createdReversals++;
            }
            // תנועות pending (שטרם אושרו) מסומנות כ-refunded בלי למחוק
            for (const tx of db.transactions) {
              if (
                tx &&
                tx.type === 'income' &&
                String(tx.status || '').toLowerCase() === 'pending' &&
                ((tx.order_id != null && Number(tx.order_id) === ord.id) ||
                  (tx.order_id == null &&
                    (ord.user_id == null || tx.user_id == null || Number(tx.user_id) === Number(ord.user_id)) &&
                    extractLinkedOrderIdFromTx(tx) === ord.id))
              ) {
                tx.status = 'refunded';
                tx.is_paid = false;
                tx.notes = `${tx.notes || ''} [סומן לא שולם ע"י ${me.name}]`.trim();
              }
            }
            // שימור מלא של היסטוריית אסמכתאות ודיווחי תשלום (לעולם לא מוחקים) — סימון דיווחים ממתינים כ-cleared_unpaid
            if (Array.isArray(ord.paymentSubmissions)) {
              for (const sub of ord.paymentSubmissions) {
                if (sub && sub.status === 'pending_approval') {
                  sub.status = 'cleared_unpaid';
                  sub.reviewedAt = unpaidNowIso;
                  sub.reviewedBy = me.name;
                }
              }
            }
            // החלטת מנהל מפורשת: החרגה מכיסוי FIFO אוטומטי להזמנה זו בלבד + תיעוד auditLog מלא
            ord.excludeFromAutoCreditCoverage = true;
            ord.manuallyMarkedUnpaidAt = unpaidNowIso;
            ord.manuallyMarkedUnpaidBy = me.name;
            if (!Array.isArray(ord.auditLog)) ord.auditLog = [];
            ord.auditLog.push({
              id: generateUniqueId('aud'),
              orderId: ord.id,
              at: unpaidNowIso,
              actor: 'admin',
              actorName: `${me.name} (#${me.id})`,
              addedItems: [],
              removedItems: [],
              priceBefore: ord.total_amount,
              priceAfter: ord.total_amount,
              summary: `סומן כלא שולם ע"י ${me.name} (#${me.id}) · excludeFromAutoCreditCoverage: ${String(prevExcludeFlag)} → true · תנועות היפוך שנוצרו: ${createdReversals}`,
            });
            appendActivityLog({
              actorId: me.id,
              actorName: me.name,
              actorRole: me.role,
              action: 'סימון הזמנה כלא שולם',
              targetLabel: `הזמנה #${ord.id} (${ord.recipient_name})`,
              details: `excludeFromAutoCreditCoverage: ${String(prevExcludeFlag)} -> true · היפוכים: ${createdReversals}`,
            }, false);
          } else if (linkedActiveTxs.length > 0 && (editExistingPayment || nextPaid <= existingSum + 0.005)) {
            // עריכת תשלום קיים / הפחתה: מעדכן את הרשומה הקיימת בלי ליצור כפילות ובלי לדרוס paymentDate קיים
            const primaryTx = linkedActiveTxs[linkedActiveTxs.length - 1];
            primaryTx.payment_method = pm;
            primaryTx.amount = nextPaid;
            primaryTx.order_id = ord.id;
            if (payDateIso) {
              primaryTx.paymentDate = payDateIso;
              primaryTx.date = payDateIso;
            }
            if (body.payment_reference !== undefined) {
              primaryTx.reference = String(body.payment_reference || '').trim() || undefined;
              primaryTx.payment_reference = String(body.payment_reference || '').trim() || undefined;
            }
            if (body.payment_proof_image !== undefined) {
              primaryTx.payment_proof_image = body.payment_proof_image ? String(body.payment_proof_image) : undefined;
            }
            primaryTx.included_in_stall_closing = incClosing;
            primaryTx.stall_closing_date = closingDt;
            for (const extraTx of linkedActiveTxs) {
              if (extraTx !== primaryTx) {
                extraTx.status = 'refunded';
                extraTx.is_paid = false;
              }
            }
          } else if (nextPaid > existingSum + 0.005) {
            const deltaAmt = round2(nextPaid - existingSum);
            const effectivePayDate = payDateIso || todayIsraelIso;
            upsertTransactionSafe(
              db,
              {
                uid: generateUniqueId('pay'),
                date: effectivePayDate,
                paymentDate: effectivePayDate,
                friday_date: ord.friday_date,
                type: 'income',
                category: ord.order_type === 'supplier' ? 'תשלום הזמנת ספק' : 'תשלום הזמנת לקוח',
                payment_method: pm,
                amount: deltaAmt,
                user_id: ord.user_id,
                ...(ord.customer_uid ? { customer_uid: ord.customer_uid } : {}),
                order_id: ord.id,
                notes: cleanOrderAllocNote,
                ...(body.payment_reference ? { reference: String(body.payment_reference).trim() } : {}),
                ...(body.payment_proof_image ? { payment_proof_image: String(body.payment_proof_image) } : {}),
                ...(incClosing ? { included_in_stall_closing: true, stall_closing_date: closingDt } : {}),
              },
              body.client_request_id || body.idempotency_key || null
            );
          }
          const prevOrdPaid = Number(ord.paid_amount) || 0;
          ord.paid_amount = nextPaid;
          if (ord.user_id && Math.abs(nextPaid - prevOrdPaid) > 0.005) {
            const u = userMap.get(ord.user_id);
            if (u) u.balance = round2(u.balance + (nextPaid - prevOrdPaid));
          }
        } else {
          ord.paid_amount = nextPaid;
        }
      }
      ord.updated_by = { id: me.id, name: me.name, role: me.role };
      ord.updated_at = new Date().toISOString();
      appendActivityLog({
        actorId: me.id,
        actorName: me.name,
        actorRole: me.role,
        action: body.paid_amount !== undefined ? 'עדכון תשלום' : 'עדכון סטטוס הזמנה',
        targetLabel: `הזמנה #${ord.id} — ${ord.recipient_name}`,
        details: body.status ? `סטטוס: ${body.status}` : undefined,
      }, false);
      saveDb(db, false);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
      return { ok: true } as T;
    }

    if (method === 'PUT') {
      const oldTotal = ord.total_amount;
      if (body.delivery_date !== undefined) {
        const nextDel = body.delivery_date ? String(body.delivery_date).slice(0, 10) : null;
        ord.delivery_date = nextDel;
        if (nextDel) ord.friday_date = resolveAccountingFriday(nextDel);
      }
      if (body.friday_date && !body.delivery_date) ord.friday_date = String(body.friday_date).slice(0, 10);
      if (body.recipient_name !== undefined) ord.recipient_name = String(body.recipient_name).trim();
      if (body.notes !== undefined) ord.notes = String(body.notes).trim();
      if (body.payer_id !== undefined) ord.payer_id = body.payer_id ? Number(body.payer_id) : null;
      if (body.payer_name !== undefined) ord.payer_name = String(body.payer_name || '').trim() || null;
      if (body.bundle_id !== undefined) ord.bundle_id = body.bundle_id ? String(body.bundle_id).trim() : null;
      if (body.bundle_name !== undefined) ord.bundle_name = body.bundle_name ? String(body.bundle_name).trim() : null;
      if (body.allow_late_override !== undefined) ord.allow_late_override = Boolean(body.allow_late_override);
      if (body.whatsapp_sent_at !== undefined && body.whatsapp_sent_at) {
        ord.whatsapp_sent_at = String(body.whatsapp_sent_at);
      }
      if (body.payment_proof_image !== undefined) {
        ord.payment_proof_image = body.payment_proof_image ? String(body.payment_proof_image) : null;
      }
      if (body.payment_reference !== undefined) {
        ord.payment_reference = body.payment_reference ? String(body.payment_reference).trim() : null;
      }
      if (body.included_in_stall_closing !== undefined) {
        const nextInc = Boolean(body.included_in_stall_closing);
        const nextCloseDt = nextInc
          ? String(body.stall_closing_date || ord.friday_date || '').slice(0, 10) || null
          : null;
        ord.included_in_stall_closing = nextInc;
        ord.stall_closing_date = nextCloseDt;
        for (const tx of db.transactions) {
          if (
            tx.type === 'income' &&
            (tx.order_id === ord.id ||
              (tx.user_id === ord.user_id && String(tx.notes || '').includes(`הזמנה #${oid}`)))
          ) {
            tx.included_in_stall_closing = nextInc;
            tx.stall_closing_date = nextCloseDt;
          }
        }
      }
      if (body.order_type === 'customer' || body.order_type === 'special') {
        ord.order_type = body.order_type;
      }
      if (body.special_event_label !== undefined) {
        ord.special_event_label =
          ord.order_type === 'special' ? String(body.special_event_label || '').trim() || 'אירוע / בית כנסת' : null;
      }
      if (ord.order_type !== 'charity' && isOperator) {
        const wantsAdminEditFields =
          (body.delivery_fee !== undefined && Number(body.delivery_fee) !== Number(ord.delivery_fee || 0)) ||
          (body.fixed_discount !== undefined && Number(body.fixed_discount) !== Number(ord.fixed_discount || 0)) ||
          (body.discount_percent !== undefined && Number(body.discount_percent) !== Number(ord.discount_percent || 0)) ||
          (body.include_vat !== undefined && Boolean(body.include_vat) !== Boolean(ord.include_vat)) ||
          (Array.isArray(body.items) &&
            (body.items as Array<{ unit_price?: unknown }>).some(
              (it) => it.unit_price !== undefined && it.unit_price !== null
            ));
        if (wantsAdminEditFields && me.role !== 'admin') {
          throwErr('עריכת תמחור, הנחות ומע״מ מותרת למנהל ראשי בלבד', 403);
        }
        if (me.role === 'admin') {
          if (body.delivery_fee !== undefined) ord.delivery_fee = Math.max(0, Number(body.delivery_fee) || 0);
          if (body.fixed_discount !== undefined) ord.fixed_discount = Math.max(0, Number(body.fixed_discount) || 0);
          else if (body.credit_discount !== undefined) ord.fixed_discount = Math.max(0, Number(body.credit_discount) || 0);
          if (body.discount_percent !== undefined) ord.discount_percent = Math.max(0, Math.min(100, Number(body.discount_percent) || 0));
          if (body.manager_discount_note !== undefined) ord.manager_discount_note = String(body.manager_discount_note || '').trim();
          if (body.include_vat !== undefined) ord.include_vat = Boolean(body.include_vat);
        }
      }
      let sub = 0;
      const prevItemsBeforeEdit = db.order_items
        .filter((i) => i.order_id === oid)
        .map((i) => ({
          product_name: prodMap.get(i.product_id)?.name || `מוצר #${i.product_id}`,
          quantity: i.quantity,
        }));
      if (Array.isArray(body.items)) {
        const prevItemSnapshots = new Map<number, { unit_price_snapshot: number; list_price_snapshot?: number }>();
        for (const existingItem of db.order_items) {
          if (existingItem.order_id === oid) {
            prevItemSnapshots.set(existingItem.product_id, {
              unit_price_snapshot: existingItem.unit_price_snapshot,
              list_price_snapshot: existingItem.list_price_snapshot,
            });
          }
        }
        const tier =
          ord.order_type === 'charity'
            ? 'charity'
            : ord.order_type === 'supplier'
            ? 'supplier_price'
            : body.price_tier === 'customer_price'
            ? 'customer_price'
            : ord.price_tier || 'preorder_price';
        ord.price_tier = tier;
        const userCustomPrices = ord.user_id ? userMap.get(ord.user_id)?.custom_prices || {} : {};
        db.order_items = db.order_items.filter((i) => i.order_id !== oid);
        let totalSubsidyAcc = 0;
        for (const it of body.items as Array<{
          product_id: number;
          quantity: number;
          unit_price?: number;
          subsidy_amount_per_unit?: number;
        }>) {
          const p = prodMap.get(Number(it.product_id));
          if (!p || it.quantity <= 0) continue;
          const hist = (db.product_price_history || [])
            .filter((h) => h.product_id === p.id && h.effective_date <= ord.friday_date)
            .sort((a, b) => b.effective_date.localeCompare(a.effective_date) || b.id - a.id)[0];
          const eff = hist || p;
          const prevSnap = prevItemSnapshots.get(p.id);
          const listPrice = prevSnap?.list_price_snapshot ?? resolveListPrice(eff, tier, userCustomPrices, p.id);
          const hasManagerLineOverride =
            isOperator &&
            tier !== 'charity' &&
            it.unit_price !== undefined &&
            it.unit_price !== null &&
            !Number.isNaN(Number(it.unit_price)) &&
            Number(it.unit_price) >= 0;
          const up = hasManagerLineOverride
            ? round2(Number(it.unit_price))
            : prevSnap
            ? prevSnap.unit_price_snapshot
            : listPrice;
          const subsidyPerUnit =
            ord.order_type === 'charity' &&
            it.subsidy_amount_per_unit !== undefined &&
            it.subsidy_amount_per_unit !== null &&
            !Number.isNaN(Number(it.subsidy_amount_per_unit)) &&
            Number(it.subsidy_amount_per_unit) >= 0
              ? round2(Number(it.subsidy_amount_per_unit))
              : undefined;
          if (subsidyPerUnit !== undefined) {
            totalSubsidyAcc += round2(subsidyPerUnit * it.quantity);
          }
          sub += up * it.quantity;
          db.order_items.push({
            id: db.nextIds.order_items++,
            order_id: oid,
            product_id: p.id,
            quantity: it.quantity,
            unit_price_snapshot: up,
            list_price_snapshot: listPrice,
            cost_price_snapshot: eff.cost_price,
            ...(subsidyPerUnit !== undefined ? { subsidy_amount_per_unit: subsidyPerUnit } : {}),
          });
        }
        if (ord.order_type === 'charity') {
          const bodySubsidy =
            body.total_subsidy_amount !== undefined && !Number.isNaN(Number(body.total_subsidy_amount))
              ? round2(Math.max(0, Number(body.total_subsidy_amount)))
              : undefined;
          ord.total_subsidy_amount = bodySubsidy !== undefined ? bodySubsidy : round2(totalSubsidyAcc);
        } else {
          ord.total_subsidy_amount = undefined;
        }
      } else {
        sub = db.order_items
          .filter((i) => i.order_id === oid)
          .reduce((s, i) => s + i.quantity * i.unit_price_snapshot, 0);
      }
      if (ord.order_type !== 'charity') {
        const pctDisc = (ord.discount_percent || 0) > 0 ? round2((sub * (ord.discount_percent || 0)) / 100) : 0;
        const fixedDisc =
          body.fixed_discount !== undefined
            ? Math.max(0, Number(body.fixed_discount) || 0)
            : body.credit_discount !== undefined
            ? Math.max(0, Number(body.credit_discount) || 0)
            : Math.max(0, Number(ord.fixed_discount) || 0);
        ord.fixed_discount = fixedDisc;
        ord.credit_discount = round2(fixedDisc + pctDisc);
        const preVat = Math.max(0, round2(sub + ord.delivery_fee - ord.credit_discount));
        ord.vat_amount = ord.include_vat ? round2(preVat * 0.18) : 0;
        ord.total_amount = round2(preVat + ord.vat_amount);
      } else {
        ord.total_amount = 0;
      }
      const diff = round2(ord.total_amount - oldTotal);
      if (ord.user_id && ord.order_type !== 'charity' && diff !== 0) {
        const u = userMap.get(ord.user_id);
        if (u) u.balance = round2(u.balance - diff);
      }
      // תיעוד עריכת הזמנה (סכום קודם -> סכום חדש + פירוט פריטים ב-auditLog) תוך שימור התשלום הקיים בכרטסת
      if (Math.abs(diff) > 0.005 || Array.isArray(body.items)) {
        const { date: ilDate, time: ilTime } = getIsraelNowDateAndTime();
        const ilDateDisp = ilDate.length >= 10 ? `${ilDate.slice(8, 10)}/${ilDate.slice(5, 7)}/${ilDate.slice(0, 4)}` : ilDate;
        const actorRoleLabel = me.role === 'customer' ? 'לקוח' : 'מנהל';
        const editSummary = `הזמנה נערכה · סכום קודם: ₪${oldTotal.toFixed(2)} → סכום חדש: ₪${ord.total_amount.toFixed(2)}`;
        if (!Array.isArray(ord.editHistory)) ord.editHistory = [];
        ord.editHistory.push({
          editedAt: new Date().toISOString(),
          editedBy: me.name || actorRoleLabel,
          editedByRole: me.role,
          previousTotal: oldTotal,
          newTotal: ord.total_amount,
          note: `${actorRoleLabel} · ${ilDateDisp} ${ilTime}`,
        });
        ord.lastEditSummary = editSummary;
        const nextItemsForAudit = db.order_items
          .filter((oi) => oi.order_id === oid)
          .map((oi) => ({
            product_name: prodMap.get(oi.product_id)?.name || `מוצר #${oi.product_id}`,
            quantity: oi.quantity,
          }));
        const auditEntry = buildOrderAuditEntry({
          orderId: oid,
          actor: me.role === 'customer' ? 'customer' : 'admin',
          actorName: me.name || actorRoleLabel,
          prevItems: prevItemsBeforeEdit,
          nextItems: nextItemsForAudit,
          priceBefore: oldTotal,
          priceAfter: ord.total_amount,
        });
        if (!Array.isArray(ord.auditLog)) ord.auditLog = [];
        ord.auditLog.push(auditEntry);
      }
      if (body.bitClickedAt !== undefined) {
        ord.bitClickedAt = body.bitClickedAt ? String(body.bitClickedAt) : null;
      }
      if (body.selectedPaymentMethod !== undefined) {
        ord.selectedPaymentMethod = body.selectedPaymentMethod || null;
      }
      if (isOperator && body.paid_amount !== undefined && ord.order_type !== 'charity') {
        const rawPaid = Number(body.paid_amount);
        if (Number.isNaN(rawPaid) || rawPaid < 0) {
          throwErr('סכום תשלום לא תקין', 400);
        }
        if (rawPaid > ord.total_amount + 0.005) {
          throwErr(`לא ניתן להזין סכום גבוה מסך הכל ההזמנה (₪${ord.total_amount.toFixed(2)})`, 400);
        }
        const nextPaid = round2(rawPaid);
        const pm: PaymentMethod = normalizePM(body.payment_method, 'cash');
        const editExistingPayment = Boolean(body.edit_existing_payment);
        const prevOrdPaid = Number(ord.paid_amount) || 0;

        if (!ord.is_test_order) {
          const reversedRefs = getReversedTransactionRefs(db.transactions);
          const linkedActiveTxs = db.transactions.filter((tx) => {
            if (tx.type !== 'income') return false;
            const st = String(tx.status || '').toLowerCase();
            if (st === 'pending' || st === 'refunded' || st === 'rejected' || st === 'cancelled') return false;
            if (isTransactionReversed(tx, reversedRefs)) return false;
            return (
              (tx.order_id != null && Number(tx.order_id) === ord.id) ||
              (tx.order_id == null &&
                (ord.user_id == null || tx.user_id == null || Number(tx.user_id) === Number(ord.user_id)) &&
                extractLinkedOrderIdFromTx(tx) === ord.id)
            );
          });
          const existingSum = round2(
            linkedActiveTxs.reduce((s, t) => s + (Number(t.amount) || 0), 0)
          );
          const incClosing = Boolean(
            body.included_in_stall_closing !== undefined
              ? body.included_in_stall_closing
              : ord.included_in_stall_closing
          );
          const closingDt = incClosing
            ? String(body.stall_closing_date || ord.stall_closing_date || ord.friday_date || '').slice(0, 10) || null
            : null;

          const payDateIso =
            typeof body.paymentDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.paymentDate.slice(0, 10))
              ? body.paymentDate.slice(0, 10)
              : typeof body.payment_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.payment_date.slice(0, 10))
              ? body.payment_date.slice(0, 10)
              : null;
          const todayIsraelIso = getIsraelNowDateAndTime().date;
          const cleanFriDisp =
            ord.friday_date && /^\d{4}-\d{2}-\d{2}$/.test(ord.friday_date.slice(0, 10))
              ? `${ord.friday_date.slice(8, 10)}/${ord.friday_date.slice(5, 7)}/${ord.friday_date.slice(0, 4)}`
              : '';
          const cleanOrderAllocNote = cleanFriDisp
            ? `הזמנה #${oid} · שישי ${cleanFriDisp}`
            : `הזמנה #${oid}`;

          if (nextPaid <= 0.005) {
            for (const tx of linkedActiveTxs) {
              tx.status = 'refunded';
              tx.is_paid = false;
              tx.notes = `${tx.notes || ''} [אופס בעריכת תשלום]`.trim();
            }
          } else if (linkedActiveTxs.length > 0 && (editExistingPayment || nextPaid <= existingSum + 0.005)) {
            const primaryTx = linkedActiveTxs[linkedActiveTxs.length - 1];
            primaryTx.payment_method = pm;
            primaryTx.amount = nextPaid;
            primaryTx.order_id = ord.id;
            if (payDateIso) {
              primaryTx.paymentDate = payDateIso;
              primaryTx.date = payDateIso;
            }
            if (body.payment_reference !== undefined) {
              primaryTx.reference = String(body.payment_reference || '').trim() || undefined;
              primaryTx.payment_reference = String(body.payment_reference || '').trim() || undefined;
            }
            if (body.payment_proof_image !== undefined) {
              primaryTx.payment_proof_image = body.payment_proof_image ? String(body.payment_proof_image) : undefined;
            }
            primaryTx.included_in_stall_closing = incClosing;
            primaryTx.stall_closing_date = closingDt;
            for (const extraTx of linkedActiveTxs) {
              if (extraTx !== primaryTx) {
                extraTx.status = 'refunded';
                extraTx.is_paid = false;
              }
            }
          } else if (nextPaid > existingSum + 0.005) {
            const deltaAmt = round2(nextPaid - existingSum);
            const effectivePayDate = payDateIso || todayIsraelIso;
            upsertTransactionSafe(
              db,
              {
                uid: generateUniqueId('pay'),
                date: effectivePayDate,
                paymentDate: effectivePayDate,
                friday_date: ord.friday_date,
                type: 'income',
                category: ord.order_type === 'supplier' ? 'תשלום הזמנת ספק' : 'תשלום הזמנת לקוח',
                payment_method: pm,
                amount: deltaAmt,
                user_id: ord.user_id,
                ...(ord.customer_uid ? { customer_uid: ord.customer_uid } : {}),
                order_id: ord.id,
                notes: cleanOrderAllocNote,
                ...(body.payment_reference ? { reference: String(body.payment_reference).trim() } : {}),
                ...(body.payment_proof_image ? { payment_proof_image: String(body.payment_proof_image) } : {}),
                ...(incClosing ? { included_in_stall_closing: true, stall_closing_date: closingDt } : {}),
              },
              body.client_request_id || body.idempotency_key || null
            );
          }
          ord.paid_amount = nextPaid;
          if (ord.user_id && Math.abs(nextPaid - prevOrdPaid) > 0.005) {
            const u = userMap.get(ord.user_id);
            if (u) u.balance = round2(u.balance + (nextPaid - prevOrdPaid));
          }
        } else {
          ord.paid_amount = nextPaid;
        }
      }
      ord.updated_by = { id: me.id, name: me.name, role: me.role };
      ord.updated_at = new Date().toISOString();
      appendActivityLog({
        actorId: me.id,
        actorName: me.name,
        actorRole: me.role,
        action: 'עריכת הזמנה',
        targetLabel: `הזמנה #${ord.id} — ${ord.recipient_name}`,
        details: `₪${ord.total_amount}`,
      }, false);
      saveDb(db, false);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
      return { ok: true, total_amount: ord.total_amount } as T;
    }

    if (method === 'DELETE') {
      const isPermanent = q.get('permanent') === 'true';
      if (!isPermanent) {
        // העברה לסל מחזור ("הזמנות שנמחקו") במקום מחיקה סופית מיידית
        const wasInactive = ord.status === 'cancelled' || ord.status === 'deleted_by_vendor';
        if (!wasInactive) {
          ord.pre_cancel_total = ord.total_amount;
          ord.pre_cancel_paid = ord.paid_amount;
          ord.pre_cancel_status = ord.status;
          if (ord.user_id && ord.order_type !== 'charity') {
            const u = userMap.get(ord.user_id);
            if (u) u.balance = round2(u.balance + (ord.total_amount - ord.paid_amount));
          }
        }
        ord.status = 'deleted_by_vendor';
        ord.cancelled_by = ord.cancelled_by || 'vendor';
        ord.cancelled_at = ord.cancelled_at || new Date().toISOString();
        ord.updated_at = new Date().toISOString();
        ord.total_amount = 0;
        ord.paid_amount = 0;
        ord.delivery_fee = 0;
        ord.credit_discount = 0;
        saveDb(db, false);
        await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
        return { ok: true, softDeleted: true } as T;
      }

      // מחיקה סופית מהמערכת + שמירת רשומת סטטוס מינימלית ללקוח (ללא merge שמחזיר מהענן)
      const prevRawDb = safeGetItem(STORAGE_KEY);
      await ensureInitialCloudHydration(true).catch(() => false);
      db = loadDb();
      const freshUserMap = new Map(db.users.map((u) => [u.id, u]));
      let freshIdx = db.orders.findIndex((o) => o && String(o.id) === String(oidRaw));
      if (freshIdx === -1 && q.get('recipient')) {
        const rec = String(q.get('recipient') || '').trim();
        const fri = String(q.get('friday') || '').trim();
        freshIdx = db.orders.findIndex(
          (o) =>
            o &&
            String(o.recipient_name || '').trim() === rec &&
            (!fri || String(o.friday_date || '').trim() === fri)
        );
      }
      const targetOrd = freshIdx >= 0 ? db.orders[freshIdx] : ord;

      if (
        targetOrd.user_id &&
        targetOrd.order_type !== 'charity' &&
        targetOrd.status !== 'cancelled' &&
        targetOrd.status !== 'deleted_by_vendor'
      ) {
        const u = freshUserMap.get(targetOrd.user_id);
        if (u) u.balance = round2(u.balance + ((Number(targetOrd.total_amount) || 0) - (Number(targetOrd.paid_amount) || 0)));
      }
      if (!db.deleted_order_notices) db.deleted_order_notices = [];
      if (targetOrd.id && !db.deleted_order_notices.some((n) => String(n.id) === String(targetOrd.id))) {
        db.deleted_order_notices.push({
          id: targetOrd.id,
          user_id: targetOrd.user_id,
          recipient_name: targetOrd.recipient_name,
          friday_date: targetOrd.friday_date,
          cancelled_by: targetOrd.cancelled_by || 'vendor',
          deleted_at: new Date().toISOString(),
        });
      }
      db.orders = db.orders.filter(
        (o, idx) => o !== targetOrd && idx !== freshIdx && String(o?.id) !== String(oidRaw)
      );
      db.order_items = db.order_items.filter(
        (i) => String(i.order_id) !== String(oidRaw) && String(i.order_id) !== String(targetOrd.id)
      );
      const orderTag = `#${targetOrd.id ?? oidRaw}`;
      const isLinkedTx = (t: (typeof db.transactions)[number]) => {
        const txOrderId = (t as { order_id?: number | null }).order_id;
        if (txOrderId != null && (String(txOrderId) === String(targetOrd.id) || String(txOrderId) === String(oidRaw))) {
          return true;
        }
        return String(t.notes || '').includes(orderTag);
      };
      if (!Array.isArray(db.deleted_transaction_ids)) db.deleted_transaction_ids = [];
      for (const t of db.transactions) {
        if (isLinkedTx(t)) {
          const tid = Number(t.id);
          if (tid && !db.deleted_transaction_ids.includes(tid)) {
            db.deleted_transaction_ids.push(tid);
          }
        }
      }
      db.transactions = db.transactions.filter((t) => !isLinkedTx(t));
      removeImportedOrderBackup(targetOrd.id ?? oidRaw, targetOrd.recipient_name || '', targetOrd.friday_date || '');
      saveDb(db, false);
      const pushed = await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      if (!pushed && prevRawDb) {
        safeSetItem(STORAGE_KEY, prevRawDb);
        invalidateLocalDbCache();
        throwErr('שגיאה בשמירת מחיקת ההזמנה בענן Supabase. המצב הקודם שוחזר — נסה שוב.', 503);
      }
      return { ok: true, permanent: true } as T;
    }
  }

  // --- USERS ---
  // מיגרציה חד-פעמית בטוחה של תשלומי משלמים ישנים (fsm_subsidized_payer_payments_v1) אל db.transactions
  const migrateLegacyPayerPaymentsOnce = (): boolean => {
    if (db.legacyPayerPaymentsMigratedV310) return false;
    let changed = false;
    try {
      const raw = safeGetItem('fsm_subsidized_payer_payments_v1');
      if (raw) {
        const parsed = JSON.parse(raw) as Array<{
          id?: string;
          payerName?: string;
          amount?: number;
          date?: string;
          paymentMethod?: string;
          notes?: string;
        }>;
        if (Array.isArray(parsed)) {
          for (const p of parsed) {
            const amt = round2(Number(p.amount) || 0);
            if (amt <= 0) continue;
            const normName = String(p.payerName || '').trim().toLowerCase();
            const matchedUser = db.users.find(
              (u) => String(u.name || '').trim().toLowerCase() === normName
            );
            if (!matchedUser) continue;
            const legacyTag = p.id ? `[migrated:${p.id}]` : '';
            const already = db.transactions.some(
              (t) =>
                Number(t.user_id) === Number(matchedUser.id) &&
                ((legacyTag && String(t.notes || '').includes(legacyTag)) ||
                  (t.date === String(p.date || '').slice(0, 10) &&
                    Math.abs((Number(t.amount) || 0) - amt) < 0.01))
            );
            if (!already) {
              db.transactions.push({
                id: db.nextIds.transactions++,
                date: String(p.date || getIsraelTodayISO()).slice(0, 10),
                friday_date: null,
                type: 'income',
                category: matchedUser.role === 'supplier' ? 'סגירת חוב ספק' : 'תשלום מלקוח',
                payment_method: normalizePM(p.paymentMethod, 'transfer'),
                amount: amt,
                user_id: matchedUser.id,
                allocation_type: 'general',
                notes: [String(p.notes || `תשלום מאת ${matchedUser.name}`).trim(), legacyTag]
                  .filter(Boolean)
                  .join(' '),
              });
              changed = true;
            }
          }
        }
      }
    } catch {
      // ignore
    }
    db.legacyPayerPaymentsMigratedV310 = true;
    return changed || true;
  };

  const recalculateUserBalance = (uid: number): boolean => {
    const target = db.users.find((u) => Number(u.id) === Number(uid));
    if (!target || target.role === 'admin' || target.role === 'staff') return false;
    const ledger = computeUserLedger({
      userId: uid,
      users: db.users,
      orders: db.orders as unknown as Order[],
      orderItems: db.order_items,
      products: db.products,
      transactions: db.transactions as Transaction[],
      priceHistory: db.product_price_history,
    });
    if (ledger.totalDebit === 0 && ledger.totalCredit === 0) return false;
    if (Math.abs((Number(target.balance) || 0) - ledger.balance) > 0.005) {
      target.balance = ledger.balance;
      return true;
    }
    return false;
  };

  if (path === '/api/users/phone-exists' && method === 'GET') {
    const rawDigits = String(q.get('phone') || '').replace(/\D/g, '');
    if (rawDigits.length < 7) {
      return { exists: false } as T;
    }
    const tail = rawDigits.slice(-9);
    const exists = db.users.some((u) => {
      const uDigits = String(u.phone || '').replace(/\D/g, '');
      return uDigits.length >= 7 && uDigits.slice(-9) === tail;
    });
    return { exists } as T;
  }

  if (path === '/api/users' && method === 'GET') {
    requireAdmin();
    let healed = migrateLegacyPayerPaymentsOnce();
    for (const u of db.users) {
      if (recalculateUserBalance(u.id)) healed = true;
    }
    if (healed) saveDb(db);
    return { users: db.users.map(sanitizeUser) } as T;
  }

  if (path === '/api/users' && method === 'POST') {
    requireAdmin();
    const name = String(body.name || '').trim();
    if (!name) throwErr('יש להזין שם', 400);
    const requestedRole: UserRole =
      body.role === 'admin' || body.role === 'staff' || body.role === 'supplier'
        ? body.role
        : 'customer';
    if (requestedRole === 'admin' || requestedRole === 'staff') {
      requireSuperAdmin();
    }
    const phone = String(body.phone || '').trim();
    const isCustomer = requestedRole === 'customer';
    const email = isCustomer
      ? ''
      : String(body.email || `u_${Date.now()}@teimani.local`).trim().toLowerCase();
    const initialPassword = isCustomer
      ? ''
      : String(body.password || DEFAULT_TEMP_PASSWORD).trim() || DEFAULT_TEMP_PASSWORD;
    const nextCustomerNumber = (() => {
      if (requestedRole === 'admin' || requestedRole === 'staff') return undefined;
      let maxNum = 1000;
      for (const existing of db.users) {
        if (typeof existing.customerNumber === 'number' && existing.customerNumber > maxNum) {
          maxNum = existing.customerNumber;
        }
      }
      return maxNum + 1;
    })();
    const user: StoredUser = {
      id: db.nextIds.users++,
      ...(nextCustomerNumber !== undefined ? { customerNumber: nextCustomerNumber } : {}),
      uid: generateUniqueId('usr'),
      name,
      phone,
      email,
      password: initialPassword,
      role: requestedRole,
      ...(body.roleLabel ? { roleLabel: String(body.roleLabel).trim() } : {}),
      ...(body.permissions && typeof body.permissions === 'object' ? { permissions: body.permissions } : {}),
      ...(isCustomer ? {} : { mustChangePassword: true }),
      balance: Number(body.balance || 0),
      discount_percent: Math.max(0, Math.min(100, Number(body.discount_percent || 0))),
      fixed_discount: Math.max(0, Number(body.fixed_discount || 0)),
      discount_note: String(body.discount_note || '').trim(),
      custom_prices: body.custom_prices && typeof body.custom_prices === 'object' ? body.custom_prices : {},
      ...(['bakery', 'supplier', 'vip_regular', 'regular', 'casual'].includes(String(body.customer_type || ''))
        ? { customer_type: String(body.customer_type) as CustomerType }
        : {}),
      ...(['regular', 'cost', 'custom'].includes(String(body.default_pricing_mode || ''))
        ? { default_pricing_mode: String(body.default_pricing_mode) as 'regular' | 'cost' | 'custom' }
        : {}),
      notes: String(body.notes || '').trim(),
      created_at: getIsraelTodayISO(),
    };
    db.users.push(user);
    appendActivityLog({
      actorId: me.id,
      actorName: me.name,
      actorRole: me.role,
      action: isCustomer ? 'הוספת לקוח' : 'יצירת משתמש קבוע',
      targetLabel: user.name,
    }, false);
    saveDb(db, false);
    if (!isCustomer) {
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
    } else {
      scheduleCloudPush();
    }
    return { id: user.id, user: sanitizeUser(user) } as T;
  }

  const userAction = path.match(/^\/api\/users\/([^/]+)(?:\/(pay|payment|credit|ledger|reset-password|merge))?\/?$/);
  // --- BATCH DELETE USERS (אטומי ומהיר: מחיקה אחת + סנכרון ענן ברקע) ---
  if (path === '/api/users/batch-delete' && method === 'POST') {
    requireSuperAdmin();
    const rawIds: number[] = Array.isArray(body.ids)
      ? body.ids.map((x: unknown) => Number(x)).filter((n: number) => Number.isInteger(n) && n > 0)
      : [];
    if (!Array.isArray(db.deleted_user_ids)) db.deleted_user_ids = [];
    if (!Array.isArray(db.deleted_transaction_ids)) db.deleted_transaction_ids = [];
    if (!Array.isArray(db.deleted_uids)) db.deleted_uids = [];

    let deletedCount = 0;
    let skippedCount = 0;
    const toRemoveUserIds = new Set<string>();
    const toRemoveOrderIds = new Set<string>();

    for (const targetUid of rawIds) {
      const targetUser = db.users.find((x) => x && Number(x.id) === targetUid);
      if (
        !targetUser ||
        Number(targetUser.id) === 1 ||
        targetUser.role === 'admin' ||
        targetUser.role === 'staff' ||
        targetUser.role === 'supplier' ||
        String(targetUser.id) === String(me.id)
      ) {
        skippedCount += 1;
        continue;
      }
      const idStr = String(targetUser.id);
      toRemoveUserIds.add(idStr);
      if (!db.deleted_user_ids.includes(targetUid)) db.deleted_user_ids.push(targetUid);
      if (targetUser.uid && !db.deleted_uids.includes(targetUser.uid)) db.deleted_uids.push(targetUser.uid);
      deletedCount += 1;
    }

    if (toRemoveUserIds.size > 0) {
      if (!Array.isArray(db.deleted_order_ids)) db.deleted_order_ids = [];
      for (const o of db.orders) {
        if (toRemoveUserIds.has(String(o.user_id))) {
          toRemoveOrderIds.add(String(o.id));
          const oidNum = Number(o.id);
          if (oidNum && !db.deleted_order_ids.includes(oidNum)) db.deleted_order_ids.push(oidNum);
          if (o.uid && !db.deleted_uids.includes(o.uid)) db.deleted_uids.push(o.uid);
          removeImportedOrderBackup(o.id, o.recipient_name, o.friday_date);
        }
      }
      db.order_items = db.order_items.filter((oi) => !toRemoveOrderIds.has(String(oi.order_id)));
      db.orders = db.orders.filter((o) => !toRemoveUserIds.has(String(o.user_id)));
      const removedTxs = db.transactions.filter((t) => {
        if (toRemoveUserIds.has(String(t.user_id))) return true;
        if (t.order_id != null && toRemoveOrderIds.has(String(t.order_id))) return true;
        return false;
      });
      for (const rt of removedTxs) {
        const tid = Number(rt.id);
        if (tid && !db.deleted_transaction_ids.includes(tid)) db.deleted_transaction_ids.push(tid);
        if (rt.uid && !db.deleted_uids.includes(rt.uid)) db.deleted_uids.push(rt.uid);
      }
      const removedTxIds = new Set(removedTxs.map((t) => String(t.id)));
      db.transactions = db.transactions.filter((t) => !removedTxIds.has(String(t.id)));
      db.users = db.users.filter((u) => !toRemoveUserIds.has(String(u.id)));

      appendActivityLog({
        actorId: me.id,
        actorName: me.name,
        actorRole: me.role,
        action: 'מחיקה מרוכזת של לקוחות (Batch)',
        targetLabel: `${deletedCount} לקוחות`,
        details: skippedCount > 0 ? `${skippedCount} דולגו` : undefined,
      }, false);
      saveDb(db, false);
      void pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
    }

    return { ok: true, deletedCount, skippedCount } as T;
  }

  // --- BATCH SYSTEM-DELETE ORDERS (אטומי ומהיר) ---
  if (path === '/api/orders/batch-cancel' && method === 'POST') {
    requireAdmin();
    const rawIds: number[] = Array.isArray(body.ids)
      ? body.ids.map((x: unknown) => Number(x)).filter((n: number) => Number.isInteger(n) && n > 0)
      : [];
    const nowIso = new Date().toISOString();
    let affected = 0;
    const touchedUsers = new Set<number>();
    for (const oid of rawIds) {
      const ord = db.orders.find((o) => Number(o.id) === oid);
      if (!ord) continue;
      ord.status = 'deleted_by_vendor';
      ord.cancelKind = 'system_delete';
      ord.visibility = 'hidden_system_deleted';
      ord.deletedAt = nowIso;
      ord.stockDeducted = false;
      ord.cancelled_by = 'vendor';
      ord.cancelled_at = nowIso;
      ord.cancellationReason = 'admin_delete';
      ord.cancellationVisibility = 'hidden';
      ord.cancellationNote = String(body.note || 'מחיקה מרוכזת ממסך ההזמנות');
      ord.updated_at = nowIso;
      if (ord.user_id != null) touchedUsers.add(Number(ord.user_id));
      if (ord.payer_id != null) touchedUsers.add(Number(ord.payer_id));
      affected += 1;
    }
    for (const uid of touchedUsers) recalculateUserBalance(uid);
    if (affected > 0) {
      saveDb(db, false);
      void pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
    }
    return { ok: true, affected } as T;
  }

  if (userAction) {
    requireAdmin();
    const uidRaw = decodeURIComponent(userAction[1]);
    const uid = Number(uidRaw);
    const action = userAction[2];

    if (!action && method === 'DELETE') {
      requireSuperAdmin();
      const prevRawDb = safeGetItem(STORAGE_KEY);
      // 1. משיכת נתונים עדכניים מ-Supabase (ללא Cache) לפני מחיקה
      await ensureInitialCloudHydration(true).catch(() => false);
      db = loadDb();

      const normPhone = (p: string) => String(p || '').replace(/\D/g, '');
      const fallbackName = String(q.get('name') || '').trim().toLowerCase();
      const fallbackPhone = normPhone(String(q.get('phone') || ''));

      // 2. איתור המשתמש לפי id, ואם חסר/לא תואם — לפי name + phone
      let targetIdx = db.users.findIndex((x) => x && String(x.id) === String(uidRaw));
      if (targetIdx === -1 && fallbackName) {
        targetIdx = db.users.findIndex(
          (x) =>
            x &&
            x.role !== 'admin' &&
            String(x.name || '').trim().toLowerCase() === fallbackName &&
            (!fallbackPhone || normPhone(x.phone || '') === fallbackPhone)
        );
      }
      if (targetIdx === -1) throwErr('המשתמש לא נמצא', 404);

      const targetUser = db.users[targetIdx];
      if (Number(targetUser.id) === 1) {
        throwErr('לא ניתן למחוק את המנהל הראשי', 403);
      }
      if (targetUser.role === 'admin' || targetUser.role === 'staff') {
        requireSuperAdmin();
      }
      if (String(targetUser.id) === String(me.id)) {
        throwErr('לא ניתן למחוק את המשתמש המחובר כרגע', 400);
      }

      const targetIdStr = String(targetUser.id);
      const userOrders = db.orders.filter((o) => String(o.user_id) === targetIdStr);
      const userOrderIds = new Set(userOrders.map((o) => String(o.id)));
      for (const o of userOrders) {
        removeImportedOrderBackup(o.id, o.recipient_name, o.friday_date);
      }
      db.order_items = db.order_items.filter((oi) => !userOrderIds.has(String(oi.order_id)));
      db.orders = db.orders.filter((o) => String(o.user_id) !== targetIdStr);
      if (!Array.isArray(db.deleted_user_ids)) db.deleted_user_ids = [];
      if (!Array.isArray(db.deleted_order_ids)) db.deleted_order_ids = [];
      if (!Array.isArray(db.deleted_transaction_ids)) db.deleted_transaction_ids = [];
      if (!Array.isArray(db.deleted_uids)) db.deleted_uids = [];
      for (const o of userOrders) {
        const oidNum = Number(o.id);
        if (oidNum && !db.deleted_order_ids.includes(oidNum)) db.deleted_order_ids.push(oidNum);
        if (o.uid && !db.deleted_uids.includes(o.uid)) db.deleted_uids.push(o.uid);
      }
      const numericTargetId = Number(targetUser.id);
      if (numericTargetId && !db.deleted_user_ids.includes(numericTargetId)) {
        db.deleted_user_ids.push(numericTargetId);
      }
      if (targetUser.uid && !db.deleted_uids.includes(targetUser.uid)) {
        db.deleted_uids.push(targetUser.uid);
      }
      const matchesDeletedOrderNote = (notesStr: string): boolean => {
        for (const oidStr of userOrderIds) {
          if (new RegExp(`#${oidStr}(?!\\d)`).test(notesStr)) return true;
        }
        return false;
      };
      const removedTxs = db.transactions.filter((t) => {
        if (String(t.user_id) === targetIdStr) return true;
        if (t.order_id != null && userOrderIds.has(String(t.order_id))) return true;
        return matchesDeletedOrderNote(String(t.notes || ''));
      });
      for (const rt of removedTxs) {
        const rtid = Number(rt.id);
        if (rtid && !db.deleted_transaction_ids.includes(rtid)) {
          db.deleted_transaction_ids.push(rtid);
        }
        if (rt.uid && !db.deleted_uids.includes(rt.uid)) {
          db.deleted_uids.push(rt.uid);
        }
      }
      db.transactions = db.transactions.filter((t) => {
        if (String(t.user_id) === targetIdStr) return false;
        if (t.order_id != null && userOrderIds.has(String(t.order_id))) return false;
        return !matchesDeletedOrderNote(String(t.notes || ''));
      });
      db.users = db.users.filter((x, idx) => x !== targetUser && idx !== targetIdx && String(x?.id) !== targetIdStr);

      // 3. שמירה מקומית + העלאה ישירה ל-Supabase ללא merge (כדי שהמשתמש לא יחזור מהענן)
      saveDb(db, false);
      const pushed = await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      if (!pushed) {
        // 4. שחזור המצב הקודם במקרה של כשל בשמירה לענן
        if (prevRawDb) {
          safeSetItem(STORAGE_KEY, prevRawDb);
          invalidateLocalDbCache();
        }
        throwErr('שגיאה בשמירת מחיקת המשתמש בענן Supabase. המצב הקודם שוחזר — נסה שוב.', 503);
      }
      return { ok: true, deletedId: targetUser.id } as T;
    }

    const u = db.users.find((x) => String(x.id) === String(uidRaw));
    if (!u) throwErr('המשתמש לא נמצא', 404);

    if (!action && method === 'PUT') {
      if (Number(u.id) === 1 && Number(me.id) !== 1) {
        throwErr('אין הרשאה לשנות את פרטי המנהל הראשי או את מספר הטלפון שלו', 403);
      }
      if (u.role === 'admin' || u.role === 'staff' || body.role === 'admin' || body.role === 'staff') {
        requireSuperAdmin();
      }
      const prevUserName = u.name;
      if (body.name !== undefined) {
        const nextName = String(body.name).trim();
        if (nextName) {
          u.name = nextName;
          if (prevUserName && nextName !== prevUserName) {
            // סנכרון אוטומטי של השם העדכני בכל ההזמנות המשויכות ל-user_id זה
            for (const ord of db.orders) {
              if (Number(ord.payer_id) === Number(u.id)) {
                ord.payer_name = nextName;
              }
              if (Number(ord.user_id) === Number(u.id) && ord.recipient_name === prevUserName) {
                ord.recipient_name = nextName;
              }
            }
          }
        }
      }
      if (body.phone !== undefined) {
        const nextPhone = String(body.phone).trim();
        if (Number(u.id) !== 1 && nextPhone.replace(/\D/g, '').slice(-9) === '542452100') {
          throwErr('מספר הטלפון 054-245-2100 שמור למנהל הראשי בלבד', 403);
        }
        u.phone = nextPhone;
      }
      if (body.email !== undefined && String(body.email).trim()) u.email = String(body.email).trim().toLowerCase();
      if (body.role) u.role = body.role;
      if (body.roleLabel !== undefined) u.roleLabel = String(body.roleLabel).trim();
      if (body.permissions !== undefined && typeof body.permissions === 'object') u.permissions = body.permissions;
      // body.balance מתעלמים בכוונה בעדכון הגדרות משתמש — היתרה מנוהלת אך ורק דרך הכרטסת
      const isChangingPricingFields =
        (body.discount_percent !== undefined && Number(body.discount_percent) !== Number(u.discount_percent ?? 0)) ||
        (body.fixed_discount !== undefined && Number(body.fixed_discount) !== Number(u.fixed_discount ?? 0)) ||
        (body.discount_note !== undefined && String(body.discount_note || '').trim() !== String(u.discount_note || '').trim()) ||
        (body.custom_prices !== undefined &&
          JSON.stringify(body.custom_prices || {}) !== JSON.stringify(u.custom_prices || {})) ||
        (body.default_pricing_mode !== undefined &&
          String(body.default_pricing_mode || 'regular') !== String(u.default_pricing_mode || 'regular'));
      if (isChangingPricingFields) {
        requireSuperAdmin();
      }
      if (me.role === 'admin') {
        if (body.discount_percent !== undefined) u.discount_percent = Math.max(0, Math.min(100, Number(body.discount_percent)));
        if (body.fixed_discount !== undefined) u.fixed_discount = Math.max(0, Number(body.fixed_discount) || 0);
        if (body.discount_note !== undefined) u.discount_note = String(body.discount_note).trim();
        if (body.custom_prices !== undefined && typeof body.custom_prices === 'object') u.custom_prices = body.custom_prices;
        if (body.default_pricing_mode !== undefined) {
          const pm = String(body.default_pricing_mode || '');
          u.default_pricing_mode = ['regular', 'cost', 'custom'].includes(pm)
            ? (pm as 'regular' | 'cost' | 'custom')
            : 'regular';
        }
      }
      if (body.customer_type !== undefined) {
        const ct = String(body.customer_type || '');
        (u as { customer_type?: string | null }).customer_type =
          ['bakery', 'supplier', 'vip_regular', 'regular', 'casual'].includes(ct) ? ct : null;
      }
      if (body.notes !== undefined) u.notes = String(body.notes).trim();
      appendActivityLog({
        actorId: me.id,
        actorName: me.name,
        actorRole: me.role,
        action: 'עדכון משתמש/הרשאות',
        targetLabel: u.name,
      }, false);
      saveDb(db, false);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      return { ok: true } as T;
    }
    if (action === 'reset-password' && method === 'POST') {
      requireSuperAdmin();
      if (Number(u.id) === 1 && Number(me.id) !== 1) {
        throwErr('אין הרשאה לאפס או לשנות את סיסמת המנהל הראשי', 403);
      }
      if (u.role === 'customer') {
        throwErr('ללקוח רגיל אין סיסמת כניסה למערכת', 400);
      }
      const pw = String(body.password || DEFAULT_TEMP_PASSWORD).trim();
      if (pw.length < 4) throwErr('הסיסמה החדשה חייבת להכיל לפחות 4 תווים', 400);
      u.password = pw;
      if (pw === DEFAULT_TEMP_PASSWORD || body.mustChangePassword === true) {
        u.mustChangePassword = true;
      } else {
        u.mustChangePassword = false;
      }
      saveDb(db, false);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      return { ok: true } as T;
    }
    if (action === 'merge' && method === 'POST') {
      requireSuperAdmin();
      const targetId = Number(body.target_user_id || 0);
      if (!targetId || targetId === Number(u.id)) {
        throwErr('יש לבחור כרטיס יעד תקין לאיחוד', 400);
      }
      if (Number(u.id) === 1 || u.role === 'admin' || u.role === 'staff') {
        throwErr('לא ניתן למזג משתמש מערכת', 403);
      }
      const target = db.users.find((x) => Number(x.id) === targetId);
      if (!target) throwErr('כרטיס היעד לא נמצא', 404);

      const sourceId = Number(u.id);
      const sourceName = u.name;
      let movedOrders = 0;
      let movedTx = 0;

      for (const ord of db.orders) {
        let touched = false;
        if (Number(ord.user_id) === sourceId) {
          ord.user_id = target.id;
          if (ord.recipient_name === sourceName) ord.recipient_name = target.name;
          touched = true;
        }
        if (Number(ord.payer_id) === sourceId) {
          ord.payer_id = target.id;
          ord.payer_name = target.name;
          touched = true;
        }
        if (touched) movedOrders += 1;
      }

      for (const tx of db.transactions) {
        if (Number(tx.user_id) === sourceId) {
          tx.user_id = target.id;
          movedTx += 1;
        }
      }

      for (const rep of db.supplier_payment_reports || []) {
        if (Number(rep.supplier_id) === sourceId) {
          rep.supplier_id = target.id;
          rep.supplier_name = target.name;
        }
      }

      // שימור מחירון אישי של היעד והשלמת חסרים מהכרטיס הכפול
      target.custom_prices = {
        ...(u.custom_prices || {}),
        ...(target.custom_prices || {}),
      };

      if (!Array.isArray(db.deleted_user_ids)) db.deleted_user_ids = [];
      if (!db.deleted_user_ids.includes(sourceId)) db.deleted_user_ids.push(sourceId);
      db.users = db.users.filter((x) => Number(x.id) !== sourceId);
      recalculateUserBalance(target.id);
      appendActivityLog({
        actorId: me.id,
        actorName: me.name,
        actorRole: me.role,
        action: 'איחוד כרטיס כפול',
        targetLabel: `${sourceName} (#${sourceId}) ← ${target.name} (#${target.id})`,
        details: `הועברו ${movedOrders} הזמנות ו-${movedTx} תנועות`,
      }, false);
      saveDb(db, false);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      return { ok: true, targetId: target.id, movedOrders, movedTx } as T;
    }

    if ((action === 'payment' || action === 'pay') && method === 'POST') {
      const now = new Date();
      const localToday = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
      const payDate = body.date ? String(body.date).slice(0, 10) : localToday;
      const allocationType: 'general' | 'friday' | 'order' =
        body.allocation_type === 'friday' || body.allocation_type === 'order'
          ? body.allocation_type
          : 'general';
      const fridayDateVal = body.friday_date ? String(body.friday_date).slice(0, 10) : null;
      const orderIdVal = body.order_id ? Number(body.order_id) : null;
      const baseNotes = String(body.notes || '').trim();
      const splitsInput = Array.isArray(body.splits)
        ? (body.splits as Array<{
            payment_method?: unknown;
            amount?: unknown;
            reference?: unknown;
            due_date?: unknown;
          }>)
        : null;

      const rowsToCreate =
        splitsInput && splitsInput.length > 0
          ? splitsInput
              .map((s) => ({
                amount: round2(Number(s.amount) || 0),
                payment_method: normalizePM(s.payment_method, 'transfer'),
                reference: String(s.reference || '').trim(),
                due_date: s.due_date ? String(s.due_date).slice(0, 10) : null,
              }))
              .filter((r) => r.amount > 0)
          : [
              {
                amount: round2(Number(body.amount) || 0),
                payment_method: normalizePM(body.payment_method, 'transfer'),
                reference: String(body.reference || '').trim(),
                due_date: body.due_date ? String(body.due_date).slice(0, 10) : null,
              },
            ].filter((r) => r.amount > 0);

      if (rowsToCreate.length === 0) throwErr('יש להזין סכום חיובי', 400);

      const splitGroupId =
        rowsToCreate.length > 1 ? `spl_${Date.now()}_${Math.random().toString(36).slice(2, 6)}` : null;

      const isOpeningBalance = Boolean(body.is_opening_balance);
      const isAdvance = Boolean(body.is_advance);
      for (const r of rowsToCreate) {
        const autoLabel = isOpeningBalance
          ? `יתרת פתיחה בזכות — ${u.name}`
          : isAdvance
          ? `מקדמה מאת ${u.name}`
          : allocationType === 'order' && orderIdVal
          ? `תשלום להזמנה #${orderIdVal}`
          : allocationType === 'friday' && fridayDateVal
          ? `תשלום לשישי ${fridayDateVal}`
          : `תשלום מאת ${u.name}`;
        upsertTransactionSafe(
          db,
          {
            uid: generateUniqueId('pay'),
            date: payDate,
            friday_date: isOpeningBalance || isAdvance ? null : fridayDateVal,
            type: 'income',
            category: isOpeningBalance
              ? 'יתרת פתיחה בזכות'
              : isAdvance
              ? 'מקדמה מלקוח'
              : u.role === 'supplier'
              ? 'סגירת חוב ספק'
              : 'תשלום מלקוח',
            payment_method: r.payment_method,
            amount: r.amount,
            user_id: uid,
            ...(u.uid ? { customer_uid: u.uid } : {}),
            notes: baseNotes || autoLabel,
            status: 'paid',
            is_paid: true,
            ...(isOpeningBalance ? { is_opening_balance: true } : {}),
            ...(r.reference ? { reference: r.reference, payment_reference: r.reference } : {}),
            ...(r.due_date ? { due_date: r.due_date } : {}),
            ...(body.payment_proof_image ? { payment_proof_image: String(body.payment_proof_image) } : {}),
            allocation_type: isOpeningBalance || isAdvance ? 'general' : allocationType,
            ...(!isOpeningBalance && !isAdvance && orderIdVal ? { order_id: orderIdVal } : { order_id: null }),
            ...(splitGroupId ? { split_group_id: splitGroupId } : {}),
          },
          body.client_request_id ? `${String(body.client_request_id)}_${r.payment_method}_${r.amount}` : null
        );
      }

      if (orderIdVal) {
        recalculateOrderPaymentFromTransactions(db, orderIdVal);
      }
      recalculateUserBalance(uid);
      saveDb(db, false);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
      return { ok: true, balance: u.balance, count: rowsToCreate.length } as T;
    }
    if (action === 'credit' && method === 'POST') {
      const amt = Number(body.amount);
      if (!amt || amt <= 0) throwErr('יש להזין סכום זיכוי חיובי', 400);
      if (body.order_id) {
        const ord = db.orders.find((o) => o.id === Number(body.order_id) && o.user_id === uid);
        if (ord) {
          ord.credit_discount = round2(ord.credit_discount + amt);
          ord.total_amount = Math.max(0, round2(ord.total_amount - amt));
        }
      }
      u.balance = round2(u.balance + amt);
      saveDb(db, false);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
      return { ok: true } as T;
    }
    if (action === 'ledger' && method === 'GET') {
      const migrated = migrateLegacyPayerPaymentsOnce();
      if (recalculateUserBalance(uid) || migrated) {
        saveDb(db);
      }
      const uNameNorm = String(u.name || '').trim().toLowerCase();
      const orders = db.orders
        .filter((o) => {
          if (o.status === 'deleted_by_vendor' || o.is_test_order) return false;
          if (Number(o.user_id) === uid) return true;
          if (o.payer_id != null && Number(o.payer_id) === uid) return true;
          // תאימות לאחור להזמנות ישנות שנוצרו לפני payer_id
          if (o.payer_id == null && uNameNorm && String(o.payer_name || '').trim().toLowerCase() === uNameNorm) {
            return true;
          }
          return false;
        })
        .sort((a, b) => (b.friday_date || '').localeCompare(a.friday_date || '') || b.id - a.id)
        .map(hydrateOrder);
      const transactions = db.transactions
        .filter((t) => t.user_id === uid)
        .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
      const paymentReports = (db.supplier_payment_reports || [])
        .filter((r) => r.supplier_id === uid)
        .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);
      return { user: sanitizeUser(u), orders, transactions, paymentReports } as T;
    }
  }

  // --- EDIT OR DELETE TRANSACTION (עריכה בדיעבד / מחיקת תנועה ותשלום כולל עדכון יתרה וסנכרון מיידי) ---
  const txActionMatch = path.match(/^\/api\/(?:finance\/)?transactions\/([^/]+)\/?$/);
  // --- CUSTOMER / IMPERSONATION OWN TRANSACTIONS (SAFE READ FOR PAYMENTS TAB) ---
  if (path === '/api/me/transactions' && method === 'GET') {
    const targetUid = isOperator && q.get('user_id') ? Number(q.get('user_id')) : me.id;
    const list = db.transactions
      .filter((t) => Number(t.user_id) === Number(targetUid))
      .sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.id - a.id);
    return {
      transactions: list.map((t) => ({ ...t, user_name: t.user_id ? userMap.get(t.user_id)?.name || null : null })),
    } as T;
  }

  // --- CUSTOMER / IMPERSONATION SELF PROFILE UPDATE ---
  if (path === '/api/me/profile' && (method === 'PUT' || method === 'PATCH')) {
    const targetUid = isOperator && body.user_id ? Number(body.user_id) : me.id;
    const u = db.users.find((x) => Number(x.id) === Number(targetUid));
    if (!u) throwErr('המשתמש לא נמצא', 404);
    const prevName = u.name;
    if (body.name !== undefined) {
      const nextName = String(body.name).trim();
      if (nextName.length < 2) throwErr('יש להזין שם מלא (לפחות 2 תווים)', 400);
      u.name = nextName;
      if (prevName && nextName !== prevName) {
        for (const ord of db.orders) {
          if (Number(ord.user_id) === Number(u.id) && ord.recipient_name === prevName) {
            ord.recipient_name = nextName;
          }
          if (Number(ord.payer_id) === Number(u.id)) {
            ord.payer_name = nextName;
          }
        }
      }
    }
    if (body.phone !== undefined) {
      u.phone = String(body.phone).trim();
    }
    if (body.notes !== undefined) {
      u.notes = String(body.notes).trim();
    }
    saveDb(db, false);
    await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
    const { password: _pw, ...pubUser } = u;
    return { ok: true, user: pubUser } as T;
  }

  // --- ADMIN CANCEL ORDER WITH REASON & PAYMENT RESOLUTION (SEPARATE FROM PERMANENT DELETE) ---
  const orderCancelMatch = path.match(/^\/api\/orders\/(\d+)\/cancel$/);
  if (orderCancelMatch && method === 'POST') {
    const orderId = Number(orderCancelMatch[1]);
    const ord = db.orders.find((o) => Number(o.id) === orderId);
    if (!ord) throwErr('ההזמנה לא נמצאה', 404);
    const nowIso = new Date().toISOString();

    const isCustomerSelfCancel = !isOperator;
    if (isCustomerSelfCancel) {
      if (me.role !== 'customer' || Number(ord.user_id) !== Number(me.id)) {
        throwErr('אין הרשאה לבטל הזמנה זו', 403);
      }
      if (ord.status === 'cancelled' || ord.status === 'deleted_by_vendor') {
        throwErr('ההזמנה כבר בוטלה', 400);
      }
      if (isCancelPendingStatus(ord.status)) {
        throwErr('בקשת הביטול כבר ממתינה לאישור המוכר', 400);
      }
      if (ord.status === 'delivered') {
        throwErr('לא ניתן לבטל הזמנה שכבר נמסרה', 400);
      }
      if (!canCustomerSelfCancel(ord.friday_date)) {
        throwErr('מועד הביטול העצמי עבר (ניתן לבטל עד יום חמישי בשעה 23:59)', 400);
      }

      // בקשת ביטול ע"י לקוח -> עוברת ל-cancel_pending עד אישור מנהל (ללא מחיקת תשלום/הזמנה)
      ord.cancellationPreviousStatus = ord.status;
      ord.status = 'cancel_pending';
      ord.cancellationReason = 'customer_request';
      ord.cancellationVisibility = 'customer';
      ord.cancellationRequestedAt = nowIso;
      ord.cancellation_reason = 'בוטלה על ידי הלקוח';
      ord.updated_at = nowIso;

      appendActivityLog({
        actorId: me.id,
        actorName: me.name,
        actorRole: me.role,
        action: 'בקשת ביטול הזמנה ע"י לקוח',
        targetLabel: `הזמנה #${ord.id} — ${ord.recipient_name}`,
        details: 'ממתין לאישור מוכר',
      }, false);
      saveDb(db, false);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      return {
        ok: true,
        order: ord,
        customer_message: 'בקשת הביטול נשלחה וממתינה לאישור המוכר.',
      } as T;
    }

    // פעולות מנהל על הזמנה: דחיית בקשת ביטול / ביטול גלוי / מחיקת מנהל (מוסתר) / מחיקה לצמיתות
    if (body.action === 'reject_cancel') {
      const restoredStatus: OrderStatus =
        ord.cancellationPreviousStatus &&
        ord.cancellationPreviousStatus !== 'cancel_pending' &&
        ord.cancellationPreviousStatus !== 'cancelled'
          ? ord.cancellationPreviousStatus
          : 'pending';
      ord.status = restoredStatus;
      ord.cancellationRequestedAt = null;
      ord.cancellationResolvedAt = nowIso;
      ord.cancellationResolvedBy = me.name;
      ord.updated_at = nowIso;
      appendActivityLog({
        actorId: me.id,
        actorName: me.name,
        actorRole: me.role,
        action: 'דחיית בקשת ביטול',
        targetLabel: `הזמנה #${ord.id} — ${ord.recipient_name}`,
        details: `הוחזר לסטטוס ${restoredStatus}`,
      }, false);
      saveDb(db, false);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      return { ok: true, order: ord } as T;
    }

    const cancelMode = String(body.mode || 'visible_cancel') as
      | 'visible_cancel'
      | 'admin_delete'
      | 'permanent_delete';
    const requestedVisibility =
      cancelMode === 'admin_delete'
        ? 'hidden'
        : body.cancellationVisibility === 'hidden'
        ? 'hidden'
        : 'customer';

    // אכיפת admin בלבד עבור מחיקת מנהל (מוסתר), מחיקה לצמיתות ודריסת נראות
    if (
      cancelMode === 'admin_delete' ||
      cancelMode === 'permanent_delete' ||
      requestedVisibility === 'hidden'
    ) {
      requireSuperAdmin();
    }

    if (cancelMode === 'permanent_delete') {
      if (!Array.isArray(db.deleted_order_ids)) db.deleted_order_ids = [];
      if (!Array.isArray(db.deleted_uids)) db.deleted_uids = [];
      if (!db.deleted_order_ids.includes(orderId)) db.deleted_order_ids.push(orderId);
      if (ord.uid && !db.deleted_uids.includes(ord.uid)) db.deleted_uids.push(ord.uid);
      const affectedUid = ord.user_id;
      const affectedPayer = ord.payer_id;
      const targetName = ord.recipient_name;
      const targetTotal = ord.total_amount;

      db.orders = db.orders.filter((o) => Number(o.id) !== orderId);
      db.order_items = db.order_items.filter((oi) => Number(oi.order_id) !== orderId);

      if (affectedUid != null) recalculateUserBalance(Number(affectedUid));
      if (affectedPayer != null) recalculateUserBalance(Number(affectedPayer));

      appendDeletionAuditLog({
        ledgerType: 'user',
        targetLabel: `מחיקה לצמיתות — הזמנה #${orderId} (${targetName})`,
        amount: targetTotal,
        deletedBy: me.name || 'מנהל',
        reason: String(body.cancellationNote || body.reason || 'מחיקה לצמיתות ע"י מנהל').trim(),
        entityId: affectedUid ?? orderId,
        entityName: targetName,
      });
      appendActivityLog({
        actorId: me.id,
        actorName: me.name,
        actorRole: me.role,
        action: 'מחיקת הזמנה לצמיתות',
        targetLabel: `הזמנה #${orderId} — ${targetName}`,
      }, false);
      saveDb(db, false);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      return { ok: true, deleted: true } as T;
    }

    const reasonCode =
      cancelMode === 'admin_delete'
        ? 'admin_delete'
        : String(
            body.cancellationReason ||
              (isCancelPendingStatus(ord.status) || ord.cancellationReason === 'customer_request'
                ? 'customer_request'
                : 'customer_changed_mind')
          ).trim();
    const reasonText =
      String(body.reason || '').trim() ||
      CANCELLATION_REASON_LABELS[reasonCode] ||
      'בוטלה ע"י המוכר';
    const rejectPending = body.reject_pending_tx !== false;
    const paidResRaw = String(body.paid_resolution || '');

    if (ord.status !== 'cancelled') {
      ord.pre_cancel_total = ord.total_amount;
      ord.pre_cancel_paid = ord.paid_amount;
      ord.pre_cancel_status = ord.cancellationPreviousStatus || ord.status;
    }

    const linkedTxs = db.transactions.filter(
      (t) => t.type === 'income' && (Number(t.order_id) === orderId || extractLinkedOrderIdFromTx(t) === orderId)
    );
    const pendingTxs = linkedTxs.filter((t) => t.status === 'pending');
    const approvedTxs = linkedTxs.filter((t) => t.status !== 'pending');

    if (rejectPending && pendingTxs.length > 0) {
      if (!Array.isArray(db.deleted_transaction_ids)) db.deleted_transaction_ids = [];
      if (!Array.isArray(db.deleted_uids)) db.deleted_uids = [];
      const rejectIds = new Set<number>();
      for (const pt of pendingTxs) {
        rejectIds.add(Number(pt.id));
        if (!db.deleted_transaction_ids.includes(Number(pt.id))) {
          db.deleted_transaction_ids.push(Number(pt.id));
        }
        if (pt.uid && !db.deleted_uids.includes(pt.uid)) {
          db.deleted_uids.push(pt.uid);
        }
      }
      db.transactions = db.transactions.filter((t) => !rejectIds.has(Number(t.id)));
    }

    const deleteApprovedPayment = Boolean(body.delete_approved_payment);
    const explicitCancelKind =
      body.cancel_kind === 'system_delete' || cancelMode === 'admin_delete' || requestedVisibility === 'hidden'
        ? ('system_delete' as const)
        : ('customer_request' as const);

    if (deleteApprovedPayment && approvedTxs.length > 0) {
      if (!Array.isArray(db.deleted_transaction_ids)) db.deleted_transaction_ids = [];
      if (!Array.isArray(db.deleted_uids)) db.deleted_uids = [];
      const delIds = new Set<number>();
      for (const at of approvedTxs) {
        delIds.add(Number(at.id));
        if (!db.deleted_transaction_ids.includes(Number(at.id))) {
          db.deleted_transaction_ids.push(Number(at.id));
        }
        if (at.uid && !db.deleted_uids.includes(at.uid)) {
          db.deleted_uids.push(at.uid);
        }
      }
      db.transactions = db.transactions.filter((t) => !delIds.has(Number(t.id)));
      ord.paid_amount = 0;
    }

    if (Array.isArray(ord.paymentSubmissions)) {
      ord.paymentSubmissions = ord.paymentSubmissions.map((s) =>
        s.status === 'pending_approval' ? { ...s, status: 'deleted' as const, reviewedAt: nowIso, reviewedBy: me.name } : s
      );
    }

    let resolution: 'credit_kept' | 'refund_manual' | 'pending_rejected' | 'unpaid' = 'unpaid';
    if (!deleteApprovedPayment && (approvedTxs.length > 0 || Number(ord.paid_amount || 0) > 0)) {
      resolution = paidResRaw === 'refund_manual' ? 'refund_manual' : 'credit_kept';
    } else if (pendingTxs.length > 0 && rejectPending) {
      resolution = 'pending_rejected';
    }

    ord.status = explicitCancelKind === 'system_delete' ? 'deleted_by_vendor' : 'cancelled';
    ord.cancelKind = explicitCancelKind;
    ord.cancelReason = reasonText;
    ord.visibility = explicitCancelKind === 'system_delete' ? 'hidden_system_deleted' : 'visible_to_customer';
    if (explicitCancelKind === 'system_delete') {
      ord.deletedAt = nowIso;
    }
    if (ord.stockDeducted) {
      ord.stockDeducted = false;
    }
    ord.cancelled_by = reasonCode === 'customer_request' ? 'customer' : 'vendor';
    ord.cancelled_at = nowIso;
    ord.cancellation_reason = reasonText;
    ord.cancellationReason = reasonCode;
    ord.cancellationVisibility = explicitCancelKind === 'system_delete' ? 'hidden' : requestedVisibility;
    ord.cancellationResolvedAt = nowIso;
    ord.cancellationResolvedBy = me.name;
    ord.cancellationNote = String(body.cancellationNote || '').trim() || null;
    ord.cancellation_payment_resolution = resolution;
    ord.updated_at = nowIso;

    if (ord.user_id != null) recalculateUserBalance(Number(ord.user_id));
    if (ord.payer_id != null) recalculateUserBalance(Number(ord.payer_id));

    if (cancelMode === 'admin_delete' || requestedVisibility === 'hidden') {
      appendDeletionAuditLog({
        ledgerType: 'user',
        targetLabel: `מחיקת מנהל (מוסתר) — הזמנה #${ord.id} (${ord.recipient_name})`,
        amount: ord.total_amount,
        deletedBy: me.name || 'מנהל',
        reason: String(body.cancellationNote || reasonText || 'מחיקת מנהל').trim(),
        entityId: ord.user_id ?? ord.id,
        entityName: ord.recipient_name,
      });
    }

    appendActivityLog({
      actorId: me.id,
      actorName: me.name,
      actorRole: me.role,
      action: requestedVisibility === 'hidden' ? 'מחיקת מנהל (מוסתר מהלקוח)' : 'ביטול הזמנה',
      targetLabel: `הזמנה #${ord.id} — ${ord.recipient_name}`,
      details: `${reasonText}${resolution === 'credit_kept' ? ' (התשלום נשמר לזכות הלקוח)' : resolution === 'refund_manual' ? ' (החזר בטיפול)' : ''}`,
    }, false);
    saveDb(db, false);
    void pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
    return { ok: true, order: ord } as T;
  }

  // --- CUSTOMER / IMPERSONATION MARK ORDER AS SENT TO SELLER ON WHATSAPP ---
  const orderWaSentMatch = path.match(/^\/api\/orders\/(\d+)\/whatsapp-sent$/);
  if (orderWaSentMatch && method === 'POST') {
    const orderId = Number(orderWaSentMatch[1]);
    const ord = db.orders.find((o) => Number(o.id) === orderId);
    if (!ord) throwErr('ההזמנה לא נמצאה', 404);
    if (!isOperator && Number(ord.user_id) !== Number(me.id) && Number(ord.payer_id) !== Number(me.id)) {
      throwErr('אין הרשאה לעדכן הזמנה זו', 403);
    }
    const nowIso = new Date().toISOString();
    ord.whatsapp_sent_at = ord.whatsapp_sent_at || nowIso;
    ord.whatsappMarkedSentAt = ord.whatsappMarkedSentAt || nowIso;
    if (ord.status === 'awaiting_approval') {
      ord.status = 'pending';
    }
    ord.updated_at = nowIso;
    saveDb(db, false);
    void pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
    return { ok: true, whatsapp_sent_at: ord.whatsapp_sent_at, status: ord.status } as T;
  }

  // --- CUSTOMER / IMPERSONATION BIT PAYMENT PROOF UPLOAD (PENDING APPROVAL IN db.transactions) ---
  const orderProofMatch = path.match(/^\/api\/orders\/(\d+)\/payment-proof$/);
  if (orderProofMatch && method === 'POST') {
    const orderId = Number(orderProofMatch[1]);
    const ord = db.orders.find((o) => Number(o.id) === orderId);
    if (!ord) throwErr('ההזמנה לא נמצאה', 404);
    if (!isOperator && Number(ord.user_id) !== Number(me.id) && Number(ord.payer_id) !== Number(me.id)) {
      throwErr('אין הרשאה להעלות אסמכתא להזמנה זו', 403);
    }
    const proofImg = typeof body.payment_proof_image === 'string' && body.payment_proof_image.trim()
      ? body.payment_proof_image.trim()
      : null;
    const payRef = typeof body.payment_reference === 'string' && body.payment_reference.trim()
      ? body.payment_reference.trim()
      : null;
    if (!proofImg && !payRef) {
      throwErr('יש לצרף צילום מסך אסמכתא או להזין מספר אסמכתא לפני השליחה', 400);
    }
    const methodPm = normalizePM(body.payment_method, 'bit');
    const amountRaw = body.amount !== undefined ? Number(body.amount) : Number(ord.total_amount || 0);
    const amount = round2(Math.max(0.01, Number.isFinite(amountRaw) && amountRaw > 0 ? amountRaw : Number(ord.total_amount || 0)));
    const pmHe =
      methodPm === 'bit'
        ? 'ביט'
        : methodPm === 'paybox'
        ? 'פייבוקס'
        : methodPm === 'transfer'
        ? 'העברה בנקאית'
        : 'אחר';
    const baseNote = String(
      body.notes || `דיווח תשלום ${pmHe} מפורטל לקוח — הזמנה #${ord.id}`
    ).trim();
    const noteText = payRef && !baseNote.includes(payRef) ? `${baseNote} · אסמכתא: ${payRef}` : baseNote;
    const targetUid = ord.payer_id != null ? Number(ord.payer_id) : ord.user_id != null ? Number(ord.user_id) : me.id;
    const targetUser = targetUid ? userMap.get(targetUid) : null;
    const todayIso = toLocalISODate(new Date());

    const appendAdditional = Boolean(body.append_additional);
    if (appendAdditional || !Array.isArray(ord.paymentSubmissions)) {
      if (!Array.isArray(ord.paymentSubmissions)) ord.paymentSubmissions = [];
      ord.paymentSubmissions.push({
        id: generateUniqueId('sub'),
        orderId: ord.id,
        customerId: String(ord.user_id || targetUid || ''),
        method: methodPm === 'transfer' ? 'bank_transfer' : methodPm === 'cash' ? 'cash' : 'bit',
        declaredAmount: amount,
        receiptUrlOrData: proofImg || undefined,
        status: 'pending_approval',
        createdAt: new Date().toISOString(),
        note: noteText || undefined,
      });
    }
    // Idempotent in-place upsert unless append_additional=true (second receipt for order edit delta)
    const existingPending = appendAdditional
      ? undefined
      : db.transactions.find(
          (t) =>
            t.type === 'income' &&
            t.status === 'pending' &&
            Number(t.order_id) === Number(ord.id)
        );
    let savedTx: Transaction;
    if (existingPending) {
      existingPending.amount = amount;
      existingPending.payment_method = methodPm;
      if (proofImg) existingPending.payment_proof_image = proofImg;
      if (payRef) {
        existingPending.payment_reference = payRef;
        existingPending.reference = payRef;
      }
      existingPending.notes = noteText;
      existingPending.date = todayIso;
      existingPending.included_in_stall_closing = false;
      existingPending.stall_closing_date = null;
      savedTx = existingPending;
    } else {
      const txId = upsertTransactionSafe(
        db,
        {
          uid: generateUniqueId('pay'),
          date: todayIso,
          friday_date: ord.friday_date || null,
          type: 'income',
          category: ord.order_type === 'supplier' ? 'תשלום הזמנת ספק' : 'תשלום הזמנת לקוח',
          payment_method: methodPm,
          amount,
          user_id: targetUid,
          ...(targetUser?.uid ? { customer_uid: targetUser.uid } : {}),
          order_id: ord.id,
          allocation_type: 'order',
          notes: noteText,
          ...(payRef ? { reference: payRef, payment_reference: payRef } : {}),
          ...(proofImg ? { payment_proof_image: proofImg } : {}),
          status: 'pending',
          is_paid: false,
          included_in_stall_closing: false,
          stall_closing_date: null,
        },
        `pending_proof_ord_${ord.id}`
      );
      savedTx = db.transactions.find((t) => t.id === txId) || db.transactions[db.transactions.length - 1];
    }
    if (proofImg) ord.payment_proof_image = proofImg;
    if (payRef) ord.payment_reference = payRef;
    ord.updated_at = new Date().toISOString();

    appendActivityLog({
      actorId: me.id,
      actorName: me.name,
      actorRole: me.role,
      action: 'העלאת אסמכתא לתשלום (ממתין לאישור)',
      targetLabel: `הזמנה #${ord.id} — ${ord.recipient_name}`,
      details: `₪${amount.toFixed(2)}`,
    }, false);
    saveDb(db, false);
    await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
    return { ok: true, transaction: savedTx } as T;
  }

  // --- ADMIN MARK INCOME TRANSACTION AS REFUNDED (KEPT IN LEDGER HISTORY, EXCLUDED FROM CREDIT & INCOME) ---
  const txRefundMatch = path.match(/^\/api\/transactions\/([^/]+)\/refund$/);
  if (txRefundMatch && method === 'POST') {
    requireAdmin();
    const txIdRaw = decodeURIComponent(txRefundMatch[1]);
    const tx = db.transactions.find((t) => String(t.id) === txIdRaw);
    if (!tx) throwErr('רשומת התשלום לא נמצאה', 404);
    if (tx.type !== 'income') throwErr('ניתן לסמן כהוחזר רק תנועת הכנסה/תשלום', 400);
    if (tx.status === 'refunded') return { ok: true, transaction: tx } as T;

    const refundedAt = String(body.refunded_at || toLocalISODate(new Date())).slice(0, 10);
    const refundReason = String(body.refund_reason || '').trim() || null;

    tx.status = 'refunded';
    tx.is_paid = false;
    tx.refunded_at = refundedAt;
    tx.refund_reason = refundReason;

    const linkedOid = extractLinkedOrderIdFromTx(tx);
    if (linkedOid) {
      recalculateOrderPaymentFromTransactions(db, linkedOid);
    }
    if (tx.user_id != null) {
      recalculateUserBalance(Number(tx.user_id));
    }

    appendActivityLog({
      actorId: me.id,
      actorName: me.name,
      actorRole: me.role,
      action: 'סימון תשלום כהוחזר',
      targetLabel: `תשלום #${tx.id}`,
      details: `₪${Number(tx.amount || 0).toFixed(2)}${refundReason ? ` · ${refundReason}` : ''}`,
    }, false);
    saveDb(db, false);
    await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
    return { ok: true, transaction: tx } as T;
  }

  // --- ADMIN APPROVE / REJECT PENDING TRANSACTION IN-PLACE ---
  const txApproveRejectMatch = path.match(/^\/api\/transactions\/([^/]+)\/(approve|reject)$/);
  if (txApproveRejectMatch && method === 'POST') {
    requireAdmin();
    const txIdRaw = decodeURIComponent(txApproveRejectMatch[1]);
    const txAct = txApproveRejectMatch[2];
    const tx = db.transactions.find((t) => String(t.id) === txIdRaw);
    if (!tx) throwErr('רשומת התשלום לא נמצאה', 404);
    const linkedOid = extractLinkedOrderIdFromTx(tx);

    if (txAct === 'approve') {
      if (body.approved_amount !== undefined && Number(body.approved_amount) > 0) {
        tx.amount = round2(Number(body.approved_amount));
      }
      tx.status = 'paid';
      tx.is_paid = true;
      tx.paid_at = new Date().toISOString();
      tx.included_in_stall_closing = false;
      tx.stall_closing_date = null;
      if (linkedOid) {
        const linkedOrd = db.orders.find((o) => Number(o.id) === Number(linkedOid));
        if (linkedOrd && Array.isArray(linkedOrd.paymentSubmissions)) {
          linkedOrd.paymentSubmissions = linkedOrd.paymentSubmissions.map((s) =>
            s.status === 'pending_approval'
              ? {
                  ...s,
                  status: 'approved' as const,
                  approvedAmount: tx.amount,
                  reviewedAt: tx.paid_at || new Date().toISOString(),
                  reviewedBy: me.name,
                }
              : s
          );
        }
        recalculateOrderPaymentFromTransactions(db, linkedOid);
      }
      if (tx.user_id != null) {
        recalculateUserBalance(Number(tx.user_id));
      }
      appendActivityLog({
        actorId: me.id,
        actorName: me.name,
        actorRole: me.role,
        action: 'אישור תשלום לקוח (אסמכתא)',
        targetLabel: linkedOid ? `הזמנה #${linkedOid}` : `תנועה #${tx.id}`,
        details: `₪${Number(tx.amount || 0).toFixed(2)}`,
      }, false);
      saveDb(db, false);
      void pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      return { ok: true, transaction: tx } as T;
    } else {
      if (!Array.isArray(db.deleted_transaction_ids)) db.deleted_transaction_ids = [];
      if (!Array.isArray(db.deleted_uids)) db.deleted_uids = [];
      const numTxId = Number(tx.id);
      if (numTxId && !db.deleted_transaction_ids.includes(numTxId)) {
        db.deleted_transaction_ids.push(numTxId);
      }
      if (tx.uid && !db.deleted_uids.includes(tx.uid)) {
        db.deleted_uids.push(tx.uid);
      }
      db.transactions = db.transactions.filter((t) => String(t.id) !== txIdRaw);
      if (linkedOid) {
        const linkedOrd = db.orders.find((o) => Number(o.id) === Number(linkedOid));
        if (linkedOrd && Array.isArray(linkedOrd.paymentSubmissions)) {
          linkedOrd.paymentSubmissions = linkedOrd.paymentSubmissions.map((s) =>
            s.status === 'pending_approval'
              ? {
                  ...s,
                  status: 'deleted' as const,
                  reviewedAt: new Date().toISOString(),
                  reviewedBy: me.name,
                }
              : s
          );
        }
        recalculateOrderPaymentFromTransactions(db, linkedOid);
      }
      if (tx.user_id != null) {
        recalculateUserBalance(Number(tx.user_id));
      }
      appendActivityLog({
        actorId: me.id,
        actorName: me.name,
        actorRole: me.role,
        action: 'דחיית דיווח תשלום (אסמכתא)',
        targetLabel: linkedOid ? `הזמנה #${linkedOid}` : `תנועה #${tx.id}`,
        details: `₪${Number(tx.amount || 0).toFixed(2)}`,
      }, false);
      saveDb(db, false);
      void pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      return { ok: true, rejectedId: tx.id } as T;
    }
  }

  if (txActionMatch && method === 'DELETE') {
    requireAdmin();
    const txIdRaw = decodeURIComponent(txActionMatch[1]);
    const tx = db.transactions.find((t) => String(t.id) === txIdRaw);
    if (!tx) throwErr('רשומת התשלום/תנועה לא נמצאה', 404);

    if (!Array.isArray(db.deleted_transaction_ids)) db.deleted_transaction_ids = [];
    if (!Array.isArray(db.deleted_uids)) db.deleted_uids = [];
    const numTxId = Number(tx.id);
    if (numTxId && !db.deleted_transaction_ids.includes(numTxId)) {
      db.deleted_transaction_ids.push(numTxId);
    }
    if (tx.uid && !db.deleted_uids.includes(tx.uid)) {
      db.deleted_uids.push(tx.uid);
    }
    // אם זו שורה שנוצרה מתבנית הוצאה מתחדשת — סמן את התאריך כמדולג כדי שלא ייווצר שוב
    if (tx.recurring_expense_template_id) {
      const tpl = db.fixed_expenses.find((f) => f.id === tx.recurring_expense_template_id);
      if (tpl) {
        if (!Array.isArray(tpl.skipped_dates)) tpl.skipped_dates = [];
        const skipDt = String(tx.date || tx.friday_date || '').slice(0, 10);
        if (skipDt && !tpl.skipped_dates.includes(skipDt)) {
          tpl.skipped_dates.push(skipDt);
        }
      }
    }
    const linkedOrderId = extractLinkedOrderIdFromTx(tx);
    db.transactions = db.transactions.filter((t) => String(t.id) !== txIdRaw);
    // סנכרון מיידי של paid_amount בהזמנה המקושרת מתוך התנועות הפעילות שנותרו (מתקן את תקלת כרטסת נחמה)
    if (linkedOrderId) {
      recalculateOrderPaymentFromTransactions(db, linkedOrderId);
    }
    // חישוב מחדש עקבי של היתרה מתוך ההזמנות והתנועות שנותרו (מונע סטיות)
    if (tx.user_id != null) {
      recalculateUserBalance(Number(tx.user_id));
    }
    appendActivityLog({
      actorId: me.id,
      actorName: me.name,
      actorRole: me.role,
      action: 'מחיקת תנועה/תשלום',
      targetLabel: `תנועה #${tx.id} — ${tx.category || ''}`,
      details: `₪${tx.amount}`,
    }, false);
    saveDb(db, false);
    // mergeWithRemoteFirst: false כדי שהתנועה שנמחקה לא תחזור מהענן
    await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
    return { ok: true, deletedId: tx.id } as T;
  }

  if (txActionMatch && (method === 'PUT' || method === 'PATCH')) {
    requireAdmin();
    const txIdRaw = decodeURIComponent(txActionMatch[1]);
    const tx = db.transactions.find((t) => String(t.id) === txIdRaw);
    if (!tx) throwErr('רשומת התשלום לא נמצאה', 404);
    const nextAmount = body.amount !== undefined ? Number(body.amount) : tx.amount;
    if (!Number.isFinite(nextAmount) || nextAmount <= 0) {
      throwErr('יש להזין סכום תשלום חיובי', 400);
    }
    const nextMethod = normalizePM(body.payment_method, tx.payment_method);
    const nextNotes = body.notes !== undefined ? String(body.notes).trim() : tx.notes;

    const history = Array.isArray(tx.edit_history) ? [...tx.edit_history] : [];
    history.push({
      edited_at: new Date().toISOString(),
      edited_by: me.name,
      previous_amount: tx.amount,
      previous_method: tx.payment_method,
      previous_notes: tx.notes || '',
    });

    const prevLinkedOrd = extractLinkedOrderIdFromTx(tx);
    tx.amount = round2(nextAmount);
    tx.payment_method = nextMethod;
    tx.notes = nextNotes;
    const explicitPayDate =
      typeof body.paymentDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.paymentDate.slice(0, 10))
        ? body.paymentDate.slice(0, 10)
        : typeof body.payment_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.payment_date.slice(0, 10))
        ? body.payment_date.slice(0, 10)
        : body.date
        ? String(body.date).slice(0, 10)
        : null;
    if (explicitPayDate) {
      tx.paymentDate = explicitPayDate;
      tx.date = explicitPayDate;
    }
    if (body.reference !== undefined) tx.reference = String(body.reference || '').trim() || undefined;
    if (body.due_date !== undefined) tx.due_date = body.due_date ? String(body.due_date).slice(0, 10) : null;
    if (body.allocation_type === 'general' || body.allocation_type === 'friday' || body.allocation_type === 'order') {
      tx.allocation_type = body.allocation_type;
    }
    if (body.friday_date !== undefined) tx.friday_date = body.friday_date ? String(body.friday_date).slice(0, 10) : null;
    if (body.order_id !== undefined) {
      const nextOid = body.order_id ? Number(body.order_id) : null;
      tx.order_id = nextOid;
      if (nextOid) {
        tx.allocation_type = 'order';
        const linkedOrd = db.orders.find((o) => Number(o.id) === nextOid);
        if (linkedOrd?.friday_date) {
          tx.friday_date = linkedOrd.friday_date;
          const fd = linkedOrd.friday_date;
          const friDisp = /^\d{4}-\d{2}-\d{2}$/.test(fd)
            ? `${fd.slice(8, 10)}/${fd.slice(5, 7)}/${fd.slice(0, 4)}`
            : fd;
          if (!body.notes) {
            tx.notes = `הזמנה #${nextOid} · שישי ${friDisp}`;
          }
        }
      } else {
        tx.allocation_type = 'general';
        if (!body.notes) {
          tx.notes = 'מקדמה';
        }
      }
    }
    if (body.bakery_order_id !== undefined) {
      tx.bakery_order_id = body.bakery_order_id ? String(body.bakery_order_id).trim() : null;
    }
    if (body.payment_proof_image !== undefined) {
      tx.payment_proof_image = body.payment_proof_image ? String(body.payment_proof_image) : null;
    }
    if (body.included_in_stall_closing !== undefined) {
      tx.included_in_stall_closing = Boolean(body.included_in_stall_closing);
      tx.stall_closing_date = body.included_in_stall_closing
        ? String(body.stall_closing_date || tx.friday_date || tx.date || '').slice(0, 10) || null
        : null;
    }
    if (body.expense_scope === 'friday_direct' || body.expense_scope === 'period_overhead') {
      tx.expense_scope = body.expense_scope;
    }
    if (body.is_paid !== undefined) {
      tx.is_paid = Boolean(body.is_paid);
      tx.status = tx.is_paid ? 'paid' : 'unpaid';
    }
    if (body.status === 'paid' || body.status === 'unpaid') {
      tx.status = body.status;
      tx.is_paid = body.status === 'paid';
    }
    if (body.paid_at !== undefined) {
      tx.paid_at = body.paid_at ? String(body.paid_at) : null;
    }
    if (body.paid_time_mode === 'auto' || body.paid_time_mode === 'manual') {
      tx.paid_time_mode = body.paid_time_mode;
    }
    if (body.occurred_at !== undefined) {
      tx.occurred_at = body.occurred_at ? String(body.occurred_at) : null;
    }
    if (body.category !== undefined && String(body.category).trim()) {
      tx.category = String(body.category).trim();
    }
    tx.edit_history = history;

    const linkedOrdAfterEdit = extractLinkedOrderIdFromTx(tx);
    if (prevLinkedOrd && prevLinkedOrd !== linkedOrdAfterEdit) {
      recalculateOrderPaymentFromTransactions(db, prevLinkedOrd);
    }
    if (linkedOrdAfterEdit) {
      recalculateOrderPaymentFromTransactions(db, linkedOrdAfterEdit);
    }
    if (tx.user_id != null) {
      recalculateUserBalance(Number(tx.user_id));
    }

    appendActivityLog({
      actorId: me.id,
      actorName: me.name,
      actorRole: me.role,
      action: 'עריכת תשלום בדיעבד',
      targetLabel: `תשלום #${tx.id}`,
      details: `₪${history[history.length - 1].previous_amount} -> ₪${tx.amount}`,
    }, false);
    saveDb(db, false);
    // mergeWithRemoteFirst: false כדי שהעריכה המקומית לעולם לא תידרס חזרה ע"י העותק הישן מהענן
    await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
    return { ok: true, transaction: tx } as T;
  }

  // --- SUPPLIER / VENDOR PORTAL & CASH PAYMENT REPORTS ---
  if (path === '/api/supplier/portal' && method === 'GET') {
    let targetSup: StoredUser | undefined;
    if (me.role === 'supplier') {
      targetSup = me;
    } else if (isOperator) {
      const reqId = Number(q.get('supplier_id') || 0);
      targetSup = db.users.find((u) => u.id === reqId && u.role === 'supplier');
    }
    if (!targetSup) throwErr('הספק לא נמצא או שאין לך הרשאה', 403);

    const customMap = targetSup.custom_prices || {};
    const vendorProducts = sortProducts(db.products)
      .filter((p) => p.is_active)
      .map((p) => {
        const customVal = customMap[p.id];
        const vendorPrice =
          customVal !== undefined && !Number.isNaN(Number(customVal)) && Number(customVal) >= 0
            ? Number(customVal)
            : Number(p.supplier_price) > 0
            ? Number(p.supplier_price)
            : Number(p.customer_price) || 0;
        return {
          id: p.id,
          name: p.name,
          supplier_price: vendorPrice,
          image_url: p.image_url || null,
          sort_order: p.sort_order ?? p.id,
          is_active: true,
        };
      });

    const pNameMap = new Map(db.products.map((p) => [p.id, p.name]));
    const supOrders: Order[] = db.orders
      .filter(
        (o) =>
          o.user_id === targetSup!.id &&
          o.status !== 'cancelled' &&
          o.status !== 'deleted_by_vendor'
      )
      .sort((a, b) => (b.friday_date || '').localeCompare(a.friday_date || '') || b.id - a.id)
      .map((o) => {
        const items = db.order_items
          .filter((it) => it.order_id === o.id)
          .map((it) => ({
            ...it,
            product_name: pNameMap.get(it.product_id) || `מוצר #${it.product_id}`,
            cost_price_snapshot: 0, // הסתרה מוחלטת של מחיר העלות מהספק!
          }));
        const itemsSum = round2(
          items.reduce((s, it) => s + (Number(it.unit_price_snapshot) || 0) * (Number(it.quantity) || 0), 0)
        );
        return {
          ...o,
          order_type: 'supplier',
          friday_date: o.friday_date || getActiveWeekRange().fridayDate,
          total_amount: Number(o.total_amount) > 0 ? Number(o.total_amount) : itemsSum,
          items,
          created_by: null,
          updated_by: null,
          updated_at: null,
        };
      });

    const reports = (db.supplier_payment_reports || [])
      .filter((r) => r.supplier_id === targetSup!.id)
      .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id - a.id);

    // הוספת תשלומים היסטוריים מאושרים מטבלת transactions שאינם כפולים ב-reports
    const reportedApprovedNotes = new Set(
      reports.filter((r) => r.status === 'approved').map((r) => `report#${r.id}`)
    );
    const legacyPayments: SupplierPaymentReport[] = db.transactions
      .filter(
        (t) =>
          t.user_id === targetSup!.id &&
          t.type === 'income' &&
          !Array.from(reportedApprovedNotes).some((tag) => String(t.notes || '').includes(tag))
      )
      .map((t) => ({
        id: 100000 + t.id,
        supplier_id: targetSup!.id,
        supplier_name: targetSup!.name,
        amount: t.amount,
        payment_method: t.payment_method,
        status: 'approved' as const,
        notes: t.notes || t.category,
        created_at: t.date,
        approved_at: t.date,
      }));

    const combinedPayments = [...reports, ...legacyPayments].sort((a, b) =>
      b.created_at.localeCompare(a.created_at)
    );

    return {
      supplier: {
        id: targetSup.id,
        name: targetSup.name,
        phone: targetSup.phone,
        balance: targetSup.balance,
        notes: targetSup.notes,
      },
      products: vendorProducts,
      orders: supOrders,
      payments: combinedPayments,
    } as T;
  }

  if (path === '/api/supplier/orders' && method === 'POST') {
    await ensureInitialCloudHydration(true).catch(() => false);
    db = loadDb();
    let targetSup: StoredUser | undefined;
    if (me.role === 'supplier') {
      targetSup = db.users.find((u) => u.id === me.id);
    } else if (isOperator) {
      const reqId = Number(body.supplier_id || 0);
      targetSup = db.users.find((u) => u.id === reqId && u.role === 'supplier');
    }
    if (!targetSup) throwErr('הספק לא נמצא או שאין לך הרשאה', 403);

    const friday_date = String(body.friday_date || getActiveWeekRange().fridayDate).slice(0, 10);
    const rawItems = (Array.isArray(body.items) ? body.items : []) as Array<{
      product_id: number;
      quantity: number;
    }>;
    const validItems = rawItems.filter((i) => i.product_id && i.quantity > 0);
    if (!validItems.length) throwErr('יש לבחור לפחות מוצר אחד להזמנה', 400);

    const maxOrd = Math.max(0, ...db.orders.map((o) => Number(o.id) || 0));
    const orderId = Math.max(Number(db.nextIds.orders) || 1, maxOrd + 1);
    db.nextIds.orders = orderId + 1;

    const customMap = targetSup.custom_prices || {};
    const pMap = new Map(db.products.map((p) => [p.id, p]));
    let total_amount = 0;

    for (const it of validItems) {
      const p = pMap.get(Number(it.product_id));
      if (!p || !p.is_active) continue;
      const customVal = customMap[p.id];
      const unitPrice =
        customVal !== undefined && !Number.isNaN(Number(customVal)) && Number(customVal) >= 0
          ? Number(customVal)
          : Number(p.supplier_price) > 0
          ? Number(p.supplier_price)
          : Number(p.customer_price) || 0;
      total_amount += unitPrice * it.quantity;
      db.order_items.push({
        id: db.nextIds.order_items++,
        order_id: orderId,
        product_id: p.id,
        quantity: it.quantity,
        unit_price_snapshot: unitPrice,
        cost_price_snapshot: p.cost_price,
      });
    }
    total_amount = round2(total_amount);

    const isFromSupplierPortal = me.role === 'supplier';
    db.orders.push({
      id: orderId,
      user_id: targetSup.id,
      recipient_name: targetSup.name,
      friday_date,
      order_type: 'supplier',
      source: isFromSupplierPortal ? 'auto' : 'manual',
      delivery_fee: 0,
      credit_discount: 0,
      total_amount,
      paid_amount: 0,
      status: isFromSupplierPortal ? 'awaiting_approval' : 'pending',
      notes: String(body.notes || '').trim(),
      created_at: new Date().toISOString(),
      created_by: { id: me.id, name: me.name, role: me.role },
      updated_by: { id: me.id, name: me.name, role: me.role },
      updated_at: new Date().toISOString(),
    });

    // הזמנה שנשלחה ע"י הספק ממתינה לאישור מנהל ואינה משויכת לכרטסת/יתרה עד לאישור
    if (!isFromSupplierPortal) {
      targetSup.balance = round2((Number(targetSup.balance) || 0) - total_amount);
    }
    appendActivityLog(
      {
        actorId: me.id,
        actorName: me.name,
        actorRole: me.role,
        action: isFromSupplierPortal ? 'הזמנת ספק (ממתינה לאישור מנהל)' : 'הזמנת ספק חדשה',
        targetLabel: `הזמנה #${orderId} — ${targetSup.name}`,
        details: `₪${total_amount}`,
      },
      false
    );

    saveDb(db, false);
    const pushed = await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(
      () => false
    );
    if (!pushed) {
      throwErr('לא הצלחנו לשמור את ההזמנה בענן Supabase. נסה שוב.', 503);
    }
    return {
      ok: true,
      id: orderId,
      total_amount,
      friday_date,
      status: isFromSupplierPortal ? 'awaiting_approval' : 'pending',
    } as T;
  }

  // אישור או דחיית הזמנת ספק שממתינה לאישור מנהל
  const supOrderDecisionMatch = path.match(/^\/api\/supplier\/orders\/(\d+)\/(approve|reject)$/);
  if (supOrderDecisionMatch && method === 'POST') {
    if (!isOperator) throwErr('אין הרשאה לאישור הזמנת ספק', 403);
    await ensureInitialCloudHydration(true).catch(() => false);
    db = loadDb();
    const ordId = Number(supOrderDecisionMatch[1]);
    const decision = supOrderDecisionMatch[2] as 'approve' | 'reject';
    const ord = db.orders.find((o) => Number(o.id) === ordId);
    if (!ord) throwErr('ההזמנה לא נמצאה', 404);
    const sup = db.users.find((u) => Number(u.id) === Number(ord.payer_id || ord.user_id));

    if (decision === 'approve') {
      if (ord.status === 'awaiting_approval') {
        ord.status = 'pending';
        ord.updated_at = new Date().toISOString();
        ord.updated_by = { id: me.id, name: me.name, role: me.role };
        if (sup) {
          sup.balance = round2((Number(sup.balance) || 0) - (Number(ord.total_amount) || 0));
        }
      }
    } else {
      ord.status = 'cancelled';
      ord.updated_at = new Date().toISOString();
      ord.updated_by = { id: me.id, name: me.name, role: me.role };
    }
    saveDb(db, false);
    await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
    return { ok: true, id: ordId, status: ord.status } as T;
  }

  // שמירת שמות שבועיים לאגד מארזים מפורטל הספק (ללא שינוי כמויות/מוצרים)
  if (path === '/api/supplier/bundle-names' && method === 'POST') {
    await ensureInitialCloudHydration(true).catch(() => false);
    db = loadDb();
    const orderIds = Array.isArray(body.order_ids) ? body.order_ids.map(Number) : [];
    const names = Array.isArray(body.names) ? body.names.map((n: unknown) => String(n || '').trim()) : [];
    if (!orderIds.length) throwErr('לא נמצאו הזמנות באגד', 400);

    const nowIso = new Date().toISOString();
    let updatedCount = 0;
    orderIds.forEach((oid: number, idx: number) => {
      const ord = db.orders.find((o) => Number(o.id) === oid);
      if (!ord) return;
      if (me.role === 'supplier' && Number(ord.payer_id || ord.user_id) !== Number(me.id)) return;
      const newName = names[idx];
      if (newName) {
        ord.recipient_name = newName;
        ord.updated_at = nowIso;
        updatedCount += 1;
      }
    });
    saveDb(db, false);
    const pushed = await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(
      () => false
    );
    if (!pushed) {
      throwErr('שגיאה בשמירת השמות בענן. נסה שוב.', 503);
    }
    return { ok: true, updatedCount } as T;
  }

  if (path === '/api/supplier/payment-reports' && method === 'POST') {
    await ensureInitialCloudHydration(true).catch(() => false);
    db = loadDb();
    let targetSup: StoredUser | undefined;
    if (me.role === 'supplier') {
      targetSup = db.users.find((u) => u.id === me.id);
    } else if (isOperator) {
      const reqId = Number(body.supplier_id || 0);
      targetSup = db.users.find((u) => u.id === reqId && u.role === 'supplier');
    }
    if (!targetSup) throwErr('הספק לא נמצא', 403);

    const amount = round2(Number(body.amount) || 0);
    if (amount <= 0) throwErr('יש להזין סכום תשלום חיובי', 400);

    if (!db.supplier_payment_reports) db.supplier_payment_reports = [];
    const nextRepId = Math.max(
      Number(db.nextIds.supplier_payment_reports) || 1,
      db.supplier_payment_reports.reduce((m, r) => Math.max(m, Number(r.id) || 0), 0) + 1
    );
    db.nextIds.supplier_payment_reports = nextRepId + 1;

    const rawMethod = String(body.payment_method || 'transfer') as PaymentMethod;
    const allowedMethods: PaymentMethod[] = ['transfer', 'bit', 'paybox', 'cash'];
    const safeMethod: PaymentMethod = allowedMethods.includes(rawMethod) ? rawMethod : 'transfer';

    const report: SupplierPaymentReport = {
      id: nextRepId,
      supplier_id: targetSup.id,
      supplier_name: targetSup.name,
      amount,
      payment_method: safeMethod,
      status: 'pending',
      notes: String(body.notes || '').trim(),
      created_at: new Date().toISOString(),
      approved_at: null,
      approved_by: null,
    };
    db.supplier_payment_reports.push(report);

    appendActivityLog(
      {
        actorId: me.id,
        actorName: me.name,
        actorRole: me.role,
        action: 'דיווח תשלום במזומן מספק',
        targetLabel: `${targetSup.name} — ₪${amount}`,
      },
      false
    );

    saveDb(db, false);
    const pushed = await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(
      () => false
    );
    if (!pushed) {
      throwErr('שגיאה בשמירת דיווח התשלום בענן. נסה שוב.', 503);
    }
    return { ok: true, report } as T;
  }

  const rejectReportMatch = path.match(/^\/api\/supplier\/payment-reports\/(\d+)\/reject$/);
  if (rejectReportMatch && method === 'POST') {
    const canApprove = me.role === 'admin' || me.roleLabel === 'מנהל';
    if (!canApprove) {
      throwErr('דחיית דיווח תשלום מותרת למנהל בלבד', 403);
    }
    await ensureInitialCloudHydration(true).catch(() => false);
    db = loadDb();
    const repId = Number(rejectReportMatch[1]);
    const report = (db.supplier_payment_reports || []).find((r) => r.id === repId);
    if (!report) throwErr('דיווח התשלום לא נמצא', 404);
    report.status = 'rejected';
    report.approved_at = new Date().toISOString();
    report.approved_by = me.name;
    saveDb(db, false);
    await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
    return { ok: true, report } as T;
  }

  const approveReportMatch = path.match(/^\/api\/supplier\/payment-reports\/(\d+)\/approve$/);
  if (approveReportMatch && method === 'POST') {
    const canApprove = me.role === 'admin' || me.roleLabel === 'מנהל';
    if (!canApprove) {
      throwErr('אישור תשלומי ספק מותר למנהל ראשי או מנהל בלבד', 403);
    }
    const prevRawDb = safeGetItem(STORAGE_KEY);
    await ensureInitialCloudHydration(true).catch(() => false);
    db = loadDb();

    const repId = Number(approveReportMatch[1]);
    const report = (db.supplier_payment_reports || []).find((r) => r.id === repId);
    if (!report) throwErr('דיווח התשלום לא נמצא', 404);
    if (report.status === 'approved') {
      return { ok: true, report } as T;
    }

    const sup = db.users.find((u) => u.id === report.supplier_id);
    if (!sup) throwErr('הספק לא נמצא', 404);

    report.status = 'approved';
    report.approved_at = new Date().toISOString();
    report.approved_by = me.name;

    sup.balance = round2((Number(sup.balance) || 0) + report.amount);
    upsertTransactionSafe(
      db,
      {
        uid: generateUniqueId('pay'),
        date: getIsraelTodayISO(),
        friday_date: getActiveWeekRange().fridayDate,
        type: 'income',
        category: 'סגירת חוב ספק',
        payment_method: report.payment_method || 'cash',
        amount: report.amount,
        user_id: sup.id,
        notes: [
          `תשלום שאושר מאת ${sup.name}`,
          report.notes || '',
          `(report#${report.id})`,
        ]
          .filter(Boolean)
          .join(' · '),
      },
      `sup_rep_${report.id}`
    );

    appendActivityLog(
      {
        actorId: me.id,
        actorName: me.name,
        actorRole: me.role,
        action: 'אישור תשלום מזומן מספק',
        targetLabel: `${sup.name} — ₪${report.amount}`,
      },
      false
    );

    saveDb(db, false);
    const pushed = await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(
      () => false
    );
    if (!pushed) {
      if (prevRawDb) {
        safeSetItem(STORAGE_KEY, prevRawDb);
        invalidateLocalDbCache();
      }
      throwErr('שגיאה בשמירת אישור התשלום בענן. נסה שוב.', 503);
    }
    return { ok: true, report, newBalance: sup.balance } as T;
  }

  // --- INVENTORY ---
  if (path === '/api/inventory' && method === 'GET') {
    requireAdmin();
    const fri = String(q.get('friday_date') || getNextFridayISO()).slice(0, 10);
    const friOrders = db.orders.filter(
      (o) =>
        o.friday_date === fri &&
        o.status !== 'awaiting_approval' &&
        o.status !== 'cancelled' &&
        o.status !== 'deleted_by_vendor'
    );
    const orderTypeById = new Map(friOrders.map((o) => [o.id, o.order_type]));
    const items = sortProducts(db.products)
      .filter((p) => isBakeryOrderProduct(p))
      .map((p) => {
        let supplier_qty = 0;
        let customer_qty = 0;
        let charity_qty = 0;
        for (const oi of db.order_items) {
          const itemProd = prodMap.get(oi.product_id);
          const isPackRollup = Boolean(itemProd?.base_product_id && !isFalafelPitaPack(itemProd));
          const resolvedId = isPackRollup ? itemProd!.base_product_id! : oi.product_id;
          if (resolvedId !== p.id) continue;
          const mult = isPackRollup ? Math.max(1, Number(itemProd?.units_per_pack) || 1) : 1;
          const totalUnits = oi.quantity * mult;
          const ot = orderTypeById.get(oi.order_id);
          if (ot === 'supplier') supplier_qty += totalUnits;
          else if (ot === 'customer' || ot === 'special') customer_qty += totalUnits;
          else if (ot === 'charity') charity_qty += totalUnits;
        }
        const extra =
          db.friday_inventory.find((f) => f.friday_date === fri && f.product_id === p.id)?.extra_stall_qty ?? 0;
        const bakery_order_qty = Math.max(
          0,
          Number(db.friday_inventory.find((f) => f.friday_date === fri && f.product_id === p.id)?.bakery_order_qty) || 0
        );
        const ordered_total = Math.max(supplier_qty + customer_qty + charity_qty, bakery_order_qty);
        return {
          product_id: p.id,
          product_name: p.name,
          cost_price: p.cost_price,
          customer_price: p.customer_price,
          supplier_qty,
          customer_qty,
          charity_qty,
          bakery_order_qty,
          ordered_total,
          extra_stall_qty: extra,
          total_to_bake: ordered_total + extra,
        };
      });
    return { friday_date: fri, items } as T;
  }

  if (path === '/api/inventory' && method === 'PUT') {
    requireAdmin();
    const fri = String(body.friday_date || '').slice(0, 10);
    const pid = Number(body.product_id);
    const qty = Math.max(0, Math.floor(Number(body.extra_stall_qty || 0)));
    const ex = db.friday_inventory.find((f) => f.friday_date === fri && f.product_id === pid);
    if (ex) {
      if (body.extra_stall_qty !== undefined) ex.extra_stall_qty = qty;
      if (body.bakery_order_qty !== undefined) ex.bakery_order_qty = Math.max(0, Math.floor(Number(body.bakery_order_qty) || 0));
    } else {
      db.friday_inventory.push({
        friday_date: fri,
        product_id: pid,
        extra_stall_qty: qty,
        ...(body.bakery_order_qty !== undefined
          ? { bakery_order_qty: Math.max(0, Math.floor(Number(body.bakery_order_qty) || 0)) }
          : {}),
      });
    }
    saveDb(db);
    return { ok: true } as T;
  }

  // --- ORDER PLANNING (תכנון הזמנה למאפייה + המלצה מבוססת פחת והיסטוריה של עד 4 שבועות) ---
  if (path === '/api/planning' && method === 'GET') {
    requireAdmin();
    const fri = String(q.get('friday_date') || getNextFridayISO()).slice(0, 10);
    const activeOrders = db.orders.filter(
      (o) =>
        o.friday_date === fri &&
        o.status !== 'awaiting_approval' &&
        o.status !== 'cancelled' &&
        o.status !== 'deleted_by_vendor'
    );
    const orderTypeById = new Map(activeOrders.map((o) => [o.id, o.order_type]));

    // איתור עד 4 ימי שישי קודמים שבהם הייתה פעילות (מלאי דוכן או פחת)
    const pastFridaysSet = new Set<string>();
    for (const fi of db.friday_inventory) {
      if (fi.friday_date && fi.friday_date < fri && fi.extra_stall_qty > 0) {
        pastFridaysSet.add(fi.friday_date);
      }
    }
    for (const wl of db.waste_logs || []) {
      if (wl.friday_date && wl.friday_date < fri) {
        pastFridaysSet.add(wl.friday_date);
      }
    }
    const pastFridays = Array.from(pastFridaysSet)
      .sort((a, b) => b.localeCompare(a))
      .slice(0, 4);

    const items = sortProducts(db.products)
      .filter((p) => isBakeryOrderProduct(p))
      .map((p) => {
        let customer_qty = 0;
        let supplier_qty = 0;
        let package_qty = 0;
        for (const oi of db.order_items) {
          const itemProd = prodMap.get(oi.product_id);
          const isPackRollup = Boolean(itemProd?.base_product_id && !isFalafelPitaPack(itemProd));
          const resolvedId = isPackRollup ? itemProd!.base_product_id! : oi.product_id;
          if (resolvedId !== p.id) continue;
          const mult = isPackRollup ? Math.max(1, Number(itemProd?.units_per_pack) || 1) : 1;
          const totalUnits = oi.quantity * mult;
          const ot = orderTypeById.get(oi.order_id);
          if (ot === 'customer' || ot === 'special') customer_qty += totalUnits;
          else if (ot === 'supplier') supplier_qty += totalUnits;
          else if (ot === 'charity') package_qty += totalUnits;
        }
        const closed_total = customer_qty + supplier_qty + package_qty;

        // ניתוח עד 4 שבועות קודמים עבור המוצר
        const weekStats: Array<{ fri: string; extra: number; waste: number; freeSold: number }> = [];
        for (const pf of pastFridays) {
          const extraVal =
            db.friday_inventory.find((f) => f.friday_date === pf && f.product_id === p.id)
              ?.extra_stall_qty ?? 0;
          const wasteVal = (db.waste_logs || [])
            .filter((w) => w.friday_date === pf && w.product_id === p.id)
            .reduce((s, w) => s + (Number(w.quantity) || 0), 0);
          if (extraVal > 0 || wasteVal > 0) {
            weekStats.push({
              fri: pf,
              extra: extraVal,
              waste: wasteVal,
              freeSold: Math.max(0, extraVal - wasteVal),
            });
          }
        }

        const has_history = weekStats.length > 0;
        let avg_free_sold = 0;
        let last_waste = 0;
        let recommended_extra = 0;
        let recommendation_reason = 'אין היסטוריה קודמת';

        if (has_history) {
          const totalFreeSold = weekStats.reduce((s, w) => s + w.freeSold, 0);
          const totalWaste = weekStats.reduce((s, w) => s + w.waste, 0);
          avg_free_sold = Math.round(totalFreeSold / weekStats.length);
          const avgWaste = totalWaste / weekStats.length;
          last_waste = weekStats[0].waste;

          if (totalWaste === 0 && avg_free_sold > 0) {
            // המלאי נמכר כולו ללא פחת — מוסיפים 15%
            recommended_extra = Math.max(avg_free_sold + 1, Math.ceil(avg_free_sold * 1.15));
            recommendation_reason = `ממוצע מכירה חופשית: ${avg_free_sold} | פחת אחרון: 0 (+15% בגלל ביקוש מלא)`;
          } else {
            // ניכוי פחת חוזר מממוצע המכירה
            recommended_extra = Math.max(0, Math.round(avg_free_sold - avgWaste * 0.25));
            recommendation_reason = `ממוצע מכירה חופשית: ${avg_free_sold} | פחת אחרון: ${last_waste}`;
          }
        } else {
          // אומדן התחלתי שמרני כשאין היסטוריה (15% מההזמנות הסגורות)
          recommended_extra = closed_total > 0 ? Math.max(1, Math.round(closed_total * 0.15)) : 0;
          recommendation_reason = 'אין היסטוריה קודמת (אומדן התחלתי שמרני)';
        }

        const savedExtraEntry = db.friday_inventory.find(
          (f) => f.friday_date === fri && f.product_id === p.id
        );
        const extra_stall_qty = savedExtraEntry ? savedExtraEntry.extra_stall_qty : 0;

        return {
          product_id: p.id,
          product_name: p.name,
          cost_price: p.cost_price,
          customer_price: p.customer_price,
          customer_qty,
          supplier_qty,
          package_qty,
          closed_total,
          has_history,
          history_weeks_count: weekStats.length,
          avg_free_sold,
          last_waste,
          recommended_extra,
          recommendation_reason,
          extra_stall_qty,
          has_saved_extra: Boolean(savedExtraEntry),
        };
      });

    return { friday_date: fri, history_fridays: pastFridays, items } as T;
  }

  if (path === '/api/planning' && method === 'PUT') {
    requireAdmin();
    const fri = String(body.friday_date || '').slice(0, 10);
    const updates = Array.isArray(body.items)
      ? (body.items as Array<{ product_id: number; extra_stall_qty: number }>)
      : [];
    for (const u of updates) {
      const pid = Number(u.product_id);
      const qty = Math.max(0, Math.floor(Number(u.extra_stall_qty || 0)));
      const ex = db.friday_inventory.find((f) => f.friday_date === fri && f.product_id === pid);
      if (ex) ex.extra_stall_qty = qty;
      else db.friday_inventory.push({ friday_date: fri, product_id: pid, extra_stall_qty: qty });
    }
    saveDb(db, true);
    await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
    return { ok: true } as T;
  }

  // --- SUBSIDIZED ENTITIES & PAYMENTS ---
  if (path.startsWith('/api/subsidized')) {
    requireAdmin();
    const entities = db.subsidized_entities || [];
    const payments = db.subsidized_payments || [];

    if (path === '/api/subsidized' && method === 'GET') {
      const entityByName = new Map(entities.map((e) => [e.name.trim(), e.id]));
      const stats = new Map<number, { orders: number; units: number; cost: number; paid: number }>();
      for (const e of entities) stats.set(e.id, { orders: 0, units: 0, cost: 0, paid: 0 });

      let unlinkedCost = 0;
      let unlinkedUnits = 0;
      for (const o of db.orders) {
        if (o.order_type !== 'charity' || o.status === 'awaiting_approval') continue;
        const oItems = db.order_items.filter((oi) => oi.order_id === o.id);
        const cost = round2(oItems.reduce((s, it) => s + it.quantity * it.cost_price_snapshot, 0));
        const units = oItems.reduce((s, it) => s + it.quantity, 0);
        const eid = o.subsidized_entity_id ?? entityByName.get(o.recipient_name.trim()) ?? null;
        if (eid && stats.has(eid)) {
          const st = stats.get(eid)!;
          st.orders += 1;
          st.units += units;
          st.cost = round2(st.cost + cost);
        } else {
          unlinkedCost = round2(unlinkedCost + cost);
          unlinkedUnits += units;
        }
      }
      for (const p of payments) {
        if (stats.has(p.entity_id)) {
          stats.get(p.entity_id)!.paid = round2(stats.get(p.entity_id)!.paid + p.amount);
        }
      }

      const entMap = new Map(entities.map((e) => [e.id, e]));
      const hydrated = entities.map((e) => {
        const s = stats.get(e.id) || { orders: 0, units: 0, cost: 0, paid: 0 };
        return {
          ...e,
          total_orders: s.orders,
          total_units: s.units,
          total_cost: round2(s.cost),
          total_paid: round2(s.paid),
          net_subsidy_gap: round2(s.cost - s.paid),
        };
      });
      const total_cost = round2(hydrated.reduce((s, e) => s + e.total_cost, 0) + unlinkedCost);
      const total_paid = round2(hydrated.reduce((s, e) => s + e.total_paid, 0));
      const total_units = hydrated.reduce((s, e) => s + e.total_units, 0) + unlinkedUnits;

      return {
        entities: hydrated,
        payments: [...payments]
          .sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id)
          .map((p) => ({ ...p, entity_name: entMap.get(p.entity_id)?.name || '' })),
        totals: {
          total_cost,
          total_paid,
          net_subsidy_expense: round2(total_cost - total_paid),
          total_units,
        },
      } as T;
    }

    if (path === '/api/subsidized/entities' && method === 'POST') {
      const name = String(body.name || '').trim();
      if (!name) throwErr('יש להזין שם לגוף המסובסד', 400);
      if (entities.some((e) => e.name === name)) throwErr('כבר קיים גוף מסובסד בשם זה', 409);
      const id = db.nextIds.subsidized_entities!++;
      entities.push({
        id,
        name,
        phone: String(body.phone || '').trim(),
        notes: String(body.notes || '').trim(),
        is_active: true,
      });
      saveDb(db);
      return { id } as T;
    }

    const entMatch = path.match(/^\/api\/subsidized\/entities\/(\d+)$/);
    if (entMatch) {
      const eid = Number(entMatch[1]);
      const ent = entities.find((e) => e.id === eid);
      if (!ent) throwErr('הגוף המסובסד לא נמצא', 404);
      if (method === 'PUT') {
        const name = String(body.name || '').trim();
        if (!name) throwErr('יש להזין שם תקין', 400);
        if (entities.some((e) => e.name === name && e.id !== eid)) throwErr('כבר קיים גוף מסובסד בשם זה', 409);
        ent.name = name;
        ent.phone = String(body.phone || '').trim();
        ent.notes = String(body.notes || '').trim();
        for (const o of db.orders) {
          if (o.subsidized_entity_id === eid) o.recipient_name = name;
        }
        saveDb(db);
        return { ok: true } as T;
      }
      if (method === 'DELETE') {
        db.subsidized_entities = entities.filter((e) => e.id !== eid);
        db.subsidized_payments = payments.filter((p) => p.entity_id !== eid);
        for (const o of db.orders) {
          if (o.subsidized_entity_id === eid) o.subsidized_entity_id = null;
        }
        saveDb(db);
        return { ok: true } as T;
      }
    }

    if (path === '/api/subsidized/payments' && method === 'POST') {
      const entity_id = Number(body.entity_id);
      const amount = Number(body.amount);
      const ent = entities.find((e) => e.id === entity_id);
      if (!ent || !amount || amount <= 0) throwErr('יש לבחור גוף ולהזין סכום חיובי', 400);
      const id = db.nextIds.subsidized_payments!++;
      payments.push({
        id,
        entity_id,
        date: String(body.date || getIsraelTodayISO()).slice(0, 10),
        amount: round2(amount),
        payment_method: normalizePM(body.payment_method, 'cash'),
        notes: String(body.notes || `תשלום חודשי — ${ent.name}`).trim(),
        created_at: getIsraelTodayISO(),
      });
      saveDb(db);
      return { id } as T;
    }

    const payDel = path.match(/^\/api\/subsidized\/payments\/(\d+)$/);
    if (payDel && method === 'DELETE') {
      db.subsidized_payments = payments.filter((p) => p.id !== Number(payDel[1]));
      saveDb(db, false);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
      return { ok: true } as T;
    }
  }

  // --- FINANCE ---
  if (path.startsWith('/api/finance')) {
    requireAdmin();

    if (path === '/api/finance/waste' && method === 'GET') {
      const fri = String(q.get('friday_date') || getNextFridayISO()).slice(0, 10);
      const wMap = new Map((db.waste_logs || []).filter((w) => w.friday_date === fri).map((w) => [w.product_id, w]));
      const items = sortProducts(db.products)
        .filter((p) => p.is_active)
        .map((p) => {
          const w = wMap.get(p.id);
          const qty = w ? w.quantity : 0;
          const unitCost = w && w.unit_cost !== undefined ? w.unit_cost : p.cost_price;
          return {
            product_id: p.id,
            product_name: p.name,
            cost_price: round2(p.cost_price),
            effective_unit_cost: round2(unitCost),
            quantity: qty,
            line_cost: round2(qty * unitCost),
            notes: w?.notes || '',
          };
        });
      return {
        friday_date: fri,
        items,
        total_waste_units: items.reduce((s, i) => s + i.quantity, 0),
        total_waste_cost: round2(items.reduce((s, i) => s + i.line_cost, 0)),
      } as T;
    }

    if (path === '/api/finance/waste' && method === 'PUT') {
      const fri = String(body.friday_date || getNextFridayISO()).slice(0, 10);
      const rawItems = Array.isArray(body.items) ? body.items : [];
      if (!db.waste_logs) db.waste_logs = [];
      for (const row of rawItems) {
        const pid = Number(row.product_id);
        const qty = Math.max(0, Math.floor(Number(row.quantity) || 0));
        const notes = String(row.notes || '').trim();
        const p = prodMap.get(pid);
        if (!p) continue;
        db.waste_logs = db.waste_logs.filter((w) => !(w.friday_date === fri && w.product_id === pid));
        if (qty > 0) {
          const hist = (db.product_price_history || [])
            .filter((h) => h.product_id === pid && h.effective_date <= fri)
            .sort((a, b) => b.effective_date.localeCompare(a.effective_date) || b.id - a.id)[0];
          const baseUnitCost = round2(hist ? hist.cost_price : p.cost_price);
          const effectiveUnitCost =
            row.effective_unit_cost !== undefined
              ? Math.max(0, round2(Number(row.effective_unit_cost) || 0))
              : baseUnitCost;
          db.waste_logs.push({
            friday_date: fri,
            product_id: pid,
            quantity: qty,
            unit_cost: effectiveUnitCost,
            notes,
          });
        }
      }
      saveDb(db, false);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
      return { ok: true } as T;
    }

    const materializeRecurringExpenses = (): boolean => {
      let changed = false;
      // רישום אוטומטי ב-06:00 בשעון ישראל (Asia/Jerusalem) בלבד — ללא יצירת שורות עתידיות לפני המועד!
      const israelNow = getIsraelNowDateAndTime();
      const existingKeys = new Set<string>();
      for (const t of db.transactions) {
        if (t.recurring_key) existingKeys.add(t.recurring_key);
        if (t.uid && t.uid.startsWith('exp_rec_')) existingKeys.add(t.uid);
      }
      const deletedUids = new Set(db.deleted_uids || []);

      for (const fx of db.fixed_expenses) {
        // לעולם לא מנחשים start_date לתבניות ישנות ללא תאריך התחלה
        if (!fx.is_active || !fx.start_date) continue;
        const startIso = String(fx.start_date).slice(0, 10);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(startIso) || startIso > israelNow.date) continue;
        const scheduledTime =
          fx.scheduled_time && /^\d{2}:\d{2}$/.test(fx.scheduled_time) ? fx.scheduled_time : '06:00';
        const interval = Math.max(1, Math.floor(Number(fx.interval_count) || 1));
        const scope =
          fx.scope === 'period_overhead' || fx.scope === 'friday_direct'
            ? fx.scope
            : fx.frequency === 'monthly'
            ? 'period_overhead'
            : 'friday_direct';
        const skipped = new Set((fx.skipped_dates || []).map((d) => String(d).slice(0, 10)));

        const isDueNow = (occDate: string): boolean => {
          if (occDate < israelNow.date) return true;
          if (occDate === israelNow.date) return israelNow.time >= scheduledTime;
          return false;
        };

        const occurrences: string[] = [];
        if (fx.frequency === 'weekly') {
          let cur = resolveAccountingFriday(startIso);
          let guard = 0;
          while (cur <= israelNow.date && guard < 260) {
            if (cur >= startIso && isDueNow(cur)) occurrences.push(cur);
            const dt = new Date(`${cur}T12:00:00`);
            dt.setDate(dt.getDate() + interval * 7);
            cur = toLocalISODate(dt);
            guard++;
          }
        } else {
          const [sy, sm, sd] = startIso.split('-').map(Number);
          let step = 0;
          while (step < 120) {
            const targetMonthIdx = sm - 1 + step * interval;
            const ty = sy + Math.floor(targetMonthIdx / 12);
            const tm = (targetMonthIdx % 12) + 1;
            const maxDay = new Date(ty, tm, 0).getDate();
            const td = Math.min(sd, maxDay);
            const cur = `${ty}-${String(tm).padStart(2, '0')}-${String(td).padStart(2, '0')}`;
            if (cur > israelNow.date) break;
            if (cur >= startIso && isDueNow(cur)) occurrences.push(cur);
            step++;
          }
        }

        for (const occDate of occurrences) {
          if (skipped.has(occDate)) continue;
          const recKey = `exp_rec_${fx.id}_${occDate}`;
          if (existingKeys.has(recKey) || deletedUids.has(recKey)) continue;
          existingKeys.add(recKey);
          db.transactions.push({
            id: db.nextIds.transactions++,
            uid: recKey,
            date: occDate,
            friday_date: scope === 'friday_direct' ? resolveAccountingFriday(occDate) : null,
            type: 'expense',
            category: fx.name,
            payment_method: fx.payment_method,
            amount: round2(Number(fx.amount) || 0),
            user_id: null,
            notes: `🔄 הוצאה מתחדשת אוטומטית (${scheduledTime})`,
            expense_scope: scope,
            recurring_expense_template_id: fx.id,
            recurring_key: recKey,
            status: 'unpaid',
            is_paid: false,
            occurred_at: `${occDate}T${scheduledTime}:00`,
            paid_at: null,
          });
          changed = true;
        }
      }
      return changed;
    };

    if (path === '/api/finance/transactions' && method === 'GET') {
      if (isOperator && materializeRecurringExpenses()) {
        saveDb(db);
      }
      let list = [...db.transactions];
      if (!isOperator) {
        list = list.filter((t) => Number(t.user_id) === Number(me.id));
      } else if (q.get('user_id')) {
        const filterUid = Number(q.get('user_id'));
        list = list.filter((t) => Number(t.user_id) === filterUid);
      }
      if (q.get('friday_date')) list = list.filter((t) => t.friday_date === q.get('friday_date'));
      if (q.get('from_date')) list = list.filter((t) => t.date >= q.get('from_date')!);
      if (q.get('to_date')) list = list.filter((t) => t.date <= q.get('to_date')!);
      if (q.get('type')) list = list.filter((t) => t.type === q.get('type'));
      if (q.get('payment_method')) list = list.filter((t) => t.payment_method === q.get('payment_method'));
      list.sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
      return {
        transactions: list.map((t) => ({ ...t, user_name: t.user_id ? userMap.get(t.user_id)?.name || null : null })),
        deleted_transaction_ids: db.deleted_transaction_ids || [],
        deleted_uids: db.deleted_uids || [],
      } as T;
    }

    if (path === '/api/finance/stall-closeout' && method === 'POST') {
      const fri = String(body.friday_date || getNextFridayISO()).slice(0, 10);
      const date = String(body.date || getIsraelTodayISO()).slice(0, 10);
      const cash = Math.max(0, Number(body.cash_amount || 0));
      const bit = Math.max(0, Number(body.bit_amount || 0));
      const paybox = Math.max(0, Number(body.paybox_amount || 0));
      const transfer = Math.max(0, Number(body.transfer_amount || 0));
      if (cash <= 0 && bit <= 0 && paybox <= 0 && transfer <= 0) {
        throwErr('יש להזין סכום במזומן, בביט, בפייבוקס או בהעברה בנקאית', 400);
      }
      const ids: number[] = [];
      if (cash > 0) {
        const id = upsertTransactionSafe(
          db,
          {
            uid: generateUniqueId('pay'),
            date,
            friday_date: fri,
            type: 'income',
            category: 'מכירות דוכן שישי (מזומן)',
            payment_method: 'cash',
            amount: round2(cash),
            user_id: null,
            notes: String(body.notes || `סיכום קופה מזומן — ${fri}`),
          },
          body.client_request_id ? `${body.client_request_id}_cash` : `closeout_cash_${fri}`
        );
        ids.push(id);
      }
      if (bit > 0) {
        const id = upsertTransactionSafe(
          db,
          {
            uid: generateUniqueId('pay'),
            date,
            friday_date: fri,
            type: 'income',
            category: 'מכירות דוכן שישי (ביט)',
            payment_method: 'bit',
            amount: round2(bit),
            user_id: null,
            notes: String(body.notes || `סיכום קופה ביט — ${fri}`),
          },
          body.client_request_id ? `${body.client_request_id}_bit` : `closeout_bit_${fri}`
        );
        ids.push(id);
      }
      if (paybox > 0) {
        const id = upsertTransactionSafe(
          db,
          {
            uid: generateUniqueId('pay'),
            date,
            friday_date: fri,
            type: 'income',
            category: 'מכירות דוכן שישי (פייבוקס)',
            payment_method: 'paybox',
            amount: round2(paybox),
            user_id: null,
            notes: String(body.notes || `סיכום קופה פייבוקס — ${fri}`),
          },
          body.client_request_id ? `${body.client_request_id}_paybox` : `closeout_paybox_${fri}`
        );
        ids.push(id);
      }
      if (transfer > 0) {
        const id = upsertTransactionSafe(
          db,
          {
            uid: generateUniqueId('pay'),
            date,
            friday_date: fri,
            type: 'income',
            category: 'מכירות דוכן שישי (העברה בנקאית)',
            payment_method: 'transfer',
            amount: round2(transfer),
            user_id: null,
            notes: String(body.notes || `סיכום קופה העברה בנקאית — ${fri}`),
          },
          body.client_request_id ? `${body.client_request_id}_transfer` : `closeout_transfer_${fri}`
        );
        ids.push(id);
      }
      saveDb(db);
      return { ok: true, ids } as T;
    }

    if (path === '/api/finance/transactions/dedup' && method === 'POST') {
      requireAdmin();
      const deleteIds: number[] = Array.isArray(body.deleteIds)
        ? body.deleteIds.map((x: unknown) => Number(x)).filter((n: number) => Number.isFinite(n) && n > 0)
        : [];
      if (deleteIds.length === 0) return { ok: true, removed: 0 } as T;
      const deleteSet = new Set(deleteIds);
      if (!Array.isArray(db.deleted_transaction_ids)) db.deleted_transaction_ids = [];
      if (!Array.isArray(db.deleted_uids)) db.deleted_uids = [];
      const affectedUsers = new Set<number>();
      const affectedOrders = new Set<number>();
      let removed = 0;
      for (const tx of db.transactions) {
        if (deleteSet.has(Number(tx.id))) {
          removed += 1;
          if (!db.deleted_transaction_ids.includes(Number(tx.id))) {
            db.deleted_transaction_ids.push(Number(tx.id));
          }
          if (tx.uid && !db.deleted_uids.includes(tx.uid)) {
            db.deleted_uids.push(tx.uid);
          }
          if (tx.user_id != null) affectedUsers.add(Number(tx.user_id));
          const linkedOid = extractLinkedOrderIdFromTx(tx);
          if (linkedOid) affectedOrders.add(linkedOid);
        }
      }
      db.transactions = db.transactions.filter((t) => !deleteSet.has(Number(t.id)));
      for (const oid of affectedOrders) {
        recalculateOrderPaymentFromTransactions(db, oid);
      }
      for (const uid of affectedUsers) {
        recalculateUserBalance(uid);
      }
      appendActivityLog(
        {
          actorId: me.id,
          actorName: me.name,
          actorRole: me.role,
          action: 'ניקוי כפילויות בכרטסת תנועות',
          targetLabel: `נמחקו ${removed} רשומות כפולות (לאחר גיבוי)`,
          details: `IDs: ${deleteIds.join(', ')}`,
        },
        false
      );
      saveDb(db, false);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      return { ok: true, removed } as T;
    }

    if (path === '/api/finance/transactions' && method === 'POST') {
      const txType = body.type === 'expense' ? 'expense' : 'income';
      const txUserId = body.user_id ? Number(body.user_id) : null;
      const txCustUid = txUserId ? userMap.get(txUserId)?.uid || null : null;
      const isBakeryPay =
        txType === 'expense' &&
        (String(body.category || '').includes('מאפייה') || String(body.category || '').includes('מאפיה'));
      const txStatus: 'paid' | 'unpaid' =
        body.status === 'unpaid' || body.is_paid === false ? 'unpaid' : 'paid';
      const txDate = String(body.date || toLocalISODate(new Date())).slice(0, 10);
      const id = upsertTransactionSafe(
        db,
        {
          uid: generateUniqueId(isBakeryPay || txType === 'income' ? 'pay' : 'exp'),
          date: txDate,
          friday_date: body.friday_date ? String(body.friday_date).slice(0, 10) : null,
          type: txType,
          category: String(body.category || '').trim(),
          payment_method: normalizePM(body.payment_method, 'cash'),
          amount: round2(Number(body.amount || 0)),
          user_id: txUserId,
          ...(txCustUid ? { customer_uid: txCustUid } : {}),
          ...(body.bakery_order_id ? { bakery_order_id: String(body.bakery_order_id).trim() } : {}),
          notes: String(body.notes || '').trim(),
          ...(body.reference ? { reference: String(body.reference).trim() } : {}),
          ...(body.payment_proof_image ? { payment_proof_image: String(body.payment_proof_image) } : {}),
          ...(txType === 'expense'
            ? {
                expense_scope:
                  body.expense_scope === 'period_overhead'
                    ? 'period_overhead'
                    : body.expense_scope === 'friday_direct'
                    ? 'friday_direct'
                    : body.friday_date
                    ? 'friday_direct'
                    : 'period_overhead',
                status: txStatus,
                is_paid: txStatus === 'paid',
                occurred_at: body.occurred_at
                  ? String(body.occurred_at)
                  : `${txDate}T${body.scheduled_time || '06:00'}:00`,
                paid_at: txStatus === 'paid' ? String(body.paid_at || new Date().toISOString()) : null,
              }
            : {}),
        },
        body.client_request_id || body.idempotency_key || null
      );
      const linkedOidFromNewTx = body.order_id ? Number(body.order_id) : null;
      if (linkedOidFromNewTx && txType === 'income') {
        recalculateOrderPaymentFromTransactions(db, linkedOidFromNewTx);
      }
      if (txUserId && txType === 'income') {
        recalculateUserBalance(txUserId);
      }
      saveDb(db, false);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      return { id } as T;
    }

    // כלי התאמת תשלומי הזמנות לא מקושרים (מופעל אך ורק באישור ידני מהמודאל לאחר גיבוי JSON)
    if (path === '/api/finance/orders/reconcile-payments' && method === 'POST') {
      requireAdmin();
      const actions: Array<{ orderId: number; action: 'reset_paid' | 'convert_to_tx' }> = Array.isArray(body.actions)
        ? body.actions
        : [];
      const affectedUsers = new Set<number>();
      let resetCount = 0;
      let convertedCount = 0;
      for (const item of actions) {
        const oid = Number(item.orderId);
        const ord = db.orders.find((o) => Number(o.id) === oid);
        if (!ord) continue;
        if (ord.user_id != null) affectedUsers.add(Number(ord.user_id));
        if (ord.payer_id != null) affectedUsers.add(Number(ord.payer_id));

        if (item.action === 'reset_paid') {
          recalculateOrderPaymentFromTransactions(db, oid);
          resetCount += 1;
        } else if (item.action === 'convert_to_tx') {
          const safeTxs = deduplicateTransactionsDefensive(db.transactions);
          const activeSum = round2(
            safeTxs
              .filter((t) => t.type === 'income' && extractLinkedOrderIdFromTx(t) === oid)
              .reduce((s, t) => s + (Number(t.amount) || 0), 0)
          );
          const diffToConvert = round2(Math.max(0, (Number(ord.paid_amount) || 0) - activeSum));
          if (diffToConvert > 0.005) {
            const targetUid = ord.payer_id != null ? Number(ord.payer_id) : ord.user_id != null ? Number(ord.user_id) : null;
            upsertTransactionSafe(
              db,
              {
                uid: generateUniqueId('pay'),
                date: String(ord.friday_date || toLocalISODate(new Date())).slice(0, 10),
                friday_date: ord.friday_date || null,
                type: 'income',
                category: ord.order_type === 'supplier' ? 'תשלום הזמנת ספק' : 'תשלום הזמנת לקוח',
                payment_method: 'transfer',
                amount: diffToConvert,
                user_id: targetUid,
                ...(targetUid && userMap.get(targetUid)?.uid ? { customer_uid: userMap.get(targetUid)!.uid } : {}),
                order_id: oid,
                notes: `המרת תשלום היסטורי להזמנה #${oid} — ${ord.recipient_name}`,
              },
              `mig_ord_pay_${oid}`
            );
            recalculateOrderPaymentFromTransactions(db, oid);
            convertedCount += 1;
          }
        }
      }
      for (const uid of affectedUsers) {
        recalculateUserBalance(uid);
      }
      appendActivityLog(
        {
          actorId: me.id,
          actorName: me.name,
          actorRole: me.role,
          action: 'התאמת תשלומי הזמנות לכרטסת',
          targetLabel: `אופסו ${resetCount} · הומרו לתנועה ${convertedCount}`,
        },
        false
      );
      saveDb(db, false);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      return { ok: true, resetCount, convertedCount } as T;
    }

    if (path === '/api/finance/fixed-expenses' && method === 'GET') {
      if (materializeRecurringExpenses()) {
        saveDb(db);
      }
      return { fixed_expenses: db.fixed_expenses } as T;
    }
    if (path === '/api/finance/fixed-expenses' && method === 'POST') {
      const id = db.nextIds.fixed_expenses++;
      const freq = body.frequency === 'monthly' ? 'monthly' : 'weekly';
      const scope =
        body.scope === 'period_overhead' || body.scope === 'friday_direct'
          ? body.scope
          : freq === 'monthly'
          ? 'period_overhead'
          : 'friday_direct';
      db.fixed_expenses.push({
        id,
        uid: generateUniqueId('exp'),
        name: String(body.name || '').trim(),
        amount: round2(Number(body.amount || 0)),
        frequency: freq,
        interval_count: Math.max(1, Math.floor(Number(body.interval_count) || 1)),
        start_date: body.start_date ? String(body.start_date).slice(0, 10) : toLocalISODate(new Date()),
        scheduled_time:
          body.scheduled_time && /^\d{2}:\d{2}$/.test(String(body.scheduled_time))
            ? String(body.scheduled_time)
            : '06:00',
        ...(body.category ? { category: String(body.category).trim() } : {}),
        scope,
        payment_method: normalizePM(body.payment_method, 'transfer'),
        is_active: true,
        skipped_dates: [],
      });
      materializeRecurringExpenses();
      saveDb(db, false);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      return { id } as T;
    }
    if (path === '/api/finance/fixed-expenses/apply' && method === 'POST') {
      const freq = String(body.frequency || 'weekly');
      const fri = String(body.friday_date || getNextFridayISO()).slice(0, 10);
      const date = getIsraelTodayISO();
      const items = db.fixed_expenses.filter((f) => f.is_active && (freq === 'all' || f.frequency === freq));
      for (const f of items) {
        db.transactions.push({
          id: db.nextIds.transactions++,
          date,
          friday_date: fri,
          type: 'expense',
          category: f.name,
          payment_method: f.payment_method,
          amount: f.amount,
          user_id: null,
          notes: `[הוצאה קבועה] החלה לתקופה (${f.frequency === 'weekly' ? 'שבועי' : 'חודשי'})`,
        });
      }
      saveDb(db);
      return { ok: true, count: items.length } as T;
    }
    const fxMatch = path.match(/^\/api\/finance\/fixed-expenses\/(\d+)(\/toggle)?$/);
    if (fxMatch) {
      const fid = Number(fxMatch[1]);
      const fx = db.fixed_expenses.find((f) => f.id === fid);
      if (!fx) throwErr('ההוצאה לא נמצאה', 404);
      if (fxMatch[2] === '/toggle' && method === 'PATCH') {
        fx.is_active = !fx.is_active;
        saveDb(db);
        return { ok: true } as T;
      }
      if (method === 'PUT') {
        fx.name = String(body.name || fx.name).trim();
        fx.amount = round2(Number(body.amount || fx.amount));
        fx.frequency = body.frequency === 'monthly' ? 'monthly' : 'weekly';
        if (body.interval_count !== undefined) {
          fx.interval_count = Math.max(1, Math.floor(Number(body.interval_count) || 1));
        }
        if (body.start_date !== undefined) {
          fx.start_date = body.start_date ? String(body.start_date).slice(0, 10) : fx.start_date;
        }
        if (body.scope === 'friday_direct' || body.scope === 'period_overhead') {
          fx.scope = body.scope;
        }
        if (body.scheduled_time && /^\d{2}:\d{2}$/.test(String(body.scheduled_time))) {
          fx.scheduled_time = String(body.scheduled_time);
        }
        if (body.category !== undefined) {
          fx.category = String(body.category || '').trim() || undefined;
        }
        fx.payment_method = normalizePM(body.payment_method, fx.payment_method || 'transfer');
        materializeRecurringExpenses();
        saveDb(db, false);
        await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
        return { ok: true } as T;
      }
      if (method === 'DELETE') {
        if (!Array.isArray(db.deleted_fixed_expense_ids)) db.deleted_fixed_expense_ids = [];
        if (!db.deleted_fixed_expense_ids.includes(fid)) db.deleted_fixed_expense_ids.push(fid);
        db.fixed_expenses = db.fixed_expenses.filter((f) => f.id !== fid);
        saveDb(db, false);
        await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
        return { ok: true } as T;
      }
    }

    if (path === '/api/finance/pnl' && method === 'GET') {
      const modeRaw = q.get('mode') || 'friday';
      const mode: 'friday' | 'month' | 'custom' = modeRaw === 'month' || modeRaw === 'custom' ? modeRaw : 'friday';
      const fri = String(q.get('friday_date') || getNextFridayISO()).slice(0, 10);
      const month = String(q.get('month') || new Date().toISOString().slice(0, 7)).slice(0, 7);
      const fromD = String(q.get('from_date') || fri).slice(0, 10);
      const toD = String(q.get('to_date') || fri).slice(0, 10);

      let from = fri;
      let to = fri;
      let label = fri;
      let weeklyFactor = 1;
      let monthlyFactor = 1 / 4.3333;

      if (mode === 'month') {
        const b = getMonthBounds(month);
        from = b.from;
        to = b.to;
        label = month;
        weeklyFactor = b.fridays;
        monthlyFactor = 1;
      } else if (mode === 'custom') {
        from = fromD <= toD ? fromD : toD;
        to = fromD <= toD ? toD : fromD;
        label = `${from} — ${to}`;
        const days = Math.max(1, Math.round((new Date(`${to}T12:00:00`).getTime() - new Date(`${from}T12:00:00`).getTime()) / 86400000) + 1);
        weeklyFactor = days / 7;
        monthlyFactor = days / 30.4375;
      }

      const inRange = (d: string) => d >= from && d <= to;
      const pOrders = db.orders.filter(
        (o) => inRange(o.friday_date) && o.status !== 'awaiting_approval'
      );
      const pOrderMap = new Map(pOrders.map((o) => [o.id, o]));
      const customer_orders_revenue = round2(
        pOrders
          .filter((o) => o.order_type === 'customer' || o.order_type === 'special')
          .reduce((s, o) => s + o.total_amount, 0)
      );
      const supplier_orders_revenue = round2(pOrders.filter((o) => o.order_type === 'supplier').reduce((s, o) => s + o.total_amount, 0));

      let orders_cogs = 0;
      let period_subsidized_cost = 0;
      let period_subsidized_units = 0;
      for (const oi of db.order_items) {
        const ord = pOrderMap.get(oi.order_id);
        if (!ord) continue;
        if (ord.order_type === 'charity') {
          period_subsidized_cost += oi.quantity * oi.cost_price_snapshot;
          period_subsidized_units += oi.quantity;
        } else {
          orders_cogs += oi.quantity * oi.cost_price_snapshot;
        }
      }

      // פחת סוף יום
      let waste_cost = 0;
      let waste_units = 0;
      const wasteByDateProd = new Map<string, number>();
      for (const w of db.waste_logs || []) {
        if (!inRange(w.friday_date)) continue;
        waste_units += w.quantity;
        waste_cost += w.quantity * w.unit_cost;
        const k = `${w.friday_date}_${w.product_id}`;
        wasteByDateProd.set(k, (wasteByDateProd.get(k) || 0) + w.quantity);
      }
      waste_cost = round2(waste_cost);

      let extra_stall_cogs = 0;
      let extra_stall_units = 0;
      for (const fi of db.friday_inventory) {
        if (!inRange(fi.friday_date)) continue;
        const p = prodMap.get(fi.product_id);
        const wastedQty = wasteByDateProd.get(`${fi.friday_date}_${fi.product_id}`) || 0;
        const soldExtra = Math.max(0, fi.extra_stall_qty - wastedQty);
        extra_stall_units += soldExtra;
        extra_stall_cogs += soldExtra * (p?.cost_price ?? 0);
      }
      extra_stall_cogs = round2(extra_stall_cogs);

      const pTx = db.transactions.filter((t) => inRange(t.friday_date || t.date));
      let walkin_stall_cash = 0;
      let walkin_stall_bit = 0;
      let walkin_stall_paybox = 0;
      let walkin_stall_transfer = 0;
      let variable_expenses = 0;
      let bakery_cash_purchases = 0;
      let posted_fixed_expenses = 0;
      const expMap = new Map<string, number>();
      const rec = {
        cash: { in: 0, out: 0, net: 0 },
        bit: { in: 0, out: 0, net: 0 },
        paybox: { in: 0, out: 0, net: 0 },
        transfer: { in: 0, out: 0, net: 0 },
      };

      for (const t of pTx) {
        const rawPm = normalizePM(t.payment_method, 'cash');
        const pm: 'cash' | 'bit' | 'paybox' | 'transfer' =
          rawPm === 'cash'
            ? 'cash'
            : rawPm === 'bit'
            ? 'bit'
            : rawPm === 'paybox'
            ? 'paybox'
            : 'transfer';
        if (t.type === 'income') {
          rec[pm].in = round2(rec[pm].in + t.amount);
          if (t.category.includes('דוכן')) {
            if (pm === 'cash') walkin_stall_cash += t.amount;
            else if (pm === 'bit') walkin_stall_bit += t.amount;
            else if (pm === 'paybox') walkin_stall_paybox += t.amount;
            else walkin_stall_transfer += t.amount;
          }
        } else {
          rec[pm].out = round2(rec[pm].out + t.amount);
          if (t.notes.includes('[הוצאה קבועה]')) posted_fixed_expenses += t.amount;
          else if (t.category.includes('רכש מאפייה')) bakery_cash_purchases += t.amount;
          else {
            variable_expenses += t.amount;
            expMap.set(t.category, round2((expMap.get(t.category) || 0) + t.amount));
          }
        }
      }
      rec.cash.net = round2(rec.cash.in - rec.cash.out);
      rec.bit.net = round2(rec.bit.in - rec.bit.out);
      rec.paybox.net = round2(rec.paybox.in - rec.paybox.out);
      rec.transfer.net = round2(rec.transfer.in - rec.transfer.out);

      // שילוב אוטומטי של פדיון מזומן נטו מסופר הקופה (סגירה פחות פתיחה) עבור ימי שישי בטווח
      const cashRegisters = loadAllCashRegisters();
      for (const [fDate, reg] of Object.entries(cashRegisters)) {
        if (!inRange(fDate)) continue;
        if (reg.netCashRevenue > 0) {
          const hasStallTxForDate = pTx.some(
            (t) =>
              (t.friday_date || t.date) === fDate &&
              t.type === 'income' &&
              t.payment_method === 'cash' &&
              t.category.includes('דוכן')
          );
          if (!hasStallTxForDate) {
            walkin_stall_cash = round2(walkin_stall_cash + reg.netCashRevenue);
            rec.cash.in = round2(rec.cash.in + reg.netCashRevenue);
            rec.cash.net = round2(rec.cash.in - rec.cash.out);
          }
        }
      }

      // קיזוז תשלומי הזמנות המסומנים "כלול בסגירת דוכן" מתוך פדיון המזדמנים של אותו שישי — מניעת כפל תקבולים ב-P&L
      for (const t of db.transactions) {
        if (t.type !== 'income' || !t.included_in_stall_closing) continue;
        const closeDt = t.stall_closing_date || t.friday_date || t.date;
        if (!inRange(closeDt)) continue;
        const amt = round2(Number(t.amount) || 0);
        if (amt <= 0) continue;
        if (t.payment_method === 'cash') {
          walkin_stall_cash = round2(Math.max(0, walkin_stall_cash - amt));
        } else if (t.payment_method === 'bit') {
          walkin_stall_bit = round2(Math.max(0, walkin_stall_bit - amt));
        } else if (t.payment_method === 'paybox') {
          walkin_stall_paybox = round2(Math.max(0, walkin_stall_paybox - amt));
        } else {
          walkin_stall_transfer = round2(Math.max(0, walkin_stall_transfer - amt));
        }
      }

      const walkin_stall_revenue = round2(walkin_stall_cash + walkin_stall_bit + walkin_stall_paybox + walkin_stall_transfer);
      const existingFixedNames = new Set(
        db.fixed_expenses
          .filter((f) => f.is_active)
          .map((f) => f.name.trim().toLowerCase())
      );
      const stallRecurringRange = computeRecurringExpensesForRange(from, to, existingFixedNames);
      const prorated_fixed_items = [
        ...db.fixed_expenses
          .filter((f) => f.is_active)
          .map((f) => ({
            id: f.id,
            name: f.name,
            frequency: f.frequency,
            base_amount: f.amount,
            prorated_amount: round2(f.amount * (f.frequency === 'weekly' ? weeklyFactor : monthlyFactor)),
          })),
        ...stallRecurringRange.byTitle.map((sr, idx) => ({
          id: 90000 + idx,
          name: sr.title,
          frequency: 'weekly' as const,
          base_amount: sr.baseAmount,
          prorated_amount: round2(
            stallRecurringRange.fridaysCount > 0 ? sr.rangeTotal : sr.baseAmount * weeklyFactor
          ),
        })),
      ];
      const prorated_fixed_expenses = round2(prorated_fixed_items.reduce((s, i) => s + i.prorated_amount, 0));
      const total_revenue = round2(customer_orders_revenue + supplier_orders_revenue + walkin_stall_revenue);
      const total_cogs = round2(orders_cogs + extra_stall_cogs);
      const gross_profit = round2(total_revenue - total_cogs - waste_cost);
      const gross_margin_pct = total_revenue > 0 ? round2((gross_profit / total_revenue) * 100) : 0;
      const net_profit = round2(gross_profit - variable_expenses - prorated_fixed_expenses);
      const net_margin_pct = total_revenue > 0 ? round2((net_profit / total_revenue) * 100) : 0;

      // סעיף נפרד: הוצאות הזמנות מסובסדות
      const entities = db.subsidized_entities || [];
      const subPayments = db.subsidized_payments || [];
      const entByName = new Map(entities.map((e) => [e.name.trim(), e.id]));
      const periodSubReceipts = round2(
        subPayments.filter((p) => inRange(p.date)).reduce((s, p) => s + p.amount, 0)
      );
      const cumSubReceipts = round2(subPayments.reduce((s, p) => s + p.amount, 0));
      let cumSubCost = 0;

      const entPeriod = new Map<number, { cost: number; paid: number }>();
      const entCum = new Map<number, { cost: number; paid: number }>();
      for (const e of entities) {
        entPeriod.set(e.id, { cost: 0, paid: 0 });
        entCum.set(e.id, { cost: 0, paid: 0 });
      }
      for (const o of db.orders) {
        if (o.order_type !== 'charity' || o.status === 'awaiting_approval') continue;
        const c = round2(
          db.order_items
            .filter((oi) => oi.order_id === o.id)
            .reduce((s, oi) => s + oi.quantity * oi.cost_price_snapshot, 0)
        );
        cumSubCost = round2(cumSubCost + c);
        const eid = o.subsidized_entity_id ?? entByName.get(o.recipient_name.trim()) ?? null;
        if (eid && entCum.has(eid)) {
          entCum.get(eid)!.cost = round2(entCum.get(eid)!.cost + c);
          if (inRange(o.friday_date)) {
            entPeriod.get(eid)!.cost = round2(entPeriod.get(eid)!.cost + c);
          }
        }
      }
      for (const p of subPayments) {
        if (entCum.has(p.entity_id)) {
          entCum.get(p.entity_id)!.paid = round2(entCum.get(p.entity_id)!.paid + p.amount);
          if (inRange(p.date)) {
            entPeriod.get(p.entity_id)!.paid = round2(entPeriod.get(p.entity_id)!.paid + p.amount);
          }
        }
      }

      const openUsers = db.users.filter((u) => Math.abs(u.balance) > 0.009).sort((a, b) => a.balance - b.balance).map(sanitizeUser);
      return {
        period: { mode, label },
        pnl: {
          customer_orders_revenue,
          supplier_orders_revenue,
          walkin_stall_cash: round2(walkin_stall_cash),
          walkin_stall_bit: round2(walkin_stall_bit),
          walkin_stall_paybox: round2(walkin_stall_paybox),
          walkin_stall_transfer: round2(walkin_stall_transfer),
          walkin_stall_revenue,
          total_revenue,
          orders_cogs: round2(orders_cogs),
          extra_stall_cogs: round2(extra_stall_cogs),
          extra_stall_units,
          total_cogs,
          waste_cost,
          waste_units,
          gross_profit,
          gross_margin_pct,
          variable_expenses: round2(variable_expenses),
          bakery_cash_purchases: round2(bakery_cash_purchases),
          expense_breakdown: Array.from(expMap.entries()).map(([category, amount]) => ({ category, amount })),
          prorated_fixed_expenses,
          prorated_fixed_items,
          posted_fixed_expenses: round2(posted_fixed_expenses),
          net_profit,
          net_margin_pct,
        },
        subsidized: {
          period_cost: round2(period_subsidized_cost),
          period_units: period_subsidized_units,
          period_receipts: periodSubReceipts,
          period_net_expense: round2(period_subsidized_cost - periodSubReceipts),
          cumulative_cost: cumSubCost,
          cumulative_receipts: cumSubReceipts,
          cumulative_net_expense: round2(cumSubCost - cumSubReceipts),
          entities: entities.map((e) => {
            const pm = entPeriod.get(e.id) || { cost: 0, paid: 0 };
            const cm = entCum.get(e.id) || { cost: 0, paid: 0 };
            return {
              id: e.id,
              name: e.name,
              period_cost: round2(pm.cost),
              period_receipts: round2(pm.paid),
              period_net_gap: round2(pm.cost - pm.paid),
              cumulative_net_gap: round2(cm.cost - cm.paid),
            };
          }),
        },
        reconciliation: {
          ...rec,
          digital_combined: {
            in: round2(rec.bit.in + rec.paybox.in + rec.transfer.in),
            out: round2(rec.bit.out + rec.paybox.out + rec.transfer.out),
            net: round2(rec.bit.net + rec.paybox.net + rec.transfer.net),
          },
          total_in: round2(rec.cash.in + rec.bit.in + rec.paybox.in + rec.transfer.in),
          total_out: round2(rec.cash.out + rec.bit.out + rec.paybox.out + rec.transfer.out),
          total_net: round2(rec.cash.net + rec.bit.net + rec.paybox.net + rec.transfer.net),
        },
        open_balances: {
          items: openUsers,
          total_receivables: round2(openUsers.filter((u) => u.balance < 0).reduce((s, u) => s + Math.abs(u.balance), 0)),
          total_credits: round2(openUsers.filter((u) => u.balance > 0).reduce((s, u) => s + u.balance, 0)),
        },
      } as T;
    }
  }

  throwErr(`נתיב לא נתמך: ${path}`, 404);
}
