import {
  getOrderPaymentSummary,
  resolveOrderLedgerCoverage,
} from './accountingEngine';
import { PAYMENT_METHOD_LABELS } from './format';
import type { Order, PaymentMethod, Transaction } from '../types';

type OrderLedgerCoverage = ReturnType<typeof resolveOrderLedgerCoverage>;

export type UnifiedPaymentStatusKind =
  | 'paid'
  | 'partial'
  | 'pending_approval'
  | 'pay_at_stall'
  | 'unpaid'
  | 'in_ledger'
  | 'not_charged';

export interface UnifiedOrderPaymentDisplay {
  statusKind: UnifiedPaymentStatusKind;
  label: string;
  fullLabel: string;
  method: PaymentMethod | null;
  methodLabel: string;
  orderTotal: number;
  paidAmount: number;
  balanceDue: number;
  dotCls: string;
  badgeCls: string;
  pendingTx: Transaction | null;
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function resolveMethodLabel(method: PaymentMethod | string | null | undefined): string {
  if (!method) return '';
  const m = String(method).toLowerCase();
  if (m === 'cash_pickup') return '';
  if (m === 'bank_transfer') return PAYMENT_METHOD_LABELS.transfer || 'העברה בנקאית';
  return PAYMENT_METHOD_LABELS[m as PaymentMethod] || '';
}

function findPendingTxForOrder(order: Order, transactions: Transaction[]): Transaction | null {
  const oid = Number(order.id);
  for (const t of transactions || []) {
    if (!t || t.type !== 'income') continue;
    if (String(t.status || '').toLowerCase() !== 'pending') continue;
    if (t.order_id != null && Number(t.order_id) === oid) return t;
    if (
      t.order_id == null &&
      String(t.notes || '').includes(`#${oid}`) &&
      (order.user_id == null || t.user_id == null || Number(t.user_id) === Number(order.user_id))
    ) {
      return t;
    }
  }
  return null;
}

/**
 * Helper אחיד להצגת סטטוס תשלום בכל המסכים (הזמנות, מודאל מנהל, פורטל לקוח).
 * קורא מ-accountingEngine.ts ללא שינוי נוסחאותיו, ומבטיח שתשלום בפועל (מלא או חלקי)
 * לעולם לא יידרס על ידי "לתשלום בדוכן".
 */
export function resolveOrderPaymentDisplay(params: {
  order: Order;
  transactions?: Transaction[];
  coverage?: OrderLedgerCoverage | null;
  effectiveTotalOverride?: number;
  pendingTx?: Transaction | null;
}): UnifiedOrderPaymentDisplay {
  const { order, transactions = [], coverage = null, effectiveTotalOverride } = params;
  const paySum = getOrderPaymentSummary(order, transactions, {
    effectiveTotalOverride,
  });

  if (paySum.status === 'not_charged') {
    return {
      statusKind: 'not_charged',
      label: order.status === 'cancelled' || order.status === 'deleted_by_vendor' ? 'מבוטל' : 'ללא חיוב',
      fullLabel: order.status === 'cancelled' || order.status === 'deleted_by_vendor' ? 'מבוטל' : 'ללא חיוב',
      method: null,
      methodLabel: '',
      orderTotal: 0,
      paidAmount: 0,
      balanceDue: 0,
      dotCls: 'bg-stone-300',
      badgeCls: 'bg-stone-100 text-stone-600 border-stone-200',
      pendingTx: null,
    };
  }

  const orderTotal = paySum.orderTotal;
  const covPaid = coverage ? Math.max(0, Number(coverage.effectivePaidAmount) || 0) : 0;
  const paidAmount = round2(Math.min(orderTotal, Math.max(paySum.paidAmount, covPaid)));
  const balanceDue = round2(Math.max(0, orderTotal - paidAmount));
  const pendingTx =
    params.pendingTx !== undefined ? params.pendingTx : findPendingTxForOrder(order, transactions);

  const rawOrder = order as Order & {
    payment_method?: PaymentMethod | null;
    payment_preference?: string | null;
  };
  const resolvedMethod: PaymentMethod | null =
    paySum.latestPayment?.method ||
    pendingTx?.payment_method ||
    rawOrder.payment_method ||
    null;
  const methodLabel =
    resolveMethodLabel(resolvedMethod) ||
    resolveMethodLabel(rawOrder.payment_preference);

  // 1. תשלום מלא בפועל — תמיד גובר על "לתשלום בדוכן"
  if (orderTotal > 0 && paidAmount >= orderTotal - 0.01) {
    const label = coverage?.kind === 'covered_by_ledger' ? 'שולם (כרטסת)' : 'שולם';
    return {
      statusKind: 'paid',
      label,
      fullLabel: methodLabel ? `${label} · ${methodLabel}` : label,
      method: resolvedMethod,
      methodLabel,
      orderTotal,
      paidAmount: orderTotal,
      balanceDue: 0,
      dotCls: 'bg-emerald-500',
      badgeCls: 'bg-emerald-50 text-emerald-800 border-emerald-200',
      pendingTx,
    };
  }

  // 2. דיווח תשלום ממתין לאישור מנהל (למשל ביט מפורטל הלקוח)
  if (pendingTx) {
    const label = 'ממתין לאישור';
    return {
      statusKind: 'pending_approval',
      label,
      fullLabel: methodLabel ? `${label} · ${methodLabel}` : label,
      method: resolvedMethod,
      methodLabel,
      orderTotal,
      paidAmount,
      balanceDue,
      dotCls: 'bg-sky-500 ring-2 ring-sky-200',
      badgeCls: 'bg-sky-50 text-sky-900 border-sky-300',
      pendingTx,
    };
  }

  // 3. תשלום חלקי בפועל — תמיד גובר על "לתשלום בדוכן"
  if (paidAmount > 0.01) {
    const label = 'שולם חלקית';
    return {
      statusKind: 'partial',
      label,
      fullLabel: methodLabel ? `${label} · ${methodLabel}` : label,
      method: resolvedMethod,
      methodLabel,
      orderTotal,
      paidAmount,
      balanceDue,
      dotCls: 'bg-amber-500',
      badgeCls: 'bg-amber-50 text-amber-900 border-amber-300',
      pendingTx: null,
    };
  }

  // 4. משלם מרוכז בכרטסת
  if (coverage?.kind === 'in_ledger_payer') {
    const label = `בכרטסת (${coverage.payerLabel || 'משלם מרוכז'})`;
    return {
      statusKind: 'in_ledger',
      label,
      fullLabel: label,
      method: null,
      methodLabel: '',
      orderTotal,
      paidAmount: 0,
      balanceDue: 0,
      dotCls: 'bg-indigo-500',
      badgeCls: 'bg-indigo-50 text-indigo-800 border-indigo-200',
      pendingTx: null,
    };
  }

  // 5. הזמנה עתידית שטרם שולמה — לתשלום בדוכן
  if (coverage?.kind === 'future_unpaid') {
    return {
      statusKind: 'pay_at_stall',
      label: 'לתשלום בדוכן',
      fullLabel: 'לתשלום בדוכן',
      method: null,
      methodLabel: '',
      orderTotal,
      paidAmount: 0,
      balanceDue: orderTotal,
      dotCls: 'bg-slate-400',
      badgeCls: 'bg-slate-100 text-slate-700 border-slate-200',
      pendingTx: null,
    };
  }

  // 6. לא שולם
  return {
    statusKind: 'unpaid',
    label: 'לא שולם',
    fullLabel: 'לא שולם',
    method: null,
    methodLabel: '',
    orderTotal,
    paidAmount: 0,
    balanceDue: orderTotal,
    dotCls: 'bg-red-500',
    badgeCls: 'bg-red-50 text-red-800 border-red-200',
    pendingTx: null,
  };
}
