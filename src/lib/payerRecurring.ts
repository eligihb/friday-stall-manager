import type { AdminProduct, DefaultPricingMode, User } from '../types';
import { scheduleCloudPush } from './supabaseSync';
import { resolveEffectiveUnitPrice } from './accountingEngine';
import { isAtOrAfterThursday0600Israel } from './israelDate';
import { apiFetch } from './api';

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
  /** שמות שנטענו לשישי ספציפי בלבד (לפי תאריך YYYY-MM-DD) */
  namesByFriday?: Record<string, string[]>;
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

/** חישוב מחיר יחידה לפי מצב התמחור של המשלם/ההזמנה — מנותב למנוע המרכזי accountingEngine */
export function resolvePackageUnitPrice(
  product: AdminProduct,
  pricingMode: DefaultPricingMode,
  payerCustomPrices?: Record<number, number>,
  itemCustomPrice?: number
): number {
  return resolveEffectiveUnitPrice({
    product,
    user: payerCustomPrices ? { role: 'customer', custom_prices: payerCustomPrices, default_pricing_mode: pricingMode } : null,
    pricingMode,
    overridePrice: pricingMode === 'custom' ? itemCustomPrice : undefined,
  });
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

let recurringAutoGenInFlight = false;

/**
 * יצירה אוטומטית של הזמנות מתחדשות (אגד משלמים) החל מיום חמישי 06:00 שעון ישראל,
 * אידמפוטנטית לחלוטין וללא כפילויות (מסונן לפי approvedFridays + skippedFridays + recurring_template_id).
 */
export async function autoGenerateRecurringOrdersForThursday0600(
  targetFriday: string
): Promise<{ created: number }> {
  if (!targetFriday || !isAtOrAfterThursday0600Israel(targetFriday)) {
    return { created: 0 };
  }
  if (recurringAutoGenInFlight) return { created: 0 };

  const allTemplates = loadPayerRecurringPackages();
  const dueTemplates = allTemplates.filter(
    (tpl) =>
      tpl.isActive &&
      tpl.isRecurring &&
      isFridayCoveredByTemplate(tpl, targetFriday) &&
      !(tpl.approvedFridays || []).includes(targetFriday) &&
      !(tpl.skippedFridays || []).includes(targetFriday)
  );
  if (dueTemplates.length === 0) return { created: 0 };

  recurringAutoGenInFlight = true;
  try {
    // מופעל רק כשמנהל מחובר (למניעת הרצה אצל לקוחות/אורחים)
    const meRes = await apiFetch<{ user?: User | null }>('/api/auth/me').catch(() => ({ user: null }));
    if (!meRes?.user || meRes.user.role !== 'admin') {
      return { created: 0 };
    }

    const [prodRes, usersRes] = await Promise.all([
      apiFetch<{ products: AdminProduct[] }>('/api/products').catch(() => ({ products: [] as AdminProduct[] })),
      apiFetch<{ users: User[] }>('/api/users').catch(() => ({ users: [] as User[] })),
    ]);
    const products = prodRes.products || [];
    const users = usersRes.users || [];

    let totalCreated = 0;
    const completedTplIds = new Set<string>();

    for (const tpl of dueTemplates) {
      const payerUser = users.find((u) => Number(u.id) === Number(tpl.payerUserId)) || null;
      const payerName = payerUser?.name || tpl.payerName;
      const pricingLabel = PRICING_MODE_LABELS[tpl.pricingMode] || 'מחיר רגיל';
      const extraSubs = tpl.extraSubPackages || [];
      const isBundle = tpl.kind === 'multi' || extraSubs.length > 0;
      const bundleId = isBundle ? `bundle:${tpl.id}:${targetFriday}` : null;
      const bundleName = isBundle ? tpl.title : null;

      const apiItems = (tpl.items || [])
        .filter((it) => it.quantity > 0)
        .map((it) => {
          const prod = products.find((p) => p.id === it.productId);
          const unitPrice = prod
            ? resolvePackageUnitPrice(prod, tpl.pricingMode, payerUser?.custom_prices, it.customUnitPrice)
            : it.customUnitPrice ?? 0;
          return { product_id: it.productId, quantity: it.quantity, unit_price: unitPrice };
        });

      const weekNames =
        (tpl.namesByFriday?.[targetFriday] || []).length > 0
          ? tpl.namesByFriday![targetFriday]
          : parseFreeTextNames(tpl.rawNamesText || '');
      const count = Math.max(1, Number(tpl.packageCount) || 1);
      const recipients: string[] = [];
      for (let i = 0; i < count; i++) {
        recipients.push(weekNames[i] || (count === 1 ? tpl.title : `${tpl.title} #${i + 1}`));
      }

      if (apiItems.length > 0) {
        for (let i = 0; i < recipients.length; i++) {
          const recId = `pr2:${tpl.id}:${targetFriday}:${i + 1}`;
          const res = await apiFetch<{ duplicateSkipped?: boolean }>('/api/orders', {
            method: 'POST',
            body: JSON.stringify({
              friday_date: targetFriday,
              order_type: payerUser?.role === 'supplier' ? 'supplier' : 'customer',
              price_tier: payerUser?.role === 'supplier' ? 'supplier_price' : 'preorder_price',
              user_id: tpl.payerUserId,
              payer_id: tpl.payerUserId,
              payer_name: payerName,
              recipient_name: recipients[i],
              recurring_template_id: recId,
              bundle_id: bundleId,
              bundle_name: bundleName,
              status: 'pending',
              notes: [tpl.notes?.trim(), `משלם: ${payerName} · ${pricingLabel}`].filter(Boolean).join(' | '),
              items: apiItems,
            }),
          }).catch(() => null);
          if (res && !res.duplicateSkipped) totalCreated += 1;
        }
      }

      for (let j = 0; j < extraSubs.length; j++) {
        const sub = extraSubs[j];
        const subItems = (sub.items || [])
          .filter((it) => it.quantity > 0)
          .map((it) => {
            const prod = products.find((p) => p.id === it.productId);
            const unitPrice = prod
              ? resolvePackageUnitPrice(prod, tpl.pricingMode, payerUser?.custom_prices, it.customUnitPrice)
              : it.customUnitPrice ?? 0;
            return { product_id: it.productId, quantity: it.quantity, unit_price: unitPrice };
          });
        if (subItems.length === 0) continue;
        const res = await apiFetch<{ duplicateSkipped?: boolean }>('/api/orders', {
          method: 'POST',
          body: JSON.stringify({
            friday_date: targetFriday,
            order_type: payerUser?.role === 'supplier' ? 'supplier' : 'customer',
            price_tier: payerUser?.role === 'supplier' ? 'supplier_price' : 'preorder_price',
            user_id: tpl.payerUserId,
            payer_id: tpl.payerUserId,
            payer_name: payerName,
            recipient_name: sub.title.trim() || `${tpl.title} — נוסף ${j + 1}`,
            recurring_template_id: `pr2:${tpl.id}:${targetFriday}:extra:${sub.id}`,
            bundle_id: bundleId,
            bundle_name: bundleName,
            status: 'pending',
            notes: [tpl.notes?.trim(), `משלם: ${payerName} · ${pricingLabel}`].filter(Boolean).join(' | '),
            items: subItems,
          }),
        }).catch(() => null);
        if (res && !res.duplicateSkipped) totalCreated += 1;
      }

      completedTplIds.add(tpl.id);
    }

    if (completedTplIds.size > 0) {
      const updated = loadPayerRecurringPackages().map((t) =>
        completedTplIds.has(t.id) && !(t.approvedFridays || []).includes(targetFriday)
          ? { ...t, approvedFridays: [...(t.approvedFridays || []), targetFriday], updatedAt: new Date().toISOString() }
          : t
      );
      savePayerRecurringPackages(updated, true);
    }
    return { created: totalCreated };
  } finally {
    recurringAutoGenInFlight = false;
  }
}
