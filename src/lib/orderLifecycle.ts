import type { Order } from '../types';
import { addDaysToIso, type RecurrenceDurationUnit } from './payerRecurring';

export type OccurrenceLifecycleStatus = 'future' | 'active' | 'delivered' | 'skipped';

export const OCCURRENCE_STATUS_LABELS: Record<OccurrenceLifecycleStatus, string> = {
  future: 'עתידית',
  active: 'פעילה',
  delivered: 'נמסרה',
  skipped: 'דולגה',
};

export const CUSTOMER_LOCKED_MESSAGE =
  'הזמנה ננעלה לעריכה/ביטול לאחר חמישי בחצות — לשינוי חריג פנה למנהל הדוכן';

function parseLocalDateTime(isoDate: string, hours: number, minutes = 0): Date | null {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return null;
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1, hours, minutes, 0, 0);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

/**
 * מייצר את כל תאריכי יום השישי בטווח של X שבועות או חודשים מתאריך ההתחלה (כולל).
 * לדוגמה: 4 חודשים מ-18/12 -> 16 תאריכי שישי עוקבים.
 */
export function generateFridaySeries(
  startFriday: string,
  durationValue: number,
  durationUnit: RecurrenceDurationUnit
): string[] {
  if (!startFriday || !/^\d{4}-\d{2}-\d{2}$/.test(startFriday)) return [];
  const safeVal = Math.max(1, Math.min(52, Math.round(Number(durationValue) || 1)));
  if (durationUnit === 'weeks') {
    return Array.from({ length: safeVal }, (_, i) => addDaysToIso(startFriday, i * 7));
  }
  // חודשים: כל ימי השישי עד startFriday + safeVal חודשים קלנדריים
  const [y, m, d] = startFriday.split('-').map(Number);
  const endBound = new Date(y, (m || 1) - 1 + safeVal, d || 1, 23, 59, 59);
  const out: string[] = [];
  let cur = startFriday;
  for (let i = 0; i < 60; i++) {
    const dt = parseLocalDateTime(cur, 12);
    if (!dt || dt.getTime() > endBound.getTime()) break;
    out.push(cur);
    cur = addDaysToIso(cur, 7);
  }
  return out;
}

/** מועד הפעלה אוטומטית של הזמנה חוזרת: יום חמישי בשעה 00:00 של אותו שבוע */
export function getThursdayActivationTime(fridayDate: string): Date | null {
  if (!fridayDate || !/^\d{4}-\d{2}-\d{2}$/.test(fridayDate)) return null;
  const thursdayIso = addDaysToIso(fridayDate, -1);
  return parseLocalDateTime(thursdayIso, 0, 0);
}

/** מועד נעילת עריכה/ביטול ללקוח: שישי 00:00 (חצות שבין חמישי 23:59 לשישי 00:00) */
export function getCustomerLockCutoffTime(fridayDate: string): Date | null {
  return parseLocalDateTime(fridayDate, 0, 0);
}

/** מועד חיוב אוטומטי בכרטסת המשלם (גישה 3): יום שישי בשעה 06:00 בבוקר */
export function getFridayBillingTime(fridayDate: string): Date | null {
  return parseLocalDateTime(fridayDate, 6, 0);
}

/**
 * האם עריכה/ביטול נעולים ללקוח?
 * - עד חמישי 23:59 (לפני שישי 00:00) -> פתוח (false)
 * - משישי 00:00 ואילך -> נעול (true), אלא אם המנהל פתח אישור חריג (allowLateOverride === true)
 */
export function isCustomerEditLocked(
  fridayDate: string,
  allowLateOverride?: boolean,
  now = new Date()
): boolean {
  if (allowLateOverride === true) return false;
  const cutoff = getCustomerLockCutoffTime(fridayDate);
  if (!cutoff) return false;
  return now.getTime() >= cutoff.getTime();
}

/**
 * גישה 3 — מועד חיוב בכרטסת וביתרת המשלם:
 * הזמנה מחויבת בכרטסת רק כאשר:
 * 1. אינה מבוטלת / מחוקה / ממתינה לאישור
 * 2. ומתקיים אחד מאלה:
 *    - ההזמנה סומנה כ"נמסר" (`delivered`)
 *    - או שכבר הגיעה השעה 06:00 בבוקר של יום השישי של ההזמנה
 */
export function isOrderBillableInLedger(
  order: Pick<Order, 'status' | 'friday_date'>,
  now = new Date()
): boolean {
  if (
    order.status === 'cancelled' ||
    order.status === 'deleted_by_vendor' ||
    order.status === 'awaiting_approval'
  ) {
    return false;
  }
  if (order.status === 'delivered') return true;
  const billingTime = getFridayBillingTime(order.friday_date);
  if (!billingTime) return true;
  return now.getTime() >= billingTime.getTime();
}

/** חישוב סטטוס מופע בודד במפת התאריכים של הזמנה חוזרת */
export function getOccurrenceLifecycleStatus(
  fridayDate: string,
  opts: {
    isSkipped?: boolean;
    isDelivered?: boolean;
    isManuallyActivated?: boolean;
  },
  now = new Date()
): OccurrenceLifecycleStatus {
  if (opts.isSkipped) return 'skipped';
  if (opts.isDelivered) return 'delivered';
  if (opts.isManuallyActivated) return 'active';
  const activationTime = getThursdayActivationTime(fridayDate);
  if (activationTime && now.getTime() >= activationTime.getTime()) {
    return 'active';
  }
  return 'future';
}
