import { resolveOrderLedgerCoverage } from './accountingEngine';
import {
  deriveOrderPaymentSummary,
  formatPaymentMethodHeb,
  type DerivedPaymentBadge,
} from './orderState';
import type { Order, PaymentMethod, Transaction } from '../types';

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
  derivedBadge: DerivedPaymentBadge;
  label: string;
  fullLabel: string;
  method: PaymentMethod | null;
  methodLabel: string;
  orderTotal: number;
  paidAmount: number;
  pendingDeclared: number;
  balanceDue: number;
  bitClickedAt?: string;
  hasPendingAdditional: boolean;
  dotCls: string;
  badgeCls: string;
  pendingTx: Transaction | null;
}

type OrderLedgerCoverage = ReturnType<typeof resolveOrderLedgerCoverage>;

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
 * Helper תצוגה אחיד לכל המסכים — קורא ישירות מ-deriveOrderPaymentSummary ב-orderState.ts.
 */
export function resolveOrderPaymentDisplay(params: {
  order: Order;
  transactions?: Transaction[];
  coverage?: OrderLedgerCoverage | null;
  effectiveTotalOverride?: number;
  pendingTx?: Transaction | null;
}): UnifiedOrderPaymentDisplay {
  const { order, transactions = [], coverage = null, effectiveTotalOverride } = params;
  const isNotCharged =
    Boolean(order.is_test_order) ||
    order.order_type === 'charity' ||
    order.status === 'cancelled' ||
    order.status === 'deleted_by_vendor';

  if (isNotCharged) {
    const lbl =
      order.status === 'cancelled' || order.status === 'deleted_by_vendor' ? 'מבוטל' : 'ללא חיוב';
    return {
      statusKind: 'not_charged',
      derivedBadge: 'unpaid',
      label: lbl,
      fullLabel: lbl,
      method: null,
      methodLabel: '',
      orderTotal: 0,
      paidAmount: 0,
      pendingDeclared: 0,
      balanceDue: 0,
      hasPendingAdditional: false,
      dotCls: 'bg-stone-300',
      badgeCls: 'bg-stone-100 text-stone-600 border-stone-200',
      pendingTx: null,
    };
  }

  const derived = deriveOrderPaymentSummary(order, transactions, {
    effectiveTotalOverride,
    coverage,
  });
  const pendingTx =
    params.pendingTx !== undefined ? params.pendingTx : findPendingTxForOrder(order, transactions);
  const methodLabel = formatPaymentMethodHeb(derived.primaryMethod);

  if (derived.badge === 'paid_full') {
    return {
      statusKind: 'paid',
      derivedBadge: 'paid_full',
      label: 'שולם במלואו',
      fullLabel: derived.label,
      method: (derived.primaryMethod === 'bank_transfer' ? 'transfer' : derived.primaryMethod) as PaymentMethod | null,
      methodLabel,
      orderTotal: derived.orderTotal,
      paidAmount: derived.approvedPaid,
      pendingDeclared: derived.pendingDeclared,
      balanceDue: 0,
      bitClickedAt: derived.bitClickedAt,
      hasPendingAdditional: derived.hasPendingAdditional,
      dotCls: 'bg-emerald-500',
      badgeCls: 'bg-emerald-50 text-emerald-800 border-emerald-200',
      pendingTx,
    };
  }

  if (derived.badge === 'paid_partial') {
    return {
      statusKind: 'partial',
      derivedBadge: 'paid_partial',
      label: 'שולם חלקית',
      fullLabel: derived.label,
      method: (derived.primaryMethod === 'bank_transfer' ? 'transfer' : derived.primaryMethod) as PaymentMethod | null,
      methodLabel,
      orderTotal: derived.orderTotal,
      paidAmount: derived.approvedPaid,
      pendingDeclared: derived.pendingDeclared,
      balanceDue: derived.balanceDue,
      bitClickedAt: derived.bitClickedAt,
      hasPendingAdditional: derived.hasPendingAdditional,
      dotCls: 'bg-amber-500',
      badgeCls: 'bg-amber-50 text-amber-900 border-amber-300',
      pendingTx,
    };
  }

  if (derived.badge === 'pending_approval') {
    return {
      statusKind: 'pending_approval',
      derivedBadge: 'pending_approval',
      label: 'ממתין לאישור מוכר',
      fullLabel: derived.label,
      method: (derived.primaryMethod === 'bank_transfer' ? 'transfer' : derived.primaryMethod) as PaymentMethod | null,
      methodLabel,
      orderTotal: derived.orderTotal,
      paidAmount: 0,
      pendingDeclared: derived.pendingDeclared,
      balanceDue: derived.orderTotal,
      bitClickedAt: derived.bitClickedAt,
      hasPendingAdditional: true,
      dotCls: 'bg-sky-500 ring-2 ring-sky-200',
      badgeCls: 'bg-sky-50 text-sky-900 border-sky-300',
      pendingTx,
    };
  }

  if (coverage?.kind === 'in_ledger_payer') {
    const label = `בכרטסת (${coverage.payerLabel || 'משלם מרוכז'})`;
    return {
      statusKind: 'in_ledger',
      derivedBadge: 'unpaid',
      label,
      fullLabel: label,
      method: null,
      methodLabel: '',
      orderTotal: derived.orderTotal,
      paidAmount: 0,
      pendingDeclared: 0,
      balanceDue: 0,
      bitClickedAt: derived.bitClickedAt,
      hasPendingAdditional: false,
      dotCls: 'bg-indigo-500',
      badgeCls: 'bg-indigo-50 text-indigo-800 border-indigo-200',
      pendingTx: null,
    };
  }

  if (derived.badge === 'pay_at_stall') {
    return {
      statusKind: 'pay_at_stall',
      derivedBadge: 'pay_at_stall',
      label: 'לתשלום בדוכן',
      fullLabel: 'לתשלום בדוכן',
      method: null,
      methodLabel: '',
      orderTotal: derived.orderTotal,
      paidAmount: 0,
      pendingDeclared: 0,
      balanceDue: derived.orderTotal,
      bitClickedAt: derived.bitClickedAt,
      hasPendingAdditional: false,
      dotCls: 'bg-slate-400',
      badgeCls: 'bg-slate-100 text-slate-700 border-slate-200',
      pendingTx: null,
    };
  }

  return {
    statusKind: 'unpaid',
    derivedBadge: 'unpaid',
    label: 'לא שולם',
    fullLabel: 'לא שולם',
    method: null,
    methodLabel: '',
    orderTotal: derived.orderTotal,
    paidAmount: 0,
    pendingDeclared: 0,
    balanceDue: derived.orderTotal,
    bitClickedAt: derived.bitClickedAt,
    hasPendingAdditional: false,
    dotCls: 'bg-red-500',
    badgeCls: 'bg-red-50 text-red-800 border-red-200',
    pendingTx: null,
  };
}
