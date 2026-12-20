import type { AdminProduct, Order } from '../types';
import { scheduleCloudPush } from './supabaseSync';

export interface RecurringSubsidizedItem {
  productName: string;
  quantity: number;
}

export type RecurringGroupType = 'kollel' | 'family';

export interface RecurringSubsidizedTemplate {
  id: string;
  recipientName: string;
  group: RecurringGroupType;
  payerName: string;
  isRecurring: boolean;
  isActive: boolean;
  billingCycle: 'monthly';
  defaultItems: RecurringSubsidizedItem[];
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
  ...Array.from({ length: 10 }, (_, i) => {
    const code = String(i + 1).padStart(3, '0');
    return {
      id: `kollel-${code}`,
      recipientName: code,
      group: 'kollel' as RecurringGroupType,
      payerName: 'יאיר שרפי',
      isRecurring: true,
      isActive: true,
      billingCycle: 'monthly' as const,
      defaultItems: DEFAULT_KOLLEL_ITEMS,
    };
  }),
];

/** מפענח רשימת שמות שורה-מתחת-לשורה (להחלפת שמות זמניים 001..010 בכולל) */
export function parseKollelNamesLines(raw: string): string[] {
  return String(raw || '')
    .split(/\r?\n/)
    .map((line) =>
      line
        .trim()
        .replace(/^(?:\d{1,3}[\s.\-):]+|[•\-*]\s*)/, '')
        .trim()
    )
    .filter((line) => line.length >= 2);
}

export function loadRecurringTemplates(): RecurringSubsidizedTemplate[] {
  try {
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
    const normalized: RecurringSubsidizedTemplate[] = parsed.map((t, idx) => ({
      id: t.id || `rec-tpl-${idx}`,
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
      defaultItems: Array.isArray(t.defaultItems) ? t.defaultItems : [],
    }));

    const existingIds = new Set(normalized.map((t) => t.id));
    let added = false;
    for (const def of DEFAULT_RECURRING_TEMPLATES) {
      if (!existingIds.has(def.id)) {
        normalized.push(def);
        added = true;
      }
    }
    if (added) {
      saveRecurringTemplates(normalized, false);
    }
    return normalized;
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
