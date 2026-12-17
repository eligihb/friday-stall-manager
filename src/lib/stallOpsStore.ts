import { scheduleCloudPush } from './supabaseSync';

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

export interface FridayStallOpsRecord {
  fridayDate: string;
  /** שלב 1: כמות סופית שהוזמנה לספק לכל מוצר (משמש את המנוע הלומד בשבוע הבא) */
  supplierOrderedQty: Record<number, number>;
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
  /** שלב 5: הוצאות חד-פעמיות לאותו יום שישי */
  oneTimeExpenses: OneTimeExpenseItem[];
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

const DEFAULT_SUPPLIERS: Record<StallSupplierKey, StallSupplierContact> = {
  bakery: {
    key: 'bakery',
    name: 'מאפייה',
    phone: '',
    notes: 'הזמנת מאפים לשישי',
  },
  giat: {
    key: 'giat',
    name: 'פיצוחי גיאת',
    phone: '',
    notes: 'סחוג וחילבה לשישי',
  },
};

export function getDefaultWastePercentage(productName: string): number {
  const n = String(productName || '').trim().toLowerCase();
  if (n.includes('לחוח')) return 100;
  if (n.includes('חילבה') || n.includes('חלבה')) return 70;
  if (n.includes('סאלוף') || n.includes('סלוף')) return 50;
  if (n.includes('קובנה') && !n.includes('קובנית')) return 25;
  if (n.includes('סחוג') || n.includes('זחוג')) return 0;
  return 50;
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
    fridayDate,
    supplierOrderedQty: {},
    plannedPreorderQty: {},
    digitalBit: 0,
    digitalPaybox: 0,
    digitalTransfer: 0,
    digitalOther: 0,
    digitalOtherNote: '',
    leftoverQty: {},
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
    plannedPreorderQty: existing.plannedPreorderQty || {},
    leftoverQty: existing.leftoverQty || {},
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

export function loadRecurringWeeklyExpenses(): RecurringWeeklyExpense[] {
  try {
    const raw = localStorage.getItem(RECURRING_EXPENSES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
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
