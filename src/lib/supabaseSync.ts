import { buildTransactionBusinessSignature, deduplicateTransactionsDefensive } from './dedupTransactions';
import { getReversedTransactionRefs, isTransactionReversed } from './accountingEngine';
import type { Transaction } from '../types';
import {
  DEFAULT_SUPABASE_ANON_KEY,
  DEFAULT_SUPABASE_URL,
  getSavedCloudConfig,
} from './cloudConfig';
import {
  disconnectAllRealtimeChannels,
  getSupabaseAuthClient,
  getValidAdminAccessToken,
  notifyAuthSessionInvalid,
  syncRealtimeAuthToken,
} from './supabaseAuth';

export const STALL_SYNC_ROW_ID = 'main_stall';
const LOCAL_UPDATED_AT_KEY = 'fsm_local_updated_at_v1';
const LAST_CLOUD_SYNC_AT_KEY = 'fsm_last_cloud_sync_at_v1';

const SYNCED_STORAGE_KEYS = [
  'ht_static_db_v1',
  'fsm_cash_register_v1',
  'fsm_coin_pouch_slots_v1',
  'fsm_waste_config_v1',
  'fsm_storefront_config_v1',
  'fsm_product_stock_v1',
  'fsm_imported_orders_backup_v1',
  'fsm_user_active_map',
  'fsm_business_settings_extra',
  'fsm_subsidized_recurring_v1',
  'fsm_payer_recurring_v2',
  'fsm_subsidy_pricing_v1',
  'fsm_stall_ops_v1',
  'fsm_bakery_invoices_v1',
  'fsm_settlements_v1',
  'fsm_recurring_expenses_v1',
  'fsm_activity_log_v1',
  'fsm_presence_v1',
  'fsm_handoff_v1',
  'friday_stall_backups',
] as const;

export type CloudSyncState = 'synced' | 'syncing' | 'offline';

export interface CloudSyncStatusSnapshot {
  state: CloudSyncState;
  lastSyncedAt: string | null;
  lastError: string | null;
}

type StatusListener = (snapshot: CloudSyncStatusSnapshot) => void;
type DataUpdatedListener = () => void;

let currentStatus: CloudSyncStatusSnapshot = {
  state: 'offline',
  lastSyncedAt: (() => {
    try {
      return localStorage.getItem(LAST_CLOUD_SYNC_AT_KEY);
    } catch {
      return null;
    }
  })(),
  lastError: null,
};

const statusListeners = new Set<StatusListener>();
const dataUpdatedListeners = new Set<DataUpdatedListener>();
let invalidateDbCallback: (() => void) | null = null;

export function registerDbCacheInvalidator(invalidateFn: () => void): void {
  invalidateDbCallback = invalidateFn;
}

function setSyncStatus(patch: Partial<CloudSyncStatusSnapshot>): void {
  const next: CloudSyncStatusSnapshot = { ...currentStatus, ...patch };
  if (
    next.state === currentStatus.state &&
    next.lastSyncedAt === currentStatus.lastSyncedAt &&
    next.lastError === currentStatus.lastError
  ) {
    return;
  }
  currentStatus = next;
  for (const listener of statusListeners) {
    try {
      listener(currentStatus);
    } catch {
      // ignore
    }
  }
}

export function getCloudSyncStatus(): CloudSyncStatusSnapshot {
  return currentStatus;
}

export function subscribeCloudSyncStatus(listener: StatusListener): () => void {
  statusListeners.add(listener);
  listener(currentStatus);
  return () => {
    statusListeners.delete(listener);
  };
}

export function subscribeCloudDataUpdated(listener: DataUpdatedListener): () => void {
  dataUpdatedListeners.add(listener);
  return () => {
    dataUpdatedListeners.delete(listener);
  };
}

function notifyCloudDataUpdated(): void {
  if (invalidateDbCallback) {
    try {
      invalidateDbCallback();
    } catch {
      // ignore
    }
  }
  for (const listener of dataUpdatedListeners) {
    try {
      listener();
    } catch {
      // ignore
    }
  }
}

export function getActiveSupabaseCredentials(): { url: string; key: string } {
  const cfg = getSavedCloudConfig();
  const url = (cfg.supabaseUrl || '').trim() || DEFAULT_SUPABASE_URL;
  const key = (cfg.supabaseAnonKey || '').trim() || DEFAULT_SUPABASE_ANON_KEY;
  return { url: url.replace(/\/$/, ''), key };
}

function getSupabaseHeaders(anonKey: string, accessToken: string): Record<string, string> {
  return {
    apikey: anonKey,
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    Prefer: 'resolution=merge-duplicates,return=representation',
  };
}

class StallSyncAuthError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'StallSyncAuthError';
    this.status = status;
  }
}

/**
 * מריץ בקשת REST ל-stall_sync אך ורק עם JWT תקף של מנהל מאומת (Authorization: Bearer <access_token>).
 * - ללא סשן מאומת -> נעצר מיד ואינו שולח בקשה עם anon key.
 * - ב-401 -> ניסיון רענון Session אחד (forceRefresh) וניסיון חוזר יחיד; בכישלון נוסף מנתק Realtime ומודיע ל-AuthContext.
 * - ב-403 -> עצירה מיידית ללא לולאת ניסיונות, הפעלת Circuit Breaker וניתוק Realtime.
 */
async function executeAuthenticatedStallSyncFetch(
  endpoint: string,
  buildInit: (headers: Record<string, string>, signal?: AbortSignal) => RequestInit
): Promise<Response> {
  const { key: anonKey } = getActiveSupabaseCredentials();

  const runOnce = async (accessToken: string): Promise<Response> => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timeoutId =
      controller !== null
        ? globalThis.setTimeout(() => controller.abort(), 8000)
        : null;
    try {
      const headers = getSupabaseHeaders(anonKey, accessToken);
      return await fetch(endpoint, buildInit(headers, controller?.signal));
    } finally {
      if (timeoutId !== null) globalThis.clearTimeout(timeoutId);
    }
  };

  let token = await getValidAdminAccessToken();
  if (!token) {
    throw new StallSyncAuthError('נדרשת התחברות מנהל מאומתת לסנכרון הענן', 401);
  }

  let res = await runOnce(token);

  if (res.status === 401) {
    // ניסיון רענון Session יחיד לפני ניתוק
    const refreshedToken = await getValidAdminAccessToken({ forceRefresh: true });
    if (!refreshedToken) {
      await disconnectAllRealtimeChannels();
      notifyAuthSessionInvalid('401');
      throw new StallSyncAuthError('פג תוקף החיבור — יש להתחבר מחדש', 401);
    }
    res = await runOnce(refreshedToken);
    if (res.status === 401) {
      await disconnectAllRealtimeChannels();
      notifyAuthSessionInvalid('401');
      throw new StallSyncAuthError('פג תוקף החיבור — יש להתחבר מחדש', 401);
    }
  }

  if (res.status === 403) {
    circuitBreakerTripped = true;
    await disconnectAllRealtimeChannels();
    notifyAuthSessionInvalid('403');
    throw new StallSyncAuthError('אין הרשאה לבצע פעולה זו ב-stall_sync (403)', 403);
  }

  return res;
}

