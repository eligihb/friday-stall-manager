import { scheduleCloudPush } from './supabaseSync';

export interface RecurringSubsidizedItem {
  productName: string;
  quantity: number;
}

export interface RecurringSubsidizedTemplate {
  id: string;
  recipientName: string;
  payerName: string;
  isRecurring: boolean;
  isActive: boolean;
  billingCycle: 'monthly';
  defaultItems: RecurringSubsidizedItem[];
}

export const RECURRING_SUBSIDIZED_KEY = 'fsm_subsidized_recurring_v1';

export const DEFAULT_RECURRING_TEMPLATES: RecurringSubsidizedTemplate[] = [
  {
    id: 'sharafi-1-maayan',
    recipientName: 'שרפי 1 - מעיין',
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
    payerName: 'יאיר שרפי',
    isRecurring: true,
    isActive: true,
    billingCycle: 'monthly',
    defaultItems: [
      { productName: 'סאלוף', quantity: 5 },
      { productName: 'לחוח', quantity: 4 },
      { productName: 'פרנה', quantity: 1 },
      { productName: 'פיתה זעתר', quantity: 2 },
    ],
  },
  {
    id: 'kollel-1',
    recipientName: 'יוסף חיים שרעבי',
    payerName: 'כולל',
    isRecurring: true,
    isActive: true,
    billingCycle: 'monthly',
    defaultItems: [],
  },
  {
    id: 'kollel-2',
    recipientName: 'אלמעלם אברהם',
    payerName: 'כולל',
    isRecurring: true,
    isActive: true,
    billingCycle: 'monthly',
    defaultItems: [],
  },
  {
    id: 'kollel-3',
    recipientName: 'שאול יוסף',
    payerName: 'כולל',
    isRecurring: true,
    isActive: true,
    billingCycle: 'monthly',
    defaultItems: [],
  },
  {
    id: 'kollel-4',
    recipientName: 'שמעון אהרון',
    payerName: 'כולל',
    isRecurring: true,
    isActive: true,
    billingCycle: 'monthly',
    defaultItems: [],
  },
  {
    id: 'kollel-5',
    recipientName: 'משה נריה יחיא',
    payerName: 'כולל',
    isRecurring: true,
    isActive: true,
    billingCycle: 'monthly',
    defaultItems: [],
  },
  {
    id: 'kollel-6',
    recipientName: 'יואב מגידס',
    payerName: 'כולל',
    isRecurring: true,
    isActive: true,
    billingCycle: 'monthly',
    defaultItems: [],
  },
  {
    id: 'kollel-7',
    recipientName: 'אליה עזאני',
    payerName: 'כולל',
    isRecurring: true,
    isActive: true,
    billingCycle: 'monthly',
    defaultItems: [],
  },
  {
    id: 'kollel-8',
    recipientName: 'רועי בוטה',
    payerName: 'כולל',
    isRecurring: true,
    isActive: true,
    billingCycle: 'monthly',
    defaultItems: [],
  },
  {
    id: 'kollel-9',
    recipientName: 'יונתן זכריה שמחי',
    payerName: 'כולל',
    isRecurring: true,
    isActive: true,
    billingCycle: 'monthly',
    defaultItems: [],
  },
  {
    id: 'kollel-10',
    recipientName: 'מתניה מגידס',
    payerName: 'כולל',
    isRecurring: true,
    isActive: true,
    billingCycle: 'monthly',
    defaultItems: [],
  },
];

export function loadRecurringTemplates(): RecurringSubsidizedTemplate[] {
  try {
    const raw = localStorage.getItem(RECURRING_SUBSIDIZED_KEY);
    if (!raw) {
      saveRecurringTemplates(DEFAULT_RECURRING_TEMPLATES, false);
      return DEFAULT_RECURRING_TEMPLATES;
    }
    const parsed = JSON.parse(raw) as RecurringSubsidizedTemplate[];
    if (!Array.isArray(parsed) || parsed.length === 0) {
      saveRecurringTemplates(DEFAULT_RECURRING_TEMPLATES, false);
      return DEFAULT_RECURRING_TEMPLATES;
    }
    // ודא שכל תבניות ברירת המחדל קיימות (למקרה של שדרוג)
    const existingIds = new Set(parsed.map((t) => t.id));
    let merged = [...parsed];
    let added = false;
    for (const def of DEFAULT_RECURRING_TEMPLATES) {
      if (!existingIds.has(def.id)) {
        merged.push(def);
        added = true;
      }
    }
    if (added) {
      saveRecurringTemplates(merged, false);
    }
    return merged;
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
