import type { AdminProduct, Order } from '../types';
import { scheduleCloudPush } from './supabaseSync';
import { generateUniqueId } from './id';

export interface RecurringSubsidizedItem {
  productName: string;
  quantity: number;
}

export type RecurringGroupType = 'kollel' | 'family';
export type RecurringFrequency = 'weekly' | 'biweekly' | 'monthly' | 'once';

export interface RecurringSubsidizedTemplate {
  id: string;
  recipientName: string;
  group: RecurringGroupType;
  payerName: string;
  isRecurring: boolean;
  isActive: boolean;
  billingCycle: 'monthly';
  /** תדירות התחדשות (ברירת מחדל: weekly) */
  frequency?: RecurringFrequency;
  /** סוג הזמנה מתחדשת: מסובסדת (ברירת מחדל) או לקוח קבוע רגיל */
  orderKind?: 'subsidized' | 'regular';
  defaultItems: RecurringSubsidizedItem[];
}

export interface PayerLedgerPayment {
  id: string;
  payerName: string;
  amount: number;
  date: string;
  paymentMethod: string;
  notes: string;
}

export const PAYER_LEDGER_PAYMENTS_KEY = 'fsm_subsidized_payer_payments_v1';

export const RECURRING_FREQUENCY_LABELS: Record<RecurringFrequency, string> = {
  weekly: 'כל שבוע',
  biweekly: 'כל שבועיים',
  monthly: 'פעם בחודש',
  once: 'חד-פעמי',
};