function formatSupabaseError(err: unknown): string {
  if (!err) return 'שגיאה לא ידועה בחיבור ל-Supabase';
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  const e = err as {
    message?: string;
    details?: string;
    hint?: string;
    code?: string;
    error?: string;
    error_description?: string;
  };
  const parts = [
    e.code ? `[${e.code}]` : '',
    e.message || e.error_description || e.error || 'שגיאת Supabase',
    e.details ? `(${e.details})` : '',
    e.hint ? `רמז: ${e.hint}` : '',
  ].filter(Boolean);
  return parts.join(' ');
}

/**
 * Direct GET /rest/v1/stall_sync?id=eq.main_stall&select=*
 */
async function fetchRemoteStallSyncRow(): Promise<{
  id: string;
  data: StallSyncPayload | null;
  updated_at?: string;
} | null> {
  const { url } = getActiveSupabaseCredentials();
  const endpoint = `${url}/rest/v1/stall_sync?id=eq.${encodeURIComponent(
    STALL_SYNC_ROW_ID
  )}&select=*`;

  const res = await executeAuthenticatedStallSyncFetch(endpoint, (headers, signal) => ({
    method: 'GET',
    cache: 'no-store',
    ...(signal ? { signal } : {}),
    headers: {
      ...headers,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Pragma: 'no-cache',
    },
  }));

  if (!res.ok) {
    const errBody = await res.json().catch(() => null);
    throw new Error(
      errBody ? formatSupabaseError(errBody) : `HTTP ${res.status}: ${res.statusText}`
    );
  }

  const rows = (await res.json()) as Array<{
    id: string;
    data: StallSyncPayload | null;
    updated_at?: string;
  }>;
  return Array.isArray(rows) && rows.length > 0 ? rows[0] : null;
}

/**
 * Direct POST /rest/v1/stall_sync (Upsert with Prefer: resolution=merge-duplicates,return=representation)
 */
