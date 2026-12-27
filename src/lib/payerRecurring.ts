import type { AdminProduct, DefaultPricingMode } from '../types';
import { scheduleCloudPush } from './supabaseSync';

export const PAYER_RECURRING_KEY = 'fsm_payer_recurring_v2';

export type PackageTemplateKind = 'single' | 'multi';
export type RecurrenceDurationUnit = 'weeks' | 'months';

export interface PayerPackageItem {
  productId: number;
  productName: string;
  quantity: number;
  customUnitPrice?: number;
}

export interface PayerRecurringPackage {
  id: string;
  payerUserId: number;
  payerName: string;
  /** 'single' = מארז בודד/ייחודי (למשל שרפי 1 - מעין), 'multi' = מארזים קבועים מרובים (למשל כולל — 10 מארזים) */
  kind: PackageTemplateKind;
  title: string;
  packageCount: number;
  pricingMode: DefaultPricingMode;
  items: PayerPackageItem[];
  /** חלון טקסט חופשי להדבקת שמות (מופרדים בירידת שורה או פסיק) */
  rawNamesText: string;
  /** האם רץ כל שישי קדימה */
  isRecurring: boolean;
  /** לכמה שבועות או חודשים קדימה */
  durationValue: number;
  durationUnit: RecurrenceDurationUnit;
  /** תאריך שישי התחלה (יכול להיות גם שישי קודם — תמיכה מלאה בשיוך בדיעבד) */
  startFriday: string;
  /** רשימת ימי שישי שכבר אושרו והוכנסו לייצור ולכרטסת */
  approvedFridays: string[];
  /** רשימת ימי שישי שדולגו במפת התאריכים (בלי לשבור את הסדרה) */
  skippedFridays?: string[];
  /** תתי-מארזים נוספים באותו אגד עם תכולה שונה (למשל 2 משפחות בנוסף ל-10 מארזי כולל) */
  extraSubPackages?: Array<{
    id: string;
    title: string;
    items: PayerPackageItem[];
  }>;
  isActive: boolean;
  notes?: string;
  updatedAt: string;
}

export const PRICING_MODE_LABELS: Record<DefaultPricingMode, string> = {
  regular: 'מחיר רגיל',
  cost: 'מסובסד — מחיר עלות',
  custom: 'מסובסד — מחיר מותאם',
};

/** שורת כותרת/פתיחה (לא שם אדם) — למשל "ואלה שמות האנשים..." / "להלן השמות:" */
function isIntroOrHeaderLine(line: string): boolean {
  const s = line.trim();
  if (!s) return true;
  if (/[:：]\s*$/.test(s)) return true;
  if (
    /(^|\s)(ואלה|ואלו|להלן|רשימת|רשימה|שמות|השמות|האנשים|האברכים|מצורפ|מצ"ב|שלום|בברכה|תודה|שבת\s+שלום)(\s|$|:)/i.test(
      s
    )
  ) {
    return true;
  }
  return false;
}

/**
 * פענוח טקסט חופשי של שמות:
 * - מזהה אוטומטית הפרדה לפי ירידת שורה או פסיק
 * - מסנן שורות פתיחה ("ואלה שמות...", "ואלה שמות האנשים...") ושורות ריקות
 * - מנקה מספור ותבליטים בתחילת שורה
 */
export function parseFreeTextNames(raw: string): string[] {
  const lines = String(raw || '').split(/\r?\n/);
  const result: string[] = [];
  for (const rawLine of lines) {
    const trimmedLine = rawLine.trim();
    if (!trimmedLine) continue;
    // מסנן שורת פתיחה לפני פיצול לפסיקים (למקרה שיש פסיק בתוך שורת פתיחה)
    if (isIntroOrHeaderLine(trimmedLine)) continue;
    const segments = trimmedLine.split(/[,،]+/);
    for (const seg of segments) {
      const cleaned = seg
        .trim()
        .replace(/^(?:\d{1,3}[\s.\-):]+|[•\-*–—]\s*)/, '')
        .trim();
      if (cleaned.length >= 2 && !isIntroOrHeaderLine(cleaned)) {
        result.push(cleaned);
      }
    }
  }
  return result;
}

/** הוספת ימים לתאריך YYYY-MM-DD בזמן מקומי ללא סטיית UTC */
export function addDaysToIso(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  dt.setDate(dt.getDate() + days);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/** מחשב תאריך שישי אחרון בטווח החזרה (שבועות או חודשים) */
export function computeRecurrenceEndFriday(
  startFriday: string,
  durationValue: number,
  durationUnit: RecurrenceDurationUnit
): string {
  const safeVal = Math.max(1, Math.round(Number(durationValue) || 1));
  const totalWeeks = durationUnit === 'months' ? safeVal * 4 : safeVal;
  return addDaysToIso(startFriday, (totalWeeks - 1) * 7);
}

/** האם תבנית מתחדשת מכסה את יום השישי הנבחר */
export function isFridayCoveredByTemplate(
  tpl: PayerRecurringPackage,
  fridayDate: string
): boolean {
  if (!tpl.isActive || !tpl.isRecurring) return false;
  if (!tpl.startFriday || !fridayDate) return false;
  const endFriday = computeRecurrenceEndFriday(
    tpl.startFriday,
    tpl.durationValue,
    tpl.durationUnit
  );
  return fridayDate >= tpl.startFriday && fridayDate <= endFriday;
}

/** חישוב מחיר יחידה לפי מצב התמחור של המשלם/ההזמנה */
export function resolvePackageUnitPrice(
  product: AdminProduct,
  pricingMode: DefaultPricingMode,
  payerCustomPrices?: Record<number, number>,
  itemCustomPrice?: number
): number {
  if (
    pricingMode === 'custom' &&
    itemCustomPrice !== undefined &&
    !Number.isNaN(itemCustomPrice) &&
    itemCustomPrice >= 0
  ) {
    return Math.round(itemCustomPrice * 100) / 100;
  }
  if (pricingMode === 'cost') {
    return Math.round((Number(product.cost_price) || 0) * 100) / 100;
  }
  if (pricingMode === 'custom' && payerCustomPrices && payerCustomPrices[product.id] !== undefined) {
    return Math.round((Number(payerCustomPrices[product.id]) || 0) * 100) / 100;
  }
  return Math.round((Number(product.preorder_price) || 0) * 100) / 100;
}

export function loadPayerRecurringPackages(): PayerRecurringPackage[] {
  try {
    const raw = localStorage.getItem(PAYER_RECURRING_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function savePayerRecurringPackages(
  list: PayerRecurringPackage[],
  syncCloud = true
): void {
  try {
    localStorage.setItem(PAYER_RECURRING_KEY, JSON.stringify(list));
    if (syncCloud) scheduleCloudPush();
  } catch {
    // ignore
  }
}
