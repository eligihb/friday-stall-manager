import {
  getOrderPaymentSummary as getLedgerOrderPaymentSummary,
  resolveOrderLedgerCoverage,
} from './accountingEngine';
import { formatILS, PAYMENT_METHOD_LABELS } from './format';
import type {
  CancellationKind,
  CustomerPaymentChoice,
  Order,
  OrderAuditEntry,
  OrderItem,
  OrderStatus,
  OrderVisibility,
  PaymentMethod as LedgerPaymentMethod,
  PaymentSubmission,
  Transaction,
} from '../types';

export type {
  CancellationKind,
  OrderAuditEntry,
  OrderVisibility,
  PaymentSubmission,
};

export type PaymentMethod = CustomerPaymentChoice;

export type DerivedPaymentBadge =
  | 'paid_full'
  | 'paid_partial'
  | 'pending_approval'
  | 'pay_at_stall'
  | 'unpaid';

export interface DerivedPaymentSummary {
  badge: DerivedPaymentBadge;
  label: string;
  orderTotal: number;
  approvedPaid: number;
  pendingDeclared: number;
  balanceDue: number;
  primaryMethod?: PaymentMethod;
  bitClickedAt?: string;
  hasPendingAdditional: boolean;
}

type OrderLedgerCoverage = ReturnType<typeof resolveOrderLedgerCoverage>;

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function mapLedgerMethodToOrderPaymentMethod(
  m?: LedgerPaymentMethod | string | null
): PaymentMethod | undefined {
  if (!m) return undefined;
  const s = String(m).toLowerCase();
  if (s === 'bit') return 'bit';
  if (s === 'cash') return 'cash';
  if (s === 'transfer' || s === 'bank_transfer') return 'bank_transfer';
  if (s === 'pay_at_stall' || s === 'cash_pickup') return 'pay_at_stall';
  return undefined;
}

export function formatPaymentMethodHeb(m?: PaymentMethod | LedgerPaymentMethod | string | null): string {
  if (!m) return '';
  const s = String(m).toLowerCase();
  if (s === 'bit') return 'ביט';
  if (s === 'cash') return 'מזומן';
  if (s === 'bank_transfer' || s === 'transfer') return 'העברה בנקאית';
  if (s === 'paybox') return 'פייבוקס';
  if (s === 'pay_at_stall' || s === 'cash_pickup') return 'לתשלום בדוכן';
  return PAYMENT_METHOD_LABELS[s as LedgerPaymentMethod] || '';
}

function findPendingTransactionsForOrder(order: Order, transactions: Transaction[]): Transaction[] {
  const oid = Number(order.id);
  const out: Transaction[] = [];
  for (const t of transactions || []) {
    if (!t || t.type !== 'income') continue;
    if (String(t.status || '').toLowerCase() !== 'pending') continue;
    const explicitOid = t.order_id != null ? Number(t.order_id) : null;
    if (explicitOid === oid) {
      out.push(t);
    } else if (
      explicitOid == null &&
      String(t.notes || '').includes(`#${oid}`) &&
      (order.user_id == null || t.user_id == null || Number(t.user_id) === Number(order.user_id))
    ) {
      out.push(t);
    }
  }
  return out;
}

/**
 * כלל נגזר יחיד לסטטוס תשלום של הזמנה:
 * - approvedPaid מחושב אך ורק מתנועות מאושרות בכרטסת (דרך accountingEngine.ts ללא שינוי נוסחאות).
 * - דיווחי לקוח, לחיצת ביט או אסמכתא אינם נספרים ב-approvedPaid.
 * - סדר קדימויות: paid_full -> paid_partial -> pending_approval -> pay_at_stall -> unpaid.
 */