async function upsertRemoteStallSyncRow(
  allAppData: StallSyncPayload,
  nowIso: string
): Promise<void> {
  const { url } = getActiveSupabaseCredentials();
  const endpoint = `${url}/rest/v1/stall_sync`;

  const res = await executeAuthenticatedStallSyncFetch(endpoint, (headers, signal) => ({
    method: 'POST',
    cache: 'no-store',
    ...(signal ? { signal } : {}),
    headers,
    body: JSON.stringify({
      id: STALL_SYNC_ROW_ID,
      data: allAppData,
      updated_at: nowIso,
    }),
  }));

  if (!res.ok) {
    const errBody = await res.json().catch(() => null);
    throw new Error(
      errBody ? formatSupabaseError(errBody) : `HTTP ${res.status}: ${res.statusText}`
    );
  }
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export interface StallSyncPayload {
  version: string;
  updatedAt: string;
  rawStorage: Record<string, string | null>;
  orders: unknown[];
  customers: unknown[];
  suppliers: unknown[];
  products: unknown[];
  cashRegister: unknown;
  waste: unknown;
  expenses: unknown;
  settings: unknown;
  backups: unknown[];
}

function computeStorageFingerprint(rawStorage: Record<string, string | null>): string {
  return SYNCED_STORAGE_KEYS.map((k) => `${k}:${rawStorage[k] || ''}`).join('||');
}

export function buildLocalSyncPayload(): StallSyncPayload {
  const rawStorage: Record<string, string | null> = {};
  for (const k of SYNCED_STORAGE_KEYS) {
    try {
      rawStorage[k] = localStorage.getItem(k);
    } catch {
      rawStorage[k] = null;
    }
  }

  const mainDb = safeParseJson<{
    orders?: unknown[];
    users?: Array<{ role?: string }>;
    products?: unknown[];
    waste_logs?: unknown[];
    transactions?: unknown[];
    fixed_expenses?: unknown[];
    settings?: unknown;
  }>(rawStorage.ht_static_db_v1, {});

  const users = Array.isArray(mainDb.users) ? mainDb.users : [];
  const nowIso = new Date().toISOString();

  return {
    version: 'v2.16.3',
    updatedAt: nowIso,
    rawStorage,
    orders: Array.isArray(mainDb.orders) ? mainDb.orders : [],
    customers: users.filter((u) => u.role === 'customer'),
    suppliers: users.filter((u) => u.role === 'supplier'),
    products: Array.isArray(mainDb.products) ? mainDb.products : [],
    cashRegister: safeParseJson(rawStorage.fsm_cash_register_v1, {}),
    waste: {
      wasteLogs: Array.isArray(mainDb.waste_logs) ? mainDb.waste_logs : [],
      wasteConfigs: safeParseJson(rawStorage.fsm_waste_config_v1, {}),
    },
    expenses: {
      transactions: Array.isArray(mainDb.transactions) ? mainDb.transactions : [],
      fixedExpenses: Array.isArray(mainDb.fixed_expenses) ? mainDb.fixed_expenses : [],
    },
    settings: mainDb.settings || {},
    backups: safeParseJson(rawStorage.friday_stall_backups, []),
  };
}

function hasRemotePayloadContent(data: Partial<StallSyncPayload> | null | undefined): boolean {
  if (!data || typeof data !== 'object') return false;
  if (data.rawStorage && data.rawStorage.ht_static_db_v1) return true;
  if (Array.isArray(data.orders) && data.orders.length > 0) return true;
  if (Array.isArray(data.customers) && data.customers.length > 0) return true;
  return false;
}

function hasLocalDataToUpload(payload: StallSyncPayload): boolean {
  if (payload.rawStorage && payload.rawStorage.ht_static_db_v1) return true;
  if (Array.isArray(payload.orders) && payload.orders.length > 0) return true;
  if (Array.isArray(payload.customers) && payload.customers.length > 0) return true;
  return false;
}

function mergeRemoteAndLocalMainDb(
  remoteRawDb: string | null | undefined,
  localRawDb: string | null | undefined,
  preferLocalBase = false
): string | null {
  if (!remoteRawDb && !localRawDb) return null;
  if (!remoteRawDb) return localRawDb || null;
  if (!localRawDb) return remoteRawDb;

  try {
    const remoteDb = JSON.parse(remoteRawDb);
    const localDb = JSON.parse(localRawDb);
    if (!remoteDb || typeof remoteDb !== 'object') return localRawDb;
    if (!localDb || typeof localDb !== 'object') return remoteRawDb;

    const baseDb = preferLocalBase ? localDb : remoteDb;
    const secondaryDb = preferLocalBase ? remoteDb : localDb;

    const getOrderTs = (o: Record<string, unknown>): number => {
      const raw = String(o.updated_at || o.cancelled_at || o.created_at || '');
      const parsed = raw ? Date.parse(raw) : NaN;
      return Number.isFinite(parsed) ? parsed : 0;
    };

    const deletedOrderIdSet = new Set<string>();
    for (const src of [baseDb.deleted_order_ids, secondaryDb.deleted_order_ids]) {
      if (Array.isArray(src)) {
        for (const oid of src) if (oid != null && String(oid).trim() !== '') deletedOrderIdSet.add(String(oid));
      }
    }
    const earlyDeletedUidSet = new Set<string>();
    for (const src of [baseDb.deleted_uids, secondaryDb.deleted_uids]) {
      if (Array.isArray(src)) {
        for (const u of src) if (u != null && String(u).trim() !== '') earlyDeletedUidSet.add(String(u).trim());
      }
    }
    const permanentlyDeletedIds = new Set<string>(deletedOrderIdSet);
    for (const src of [baseDb.deleted_order_notices, secondaryDb.deleted_order_notices]) {
      if (Array.isArray(src)) {
        for (const n of src) if (n && n.id != null) permanentlyDeletedIds.add(String(n.id));
      }
    }

    const baseOrders: Array<Record<string, unknown> & { id: number; uid?: string }> = (
      Array.isArray(baseDb.orders) ? baseDb.orders : []
    ).filter((o: { id: number; uid?: string }) => {
      if (permanentlyDeletedIds.has(String(o.id))) return false;
      if (o.uid && earlyDeletedUidSet.has(String(o.uid))) {
        permanentlyDeletedIds.add(String(o.id));
        return false;
      }
      return true;
    });
    const baseOrderIdxById = new Map<string, number>();
    baseOrders.forEach((o, idx) => baseOrderIdxById.set(String(o.id), idx));

    const secOrders: Array<Record<string, unknown> & { id: number }> = Array.isArray(secondaryDb.orders)
      ? secondaryDb.orders
      : [];

    let baseItems: Array<{ id: number; order_id: number }> = (
      Array.isArray(baseDb.order_items) ? baseDb.order_items : []
    ).filter((it: { order_id: number }) => !permanentlyDeletedIds.has(String(it.order_id)));
    const secItems: Array<{ id: number; order_id: number }> = Array.isArray(
      secondaryDb.order_items
    )
      ? secondaryDb.order_items
      : [];

    let maxOrderId = Math.max(
      0,
      ...baseOrders.map((o) => Number(o.id) || 0),
      ...secOrders.map((o) => Number(o.id) || 0),
      ...Array.from(permanentlyDeletedIds).map((id) => Number(id) || 0)
    );
    let maxItemId = Math.max(
      0,
      ...baseItems.map((i) => Number(i.id) || 0),
      ...secItems.map((i) => Number(i.id) || 0)
    );

    for (const ord of secOrders) {
      const idStr = String(ord.id);
      if (permanentlyDeletedIds.has(idStr)) continue;
      if (typeof ord.uid === 'string' && earlyDeletedUidSet.has(ord.uid)) {
        permanentlyDeletedIds.add(idStr);
        continue;
      }
      const existingIdx = baseOrderIdxById.get(idStr);
      if (existingIdx === undefined) {
        baseOrderIdxById.set(idStr, baseOrders.length);
        baseOrders.push(ord);
        for (const it of secItems) {
          if (String(it.order_id) === idStr) {
            baseItems.push(it);
          }
        }
      } else {
        const baseOrd = baseOrders[existingIdx];
        // זיהוי התנגשות מזהי הזמנה בין שני מכשירים (אותו id אך created_at ולקוח שונים)
        const baseCreated = String(baseOrd.created_at || '').slice(0, 19);
        const secCreated = String(ord.created_at || '').slice(0, 19);
        const baseOwner =
          (baseOrd.user_id != null ? `u:${baseOrd.user_id}` : '') +
          '|' +
          String(baseOrd.recipient_name || baseOrd.customer_name || '').trim().toLowerCase();
        const secOwner =
          (ord.user_id != null ? `u:${ord.user_id}` : '') +
          '|' +
          String(ord.recipient_name || ord.customer_name || '').trim().toLowerCase();
        const isIdCollision =
          Boolean(baseCreated && secCreated) &&
          baseCreated !== secCreated &&
          baseOwner !== secOwner;

        if (isIdCollision) {
          const reassignedId = ++maxOrderId;
          baseOrderIdxById.set(String(reassignedId), baseOrders.length);
          baseOrders.push({ ...ord, id: reassignedId });
          for (const it of secItems) {
            if (String(it.order_id) === idStr) {
              baseItems.push({ ...it, id: ++maxItemId, order_id: reassignedId });
            }
          }
          continue;
        }

        // מיזוג לפי חותמת זמן עדכנית יותר (Last-Write-Wins ברמת הזמנה) — תוך שימור שדות ביטול, וואטסאפ ואסמכתא
        const secTs = getOrderTs(ord);
        const baseTs = getOrderTs(baseOrd);
        const winner = secTs > baseTs ? ord : baseOrd;
        const loser = secTs > baseTs ? baseOrd : ord;
        const canonicalWaSentAt =
          winner.whatsapp_sent_at ||
          loser.whatsapp_sent_at ||
          winner.whatsappSentAt ||
          loser.whatsappSentAt ||
          (winner.whatsappSent === true ||
          loser.whatsappSent === true ||
          winner.whatsapp_sent === true ||
          loser.whatsapp_sent === true
            ? new Date().toISOString()
            : null);

        const STATUS_RANK: Record<string, number> = {
          awaiting_approval: 1,
          pending: 2,
          received: 3,
          ready: 4,
          delivered: 5,
          cancel_pending: 6,
          cancel_requested: 6,
          cancelled: 7,
          deleted_by_vendor: 8,
        };
        const wRank = STATUS_RANK[String(winner.status || '')] || 0;
        const lRank = STATUS_RANK[String(loser.status || '')] || 0;
        const canonicalSentChannel =
          winner.sentChannel === 'direct' || loser.sentChannel === 'direct'
            ? 'direct'
            : winner.sentChannel || loser.sentChannel || undefined;
        // לעולם לא להחזיר הזמנה אחורה ל-awaiting_approval כשכבר סומנה כנשלחה בוואטסאפ, נשלחה ישירות מהאתר או התקדמה
        let mergedStatus = winner.status;
        if ((canonicalWaSentAt || canonicalSentChannel === 'direct') && mergedStatus === 'awaiting_approval') {
          mergedStatus = lRank >= 2 ? loser.status : 'pending';
        } else if (wRank === 1 && lRank >= 2 && lRank <= 5) {
          mergedStatus = loser.status;
        }

        const mergedOrd: Record<string, unknown> & { id: number } = {
          ...winner,
          status: mergedStatus,
          ...(canonicalWaSentAt ? { whatsapp_sent_at: canonicalWaSentAt } : {}),
          ...(canonicalSentChannel ? { sentChannel: canonicalSentChannel } : {}),
          ...(winner.payment_reference || loser.payment_reference
            ? { payment_reference: winner.payment_reference || loser.payment_reference }
            : {}),
          ...(winner.payment_proof_image || loser.payment_proof_image
            ? { payment_proof_image: winner.payment_proof_image || loser.payment_proof_image }
            : {}),
          ...(winner.status === 'cancelled'
            ? {
                cancellation_reason: winner.cancellation_reason || loser.cancellation_reason || null,
                cancelled_at: winner.cancelled_at || loser.cancelled_at || null,
                cancellation_payment_resolution:
                  winner.cancellation_payment_resolution || loser.cancellation_payment_resolution || null,
              }
            : {}),
        };
        baseOrders[existingIdx] = mergedOrd;
        if (secTs > baseTs) {
          const replacementItems = secItems.filter((it) => String(it.order_id) === idStr);
          if (replacementItems.length > 0) {
            baseItems = baseItems.filter((it) => String(it.order_id) !== idStr);
            baseItems.push(...replacementItems);
          }
        }
      }
    }

    // איחוד tombstones של משתמשים ותנועות שנמחקו כדי שמחיקות לעולם לא יחזרו במיזוג בין מכשירים
    const deletedUserIdSet = new Set<string>();
    for (const src of [baseDb.deleted_user_ids, secondaryDb.deleted_user_ids]) {
      if (Array.isArray(src)) {
        for (const uid of src) {
          if (uid != null && String(uid).trim() !== '') deletedUserIdSet.add(String(uid));
        }
      }
    }
    const deletedTxIdSet = new Set<string>();
    for (const src of [baseDb.deleted_transaction_ids, secondaryDb.deleted_transaction_ids]) {
      if (Array.isArray(src)) {
        for (const tid of src) {
          if (tid != null && String(tid).trim() !== '') deletedTxIdSet.add(String(tid));
        }
      }
    }
    const deletedProdIdSet = new Set<string>();
    for (const src of [baseDb.deleted_product_ids, secondaryDb.deleted_product_ids]) {
      if (Array.isArray(src)) {
        for (const pid of src) {
          if (pid != null && String(pid).trim() !== '') deletedProdIdSet.add(String(pid));
        }
      }
    }
    const deletedFxIdSet = new Set<string>();
    for (const src of [baseDb.deleted_fixed_expense_ids, secondaryDb.deleted_fixed_expense_ids]) {
      if (Array.isArray(src)) {
        for (const fid of src) {
          if (fid != null && String(fid).trim() !== '') deletedFxIdSet.add(String(fid));
        }
      }
    }
    const deletedUidSet = new Set<string>();
    for (const src of [baseDb.deleted_uids, secondaryDb.deleted_uids]) {
      if (Array.isArray(src)) {
        for (const u of src) {
          if (u != null && String(u).trim() !== '') deletedUidSet.add(String(u).trim());
        }
      }
    }

    const baseUsers: Array<{ id: number; uid?: string; phone?: string }> = (
      Array.isArray(baseDb.users) ? [...baseDb.users] : []
    ).filter((u) => !deletedUserIdSet.has(String(u.id)) && (!u.uid || !deletedUidSet.has(u.uid)));
    const baseUserIds = new Set(baseUsers.map((u) => String(u.id)));
    const baseUserUids = new Set(baseUsers.map((u) => u.uid).filter(Boolean) as string[]);
    const secUsers: Array<{ id: number; uid?: string; phone?: string }> = Array.isArray(secondaryDb.users)
      ? secondaryDb.users
      : [];
    for (const u of secUsers) {
      if (deletedUserIdSet.has(String(u.id)) || (u.uid && deletedUidSet.has(u.uid))) continue;
      if (u.uid && baseUserUids.has(u.uid)) continue;
      if (!baseUserIds.has(String(u.id))) {
        baseUsers.push(u);
        baseUserIds.add(String(u.id));
        if (u.uid) baseUserUids.add(u.uid);
      }
    }

    const baseTx: Transaction[] = (
      Array.isArray(baseDb.transactions) ? [...(baseDb.transactions as Transaction[])] : []
    ).filter((t) => !deletedTxIdSet.has(String(t.id)) && (!t.uid || !deletedUidSet.has(t.uid)));
    const baseTxById = new Map<string, number>();
    const baseTxByUid = new Map<string, number>();
    const baseTxByIdem = new Map<string, number>();
    const baseTxBySig = new Map<string, number>();
    baseTx.forEach((t, idx) => {
      baseTxById.set(String(t.id), idx);
      if (t.uid) baseTxByUid.set(t.uid, idx);
      if (t.idempotency_key) {
        baseTxByIdem.set(t.idempotency_key, idx);
      } else {
        baseTxBySig.set(buildTransactionBusinessSignature(t), idx);
      }
    });

    const getTxTimestamp = (tx: Transaction): number => {
      const raw = tx as unknown as Record<string, unknown>;
      const lastEditAt =
        Array.isArray(tx.edit_history) && tx.edit_history.length > 0
          ? tx.edit_history[tx.edit_history.length - 1]?.edited_at
          : null;
      const candidates = [raw.updated_at, tx.paid_at, lastEditAt, tx.occurred_at, raw.created_at, tx.date];
      let best = 0;
      for (const c of candidates) {
        if (!c) continue;
        const parsed = Date.parse(String(c));
        if (Number.isFinite(parsed) && parsed > best) best = parsed;
      }
      return best;
    };

    const mergeCanonicalTx = (existing: Transaction, incoming: Transaction): Transaction => {
      const mergedRefunded = existing.status === 'refunded' || incoming.status === 'refunded';
      const mergedPaid =
        !mergedRefunded &&
        (existing.status === 'paid' ||
          incoming.status === 'paid' ||
          existing.is_paid === true ||
          incoming.is_paid === true);
      const mergedClosing =
        Boolean(existing.included_in_stall_closing) || Boolean(incoming.included_in_stall_closing);
      const mergedOpening =
        Boolean(existing.is_opening_balance) || Boolean(incoming.is_opening_balance);
      let resolvedProofImage = existing.payment_proof_image;
      if (incoming.payment_proof_image && !existing.payment_proof_image) {
        resolvedProofImage = incoming.payment_proof_image;
      } else if (incoming.payment_proof_image && existing.payment_proof_image) {
        if (getTxTimestamp(incoming) > getTxTimestamp(existing)) {
          resolvedProofImage = incoming.payment_proof_image;
        }
      }
      return {
        ...existing,
        ...(incoming.uid && !existing.uid ? { uid: incoming.uid } : {}),
        ...(mergedOpening ? { is_opening_balance: true } : {}),
        ...(mergedClosing
          ? {
              included_in_stall_closing: true,
              stall_closing_date: incoming.stall_closing_date || existing.stall_closing_date || null,
            }
          : {}),
        ...(mergedRefunded
          ? {
              status: 'refunded' as const,
              is_paid: false,
              refunded_at: incoming.refunded_at || existing.refunded_at || null,
              refund_reason: incoming.refund_reason || existing.refund_reason || null,
            }
          : mergedPaid
          ? {
              status: 'paid' as const,
              is_paid: true,
              paid_at: incoming.paid_at || existing.paid_at || null,
              paid_time_mode: incoming.paid_time_mode || existing.paid_time_mode || null,
            }
          : {}),
        ...(resolvedProofImage !== undefined ? { payment_proof_image: resolvedProofImage } : {}),
        ...(incoming.payment_reference && !existing.payment_reference
          ? { payment_reference: incoming.payment_reference }
          : {}),
        ...(incoming.reference && !existing.reference ? { reference: incoming.reference } : {}),
        ...(incoming.idempotency_key && !existing.idempotency_key
          ? { idempotency_key: incoming.idempotency_key }
          : {}),
        ...(existing.is_reversal || incoming.is_reversal
          ? {
              is_reversal: true,
              reversal_of_tx_id: existing.reversal_of_tx_id ?? incoming.reversal_of_tx_id ?? null,
              reversal_of_tx_uid: existing.reversal_of_tx_uid ?? incoming.reversal_of_tx_uid ?? null,
              reversed_by: existing.reversed_by ?? incoming.reversed_by ?? null,
              reversed_at: existing.reversed_at ?? incoming.reversed_at ?? null,
            }
          : {}),
      };
    };

    const secTx: Transaction[] = Array.isArray(secondaryDb.transactions)
      ? (secondaryDb.transactions as Transaction[])
      : [];
    for (const t of secTx) {
      if (deletedTxIdSet.has(String(t.id)) || (t.uid && deletedUidSet.has(t.uid))) continue;
      // זיהוי רשומה קיימת לפי idempotency_key, uid, id, או חתימה עסקית (לרבות exp_rec_* / rev_tx_*) — ממזג במקום לדחוף כפילות!
      const sig = !t.idempotency_key ? buildTransactionBusinessSignature(t) : null;
      const matchIdx =
        (t.idempotency_key && baseTxByIdem.has(t.idempotency_key)
          ? baseTxByIdem.get(t.idempotency_key)
          : undefined) ??
        (t.uid && baseTxByUid.has(t.uid) ? baseTxByUid.get(t.uid) : undefined) ??
        (baseTxById.has(String(t.id)) ? baseTxById.get(String(t.id)) : undefined) ??
        (sig && baseTxBySig.has(sig) ? baseTxBySig.get(sig) : undefined);

      if (matchIdx !== undefined) {
        baseTx[matchIdx] = mergeCanonicalTx(baseTx[matchIdx], t);
        if (baseTx[matchIdx].uid) baseTxByUid.set(baseTx[matchIdx].uid!, matchIdx);
        if (baseTx[matchIdx].idempotency_key) {
          baseTxByIdem.set(baseTx[matchIdx].idempotency_key!, matchIdx);
        }
      } else {
        const nextIdx = baseTx.length;
        baseTx.push(t);
        baseTxById.set(String(t.id), nextIdx);
        if (t.uid) baseTxByUid.set(t.uid, nextIdx);
        if (t.idempotency_key) baseTxByIdem.set(t.idempotency_key, nextIdx);
        if (sig) baseTxBySig.set(sig, nextIdx);
      }
    }

    // סנכרון paid_amount של הזמנות שמושפעות מתנועות שמוזגו או נמחקו (ללא נגיעה בהזמנות היסטוריות שלא היו מעורבות)
    const extractOid = (t: Transaction): number | null => {
      if (t.order_id != null && Number(t.order_id) > 0) return Number(t.order_id);
      const m = String(t.notes || '').match(/#(\d+)/);
      return m ? Number(m[1]) : null;
    };
    const affectedOrderIds = new Set<number>();
    const allPreMergeTxs: Transaction[] = [
      ...(Array.isArray(baseDb.transactions) ? (baseDb.transactions as Transaction[]) : []),
      ...secTx,
    ];
    for (const t of allPreMergeTxs) {
      if (t.type !== 'income') continue;
      const oid = extractOid(t);
      if (oid) affectedOrderIds.add(oid);
    }
    if (affectedOrderIds.size > 0 && Array.isArray(baseOrders)) {
      const safeMergedTxs = deduplicateTransactionsDefensive(baseTx);
      const reversedMerged = getReversedTransactionRefs(safeMergedTxs);
      for (const ord of baseOrders as Array<{ id?: number; user_id?: number | null; paid_amount?: number }>) {
        const oid = Number(ord.id);
        if (!affectedOrderIds.has(oid)) continue;
        const linkedSum =
          Math.round(
            safeMergedTxs
              .filter(
                (t) =>
                  t.type === 'income' &&
                  t.status !== 'pending' &&
                  t.status !== 'unpaid' &&
                  t.status !== 'refunded' &&
                  String(t.status || '') !== 'rejected' &&
                  !isTransactionReversed(t, reversedMerged) &&
                  !deletedTxIdSet.has(String(t.id)) &&
                  (!t.uid || !deletedUidSet.has(t.uid)) &&
                  (Number(t.amount) || 0) > 0 &&
                  extractOid(t) === oid &&
                  (t.order_id != null || ord.user_id == null || t.user_id == null || Number(t.user_id) === Number(ord.user_id))
              )
              .reduce((s, t) => s + (Number(t.amount) || 0), 0) * 100
          ) / 100;
        ord.paid_amount = linkedSum;
      }
    }

    const baseNotices: Array<{ id: number }> = Array.isArray(baseDb.deleted_order_notices)
      ? [...baseDb.deleted_order_notices]
      : [];
    const baseNoticeIds = new Set(baseNotices.map((n) => String(n.id)));
    const secNotices: Array<{ id: number }> = Array.isArray(secondaryDb.deleted_order_notices)
      ? secondaryDb.deleted_order_notices
      : [];
    for (const n of secNotices) {
      if (!baseNoticeIds.has(String(n.id))) {
        baseNotices.push(n);
        baseNoticeIds.add(String(n.id));
      }
    }

    const baseProducts: Array<{ id: number }> = (
      Array.isArray(baseDb.products) ? [...baseDb.products] : []
    ).filter((p) => !deletedProdIdSet.has(String(p.id)));
    const baseProdIds = new Set(baseProducts.map((p) => String(p.id)));
    const secProducts: Array<{ id: number }> = Array.isArray(secondaryDb.products)
      ? secondaryDb.products
      : [];
    for (const p of secProducts) {
      if (deletedProdIdSet.has(String(p.id))) continue;
      if (!baseProdIds.has(String(p.id))) {
        baseProducts.push(p);
        baseProdIds.add(String(p.id));
      }
    }

    const baseFixedExpenses: Array<{ id: number }> = (
      Array.isArray(baseDb.fixed_expenses) ? [...baseDb.fixed_expenses] : []
    ).filter((f) => !deletedFxIdSet.has(String(f.id)));
    const baseFxIds = new Set(baseFixedExpenses.map((f) => String(f.id)));
    const secFixedExpenses: Array<{ id: number }> = Array.isArray(secondaryDb.fixed_expenses)
      ? secondaryDb.fixed_expenses
      : [];
    for (const f of secFixedExpenses) {
      if (deletedFxIdSet.has(String(f.id))) continue;
      if (!baseFxIds.has(String(f.id))) {
        baseFixedExpenses.push(f);
        baseFxIds.add(String(f.id));
      }
    }

    const mergedDeletedUserIds = Array.from(deletedUserIdSet)
      .map((x) => Number(x))
      .filter((n) => Number.isFinite(n) && n > 0);
    const mergedDeletedTxIds = Array.from(deletedTxIdSet)
      .map((x) => Number(x))
      .filter((n) => Number.isFinite(n) && n > 0);
    const mergedDeletedProdIds = Array.from(deletedProdIdSet)
      .map((x) => Number(x))
      .filter((n) => Number.isFinite(n) && n > 0);
    const mergedDeletedFxIds = Array.from(deletedFxIdSet)
      .map((x) => Number(x))
      .filter((n) => Number.isFinite(n) && n > 0);

    const merged = {
      ...baseDb,
      orders: baseOrders,
      order_items: baseItems,
      users: baseUsers,
      transactions: baseTx,
      products: baseProducts,
      fixed_expenses: baseFixedExpenses,
      deleted_order_notices: baseNotices,
      deleted_order_ids: Array.from(permanentlyDeletedIds)
        .map((x) => Number(x))
        .filter((n) => Number.isFinite(n) && n > 0),
      deleted_user_ids: mergedDeletedUserIds,
      deleted_transaction_ids: mergedDeletedTxIds,
      deleted_product_ids: mergedDeletedProdIds,
      deleted_fixed_expense_ids: mergedDeletedFxIds,
      deleted_uids: Array.from(deletedUidSet),
      cleanupDuplicateGiatV1: Boolean(baseDb.cleanupDuplicateGiatV1 || secondaryDb.cleanupDuplicateGiatV1),
      trioDefsSeededV1: Boolean(baseDb.trioDefsSeededV1 || secondaryDb.trioDefsSeededV1),
      uuidBackfillV325: Boolean(baseDb.uuidBackfillV325 || secondaryDb.uuidBackfillV325),
      nextIds: {
        ...(baseDb.nextIds || {}),
        users: Math.max(1, ...baseUsers.map((u) => Number(u.id) || 0)) + 1,
        products: Math.max(1, ...baseProducts.map((p) => Number(p.id) || 0)) + 1,
        fixed_expenses: Math.max(1, ...baseFixedExpenses.map((f) => Number(f.id) || 0)) + 1,
        orders:
          Math.max(
            Number(baseDb.nextIds?.orders) || 1,
            Number(secondaryDb.nextIds?.orders) || 1,
            Math.max(
              1,
              ...baseOrders.map((o) => Number(o.id) || 0),
              ...baseNotices.map((n) => Number(n.id) || 0),
              ...Array.from(permanentlyDeletedIds).map((id) => Number(id) || 0)
            ) + 1
          ),
        order_items: Math.max(1, ...baseItems.map((i) => Number(i.id) || 0)) + 1,
        transactions: Math.max(1, ...baseTx.map((t) => Number(t.id) || 0)) + 1,
      },
    };
    return JSON.stringify(merged);
  } catch {
    return remoteRawDb;
  }
}

let pushTimeoutId: ReturnType<typeof setTimeout> | null = null;
let retryTimeoutId: ReturnType<typeof setTimeout> | null = null;
let circuitBreakerFailures = 0;
let pendingPushAfterSync = false;
let isSyncInProgress = false;
let isApplyingRemoteData = false;
let hasCompletedStartupAttempt = false;
let circuitBreakerTripped = false;
let lastSyncedFingerprint = '';
let initialHydrationPromise: Promise<boolean> | null = null;
let lastSilentPullAt = 0;

function mergeCashRegisterRecords(
  remoteRaw: string,
  localRaw: string | null
): string {
  if (!localRaw) return remoteRaw;
  try {
    const remoteObj = JSON.parse(remoteRaw) as Record<string, { updatedAt?: string }>;
    const localObj = JSON.parse(localRaw) as Record<string, { updatedAt?: string }>;
    if (!remoteObj || typeof remoteObj !== 'object') return localRaw;
    if (!localObj || typeof localObj !== 'object') return remoteRaw;
    const merged: Record<string, { updatedAt?: string }> = { ...remoteObj };
    for (const [dateKey, localEntry] of Object.entries(localObj)) {
      const remoteEntry = merged[dateKey];
      if (!remoteEntry) {
        merged[dateKey] = localEntry;
        continue;
      }
      const localTs = Date.parse(String(localEntry?.updatedAt || '')) || 0;
      const remoteTs = Date.parse(String(remoteEntry?.updatedAt || '')) || 0;
      if (localTs >= remoteTs) {
        merged[dateKey] = localEntry;
      }
    }
    return JSON.stringify(merged);
  } catch {
    return remoteRaw;
  }
}

function scheduleCircuitBreakerRecovery(): void {
  if (retryTimeoutId) return;
  const delayMs = Math.min(60000, 5000 * Math.pow(2, Math.max(0, circuitBreakerFailures - 1)));
  retryTimeoutId = setTimeout(() => {
    retryTimeoutId = null;
    circuitBreakerTripped = false;
    void pushLocalStateToCloud({ mergeWithRemoteFirst: true });
  }, delayMs);
}

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    if (retryTimeoutId) {
      clearTimeout(retryTimeoutId);
      retryTimeoutId = null;
    }
    if (circuitBreakerTripped || pendingPushAfterSync) {
      circuitBreakerTripped = false;
      circuitBreakerFailures = 0;
      scheduleCloudPush(true);
    }
  });
}

