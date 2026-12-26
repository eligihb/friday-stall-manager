import { scheduleCloudPush } from './supabaseSync';

export const ISRAELI_DENOMINATIONS = [
  { value: 200, label: '200 ₪', kind: 'bill' as const, colorCls: 'from-sky-600 to-blue-800 border-sky-300 text-white' },
  { value: 100, label: '100 ₪', kind: 'bill' as const, colorCls: 'from-amber-500 to-orange-700 border-amber-300 text-white' },
  { value: 50, label: '50 ₪', kind: 'bill' as const, colorCls: 'from-emerald-600 to-green-800 border-emerald-300 text-white' },
  { value: 20, label: '20 ₪', kind: 'bill' as const, colorCls: 'from-rose-600 to-red-800 border-rose-300 text-white' },
  { value: 10, label: '10 ₪', kind: 'coin' as const, colorCls: 'from-amber-400 via-slate-200 to-amber-500 border-amber-500 text-slate-900' },
  { value: 5, label: '5 ₪', kind: 'coin' as const, colorCls: 'from-slate-300 to-slate-500 border-slate-400 text-slate-900' },
  { value: 2, label: '2 ₪', kind: 'coin' as const, colorCls: 'from-slate-200 to-slate-400 border-slate-400 text-slate-900' },
  { value: 1, label: '1 ₪', kind: 'coin' as const, colorCls: 'from-sky-100 to-slate-300 border-slate-400 text-slate-900' },
  { value: 0.5, label: '0.5 ₪', kind: 'coin' as const, colorCls: 'from-amber-300 to-yellow-600 border-amber-500 text-slate-950' },
  { value: 0.1, label: '0.1 ₪', kind: 'coin' as const, colorCls: 'from-amber-200 to-yellow-500 border-amber-400 text-slate-950' },
];

export const ALLOWED_COIN_VALUES = [0.1, 0.5, 1, 2, 5, 10] as const;

export interface CoinPouchSlot {
  key: string;
  value: number;
  max: number;
}

export const DEFAULT_COIN_POUCH_SLOTS: CoinPouchSlot[] = [
  { key: 'slot-half', value: 0.5, max: 20 },
  { key: 'slot-ten', value: 10, max: 20 },
  { key: 'slot-five', value: 5, max: 20 },
  { key: 'slot-selectable', value: 2, max: 25 },
  { key: 'slot-one-a', value: 1, max: 15 },
  { key: 'slot-one-b', value: 1, max: 15 },
];

const COIN_POUCH_CONFIG_KEY = 'fsm_coin_pouch_slots_v1';

export interface FridayCashRegisterEntry {
  fridayDate: string;
  openingCounts: Record<string, number>;
  closingCounts: Record<string, number>;
  openingManualTotal: number | null;
  closingManualTotal: number | null;
  coinPouchSlots?: CoinPouchSlot[];
  openingNotes?: string;
  closingNotes?: string;
  openingTotal: number;
  closingTotal: number;
  netCashRevenue: number;
  isClosed?: boolean;
  closedAt?: string | null;
  updatedAt: string;
}

export type WasteDisposition = 'next_week' | 'partial' | 'lost';

export interface ProductWasteConfig {
  productId: number;
  quantity: number;
  disposition: WasteDisposition;
  salvagePct: number; // 0..100 (% saved/sold)
  manualSalvageValue: number | null; // optional manual saved ILS
  notes?: string;
}

const CASH_REGISTER_KEY = 'fsm_cash_register_v1';
const WASTE_CONFIG_KEY = 'fsm_waste_config_v1';

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function loadCoinPouchSlots(): CoinPouchSlot[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(COIN_POUCH_CONFIG_KEY) || 'null') as CoinPouchSlot[] | null;
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return DEFAULT_COIN_POUCH_SLOTS;
    }
    const allowed = new Set<number>(ALLOWED_COIN_VALUES);
    const cleaned = parsed
      .filter((entry) => entry && typeof entry === 'object')
      .map((entry, idx) => ({
        key: String(entry.key || `slot-custom-${idx + 1}`),
        value: allowed.has(Number(entry.value)) ? Number(entry.value) : 1,
        max: Math.max(0, Math.floor(Number(entry.max) || 0)),
      }));
    return cleaned.length > 0 ? cleaned : DEFAULT_COIN_POUCH_SLOTS;
  } catch {
    return DEFAULT_COIN_POUCH_SLOTS;
  }
}