export function deriveOrderPaymentSummary(
  order: Order,
  ledgerTransactions: Transaction[] = [],
  opts?: {
    effectiveTotalOverride?: number;
    coverage?: OrderLedgerCoverage | null;
  }
): DerivedPaymentSummary {
  const base = getLedgerOrderPaymentSummary(order, ledgerTransactions, {
    effectiveTotalOverride: opts?.effectiveTotalOverride,
  });

  const orderTotal = base.orderTotal;
  // כאשר ההזמנה מוחרגת מכיסוי FIFO אוטומטי (כולל בתשלום חלקי!) — לא נשתמש בכיסוי אוטומטי מיתרת זכות
  const excludeAutoCredit = Boolean(order.excludeFromAutoCreditCoverage);
  const covPaid =
    !excludeAutoCredit && opts?.coverage
      ? Math.max(0, Number(opts.coverage.effectivePaidAmount) || 0)
      : 0;
  // approvedPaid אך ורק מתנועות מאושרות בכרטסת (או כיסוי FIFO מאושר, אלא אם המנהל החריג מפורשות ב"סמן לא שולם")
  const approvedPaid = round2(Math.min(orderTotal, Math.max(base.paidAmount, covPaid)));
  const balanceDue = round2(Math.max(0, orderTotal - approvedPaid));

  const unpaidAtMs = order.manuallyMarkedUnpaidAt ? Date.parse(order.manuallyMarkedUnpaidAt) : NaN;
  const pendingSubmissions = (order.paymentSubmissions || []).filter((s) => {
    if (!s || s.status !== 'pending_approval') return false;
    if (Number.isFinite(unpaidAtMs)) {
      const createdMs = Date.parse(s.createdAt || '');
      if (Number.isFinite(createdMs) && createdMs <= unpaidAtMs) return false;
    }
    return true;
  });
  const pendingTxs = findPendingTransactionsForOrder(order, ledgerTransactions);

  const pendingSubSum = round2(
    pendingSubmissions.reduce((s, item) => s + Math.max(0, Number(item.declaredAmount) || 0), 0)
  );
  const pendingTxSum = round2(
    pendingTxs.reduce((s, t) => s + Math.max(0, Number(t.amount) || 0), 0)
  );
  const pendingDeclared = Math.max(pendingSubSum, pendingTxSum);
  const hasPendingAdditional = pendingDeclared > 0.005 || pendingSubmissions.length > 0 || pendingTxs.length > 0;

  // מניעת החזרת הזמנה ל-pending_approval ע"י דיווח Bit ישן שקדם לסימון המפורש "לא שולם"
  const rawBitClickedAt = order.bitClickedAt || undefined;
  const bitClickedAt = (() => {
    if (!rawBitClickedAt) return undefined;
    if (!Number.isFinite(unpaidAtMs)) return rawBitClickedAt;
    const bitMs = Date.parse(rawBitClickedAt);
    return Number.isFinite(bitMs) && bitMs > unpaidAtMs ? rawBitClickedAt : undefined;
  })();
  const primaryMethod: PaymentMethod | undefined =
    mapLedgerMethodToOrderPaymentMethod(base.latestPayment?.method) ||
    pendingSubmissions[0]?.method ||
    mapLedgerMethodToOrderPaymentMethod(pendingTxs[0]?.payment_method) ||
    order.selectedPaymentMethod ||
    undefined;

  const methodHeb = formatPaymentMethodHeb(base.latestPayment?.method || primaryMethod);

  // 1. שולם במלואו (תמיד גובר על pay_at_stall) — עם הבחנה ברורה בין תשלום ישיר לכיסוי מיתרת זכות
  if (orderTotal > 0 && approvedPaid >= orderTotal - 0.01) {
    const coveredByCredit = base.paidAmount < orderTotal - 0.01 && covPaid >= orderTotal - 0.01;
    const label = coveredByCredit
      ? 'מכוסה מיתרת זכות'
      : methodHeb && primaryMethod !== 'pay_at_stall'
      ? `שולם במלואו · ${methodHeb}`
      : 'שולם במלואו';
    return {
      badge: 'paid_full',
      label,
      orderTotal,
      approvedPaid: orderTotal,
      pendingDeclared,
      balanceDue: 0,
      primaryMethod,
      bitClickedAt,
      hasPendingAdditional,
    };
  }

  // 2. שולם חלקית (תמיד גובר על pay_at_stall)
  if (approvedPaid > 0.01 && approvedPaid < orderTotal - 0.01) {
    const baseLbl = `שולם ${formatILS(approvedPaid)} מתוך ${formatILS(orderTotal)}`;
    const label = hasPendingAdditional ? `${baseLbl} · אסמכתא ממתינה` : baseLbl;
    return {
      badge: 'paid_partial',
      label,
      orderTotal,
      approvedPaid,
      pendingDeclared,
      balanceDue,
      primaryMethod,
      bitClickedAt,
      hasPendingAdditional,
    };
  }

  // 3. ממתין לאישור מוכר (דיווח/אסמכתא ממתינה או לחיצה על ביט)
  if (pendingDeclared > 0.005 || Boolean(bitClickedAt)) {
    const isBitMethod = Boolean(bitClickedAt) || primaryMethod === 'bit';
    const label = isBitMethod
      ? 'שולם בביט, ממתין לאישור מוכר'
      : methodHeb && primaryMethod !== 'pay_at_stall'
      ? `שולם ב${methodHeb}, ממתין לאישור מוכר`
      : 'ממתין לאישור מוכר';
    return {
      badge: 'pending_approval',
      label,
      orderTotal,
      approvedPaid: 0,
      pendingDeclared,
      balanceDue: orderTotal,
      primaryMethod: primaryMethod || (bitClickedAt ? 'bit' : undefined),
      bitClickedAt,
      hasPendingAdditional: true,
    };
  }

  // 4. לתשלום בדוכן
  const rawOrder = order as Order & { payment_preference?: string };
  if (
    order.selectedPaymentMethod === 'pay_at_stall' ||
    rawOrder.payment_preference === 'cash_pickup' ||
    opts?.coverage?.kind === 'future_unpaid'
  ) {
    return {
      badge: 'pay_at_stall',
      label: 'לתשלום בדוכן',
      orderTotal,
      approvedPaid: 0,
      pendingDeclared: 0,
      balanceDue: orderTotal,
      primaryMethod: 'pay_at_stall',
      bitClickedAt,
      hasPendingAdditional: false,
    };
  }

  // 5. לא שולם
  return {
    badge: 'unpaid',
    label: 'לא שולם',
    orderTotal,
    approvedPaid: 0,
    pendingDeclared: 0,
    balanceDue: orderTotal,
    primaryMethod,
    bitClickedAt,
    hasPendingAdditional: false,
  };
}