function applyCloudPayloadToLocalStorage(
  remotePayload: StallSyncPayload,
  mergeLocalAdditions = true
): boolean {
  const remoteMap = remotePayload.rawStorage;
  if (!remoteMap || typeof remoteMap !== 'object') return false;
  let changed = false;
  const hasPendingLocalWrite = pushTimeoutId !== null || pendingPushAfterSync;
  const localUpdatedTs = Date.parse(String(localStorage.getItem(LOCAL_UPDATED_AT_KEY) || '')) || 0;
  const remoteUpdatedTs = Date.parse(String(remotePayload.updatedAt || '')) || 0;
  const localIsNewerThanRemote = localUpdatedTs > 0 && remoteUpdatedTs > 0 && localUpdatedTs > remoteUpdatedTs;

  isApplyingRemoteData = true;
  try {
    for (const key of SYNCED_STORAGE_KEYS) {
      const incomingVal = remoteMap[key];
      if (incomingVal === undefined || incomingVal === null) continue;
      const currentVal = localStorage.getItem(key);

      // הגנה מפני דריסה עיוורת של קופה, פאוץ' ומסובסדות כשיש שינוי מקומי חדש יותר או דחיפה ממתינה
      if (key === 'fsm_cash_register_v1') {
        if (hasPendingLocalWrite && currentVal) continue;
        const mergedCash = mergeCashRegisterRecords(incomingVal, currentVal);
        if (currentVal !== mergedCash) {
          localStorage.setItem(key, mergedCash);
          changed = true;
        }
        continue;
      }
      if (
        (key === 'fsm_coin_pouch_slots_v1' || key === 'fsm_subsidized_recurring_v1') &&
        currentVal &&
        (hasPendingLocalWrite || localIsNewerThanRemote)
      ) {
        continue;
      }

      const finalVal =
        key === 'ht_static_db_v1' && mergeLocalAdditions
          ? mergeRemoteAndLocalMainDb(incomingVal, currentVal, false) || incomingVal
          : incomingVal;
      if (currentVal !== finalVal) {
        localStorage.setItem(key, finalVal);
        changed = true;
      }
    }
    const snapAfter = buildLocalSyncPayload();
    lastSyncedFingerprint = computeStorageFingerprint(snapAfter.rawStorage);
  } catch {
    // ignore
  } finally {
    isApplyingRemoteData = false;
  }
  return changed;
}