/** מפענח טקסט תכולת מארז כמו "3 סאלוף, 2 לחוח, 2 פרנה" לרשימת פריטים */
export function parsePackageContentsText(raw: string): RecurringSubsidizedItem[] {
  const parts = String(raw || '')
    .split(/[,;\n+]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  const out: RecurringSubsidizedItem[] = [];
  for (const part of parts) {
    const mLead = part.match(/^(\d+(?:\.\d+)?)\s*[xX×*]?\s+(.+)$/);
    if (mLead) {
      const qty = Math.max(1, Math.round(Number(mLead[1]) || 1));
      const name = mLead[2].trim();
      if (name) out.push({ productName: name, quantity: qty });
      continue;
    }
    const mTrail = part.match(/^(.+?)\s*[xX×*:\-]?\s*(\d+(?:\.\d+)?)$/);
    if (mTrail) {
      const name = mTrail[1].trim();
      const qty = Math.max(1, Math.round(Number(mTrail[2]) || 1));
      if (name) out.push({ productName: name, quantity: qty });
      continue;
    }
    out.push({ productName: part, quantity: 1 });
  }
  return out;
}

/** מעצב פריטי מארז לטקסט עריכה מהירה: "3 סאלוף, 2 לחוח" */
export function formatPackageContentsText(items: RecurringSubsidizedItem[]): string {
  return (items || [])
    .filter((it) => it && it.productName && it.quantity > 0)
    .map((it) => `${it.quantity} ${it.productName}`)
    .join(', ');
}

export function loadPayerLedgerPayments(): PayerLedgerPayment[] {
  try {
    const raw = localStorage.getItem(PAYER_LEDGER_PAYMENTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function savePayerLedgerPayments(payments: PayerLedgerPayment[], syncCloud = true): void {
  try {
    localStorage.setItem(PAYER_LEDGER_PAYMENTS_KEY, JSON.stringify(payments));
    if (syncCloud) scheduleCloudPush();
  } catch {
    // ignore
  }
}

export type SubsidyCalcMode = 'percent_of_cost' | 'per_product_price' | 'fixed_weekly_amount';

export interface SubsidyPricingConfig {
  mode: SubsidyCalcMode;
  /** אחוז ממחיר העלות לחיוב המשלם המרוכז (למשל 80% מהעלות, והיתרה 20% מקוזזת מול אליה) */
  percentOfCost: number;
  /** סכום חיוב שבועי קבוע למשלם המרוכז */
  fixedWeeklyCharge: number;
  /** מחיר חיוב פרטני לכל מוצר (productId -> מחיר לחיוב המשלם) */
  perProductCharge: Record<number, number>;
  defaultPayerName: string;
  ownerOffsetName: string;
}

export const RECURRING_SUBSIDIZED_KEY = 'fsm_subsidized_recurring_v1';
export const SUBSIDY_PRICING_KEY = 'fsm_subsidy_pricing_v1';

export const DEFAULT_SUBSIDY_PRICING: SubsidyPricingConfig = {
  mode: 'percent_of_cost',
  percentOfCost: 100,
  fixedWeeklyCharge: 0,
  perProductCharge: {},
  defaultPayerName: 'יאיר שרפי',
  ownerOffsetName: 'יאיר שרפי',
};

const DEFAULT_KOLLEL_ITEMS: RecurringSubsidizedItem[] = [
  { productName: 'סאלוף', quantity: 5 },
  { productName: 'לחוח', quantity: 5 },
];

export const DEFAULT_RECURRING_TEMPLATES: RecurringSubsidizedTemplate[] = [
  {
    id: 'sharafi-1-maayan',
    recipientName: 'שרפי 1 - מעיין',
    group: 'family',
    payerName: 'יאיר שרפי',
    isRecurring: true,
    isActive: true,
    billingCycle: 'monthly',
    defaultItems: [
      { productName: 'לחוח', quantity: 5 },
      { productName: 'סאלוף', quantity: 2 },
      { productName: "ג'חנון", quantity: 4 },
    ],
  },
  {
    id: 'sharafi-2-ben-shlomo',
    recipientName: 'שרפי 2 - בן שלמה',
    group: 'family',
    payerName: 'יאיר שרפי',
    isRecurring: true,
    isActive: true,
    billingCycle: 'monthly',
    defaultItems: [
      { productName: 'סאלוף', quantity: 5 },
      { productName: 'לחוח', quantity: 4 },
      { productName: 'פרנה קטנה', quantity: 1 },
      { productName: 'פיתה זעתר / שום', quantity: 2 },
    ],
  },
  {
    id: 'kollel-bundle-yair',
    recipientName: 'כולל — אגד מארזים (10)',
    group: 'kollel',
    payerName: 'יאיר שרפי',
    isRecurring: true,
    isActive: true,
    billingCycle: 'monthly',
    defaultItems: DEFAULT_KOLLEL_ITEMS,
  },
];

const CLEAN_TEMPLATES_FLAG = 'fsm_recurring_templates_clean_v320';

/** שורת כותרת/פתיחה (לא שם אברך) — למשל "ואלה שמות האברכים:" / "להלן השמות" */
function isKollelHeaderLine(line: string): boolean {
  const s = line.trim();
  if (!s) return true;
  if (/[:：]\s*$/.test(s)) return true;
  if (/(^|\s)(ואלה|ואלו|להלן|רשימת|רשימה|שמות|מצורפ|מצ"ב|שלום|בברכה|תודה)(\s|$|:)/.test(s)) return true;
  return false;
}

/** מפענח רשימת שמות שורה-מתחת-לשורה (להחלפת שמות זמניים 001..010 בכולל) */
export function parseKollelNamesLines(raw: string): string[] {
  return String(raw || '')
    .split(/\r?\n/)
    .filter((line) => !isKollelHeaderLine(line))
    .map((line) =>
      line
        .trim()
        .replace(/^(?:\d{1,3}[\s.\-):]+|[•\-*]\s*)/, '')
        .trim()
    )
    .filter((line) => line.length >= 2 && !isKollelHeaderLine(line));
}

/** שמות לחבילות כולל: שמות מפוענחים, ואם אין — 001, 002... לפי count */
export function kollelNamesOrPlaceholders(raw: string, count: number): string[] {
  const names = parseKollelNamesLines(raw);
  if (names.length > 0) return names;
  return Array.from({ length: Math.max(0, count) }, (_, i) => String(i + 1).padStart(3, '0'));
}

export function loadRecurringTemplates(): RecurringSubsidizedTemplate[] {
  try {
    // ניקוי חד-פעמי של טבלת הזכאים הכפולה (24 רשומות ישנות + 001..010) ל-3 ההזמנות הנקיות של יאיר שרפי בלבד
    if (!localStorage.getItem(CLEAN_TEMPLATES_FLAG)) {
      localStorage.setItem(CLEAN_TEMPLATES_FLAG, '1');
      saveRecurringTemplates(DEFAULT_RECURRING_TEMPLATES, true);
      return DEFAULT_RECURRING_TEMPLATES;
    }

    const raw = localStorage.getItem(RECURRING_SUBSIDIZED_KEY);
    if (!raw) {
      saveRecurringTemplates(DEFAULT_RECURRING_TEMPLATES, false);
      return DEFAULT_RECURRING_TEMPLATES;
    }
    const parsed = JSON.parse(raw) as Array<Partial<RecurringSubsidizedTemplate>>;
    if (!Array.isArray(parsed) || parsed.length === 0) {
      saveRecurringTemplates(DEFAULT_RECURRING_TEMPLATES, false);
      return DEFAULT_RECURRING_TEMPLATES;
    }
    // סנן כל שארית ישנה של kollel-001..010
    const cleaned = parsed.filter((t) => !/^kollel-\d{3}$/.test(String(t.id || '')));
    const normalized: RecurringSubsidizedTemplate[] = cleaned.map((t) => ({
      id: t.id || generateUniqueId('tpl'),
      recipientName: String(t.recipientName || '').trim() || 'זכאי',
      group:
        t.group ||
        (String(t.id || '').startsWith('sharafi') || String(t.recipientName || '').includes('שרפי')
          ? 'family'
          : 'kollel'),
      payerName:
        !t.payerName || t.payerName === 'כולל' || t.payerName === 'הכולל'
          ? 'יאיר שרפי'
          : t.payerName,
      isRecurring: t.isRecurring !== false,
      isActive: t.isActive !== false,
      billingCycle: 'monthly',
      frequency: t.frequency || 'weekly',
      orderKind: t.orderKind === 'regular' ? 'regular' : 'subsidized',
      defaultItems: Array.isArray(t.defaultItems) ? t.defaultItems : [],
    }));
    return normalized.length > 0 ? normalized : DEFAULT_RECURRING_TEMPLATES;
  } catch {
    return DEFAULT_RECURRING_TEMPLATES;
  }
}

export function saveRecurringTemplates(
  templates: RecurringSubsidizedTemplate[],
  syncCloud = true
): void {
  try {
    localStorage.setItem(RECURRING_SUBSIDIZED_KEY, JSON.stringify(templates));
    if (syncCloud) {
      scheduleCloudPush();
    }
  } catch {
    // ignore
  }
}

export function loadSubsidyPricingConfig(): SubsidyPricingConfig {
  try {
    const raw = localStorage.getItem(SUBSIDY_PRICING_KEY);
    if (!raw) return DEFAULT_SUBSIDY_PRICING;
    const parsed = JSON.parse(raw) as Partial<SubsidyPricingConfig>;
    return {
      ...DEFAULT_SUBSIDY_PRICING,
      ...parsed,
      perProductCharge: parsed.perProductCharge || {},
    };
  } catch {
    return DEFAULT_SUBSIDY_PRICING;
  }
}

export function saveSubsidyPricingConfig(
  cfg: SubsidyPricingConfig,
  syncCloud = true
): void {
  try {
    localStorage.setItem(SUBSIDY_PRICING_KEY, JSON.stringify(cfg));
    if (syncCloud) scheduleCloudPush();
  } catch {
    // ignore
  }
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/**
 * מחשב סיכום סבסוד וקיזוז מול אליה עבור רשימת הזמנות מסובסדות:
 * 1. סה"כ עלות (לפי cost_price)
 * 2. סה"כ לחיוב מיאיר שרפי (לפי תעריף הסבסוד שסוכם)
 * 3. הפרש סבסוד לקיזוז מול אליה (עלות פחות חיוב)
 */
export function computeSubsidySettlement(
  subsidizedOrders: Order[],
  products: AdminProduct[],
  cfg: SubsidyPricingConfig,
  weeksCount = 1
): {
  totalCost: number;
  billedToPayer: number;
  offsetWithOwner: number;
  totalUnits: number;
} {
  const prodMap = new Map(products.map((p) => [p.id, p]));
  let totalCost = 0;
  let perProductBilled = 0;
  let totalUnits = 0;

  const activeOrders = subsidizedOrders.filter(
    (o) => o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
  );

  for (const ord of activeOrders) {
    for (const it of ord.items || []) {
      const qty = Math.max(0, Number(it.quantity) || 0);
      if (qty <= 0) continue;
      totalUnits += qty;
      const prod = prodMap.get(it.product_id);
      const unitCost =
        Number(it.cost_price_snapshot) > 0
          ? Number(it.cost_price_snapshot)
          : Number(prod?.cost_price) || 0;
      totalCost += qty * unitCost;

      const customCharge = cfg.perProductCharge[it.product_id];
      const catalogSubsidized =
        prod?.subsidized_price !== undefined && !Number.isNaN(Number(prod.subsidized_price))
          ? Number(prod.subsidized_price)
          : unitCost;
      const unitBilled =
        customCharge !== undefined && !Number.isNaN(Number(customCharge)) && Number(customCharge) >= 0
          ? Number(customCharge)
          : catalogSubsidized;
      perProductBilled += qty * unitBilled;
    }
  }

  totalCost = round2(totalCost);
  let billedToPayer = totalCost;
  if (cfg.mode === 'percent_of_cost') {
    const pct = Math.max(0, Number(cfg.percentOfCost) || 0);
    billedToPayer = round2((totalCost * pct) / 100);
  } else if (cfg.mode === 'per_product_price') {
    billedToPayer = round2(perProductBilled);
  } else if (cfg.mode === 'fixed_weekly_amount') {
    billedToPayer = activeOrders.length > 0 ? round2((Number(cfg.fixedWeeklyCharge) || 0) * Math.max(1, weeksCount)) : 0;
  }

  const offsetWithOwner = round2(totalCost - billedToPayer);
  return {
    totalCost,
    billedToPayer,
    offsetWithOwner,
    totalUnits,
  };
}
