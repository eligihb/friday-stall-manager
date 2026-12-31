import { toIsraelDateISO } from './israelDate';
import { formatILS, PAYMENT_METHOD_LABELS } from './format';
import type { Order, Transaction, User } from '../types';

export function getIsraelTodayISO(now: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Jerusalem',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(now);
    const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
    const iso = `${get('year')}-${get('month')}-${get('day')}`;
    if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  } catch {
    // fallback
  }
  return toIsraelDateISO(now);
}

export function formatISOToDDMMYYYY(iso?: string | null): string {
  const s = String(iso || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return 'לא צוין';
  return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
}

export function formatISOToDDMMYY(iso?: string | null): string {
  const s = String(iso || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return 'לא צוין';
  return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(2, 4)}`;
}

export function formatOrderFridayContext(orderId: number, fridayDate?: string | null): string {
  const d = formatISOToDDMMYYYY(fridayDate);
  return d !== 'לא צוין'
    ? `משויך להזמנה #${orderId} · יום שישי ${d}`
    : `משויך להזמנה #${orderId}`;
}

export interface FormattedLedgerRow {
  /** 1. מס' מזהה לקוח קבוע (1001+) או '—' */
  customerNumberLabel: string;
  customerName: string;
  /** 2. סוג תנועה קצר + תגית אמצעי תשלום */
  txTypeLabel: string;
  paymentMethodLabel: string;
  /** 3. סכום מפורמט עם סימן משמאל (dir="ltr"): +₪194.00 / -₪50.00 */
  signedAmountText: string;
  /** 4. זכות (ירוק) / חובה (אדום) */
  side: 'credit' | 'debit';
  sideLabel: 'זכות' | 'חובה';
  /** 5. תאריך תשלום בפועל בלבד (DD/MM/YYYY או 'לא צוין') */
  paymentDateDisplay: string;
  /** 6. שיוך להזמנה / מקדמה / '—' */
  allocationLabel: string;
  /** סוג רצועת שורה 3 לצבעוניות מובחנת */
  allocationKind: 'order' | 'advance' | 'expense';
  /** טקסט רצועת שורה 3 */
  allocationStripLabel: string;
  /** האם ניתן לערוך תשלום ושיוך להזמנה */
  isEditableCustomerPayment: boolean;
}

export function formatLedgerRow6Fields(
  tx: Transaction,
  ctx: {
    usersById?: Map<number, User>;
    ordersById?: Map<number, Order>;
  } = {}
): FormattedLedgerRow {
  const user = tx.user_id != null ? ctx.usersById?.get(Number(tx.user_id)) : undefined;
  const customerNumberLabel =
    user?.customerNumber != null
      ? String(user.customerNumber)
      : tx.user_id != null
      ? String(1000 + Number(tx.user_id))
      : '—';
  const customerName = String(user?.name || tx.user_name || '').trim();

  const isRefunded = tx.status === 'refunded';
  const isCredit = tx.type === 'income' && !isRefunded;
  const side: 'credit' | 'debit' = isCredit ? 'credit' : 'debit';
  const sideLabel: 'זכות' | 'חובה' = isCredit ? 'זכות' : 'חובה';

  const explicitOrderId = tx.order_id != null ? Number(tx.order_id) : null;
  const noteOrderMatch =
    explicitOrderId == null ? String(tx.notes || '').match(/#(\d+)/) : null;
  const linkedOrderId = explicitOrderId ?? (noteOrderMatch ? Number(noteOrderMatch[1]) : null);

  let txTypeLabel = 'תשלום הזמנה';
  if (isRefunded) {
    txTypeLabel = 'החזר';
  } else if (tx.type === 'expense') {
    txTypeLabel = 'הוצאה';
  } else if (tx.is_opening_balance) {
    txTypeLabel = 'יתרת זכות';
  } else if (linkedOrderId == null && tx.user_id != null) {
    txTypeLabel = 'מקדמה';
  }

  const paymentMethodLabel = tx.payment_method
    ? PAYMENT_METHOD_LABELS[tx.payment_method] || String(tx.payment_method)
    : '';

  const absAmt = Math.abs(Number(tx.amount) || 0);
  const signedAmountText = `${isCredit ? '+' : '-'}${formatILS(absAmt)}`;

  // תאריך תשלום בפועל בלבד — לעולם לא משוכתב מ-friday_date
  const rawPayDate = tx.paymentDate || tx.date || '';
  const paymentDateDisplay = formatISOToDDMMYYYY(rawPayDate);

  let allocationLabel = '—';
  let allocationKind: 'order' | 'advance' | 'expense' = 'expense';
  let allocationStripLabel = '—';

  if (linkedOrderId != null) {
    allocationKind = 'order';
    const linkedOrder = ctx.ordersById?.get(linkedOrderId);
    if (linkedOrder) {
      const friDisp = formatISOToDDMMYYYY(linkedOrder.friday_date);
      const friShort = formatISOToDDMMYY(linkedOrder.friday_date);
      allocationLabel =
        friDisp !== 'לא צוין'
          ? `הזמנה #${linkedOrderId} · שישי ${friDisp}`
          : `הזמנה #${linkedOrderId}`;
      allocationStripLabel =
        friShort !== 'לא צוין'
          ? `משויך להזמנה #${linkedOrderId} (שישי ${friShort})`
          : `משויך להזמנה #${linkedOrderId}`;
    } else if (ctx.ordersById && ctx.ordersById.size > 0) {
      allocationLabel = `הזמנה #${linkedOrderId} (הוסרה)`;
      allocationStripLabel = `משויך להזמנה #${linkedOrderId} (הוסרה)`;
    } else if (tx.friday_date) {
      allocationLabel = `הזמנה #${linkedOrderId} · שישי ${formatISOToDDMMYYYY(tx.friday_date)}`;
      allocationStripLabel = `משויך להזמנה #${linkedOrderId} (שישי ${formatISOToDDMMYY(tx.friday_date)})`;
    } else {
      allocationLabel = `הזמנה #${linkedOrderId}`;
      allocationStripLabel = `משויך להזמנה #${linkedOrderId}`;
    }
  } else if (tx.type === 'income' && tx.user_id != null) {
    allocationKind = 'advance';
    allocationLabel = 'מקדמה';
    allocationStripLabel = 'מקדמה · ללא שיוך להזמנה';
  } else if (tx.type === 'expense') {
    allocationKind = 'expense';
    const cleanExpDesc = String(tx.category || tx.notes || 'הוצאה').trim();
    allocationLabel = cleanExpDesc;
    allocationStripLabel = cleanExpDesc;
  }

  const isEditableCustomerPayment =
    tx.type === 'income' && tx.user_id != null && tx.status !== 'refunded';

  return {
    customerNumberLabel,
    customerName,
    txTypeLabel,
    paymentMethodLabel,
    signedAmountText,
    side,
    sideLabel,
    paymentDateDisplay,
    allocationLabel,
    allocationKind,
    allocationStripLabel,
    isEditableCustomerPayment,
  };
}