/**
 * Case 2 & 3: Uploads local state to `public.stall_sync` (`id = 'main_stall'`).
 * Circuit breaker stops automatic retries if an error occurred until a manual sync is requested.
 */
export function resetCloudSyncSessionState(): void {
  hasCompletedStartupAttempt = false;
  initialHydrationPromise = null;
  circuitBreakerTripped = false;
  circuitBreakerFailures = 0;
  lastSilentPullAt = 0;
  if (pushTimeoutId) {
    clearTimeout(pushTimeoutId);
    pushTimeoutId = null;
  }
  if (retryTimeoutId) {
    clearTimeout(retryTimeoutId);
    retryTimeoutId = null;
  }
  pendingPushAfterSync = false;
}

export async function pushLocalStateToCloud(options?: {
  mergeWithRemoteFirst?: boolean;
  force?: boolean;
}): Promise<boolean> {
  const token = await getValidAdminAccessToken();
  if (!token) {
    return false;
  }
  if (isSyncInProgress) {
    if (options?.force) {
      pendingPushAfterSync = true;
    }
    return false;
  }
  if (circuitBreakerTripped && !options?.force) return false;

  const currentPayload = buildLocalSyncPayload();
  const currentFp = computeStorageFingerprint(currentPayload.rawStorage);
  if (!options?.force && currentFp === lastSyncedFingerprint) {
    return true;
  }

  isSyncInProgress = true;
  setSyncStatus({ state: 'syncing', lastError: null });
  try {
    let remoteRawStorageBase: Record<string, string | null> | null = null;
    if (options?.mergeWithRemoteFirst) {
      const existingRow = await fetchRemoteStallSyncRow().catch(() => null);
      if (existingRow?.data && hasRemotePayloadContent(existingRow.data)) {
        const remotePayload = existingRow.data;
        remoteRawStorageBase = remotePayload.rawStorage || null;
        const localDbRaw = localStorage.getItem('ht_static_db_v1');
        const remoteDbRaw = remotePayload.rawStorage?.ht_static_db_v1;
        const mergedDb = mergeRemoteAndLocalMainDb(remoteDbRaw, localDbRaw, true);
        if (mergedDb) {
          isApplyingRemoteData = true;
          localStorage.setItem('ht_static_db_v1', mergedDb);
          isApplyingRemoteData = false;
          if (invalidateDbCallback) invalidateDbCallback();
        }
      }
    }

    const allAppData = buildLocalSyncPayload();
    // שמירה על מפתחות ענן קיימים (קופה/מלאי/הגדרות) כשלקוח אנונימי/Incognito דוחף הזמנה חדשה
    if (remoteRawStorageBase) {
      for (const [k, remoteVal] of Object.entries(remoteRawStorageBase)) {
        if (k === 'ht_static_db_v1') continue;
        if (!allAppData.rawStorage[k] && remoteVal) {
          allAppData.rawStorage[k] = remoteVal;
        }
      }
    }
    const nowIso = new Date().toISOString();
    await upsertRemoteStallSyncRow(allAppData, nowIso);

    lastSyncedFingerprint = computeStorageFingerprint(allAppData.rawStorage);
    circuitBreakerTripped = false;
    circuitBreakerFailures = 0;
    if (retryTimeoutId) {
      clearTimeout(retryTimeoutId);
      retryTimeoutId = null;
    }
    try {
      localStorage.setItem(LAST_CLOUD_SYNC_AT_KEY, nowIso);
      localStorage.setItem(LOCAL_UPDATED_AT_KEY, nowIso);
    } catch {
      // ignore
    }
    setSyncStatus({ state: 'synced', lastSyncedAt: nowIso, lastError: null });
    if (pendingPushAfterSync) {
      pendingPushAfterSync = false;
      scheduleCloudPush(true);
    }
    return true;
  } catch (err) {
    circuitBreakerTripped = true;
    circuitBreakerFailures += 1;
    setSyncStatus({
      state: 'offline',
      lastError: formatSupabaseError(err),
    });
    scheduleCircuitBreakerRecovery();
    return false;
  } finally {
    isSyncInProgress = false;
  }
}

