import type { Product, User } from '../types';

const ISRAEL_TZ = 'Asia/Jerusalem';

/**
 * מחזיר תאריך מקומי בשעון ישראל (Asia/Jerusalem) בפורמט YYYY-MM-DD.
 */
export function getIsraelDateISO(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: ISRAEL_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const y = parts.find((p) => p.type === 'year')?.value || '1970';
  const m = parts.find((p) => p.type === 'month')?.value || '01';
  const d = parts.find((p) => p.type === 'day')?.value || '01';
  return `${y}-${m}-${d}`;
}

/**
 * מחזיר את תאריך יום חמישי שלפני יום השישי הנתון (YYYY-MM-DD).
 * חיתוך מכירה מוקדמת וביטול עצמי הוא יום חמישי בשעה 23:59:59.999 (שעון ישראל).
 */
export function getThursdayCutoffDateISO(fridayDateISO: string): string {
  const clean = String(fridayDateISO || '').slice(0, 10);
  const [y, m, d] = clean.split('-').map(Number);
  if (!y || !m || !d) return clean;
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  dt.setUTCDate(dt.getUTCDate() - 1);
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(
    dt.getUTCDate()
  ).padStart(2, '0')}`;
}

/**
 * בדיקת חיתוך לפי שעון ישראל (Asia/Jerusalem):
 * תקף כל עוד מועד ההתייחסות (שליחת ההזמנה או הזמן הנוכחי) הוא עד יום חמישי 23:59:59.999 IST
 * (כלומר לפני מעבר מחמישי לשישי 00:00).
 */
export function isBeforePreorderCutoff(
  fridayDateISO: string,
  reference?: Date | string | null
): boolean {
  const cleanFriday = String(fridayDateISO || '').slice(0, 10);
  if (!cleanFriday) return false;
  const refDate =
    reference instanceof Date
      ? reference
      : typeof reference === 'string' && reference.trim()
      ? new Date(reference)
      : new Date();
  if (Number.isNaN(refDate.getTime())) return false;

  const thursdayISO = getThursdayCutoffDateISO(cleanFriday);
  const currentIsraelISO = getIsraelDateISO(refDate);
  // כל עוד התאריך בישראל <= יום חמישי שלפני השישי, השעה היא לכל המאוחר 23:59:59.999 בחמישי.
  return currentIsraelISO <= thursdayISO;
}

/**
 * האם הלקוחה עדיין רשאית לבטל בעצמה הזמנה לשישי הנתון (עד חמישי 23:59:59 IST).
 */
export function canCustomerSelfCancel(fridayDateISO: string, now: Date = new Date()): boolean {
  return isBeforePreorderCutoff(fridayDateISO, now);
}

/**
 * עדיפות מחיר לתצוגה ולחישוב ללקוח (1א):
 * 1. מחיר אישי / מיוחד שהוגדר ללקוח (custom_prices)
 * 2. מחיר מכירה מוקדמת (אם לפני חיתוך חמישי 23:59:59 IST)
 * 3. מחיר רגיל (customer_price)
 */
export function resolveCustomerDisplayPrice(params: {
  product: Pick<Product, 'id' | 'preorder_price' | 'customer_price'>;
  user?: Pick<User, 'custom_prices'> | null;
  fridayDate: string;
  submittedAt?: Date | string | null;
}): number {
  const { product, user, fridayDate, submittedAt } = params;
  const personal = user?.custom_prices?.[product.id];
  if (personal !== undefined && !Number.isNaN(Number(personal)) && Number(personal) >= 0) {
    return Math.round(Number(personal) * 100) / 100;
  }
  const preorder = Number(product.preorder_price) || 0;
  const regular = Number(product.customer_price) || preorder;
  if (isBeforePreorderCutoff(fridayDate, submittedAt) && preorder > 0) {
    return Math.round(preorder * 100) / 100;
  }
  return Math.round((regular || preorder) * 100) / 100;
}