/**
 * קובע האם הזמנה נראית בפורטל הלקוח:
 * - ביטול לבקשת לקוח (customer_request / cancelled) -> נראית כ"מבוטלת"
 * - מחיקת מערכת / מחיקה לצמיתות (hidden_system_deleted / deleted_by_vendor) -> מוסתרת לגמרי
 */
/**
 * נרמול סטטוס הזמנה קנוני: מאחד cancel_requested (מורשת) אל cancel_pending בלי למחוק נתונים ישנים.
 */
export function normalizeOrderStatus(status: OrderStatus | string | null | undefined): OrderStatus {
  if (status === 'cancel_requested') return 'cancel_pending';
  return (status || 'pending') as OrderStatus;
}

/**
 * בודק האם ההזמנה במצב ממתין לאישור ביטול (כולל תאימות לאחור ל-cancel_requested).
 */
export function isCancelPendingStatus(status: OrderStatus | string | null | undefined): boolean {
  return status === 'cancel_pending' || status === 'cancel_requested';
}

export function isOrderVisibleToCustomer(order: Order): boolean {
  if (order.visibility === 'hidden_system_deleted') return false;
  if (order.cancelKind === 'system_delete' || order.cancelKind === 'permanent_delete') return false;
  if (order.status === 'deleted_by_vendor') return false;
  if (order.cancellationVisibility === 'hidden') return false;
  if (order.cancellationReason === 'admin_delete') return false;
  return true;
}

/**
 * בונה רשומת יומן עריכה מפורטת (מה התווסף, מה הופחת, הפרש מחיר).
 */
export function buildOrderAuditEntry(params: {
  orderId: number;
  actor: 'customer' | 'admin';
  actorName?: string;
  prevItems: Array<Pick<OrderItem, 'product_name' | 'quantity'>>;
  nextItems: Array<Pick<OrderItem, 'product_name' | 'quantity'>>;
  priceBefore: number;
  priceAfter: number;
}): OrderAuditEntry {
  const prevMap = new Map<string, number>();
  for (const it of params.prevItems) {
    const key = String(it.product_name || '').trim();
    if (!key) continue;
    prevMap.set(key, (prevMap.get(key) || 0) + (Number(it.quantity) || 0));
  }
  const nextMap = new Map<string, number>();
  for (const it of params.nextItems) {
    const key = String(it.product_name || '').trim();
    if (!key) continue;
    nextMap.set(key, (nextMap.get(key) || 0) + (Number(it.quantity) || 0));
  }

  const allLabels = new Set([...prevMap.keys(), ...nextMap.keys()]);
  const addedItems: Array<{ label: string; qty: number }> = [];
  const removedItems: Array<{ label: string; qty: number }> = [];

  for (const label of allLabels) {
    const diff = (nextMap.get(label) || 0) - (prevMap.get(label) || 0);
    if (diff > 0) addedItems.push({ label, qty: diff });
    else if (diff < 0) removedItems.push({ label, qty: Math.abs(diff) });
  }

  const parts: string[] = [];
  if (addedItems.length > 0) {
    parts.push(`נוסף: ${addedItems.map((i) => `${i.qty}× ${i.label}`).join(', ')}`);
  }
  if (removedItems.length > 0) {
    parts.push(`הופחת: ${removedItems.map((i) => `${i.qty}× ${i.label}`).join(', ')}`);
  }
  const pb = round2(params.priceBefore);
  const pa = round2(params.priceAfter);
  if (Math.abs(pa - pb) > 0.005) {
    parts.push(`סכום: ${formatILS(pb)} ← ${formatILS(pa)}`);
  }

  return {
    id: `aud_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    orderId: params.orderId,
    at: new Date().toISOString(),
    actor: params.actor,
    actorName: params.actorName,
    addedItems,
    removedItems,
    priceBefore: pb,
    priceAfter: pa,
    summary: parts.length > 0 ? parts.join(' · ') : `עודכנו פרטי הזמנה (${formatILS(pa)})`,
  };
}