/**
 * Case 2: Debounced (1.5s) push triggered ONLY by explicit user write actions.
 */
export function scheduleCloudPush(immediate = false): void {
  if (isApplyingRemoteData) {
    return;
  }
  // פעולת כתיבה חדשה מאפסת נעילה זמנית של circuitBreaker כדי לא לאבד שינויים
  if (circuitBreakerTripped) {
    circuitBreakerTripped = false;
    if (retryTimeoutId) {
      clearTimeout(retryTimeoutId);
      retryTimeoutId = null;
    }
  }
  if (isSyncInProgress) {
    // לא מאבדים עדכון מקומי שבוצע בזמן סנכרון פעיל — מתזמנים דחיפה מיד עם סיומו
    pendingPushAfterSync = true;
    return;
  }
  try {
    localStorage.setItem(LOCAL_UPDATED_AT_KEY, new Date().toISOString());
  } catch {
    // ignore
  }
  if (pushTimeoutId) {
    clearTimeout(pushTimeoutId);
    pushTimeoutId = null;
  }
  if (immediate) {
    void pushLocalStateToCloud({ mergeWithRemoteFirst: true });
    return;
  }
  pushTimeoutId = setTimeout(() => {
    pushTimeoutId = null;
    void pushLocalStateToCloud({ mergeWithRemoteFirst: true });
  }, 1500);
}