export function saveCoinPouchSlots(slots: CoinPouchSlot[]): void {
  try {
    localStorage.setItem(COIN_POUCH_CONFIG_KEY, JSON.stringify(slots));
    scheduleCloudPush();
  } catch {
    // ignore
  }
}

export function computeCountsTotal(counts: Record<string, number>, slots = loadCoinPouchSlots()): number {
  let sum = 0;
  for (const [key, countValue] of Object.entries(counts || {})) {
    const slot = slots.find((item) => item.key === key);
    const denomination = slot?.value ?? Number(key);
    if (!ISRAELI_DENOMINATIONS.some((item) => item.value === denomination)) continue;
    const count = Math.max(0, Number(countValue) || 0);
    sum += count * denomination;
  }
  return round2(sum);
}

export function loadAllCashRegisters(): Record<string, FridayCashRegisterEntry> {
  try {
    const raw = localStorage.getItem(CASH_REGISTER_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function loadFridayCashRegister(fridayDate: string): FridayCashRegisterEntry {
  const all = loadAllCashRegisters();
  if (all[fridayDate]) {
    const entry = all[fridayDate];
    const normalizeCounts = (counts: Record<string, number>) => {
      const normalized = { ...counts };
      for (const [legacy, slot] of [
        ['0.5', 'slot-half'],
        ['10', 'slot-ten'],
        ['5', 'slot-five'],
        ['2', 'slot-selectable'],
        ['1', 'slot-one-a'],
      ] as const) {
        if (Number(normalized[legacy]) > 0) {
          normalized[slot] = (Number(normalized[slot]) || 0) + Number(normalized[legacy]);
          delete normalized[legacy];
        }
      }
      return normalized;
    };
    return {
      ...entry,
      coinPouchSlots: entry.coinPouchSlots || loadCoinPouchSlots(),
      openingCounts: normalizeCounts(entry.openingCounts || {}),
      closingCounts: normalizeCounts(entry.closingCounts || {}),
    };
  }
  return {
    fridayDate,
    openingCounts: {},
    closingCounts: {},
    openingManualTotal: null,
    closingManualTotal: null,
    coinPouchSlots: loadCoinPouchSlots(),
    openingTotal: 0,
    closingTotal: 0,
    netCashRevenue: 0,
    isClosed: false,
    closedAt: null,
    updatedAt: new Date().toISOString(),
  };
}

export function getPreviousFridayCashRegister(currentFridayDate: string): FridayCashRegisterEntry | null {
  const all = loadAllCashRegisters();
  const prevDates = Object.keys(all)
    .filter((d) => d < currentFridayDate && (all[d]?.openingTotal > 0 || all[d]?.closingTotal > 0))
    .sort((a, b) => b.localeCompare(a));
  if (prevDates.length === 0) return null;
  return all[prevDates[0]] || null;
}

export function extractCoinCounts(counts: Record<string, number>, slots = loadCoinPouchSlots()): Record<string, number> {
  const coinValues = new Set(
    ISRAELI_DENOMINATIONS.filter((d) => d.kind === 'coin').map((d) => String(d.value))
  );
  const res: Record<string, number> = {};
  for (const [key, value] of Object.entries(counts || {})) {
    const slotKey = slots.some((slot) => slot.key === key)
      ? key
      : key === '1'
        ? 'slot-one-a'
        : key === '2'
          ? 'slot-selectable'
          : key === '0.5'
            ? 'slot-half'
            : key === '10'
              ? 'slot-ten'
              : key === '5'
                ? 'slot-five'
                : key;
    const denomination = slots.find((slot) => slot.key === slotKey)?.value ?? Number(slotKey);
    if (coinValues.has(String(denomination)) && Number(value) > 0) {
      res[slotKey] = (res[slotKey] || 0) + Number(value);
    }
  }
  return res;
}

export function saveFridayCashRegister(entry: FridayCashRegisterEntry): FridayCashRegisterEntry {
  const slots = entry.coinPouchSlots || loadCoinPouchSlots();
  const openingFromCounts = computeCountsTotal(entry.openingCounts, slots);
  const closingFromCounts = computeCountsTotal(entry.closingCounts, slots);
  // מניעת דריסה של ספירת שטרות/מטבעות ע"י 0 ישן שנשאר בשדה הידני
  const effectiveOpeningManual =
    entry.openingManualTotal !== null &&
    entry.openingManualTotal >= 0 &&
    !(entry.openingManualTotal === 0 && openingFromCounts > 0)
      ? round2(entry.openingManualTotal)
      : null;
  const effectiveClosingManual =
    entry.closingManualTotal !== null &&
    entry.closingManualTotal >= 0 &&
    !(entry.closingManualTotal === 0 && closingFromCounts > 0)
      ? round2(entry.closingManualTotal)
      : null;
  const openingTotal = effectiveOpeningManual !== null ? effectiveOpeningManual : openingFromCounts;
  const closingTotal = effectiveClosingManual !== null ? effectiveClosingManual : closingFromCounts;
  const netCashRevenue = Math.max(0, round2(closingTotal - openingTotal));

  const normalized: FridayCashRegisterEntry = {
    ...entry,
    openingManualTotal: effectiveOpeningManual,
    closingManualTotal: effectiveClosingManual,
    openingTotal,
    closingTotal,
    netCashRevenue,
    updatedAt: new Date().toISOString(),
  };
  try {
    const all = loadAllCashRegisters();
    all[entry.fridayDate] = normalized;
    localStorage.setItem(CASH_REGISTER_KEY, JSON.stringify(all));
    scheduleCloudPush();
  } catch {
    // ignore
  }
  return normalized;
}

export function loadFridayWasteConfigs(fridayDate: string): Record<number, ProductWasteConfig> {
  try {
    const raw = localStorage.getItem(WASTE_CONFIG_KEY);
    if (!raw) return {};
    const all = JSON.parse(raw);
    return (all && all[fridayDate]) || {};
  } catch {
    return {};
  }
}

export function saveFridayWasteConfigs(
  fridayDate: string,
  configs: Record<number, ProductWasteConfig>
): void {
  try {
    const raw = localStorage.getItem(WASTE_CONFIG_KEY);
    const all = raw ? JSON.parse(raw) : {};
    all[fridayDate] = configs;
    localStorage.setItem(WASTE_CONFIG_KEY, JSON.stringify(all));
    scheduleCloudPush();
  } catch {
    // ignore
  }
}

export function calculateProductWasteLoss(
  baseUnitCost: number,
  cfg: ProductWasteConfig
): {
  grossCost: number;
  salvagedValue: number;
  netLostCost: number;
  effectiveUnitLossCost: number;
} {
  const qty = Math.max(0, Math.floor(Number(cfg.quantity) || 0));
  const grossCost = round2(qty * baseUnitCost);
  if (qty === 0) {
    return { grossCost: 0, salvagedValue: 0, netLostCost: 0, effectiveUnitLossCost: 0 };
  }
  if (cfg.disposition === 'next_week') {
    return {
      grossCost,
      salvagedValue: grossCost,
      netLostCost: 0,
      effectiveUnitLossCost: 0,
    };
  }
  if (cfg.disposition === 'lost') {
    return {
      grossCost,
      salvagedValue: 0,
      netLostCost: grossCost,
      effectiveUnitLossCost: baseUnitCost,
    };
  }
  // partial
  const salvagedValue =
    cfg.manualSalvageValue !== null && cfg.manualSalvageValue >= 0
      ? Math.min(grossCost, round2(cfg.manualSalvageValue))
      : round2(grossCost * (Math.min(100, Math.max(0, Number(cfg.salvagePct) || 0)) / 100));
  const netLostCost = Math.max(0, round2(grossCost - salvagedValue));
  const effectiveUnitLossCost = qty > 0 ? round2(netLostCost / qty) : 0;
  return { grossCost, salvagedValue, netLostCost, effectiveUnitLossCost };
}
