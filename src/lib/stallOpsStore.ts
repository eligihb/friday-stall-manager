import { scheduleCloudPush } from './supabaseSync';
import { generateUniqueId } from './id';

export type StallSupplierKey = 'bakery' | 'giat';

export interface StallSupplierContact {
  key: StallSupplierKey;
  name: string;
  phone: string;
  notes?: string;
}

export interface OneTimeExpenseItem {
  id: string;
  title: string;
  amount: number;
}

export interface ManualBakeryItem {
  id: string;
  name: string;
  qty: number;
  costPrice: number;
}

export interface FridayStallOpsRecord {
  /** מזהה UUID ייחודי קבוע להזמנת/משיכת המאפייה (bak_<uuid>) */
  uid?: string;
  fridayDate: string;
  /** שלב 1: כמות סופית שהוזמנה לספק לכל מוצר (משמש את המנוע הלומד בשבוע הבא) */
  supplierOrderedQty: Record<number, number>;
  /** שלב 1: תוספת חופשית לדוכן בלבד (נפרדת לחלוטין מהכמות שנמשכה מההזמנות) */
  freeExtraByProduct?: Record<string, number>;
  /** שלב 1: פריטים ידניים חד-פעמיים שנוספו להזמנת המאפייה */
  manualBakeryItems?: ManualBakeryItem[];
  /** מלאי ידני נוסף שהוזן לדוכן */
  manualAddedQty?: Record<number, number>;
  /** משיכת מלאי קפוא משישי קודם (ידנית בלבד — מסומן ב-*) */
  frozenPulledQty?: Record<number, number>;
  /** תאריך השישי שממנו נמשך המלאי הקפוא */
  frozenPulledFromDate?: string | null;
  /** שלב 1: כמות הזמנות סגורות בזמן התכנון (מסובסדות + שישי) */
  plannedPreorderQty: Record<number, number>;
  /** שלב 3: תקבולים דיגיטליים */
  digitalBit: number;
  digitalPaybox: number;
  digitalTransfer: number;
  digitalOther: number;
  digitalOtherNote: string;
  /** שלב 4: כמות שנותרה בסוף היום לכל מוצר */
  leftoverQty: Record<number, number>;
  /** הערות ייעודיות לכל מוצר, מופיעות בהודעת המאפייה ובהדפסה */
  productNotes?: Record<number, string>;
  /** חיווי זמן השליחה האחרונה למאפייה */
  lastBakerySentAt?: string | null;
  /** מצב הזמנת המאפייה: בהכנה / נשלחה ונעולה / נמשכה מהמאפייה */
  bakeryOrderStatus?: 'draft' | 'sent' | 'picked_up';
  bakerySentAt?: string | null;
  bakeryPickedUpAt?: string | null;
  bakeryWhatsappSentAt?: string | null;
  /** מס' חשבונית עסקה של המאפייה ליום שישי זה */
  bakeryInvoiceNumber?: string;
  /** שלב 5: הוצאות חד-פעמיות לאותו יום שישי */
  oneTimeExpenses: OneTimeExpenseItem[];
  /** דריסה נקודתית של סכום הוצאה קבועה ליום שישי ספציפי בלבד (מבלי לשנות את ברירת המחדל) */
  recurringExpenseOverrides?: Record<string, number>;
  savedAt?: string;
  updatedAt: string;
}

export interface RecurringWeeklyExpense {
  id: string;
  title: string;
  amount: number;
  isRecurring: boolean;
  isActive: boolean;
}

export interface StallOpsState {
  suppliers: Record<StallSupplierKey, StallSupplierContact>;
  byFriday: Record<string, FridayStallOpsRecord>;
}

export const STALL_OPS_STORAGE_KEY = 'fsm_stall_ops_v1';
export const RECURRING_EXPENSES_KEY = 'fsm_recurring_expenses_v1';
export const BAKERY_INVOICES_STORAGE_KEY = 'fsm_bakery_invoices_v1';

export function loadBakeryInvoices(): Record<string, string> {
  try {
    const raw = localStorage.getItem(BAKERY_INVOICES_STORAGE_KEY);
    const map: Record<string, string> = raw ? (JSON.parse(raw) as Record<string, string>) || {} : {};
    // תאימות לאחור: משוך גם מספרי חשבוניות שנשמרו בתוך fsm_stall_ops_v1
    const ops = loadStallOpsState();
    for (const [fri, rec] of Object.entries(ops.byFriday || {})) {
      if (rec?.bakeryInvoiceNumber && !map[fri]) {
        map[fri] = String(rec.bakeryInvoiceNumber).trim();
      }
    }
    return map;
  } catch {
    return {};
  }
}