/**
 * Case 1 (onMount once) & Case 3 (Manual "סנכרן עכשיו"):
 * - GET /rest/v1/stall_sync?id=eq.main_stall&select=*
 * - If cloud is empty and localStorage has data -> POST upsert all local data to cloud.
 * - If cloud has data -> sync it to local device without triggering a re-push loop.
 * - On manual sync (`isManual = true`), also POST upserts the merged data to cloud.
 */
export async function syncWithCloudOnStartupOrPoll(isManual = false): Promise<boolean> {
  const token = await getValidAdminAccessToken();
  if (!token) {
    return false;
  }
  if (!isManual && hasCompletedStartupAttempt) {
    return currentStatus.state === 'synced';
  }
  if (!isManual && initialHydrationPromise) {
    return initialHydrationPromise;
  }
  if (isSyncInProgress && !isManual) {
    return false;
  }

  const runPromise = (async (): Promise<boolean> => {
  hasCompletedStartupAttempt = true;
  isSyncInProgress = true;
  if (isManual) {
    circuitBreakerTripped = false;
  }
  setSyncStatus({ state: 'syncing', lastError: null });

  try {
    const row = await fetchRemoteStallSyncRow();
    const remotePayload = row?.data || null;
    const remoteHasData = hasRemotePayloadContent(remotePayload);
    const localPayloadBefore = buildLocalSyncPayload();
    const localHasData = hasLocalDataToUpload(localPayloadBefore);

    if (!remoteHasData && localHasData) {
      // הענן ריק ובמכשיר קיימים נתונים ב-localStorage — מעלים מיד לענן (POST)
      const nowIso = new Date().toISOString();
      await upsertRemoteStallSyncRow(localPayloadBefore, nowIso);
      lastSyncedFingerprint = computeStorageFingerprint(localPayloadBefore.rawStorage);
      try {
        localStorage.setItem(LAST_CLOUD_SYNC_AT_KEY, nowIso);
      } catch {
        // ignore
      }
    } else if (remoteHasData && remotePayload) {
      // בענן קיימים נתונים — מסנכרנים אותם למכשיר המקומי
      const mutated = applyCloudPayloadToLocalStorage(remotePayload, true);
      if (mutated) {
        notifyCloudDataUpdated();
      }
      // אם זו לחיצה ידנית על "סנכרן עכשיו" — שומרים גם את המצב הממוזג חזרה לענן
      if (isManual) {
        const mergedPayload = buildLocalSyncPayload();
        const nowIso = new Date().toISOString();
        await upsertRemoteStallSyncRow(mergedPayload, nowIso);
        lastSyncedFingerprint = computeStorageFingerprint(mergedPayload.rawStorage);
      }
    } else if (isManual) {
      const nowIso = new Date().toISOString();
      await upsertRemoteStallSyncRow(localPayloadBefore, nowIso);
      lastSyncedFingerprint = computeStorageFingerprint(localPayloadBefore.rawStorage);
    }

    circuitBreakerTripped = false;
    setSyncStatus({
      state: 'synced',
      lastSyncedAt: new Date().toISOString(),
      lastError: null,
    });
    isSyncInProgress = false;
    if (pendingPushAfterSync) {
      pendingPushAfterSync = false;
      scheduleCloudPush(true);
    }
    return true;
  } catch (err) {
    isSyncInProgress = false;
    circuitBreakerTripped = true;
    setSyncStatus({
      state: 'offline',
      lastError: formatSupabaseError(err),
    });
    return false;
  }
  })();

  if (!isManual) {
    initialHydrationPromise = runPromise;
  }
  return runPromise;
}

/**
 * מבטיח שהנתונים הראשוניים מ-Supabase נטענו לפני הצגת נתיב חיצוני (#/c/:id, #/approve/:id, #/order/:id).
 * כאשר forceFresh = true, מבצע שליפה רעננה מהענן (GET) וממזג למכשיר ללא שליחה חוזרת.
 */
