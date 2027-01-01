import type { Order, OrderStatus } from '../types';
import { ORDER_STATUS_LABELS } from './format';

/**
 * מקור אמת יחיד לזיהוי האם הזמנת לקוח כבר נשלחה בוואטסאפ למוכר
 * (מאחד שדה קנוני whatsapp_sent_at + תמיכה אחורה בשדות ישנים + סטטוסים מתקדמים).
 */
export function isOrderWhatsAppSent(
  order: Pick<Order, 'status' | 'whatsapp_sent_at'> & Record<string, unknown>
): boolean {
  if (
    order.status === 'received' ||
    order.status === 'ready' ||
    order.status === 'delivered' ||
    order.status === 'cancelled' ||
    order.status === 'deleted_by_vendor'
  ) {
    return true;
  }
  const raw = order as Record<string, unknown>;
  return Boolean(
    order.whatsapp_sent_at ||
      raw.whatsappSentAt ||
      raw.whatsappSent === true ||
      raw.whatsapp_sent === true
  );
}

/**
 * מחזיר את תווית הסטטוס הקנונית להצגה ללקוח:
 * - טרם נשלחה בוואטסאפ (הזמנת לקוח חדשה) -> 'ממתינה לשליחה בוואטסאפ'
 * - נשלחה בוואטסאפ ועדיין ב-pending/awaiting_approval -> 'ממתין לאישור מוכר'
 * - כל שאר הסטטוסים הקיימים במערכת -> תווית ה-enum הקנונית ללא שינוי.
 */
export function resolveCustomerOrderStatusDisplay(
  order: Pick<Order, 'status' | 'whatsapp_sent_at'> & Record<string, unknown>
): { label: string; isMissingWhatsApp: boolean; isCancelPending: boolean } {
  const isCancelPending =
    order.status === 'cancel_pending' || order.status === 'cancel_requested';
  if (isCancelPending) {
    return {
      label: 'ממתין לביטול · ממתין לאישור מוכר',
      isMissingWhatsApp: false,
      isCancelPending: true,
    };
  }
  const isInactive = order.status === 'cancelled' || order.status === 'deleted_by_vendor';
  if (isInactive) {
    return {
      label: ORDER_STATUS_LABELS[order.status] || order.status,
      isMissingWhatsApp: false,
      isCancelPending: false,
    };
  }
  const sent = isOrderWhatsAppSent(order);
  if (!sent && (order.status === 'pending' || order.status === 'awaiting_approval')) {
    return {
      label: 'ממתינה לשליחה בוואטסאפ',
      isMissingWhatsApp: true,
      isCancelPending: false,
    };
  }
  if (order.status === 'pending' || order.status === 'awaiting_approval') {
    return {
      label: 'ממתין לאישור מוכר',
      isMissingWhatsApp: false,
      isCancelPending: false,
    };
  }
  return {
    label: ORDER_STATUS_LABELS[order.status] || order.status,
    isMissingWhatsApp: false,
    isCancelPending: false,
  };
}

export interface OrderProgressMeta {
  percent: number;
  shortLabel: string;
  rowCls: string;
  barCls: string;
  badgeCls: string;
}

export function getOrderProgressMeta(status: OrderStatus): OrderProgressMeta {
  if (status === 'cancelled' || status === 'deleted_by_vendor') {
    return {
      percent: 0,
      shortLabel: status === 'deleted_by_vendor' ? 'נמחקה' : 'בוטלה',
      rowCls: 'opacity-60 grayscale bg-slate-50 border-r-4 border-r-slate-300',
      barCls: 'bg-slate-400',
      badgeCls: 'bg-slate-200 text-slate-700',
    };
  }
  if (status === 'received') {
    return {
      percent: 50,
      shortLabel: 'התקבל',
      rowCls: 'bg-blue-50/85 hover:bg-blue-100/70 border-r-4 border-r-blue-600',
      barCls: 'bg-blue-600',
      badgeCls: 'bg-blue-100 text-blue-900',
    };
  }
  if (status === 'ready') {
    return {
      percent: 75,
      shortLabel: 'מוכן למסירה',
      rowCls: 'bg-purple-50/85 hover:bg-purple-100/70 border-r-4 border-r-purple-600',
      barCls: 'bg-purple-600',
      badgeCls: 'bg-purple-100 text-purple-900',
    };
  }
  if (status === 'delivered') {
    return {
      percent: 100,
      shortLabel: 'נמסר',
      rowCls: 'bg-emerald-50/85 hover:bg-emerald-100/70 border-r-4 border-r-emerald-600',
      barCls: 'bg-emerald-600',
      badgeCls: 'bg-emerald-100 text-emerald-900',
    };
  }
  if (status === 'cancel_pending' || status === 'cancel_requested') {
    return {
      percent: 25,
      shortLabel: 'ממתין לביטול',
      rowCls: 'bg-orange-50/90 hover:bg-orange-100/70 border-r-4 border-r-orange-500',
      barCls: 'bg-orange-500',
      badgeCls: 'bg-orange-100 text-orange-950',
    };
  }
  // pending / awaiting_approval / cancel_requested
  return {
    percent: 25,
    shortLabel: 'ממתין',
    rowCls: 'bg-amber-50/85 hover:bg-amber-100/70 border-r-4 border-r-amber-500',
    barCls: 'bg-amber-500',
    badgeCls: 'bg-amber-100 text-amber-900',
  };
}

export function isRecurringOrder(o: Pick<Order, 'recurring_template_id' | 'source' | 'notes'>): boolean {
  return Boolean(
    o.recurring_template_id ||
      String(o.notes || '').includes('הזמנה קבועה') ||
      String(o.notes || '').includes('מתחדשת')
  );
}

/** מחזיר פורמט קומפקטי DD/MM · HH:mm (או DD/MM אם נשמר תאריך בלבד) */
export function formatOrderEntryDateTime(createdAt?: string | null, fallbackIso?: string | null): string {
  const raw = String(createdAt || fallbackIso || '').trim();
  if (!raw) return '';
  const hasTime = raw.includes('T') || /\d{2}:\d{2}/.test(raw);
  const d = new Date(hasTime ? raw : `${raw}T00:00:00`);
  if (Number.isNaN(d.getTime())) {
    const m = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
    return m ? `${m[3]}/${m[2]}` : raw.slice(0, 10);
  }
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  if (!hasTime) return `${dd}/${mm}`;
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${dd}/${mm} · ${hh}:${mi}`;
}