export function saveBakeryInvoiceNumber(fridayDate: string, invoiceNumber: string): Record<string, string> {
  const cleanFri = String(fridayDate || '').slice(0, 10);
  const cleanVal = String(invoiceNumber || '').trim();
  const next = { ...loadBakeryInvoices() };
  if (cleanVal) {
    next[cleanFri] = cleanVal;
  } else {
    delete next[cleanFri];
  }
  try {
    localStorage.setItem(BAKERY_INVOICES_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore
  }
  // שמירה כפולה גם ב-fsm_stall_ops_v1 לשמירה על תאימות מלאה
  const st = loadStallOpsState();
  const prev = st.byFriday[cleanFri] || createEmptyFridayOps(cleanFri);
  st.byFriday[cleanFri] = {
    ...prev,
    bakeryInvoiceNumber: cleanVal,
    updatedAt: new Date().toISOString(),
  };
  saveStallOpsState(st, false);
  return next;
}

const DEFAULT_SUPPLIERS: Record<StallSupplierKey, StallSupplierContact> = {
  bakery: {
    key: 'bakery',
    name: 'מאפייה',
    phone: '',
    notes: 'הזמנת מאפים לשישי',
  },
  giat: {
    key: 'giat',
    name: 'נחמה גיאת',
    phone: '',
    notes: 'סחוג וחילבה לשישי',
  },
};

/**
 * אחוזי פחת לחישוב "הפסד פחת" בדו"ח רווח והפסד בלבד (נפרד לגמרי מהספירה הפיזית):
 * - 0% פחת: קובנה, ג'חנון, סחוג
 * - 50% פחת: סאלוף, חילבה
 * - 100% פחת: לחוח, פרנה קטנה וגדולה, זלביה, לאפה, פרנה שום וכל השאר
 */
export function getDefaultWastePercentage(productName: string): number {
  const n = String(productName || '').trim().toLowerCase();
  if (
    (n.includes('קובנה') && !n.includes('קובנית')) ||
    n.includes("ג'חנון") ||
    n.includes('גחנון') ||
    n.includes('סחוג') ||
    n.includes('זחוג')
  ) {
    return 0;
  }
  if (n.includes('סאלוף') || n.includes('סלוף') || n.includes('חילבה') || n.includes('חלבה')) {
    return 50;
  }
  return 100;
}

export function getProductSupplierKey(productName: string): StallSupplierKey {
  const n = String(productName || '').trim().toLowerCase();
  if (n.includes('סחוג') || n.includes('זחוג') || n.includes('חילבה') || n.includes('חלבה')) {
    return 'giat';
  }
  return 'bakery';
}

export function loadStallOpsState(): StallOpsState {
  try {
    const raw = localStorage.getItem(STALL_OPS_STORAGE_KEY);
    if (!raw) {
      return { suppliers: { ...DEFAULT_SUPPLIERS }, byFriday: {} };
    }
    const parsed = JSON.parse(raw) as Partial<StallOpsState>;
    return {
      suppliers: {
        bakery: { ...DEFAULT_SUPPLIERS.bakery, ...(parsed.suppliers?.bakery || {}) },
        giat: { ...DEFAULT_SUPPLIERS.giat, ...(parsed.suppliers?.giat || {}) },
      },
      byFriday: parsed.byFriday && typeof parsed.byFriday === 'object' ? parsed.byFriday : {},
    };
  } catch {
    return { suppliers: { ...DEFAULT_SUPPLIERS }, byFriday: {} };
  }
}

export function saveStallOpsState(state: StallOpsState, syncCloud = true): void {
  try {
    localStorage.setItem(STALL_OPS_STORAGE_KEY, JSON.stringify(state));
    if (syncCloud) scheduleCloudPush();
  } catch {
    // ignore
  }
}

export function createEmptyFridayOps(fridayDate: string): FridayStallOpsRecord {
  return {
    uid: generateUniqueId('bak'),
    fridayDate,
    supplierOrderedQty: {},
    manualAddedQty: {},
    frozenPulledQty: {},
    frozenPulledFromDate: null,
    plannedPreorderQty: {},
    digitalBit: 0,
    digitalPaybox: 0,
    digitalTransfer: 0,
    digitalOther: 0,
    digitalOtherNote: '',
    leftoverQty: {},
    productNotes: {},
    lastBakerySentAt: null,
    oneTimeExpenses: [],
    updatedAt: new Date().toISOString(),
  };
}

export function loadFridayOps(fridayDate: string): FridayStallOpsRecord {
  const state = loadStallOpsState();
  const existing = state.byFriday[fridayDate];
  if (!existing) return createEmptyFridayOps(fridayDate);
  return {
    ...createEmptyFridayOps(fridayDate),
    ...existing,
    supplierOrderedQty: existing.supplierOrderedQty || {},
    manualAddedQty: existing.manualAddedQty || {},
    frozenPulledQty: existing.frozenPulledQty || {},
    frozenPulledFromDate: existing.frozenPulledFromDate ?? null,
    plannedPreorderQty: existing.plannedPreorderQty || {},
    leftoverQty: existing.leftoverQty || {},
    productNotes: existing.productNotes || {},
    lastBakerySentAt: existing.lastBakerySentAt ?? null,
    oneTimeExpenses: Array.isArray(existing.oneTimeExpenses) ? existing.oneTimeExpenses : [],
  };
}

export function saveFridayOps(record: FridayStallOpsRecord, syncCloud = true): FridayStallOpsRecord {
  const state = loadStallOpsState();
  const updated: FridayStallOpsRecord = {
    ...record,
    updatedAt: new Date().toISOString(),
  };
  state.byFriday[record.fridayDate] = updated;
  saveStallOpsState(state, syncCloud);
  return updated;
}

export function getPreviousFridayOps(currentFridayDate: string): FridayStallOpsRecord | null {
  const state = loadStallOpsState();
  const prevDates = Object.keys(state.byFriday)
    .filter((d) => d < currentFridayDate)
    .sort((a, b) => b.localeCompare(a));
  if (prevDates.length === 0) return null;
  return state.byFriday[prevDates[0]] || null;
}

export const DEFAULT_RECURRING_EXPENSES: RecurringWeeklyExpense[] = [
  { id: 'rec-default-worker', title: 'עובד', amount: 150, isRecurring: true, isActive: true },
  { id: 'rec-default-fuel', title: 'דלק וכביש 6', amount: 120, isRecurring: true, isActive: true },
];

export function loadRecurringWeeklyExpenses(): RecurringWeeklyExpense[] {
  try {
    const raw = localStorage.getItem(RECURRING_EXPENSES_KEY);
    if (!raw) {
      saveRecurringWeeklyExpenses(DEFAULT_RECURRING_EXPENSES, false);
      return DEFAULT_RECURRING_EXPENSES;
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) {
      saveRecurringWeeklyExpenses(DEFAULT_RECURRING_EXPENSES, false);
      return DEFAULT_RECURRING_EXPENSES;
    }
    return parsed;
  } catch {
    return DEFAULT_RECURRING_EXPENSES;
  }
}

export function getEffectiveFridayRecurringExpenses(fridayDate: string): {
  items: Array<RecurringWeeklyExpense & { effectiveAmount: number; isOverridden: boolean }>;
  activeTotal: number;
} {
  const base = loadRecurringWeeklyExpenses();
  const ops = loadFridayOps(fridayDate);
  const overrides = ops.recurringExpenseOverrides || {};
  const items = base.map((exp) => {
    const ov = overrides[exp.id];
    const hasOv = ov !== undefined && ov !== null && !Number.isNaN(Number(ov));
    const effectiveAmount = hasOv ? Math.max(0, Number(ov)) : exp.amount;
    return {
      ...exp,
      effectiveAmount,
      isOverridden: hasOv && effectiveAmount !== exp.amount,
    };
  });
  const activeTotal =
    Math.round(
      items
        .filter((i) => i.isActive)
        .reduce((s, i) => s + (Number(i.effectiveAmount) || 0), 0) * 100
    ) / 100;
  return { items, activeTotal };
}

export function saveRecurringWeeklyExpenses(
  list: RecurringWeeklyExpense[],
  syncCloud = true
): void {
  try {
    localStorage.setItem(RECURRING_EXPENSES_KEY, JSON.stringify(list));
    if (syncCloud) scheduleCloudPush();
  } catch {
    // ignore
  }
}

export function getFridaysInDateRange(fromISO: string, toISO: string): string[] {
  if (!fromISO || !toISO || fromISO > toISO) return [];
  const start = new Date(`${fromISO}T12:00:00`);
  const end = new Date(`${toISO}T12:00:00`);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return [];
  const fridays: string[] = [];
  const cur = new Date(start.getTime());
  let guard = 0;
  while (cur <= end && guard < 400) {
    if (cur.getDay() === 5) {
      const y = cur.getFullYear();
      const m = String(cur.getMonth() + 1).padStart(2, '0');
      const d = String(cur.getDate()).padStart(2, '0');
      fridays.push(`${y}-${m}-${d}`);
    }
    cur.setDate(cur.getDate() + 1);
    guard += 1;
  }
  return fridays;
}

export function computeRecurringExpensesForRange(
  fromISO: string,
  toISO: string,
  excludeTitlesLower?: Set<string>
): {
  total: number;
  byTitle: Array<{ id: string; title: string; baseAmount: number; rangeTotal: number }>;
  fridaysCount: number;
} {
  const fridays = getFridaysInDateRange(fromISO, toISO);
  const base = loadRecurringWeeklyExpenses().filter(
    (e) => e.isActive && (!excludeTitlesLower || !excludeTitlesLower.has(e.title.trim().toLowerCase()))
  );
  if (fridays.length === 0 || base.length === 0) {
    return { total: 0, byTitle: [], fridaysCount: fridays.length };
  }
  const totalsById = new Map<string, number>();
  for (const e of base) totalsById.set(e.id, 0);

  for (const fri of fridays) {
    const eff = getEffectiveFridayRecurringExpenses(fri);
    for (const item of eff.items) {
      if (!item.isActive) continue;
      if (!totalsById.has(item.id)) continue;
      totalsById.set(item.id, (totalsById.get(item.id) || 0) + item.effectiveAmount);
    }
  }

  const byTitle = base.map((e) => ({
    id: e.id,
    title: e.title,
    baseAmount: e.amount,
    rangeTotal: Math.round((totalsById.get(e.id) || 0) * 100) / 100,
  }));
  const total = Math.round(byTitle.reduce((s, x) => s + x.rangeTotal, 0) * 100) / 100;
  return { total, byTitle, fridaysCount: fridays.length };
}