export async function ensureInitialCloudHydration(forceFresh = false): Promise<boolean> {
  const token = await getValidAdminAccessToken();
  if (!token) {
    return false;
  }
  if (!forceFresh) {
    if (hasCompletedStartupAttempt && !initialHydrationPromise) {
      return currentStatus.state === 'synced';
    }
    return syncWithCloudOnStartupOrPoll(false);
  }

  try {
    const row = await fetchRemoteStallSyncRow();
    const remotePayload = row?.data || null;
    if (hasRemotePayloadContent(remotePayload) && remotePayload) {
      const mutated = applyCloudPayloadToLocalStorage(remotePayload, true);
      if (mutated) {
        notifyCloudDataUpdated();
      }
    }
    circuitBreakerTripped = false;
    setSyncStatus({
      state: 'synced',
      lastSyncedAt: new Date().toISOString(),
      lastError: null,
    });
    return true;
  } catch {
    return false;
  }
}

let silentPullDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let lastVisibilityFocusTriggerAt = 0;
let visibilityFocusListenersCount = 0;
let visibilityFocusDetachFn: (() => void) | null = null;

/**
 * רענון שקט מהענן בחזרה ללשונית/אפליקציה (visibilitychange / focus) עם Cooldown של 6 שניות ו-inFlight guard.
 */
export async function pullLatestCloudStateSilently(): Promise<boolean> {
  // מניעת דריסת שינוי מקומי שעדיין בתור לדחיפה לענן (debounce / pending push)
  if (isSyncInProgress || circuitBreakerTripped || pushTimeoutId !== null || pendingPushAfterSync) {
    return false;
  }
  const token = await getValidAdminAccessToken();
  if (!token) {
    return false;
  }
  const now = Date.now();
  if (now - lastSilentPullAt < 6000) return false;
  lastSilentPullAt = now;

  isSyncInProgress = true;
  let shouldReschedulePush = false;
  try {
    const row = await fetchRemoteStallSyncRow();
    const remotePayload = row?.data || null;
    if (hasRemotePayloadContent(remotePayload) && remotePayload) {
      const mutated = applyCloudPayloadToLocalStorage(remotePayload, true);
      if (mutated) {
        notifyCloudDataUpdated();
      }
    }
    setSyncStatus({
      state: 'synced',
      lastSyncedAt: new Date().toISOString(),
      lastError: null,
    });
    if (pendingPushAfterSync) {
      pendingPushAfterSync = false;
      shouldReschedulePush = true;
    }
    return true;
  } catch {
    return false;
  } finally {
    isSyncInProgress = false;
    if (shouldReschedulePush) {
      scheduleCloudPush(true);
    }
  }
}

/**
 * טריגר יחיד מבוקר (throttle של 3 שניות + השהיית 1500ms להתעוררות הדפדפן + הגנת inFlight) לרענון שקט מהענן.
 */
export function requestSilentCloudPull(): void {
  if (typeof window === 'undefined') return;
  if (isSyncInProgress || circuitBreakerTripped || pushTimeoutId !== null || pendingPushAfterSync) {
    return;
  }
  const now = Date.now();
  if (now - lastVisibilityFocusTriggerAt < 3000) return;
  lastVisibilityFocusTriggerAt = now;

  if (silentPullDebounceTimer !== null) {
    clearTimeout(silentPullDebounceTimer);
  }
  silentPullDebounceTimer = setTimeout(() => {
    silentPullDebounceTimer = null;
    if (document.visibilityState === 'visible') {
      void pullLatestCloudStateSilently();
    }
  }, 1500);
}

/**
 * רישום מאזיני visibilitychange / focus / pagehide פעם אחת בלבד ברמת המודול (ללא כפילות בין FridayContext ל-Layout).
 */
export function ensureVisibilityFocusSyncListeners(): () => void {
  if (typeof window === 'undefined') return () => {};
  visibilityFocusListenersCount += 1;

  if (visibilityFocusListenersCount === 1) {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        flushPendingCloudPush();
      } else if (document.visibilityState === 'visible') {
        requestSilentCloudPull();
      }
    };
    const onPageHide = () => {
      flushPendingCloudPush();
    };
    const onFocus = () => {
      requestSilentCloudPull();
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('focus', onFocus);

    visibilityFocusDetachFn = () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('focus', onFocus);
      if (silentPullDebounceTimer !== null) {
        clearTimeout(silentPullDebounceTimer);
        silentPullDebounceTimer = null;
      }
    };
  }

  let released = false;
  return () => {
    if (released) return;
    released = true;
    visibilityFocusListenersCount = Math.max(0, visibilityFocusListenersCount - 1);
    if (visibilityFocusListenersCount === 0 && visibilityFocusDetachFn) {
      visibilityFocusDetachFn();
      visibilityFocusDetachFn = null;
    }
  };
}

/** דחיפה מיידית (flush) של שינויים ממתינים לפני מעבר אפליקציה / נעילת מסך */
export function flushPendingCloudPush(): void {
  if (isApplyingRemoteData) return;
  const hasPending = pushTimeoutId !== null || pendingPushAfterSync;
  if (pushTimeoutId) {
    clearTimeout(pushTimeoutId);
    pushTimeoutId = null;
  }
  if (!hasPending) return;
  pendingPushAfterSync = false;
  circuitBreakerTripped = false;
  void pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true });
}

/**
 * סנכרון חי בין מכשירים:
 * - Supabase Realtime subscription על stall_sync
 * - משיכה מהירה בחזרה לאפליקציה דרך מאזין יחיד מאוחד (visibilitychange / focus)
 * - דחיפה מיידית (flush) בנעילת מסך / pagehide
 * - פולינג קל כל 15 שניות כשהמסך פעיל בלבד
 */
export function startLiveCloudSync(): () => void {
  if (typeof window === 'undefined') return () => {};

  let disposed = false;
  const detachVisibility = ensureVisibilityFocusSyncListeners();

  const pollId = window.setInterval(() => {
    if (document.visibilityState === 'visible') {
      void pullLatestCloudStateSilently();
    }
  }, 15000);

  let realtimeChannel: ReturnType<ReturnType<typeof getSupabaseAuthClient>['channel']> | null = null;

  void (async () => {
    try {
      const token = await getValidAdminAccessToken();
      if (!token || disposed) return;

      // שימוש בלקוח Supabase Auth היחיד עם ה-JWT המאומת (ביטול לקוח Realtime נפרד ללא אימות)
      const client = getSupabaseAuthClient();
      syncRealtimeAuthToken(token);
      realtimeChannel = client
        .channel(`fsm-stall-sync-live-${Date.now()}`)
        .on(
          'postgres_changes',
          {
            event: '*',
            schema: 'public',
            table: 'stall_sync',
            filter: `id=eq.${STALL_SYNC_ROW_ID}`,
          },
          () => {
            if (disposed) return;
            // משיכה שקטה מיד עם קבלת אירוע Realtime ממכשיר אחר (אינה דורסת שינוי מקומי ממתין)
            lastSilentPullAt = 0;
            void pullLatestCloudStateSilently();
          }
        )
        .subscribe();
    } catch {
      // fallback graceful לפולינג 15 שניות + focus/visibilitychange
    }
  })();

  return () => {
    disposed = true;
    detachVisibility();
    window.clearInterval(pollId);
    if (realtimeChannel) {
      try {
        const client = getSupabaseAuthClient();
        void client.removeChannel(realtimeChannel);
      } catch {
        // ignore
      }
      realtimeChannel = null;
    }
  };
}
