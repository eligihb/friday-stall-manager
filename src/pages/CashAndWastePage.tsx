import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Plus,
  Minus,
  Save,
  Send,
  Edit3,
  ChevronRight,
  ChevronLeft,
  Trash2,
  CheckCircle2,
  RotateCcw,
  Lock,
  BarChart3,
  Snowflake,
  CalendarClock,
  Coins,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  MoreVertical,
  Printer,
  StickyNote,
} from 'lucide-react';
import { IconTooltipButton } from '../components/ui/IconTooltipButton';
import { printHtmlReport } from '../lib/printReport';
import { apiFetch } from '../lib/api';
import { formatFridayLabel, formatILS, getFridayTimeframeStyle, getNextFridayISO } from '../lib/format';
import { isRecurringOrder } from '../lib/orderProgress';
import { buildWhatsAppShareUrl } from '../lib/whatsappFormat';
import { useFriday } from '../context/FridayContext';
import { useAuth } from '../context/AuthContext';
import { BottomSheet } from '../components/BottomSheet';
import { FridaySelector } from '../components/FridaySelector';
import { SensitiveEditConfirmModal } from '../components/SensitiveEditConfirmModal';
import { RecurringSubsidizedSettingsView } from '../components/RecurringSubsidizedSettingsView';
import { appendActivityLog } from '../lib/activityLog';
import {
  ISRAELI_DENOMINATIONS,
  computeCountsTotal,
  loadCoinPouchSlots,
  saveCoinPouchSlots,
  type CoinPouchSlot,
  extractCoinCounts,
  getPreviousFridayCashRegister,
  loadFridayCashRegister,
  saveFridayCashRegister,
  type FridayCashRegisterEntry,
} from '../lib/cashRegisterStore';
import {
  getDefaultWastePercentage,
  getProductSupplierKey,
  getPreviousFridayOps,
  loadFridayOps,
  loadRecurringWeeklyExpenses,
  loadStallOpsState,
  saveFridayOps,
  saveRecurringWeeklyExpenses,
  saveStallOpsState,
  type FridayStallOpsRecord,
  type RecurringWeeklyExpense,
  type StallSupplierContact,
  type StallSupplierKey,
} from '../lib/stallOpsStore';
import { pushLocalStateToCloud } from '../lib/supabaseSync';
import { computeBakeryLedger, computeFridayPnL, formatIsraeliWhatsAppPhone } from '../lib/accountingEngine';
import { ReportExportBar } from '../components/ReportExportBar';
import { BakeryLedgerModal } from '../components/BakeryLedgerModal';
import { PnLDrilldownModal, type PnLDrilldownTrack } from '../components/PnLDrilldownModal';
import { CashPouchWidget } from '../components/CashPouchWidget';
import type { AdminProduct, BakeryProfile, BusinessSettings, Order, Transaction, User } from '../types';

const STEPS = [
  { id: 1, short: 'הזמנה' },
  { id: 2, short: 'פתיחה' },
  { id: 3, short: 'סגירה' },
  { id: 4, short: 'פחת' },
  { id: 5, short: 'סיכום' },
] as const;

type StepId = 1 | 2 | 3 | 4 | 5;
type LoadOrderSourceKey = 'preorder' | 'subsidized' | 'giat' | 'special';
type BreakdownComponentKey =
  | 'prevStock'
  | 'prevPreorder'
  | 'prevRecurring'
  | 'prevYair'
  | 'prevGiat'
  | 'prevRetail';

const PULL_DATA_CATEGORIES: Array<{ key: LoadOrderSourceKey; label: string }> = [
  { key: 'subsidized', label: 'קבועות מתחדשות' },
  { key: 'giat', label: 'הזמנות ספק' },
  { key: 'preorder', label: 'הזמנות לקוחות' },
  { key: 'special', label: 'הזמנות מיוחדות' },
];

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

/** ניקוי אפסים מובילים בשדות מספריים ("007" -> "7", "0.5" נשמר) */
function stripLeadingZeros(raw: string): string {
  return raw.replace(/^0+(?=\d)/, '');
}

/** props משותפים לשדה מספרי: 0 מוצג כריק עם placeholder, בחירה בפוקוס, ניקוי אפסים מובילים */
function zeroNumProps(value: number | null | undefined, onValue: (raw: string) => void) {
  const n = Number(value) || 0;
  return {
    value: n === 0 ? '' : String(value),
    placeholder: '0',
    onFocus: (e: React.FocusEvent<HTMLInputElement>) => e.currentTarget.select(),
    onChange: (e: React.ChangeEvent<HTMLInputElement>) => onValue(stripLeadingZeros(e.target.value)),
  };
}

const POUCH_MAX_STORAGE_KEY = 'fsm_coin_pouch_max_v1';
const DEFAULT_POUCH_MAX_MAP: Record<string, number> = {
  '10': 25,
  '5': 25,
  '2': 25,
  '1': 25,
  '0.5': 20,
};

function loadPouchMax(): Record<string, number> {
  try {
    const raw = localStorage.getItem(POUCH_MAX_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === 'object') return { ...DEFAULT_POUCH_MAX_MAP, ...parsed };
  } catch {
    /* ignore */
  }
  return { ...DEFAULT_POUCH_MAX_MAP };
}

type DigitalField = 'digitalBit' | 'digitalPaybox' | 'digitalTransfer' | 'digitalOther';
interface DigitalEntry {
  id: string;
  label: string;
  amount: number;
}
type OpsWithEntries = FridayStallOpsRecord & { digitalEntries?: Partial<Record<DigitalField, DigitalEntry[]>> };

const DIGITAL_METHODS: Array<{ field: DigitalField; label: string }> = [
  { field: 'digitalBit', label: 'ביט (Bit)' },
  { field: 'digitalPaybox', label: 'פייבוקס (PayBox)' },
  { field: 'digitalTransfer', label: 'העברה בנקאית' },
  { field: 'digitalOther', label: 'אחר (₪)' },
];

const BANKNOTE_STYLE: Record<number, { bg: string; accent: string; ink: string }> = {
  200: { bg: 'linear-gradient(135deg,#5b8fd6,#1f4f9c)', accent: '#bcd6f5', ink: '#0b2a5c' },
  100: { bg: 'linear-gradient(135deg,#e0a35a,#9a5a22)', accent: '#f6dcb5', ink: '#4a2508' },
  50: { bg: 'linear-gradient(135deg,#59b67a,#1f7344)', accent: '#c7ecd2', ink: '#0b3d20' },
  20: { bg: 'linear-gradient(135deg,#ec7f95,#b8324f)', accent: '#fbd0da', ink: '#5c0f20' },
};

/** איור שטר ישראלי מסוגנן (CSS/SVG בלבד) */
function BanknoteArt({ value }: { value: number }) {
  const s = BANKNOTE_STYLE[value];
  if (!s) return null;
  return (
    <div
      className="relative w-full aspect-[2/1] rounded-md overflow-hidden shadow-sm border border-white/40"
      style={{ background: s.bg }}
      aria-hidden
    >
      <svg viewBox="0 0 100 50" className="absolute inset-0 w-full h-full">
        <circle cx="26" cy="25" r="15" fill={s.accent} opacity="0.55" />
        <circle cx="26" cy="21" r="6" fill={s.ink} opacity="0.35" />
        <path d="M14 38 Q26 28 38 38" fill={s.ink} opacity="0.3" />
        <rect x="46" y="6" width="2" height="38" fill={s.accent} opacity="0.6" />
        <path d="M55 40 L95 40" stroke={s.accent} strokeWidth="1" opacity="0.7" />
        <text x="94" y="20" textAnchor="end" fontSize="15" fontWeight="900" fill="#fff">
          {value}
        </text>
        <text x="94" y="33" textAnchor="end" fontSize="7" fontWeight="700" fill={s.accent}>
          שקלים חדשים
        </text>
        <text x="6" y="10" fontSize="6" fontWeight="900" fill="#fff" opacity="0.85">
          ₪{value}
        </text>
      </svg>
    </div>
  );
}

export function CashAndWastePage() {
  const { fridayDate, setFridayDate, refreshTick } = useFriday();
  const nextFridayIso = getNextFridayISO();
  const isPastFriday = Boolean(fridayDate && fridayDate < nextFridayIso);
  const isFutureFriday = Boolean(fridayDate && fridayDate > nextFridayIso);
  const { user: currentUser } = useAuth();
  const [step, setStep] = useState<StepId>(1);
  const [profitModalOpen, setProfitModalOpen] = useState(false);
  const [recurringSheetOpen, setRecurringSheetOpen] = useState(false);
  const [pullDataModalOpen, setPullDataModalOpen] = useState(false);
  const [pullDraftSources, setPullDraftSources] = useState<Record<LoadOrderSourceKey, boolean>>({
    preorder: true,
    subsidized: true,
    giat: true,
    special: true,
  });
  const [pullMode, setPullMode] = useState<'replace' | 'add'>('replace');
  const [whatsappPreviewOpen, setWhatsappPreviewOpen] = useState(false);
  const [whatsappPreviewText, setWhatsappPreviewText] = useState('');
  const [whatsappGeneralNote, setWhatsappGeneralNote] = useState('');
  const [waIncludePrices, setWaIncludePrices] = useState(true);
  const [waBalanceOverride, setWaBalanceOverride] = useState<number | null>(null);
  const [waBalanceEditing, setWaBalanceEditing] = useState(false);
  const [waBalanceEditKind, setWaBalanceEditKind] = useState<'debt' | 'credit'>('debt');
  const [waBalanceEditAmount, setWaBalanceEditAmount] = useState('');
  const [waBalanceEditReason, setWaBalanceEditReason] = useState('');
  const [waLedgerSyncPrompt, setWaLedgerSyncPrompt] = useState<{
    prevBalance: number;
    nextBalance: number;
    diff: number;
    reason: string;
  } | null>(null);
  const [waSyncingLedger, setWaSyncingLedger] = useState(false);
  const [dateSendConfirmed, setDateSendConfirmed] = useState(false);
  const [printModalOpen, setPrintModalOpen] = useState(false);
  const [printMode, setPrintMode] = useState<'full' | 'compact' | null>(null);
  const [expandedNoteProdId, setExpandedNoteProdId] = useState<number | null>(null);
  const [sensitiveConfirm, setSensitiveConfirm] = useState<{
    title: string;
    description: string;
    previousValueLabel?: string;
    newValueLabel?: string;
    confirmLabel?: string;
    onConfirm: (reason: string) => void | Promise<void>;
  } | null>(null);

  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [allProducts, setAllProducts] = useState<AdminProduct[]>([]);
  const [weekOrders, setWeekOrders] = useState<Order[]>([]);
  const [allHistoryOrders, setAllHistoryOrders] = useState<Order[]>([]);
  const [allUsers, setAllUsers] = useState<User[]>([]);
  const [allTransactions, setAllTransactions] = useState<Transaction[]>([]);
  const [loadedSources, setLoadedSources] = useState<Record<LoadOrderSourceKey, boolean>>({
    preorder: true,
    subsidized: true,
    giat: true,
    special: true,
  });
  const [activeComponents, setActiveComponents] = useState<Record<BreakdownComponentKey, boolean>>({
    prevStock: true,
    prevPreorder: true,
    prevRecurring: true,
    prevYair: true,
    prevGiat: true,
    prevRetail: true,
  });
  const [expandedBreakdownProdId, setExpandedBreakdownProdId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingCloud, setSavingCloud] = useState(false);
  const [bakeryEditWarnOpen, setBakeryEditWarnOpen] = useState(false);
  const [bakeryQuickQtyOpen, setBakeryQuickQtyOpen] = useState(false);
  const [bakeryQuickQtyDraft, setBakeryQuickQtyDraft] = useState<Record<number, number>>({});
  const [bakeryLedgerOpen, setBakeryLedgerOpen] = useState(false);
  const [pnlDrilldownTrack, setPnlDrilldownTrack] = useState<PnLDrilldownTrack | null>(null);
  const [addBakeryItemOpen, setAddBakeryItemOpen] = useState(false);
  const [addBakeryItemMode, setAddBakeryItemMode] = useState<'catalog' | 'manual'>('catalog');
  const [addCatalogProdId, setAddCatalogProdId] = useState('');
  const [addCatalogQty, setAddCatalogQty] = useState('1');
  const [addManualName, setAddManualName] = useState('');
  const [addManualQty, setAddManualQty] = useState('1');
  const [addManualCost, setAddManualCost] = useState('');
  const [bakeryProfile, setBakeryProfile] = useState<BakeryProfile | null>(null);
  const [step1MenuOpen, setStep1MenuOpen] = useState(false);
  const [toast, setToast] = useState('');
  const [error, setError] = useState('');

  // מצב תפעולי של יום השישי הנוכחי + קופה + ספקים + הוצאות מתחדשות
  const [ops, setOps] = useState<FridayStallOpsRecord>(() => loadFridayOps(fridayDate));
  const [prevOps, setPrevOps] = useState<FridayStallOpsRecord | null>(() =>
    getPreviousFridayOps(fridayDate)
  );
  const [register, setRegister] = useState<FridayCashRegisterEntry>(() =>
    loadFridayCashRegister(fridayDate)
  );
  const [coinPouchSlots, setCoinPouchSlots] = useState<CoinPouchSlot[]>(() =>
    loadFridayCashRegister(fridayDate).coinPouchSlots || loadCoinPouchSlots()
  );
  const [prevRegister, setPrevRegister] = useState<FridayCashRegisterEntry | null>(() =>
    getPreviousFridayCashRegister(fridayDate)
  );
  const [suppliers, setSuppliers] = useState<Record<StallSupplierKey, StallSupplierContact>>(
    () => loadStallOpsState().suppliers
  );
  const [recurringExpenses, setRecurringExpenses] = useState<RecurringWeeklyExpense[]>(() =>
    loadRecurringWeeklyExpenses()
  );

  // מודאל עריכת פרטי ספק
  const [editSupplierModal, setEditSupplierModal] = useState<StallSupplierKey | null>(null);
  const [supplierForm, setSupplierForm] = useState({ name: '', phone: '', notes: '' });

  // הוספת הוצאה מתחדשת / חד-פעמית בשלב 5
  const [newRecurringTitle, setNewRecurringTitle] = useState('');
  const [newRecurringAmount, setNewRecurringAmount] = useState('');
  const [newOneTimeTitle, setNewOneTimeTitle] = useState('');
  const [newOneTimeAmount, setNewOneTimeAmount] = useState('');

  // הגדרות פאוץ׳ (מקסימום לכל ערך)
  const [pouchMax, setPouchMax] = useState<Record<string, number>>(() => loadPouchMax());
  const [pouchModalOpen, setPouchModalOpen] = useState(false);
  const updatePouchMax = (denomKey: string, raw: string) => {
    const next = { ...pouchMax, [denomKey]: Math.max(0, Math.floor(Number(raw) || 0)) };
    setPouchMax(next);
    try {
      localStorage.setItem(POUCH_MAX_STORAGE_KEY, JSON.stringify(next));
    } catch {
      /* ignore */
    }
  };

  // מודאל הזנת תקבולים מהירה
  const [receiptModal, setReceiptModal] = useState<DigitalField | null>(null);
  const [receiptLabel, setReceiptLabel] = useState('');
  const [receiptAmount, setReceiptAmount] = useState('');

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 3200);
  };

  useEffect(() => {
    setOps(loadFridayOps(fridayDate));
    setPrevOps(getPreviousFridayOps(fridayDate));
    setRegister(loadFridayCashRegister(fridayDate));
    setCoinPouchSlots(loadFridayCashRegister(fridayDate).coinPouchSlots || loadCoinPouchSlots());
    setPrevRegister(getPreviousFridayCashRegister(fridayDate));
    setSuppliers(loadStallOpsState().suppliers);
    setRecurringExpenses(loadRecurringWeeklyExpenses());
  }, [fridayDate]);

  const hasLoadedOnceRef = React.useRef(false);
  const lastLoadedFridayRef = React.useRef(fridayDate);

  const loadData = useCallback(async (silent = false) => {
    const isFridaySwitch = lastLoadedFridayRef.current !== fridayDate;
    if (!silent && (!hasLoadedOnceRef.current || isFridaySwitch)) {
      setLoading(true);
    }
    try {
      const [prodRes, ordRes, allOrdRes, usrRes, txRes, setRes] = await Promise.all([
        apiFetch<{ products: AdminProduct[] }>('/api/products'),
        apiFetch<{ orders: Order[] }>(`/api/orders?friday_date=${encodeURIComponent(fridayDate)}`),
        apiFetch<{ orders: Order[] }>('/api/orders').catch(() => ({ orders: [] as Order[] })),
        apiFetch<{ users: User[] }>('/api/users').catch(() => ({ users: [] as User[] })),
        apiFetch<{ transactions: Transaction[] }>('/api/finance/transactions').catch(() => ({ transactions: [] as Transaction[] })),
        apiFetch<{ settings: BusinessSettings }>('/api/settings').catch(() => ({ settings: undefined as unknown as BusinessSettings })),
      ]);
      const sortedAllProducts = [...(prodRes.products || [])].sort(
        (a, b) => (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0)
      );
      setAllProducts(sortedAllProducts);
      setProducts(sortedAllProducts.filter((p) => p.is_active));
      setAllUsers(usrRes.users || []);
      setAllTransactions(txRes.transactions || []);
      if (setRes.settings?.bakeryProfile) {
        setBakeryProfile(setRes.settings.bakeryProfile);
      }
      setWeekOrders(
        (ordRes.orders || []).filter(
          (o) =>
            o.status !== 'cancelled' &&
            o.status !== 'deleted_by_vendor' &&
            o.status !== 'awaiting_approval'
        )
      );
      setAllHistoryOrders(
        (allOrdRes.orders || []).filter(
          (o) => o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
        )
      );
      hasLoadedOnceRef.current = true;
      lastLoadedFridayRef.current = fridayDate;
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת נתוני הדוכן');
    } finally {
      setLoading(false);
    }
  }, [fridayDate]);

  useEffect(() => {
    void loadData(hasLoadedOnceRef.current && lastLoadedFridayRef.current === fridayDate);
  }, [loadData, refreshTick, fridayDate]);

  // --- פירוק הזמנות קיימות של השישי הנוכחי לפי ארבעת מקורות המשיכה ---
  const orderSourcesData = useMemo(() => {
    const productPool = allProducts.length > 0 ? allProducts : products;
    const prodById = new Map<number, AdminProduct>(productPool.map((p) => [Number(p.id), p]));
    const prodByName = new Map<string, AdminProduct>(
      productPool.map((p) => [String(p.name || '').trim(), p])
    );
    const maps: Record<LoadOrderSourceKey, Map<number, number>> = {
      preorder: new Map(),
      subsidized: new Map(),
      giat: new Map(),
      special: new Map(),
    };
    // פירוט כמויות לפי מקור -> מוצר בסיס -> שם משלם/לקוח/קבוצה
    const breakdowns: Record<LoadOrderSourceKey, Map<number, Map<string, number>>> = {
      preorder: new Map(),
      subsidized: new Map(),
      giat: new Map(),
      special: new Map(),
    };
    const counts: Record<LoadOrderSourceKey, { orders: number; units: number }> = {
      preorder: { orders: 0, units: 0 },
      subsidized: { orders: 0, units: 0 },
      giat: { orders: 0, units: 0 },
      special: { orders: 0, units: 0 },
    };

    const userById = new Map(allUsers.map((u) => [Number(u.id), u]));
    for (const o of weekOrders) {
      const ownerId = o.payer_id != null ? Number(o.payer_id) : o.user_id != null ? Number(o.user_id) : null;
      const owner = ownerId ? userById.get(ownerId) : undefined;

      // סיווג חד-ערכי לפי סדר עדיפות ברור (ללא כפילות):
      // 1. קבועות מתחדשות (זהה לתגית "מתחדשת אוטומטית" במסך ההזמנות)
      // 2. הזמנות ספק (ידניות של משתמש role === 'supplier')
      // 3. הזמנות מיוחדות (מיוחדות / מסובסדות / אירועים שאינן מתחדשת אוטומטית)
      // 4. הזמנות לקוחות (שאר הלקוחות הפרטיים)
      const isAutoRecurring = isRecurringOrder(o);
      const isSupplierOrder = o.order_type === 'supplier' || owner?.role === 'supplier';
      const isSubsidizedTagged =
        o.order_type === 'charity' ||
        owner?.default_pricing_mode === 'cost' ||
        owner?.default_pricing_mode === 'custom' ||
        String(o.notes || '').includes('מסובסד');
      const isSpecialOrSubsidized = o.order_type === 'special' || isSubsidizedTagged;

      const src: LoadOrderSourceKey = isAutoRecurring
        ? 'subsidized'
        : isSupplierOrder
          ? 'giat'
          : isSpecialOrSubsidized
            ? 'special'
            : 'preorder';

      const rawOwnerName = String(owner?.name || o.payer_name || o.recipient_name || 'לקוח').trim();
      const payerLabel =
        isSubsidizedTagged && !rawOwnerName.includes('מסובסד')
          ? `${rawOwnerName} מסובסדות`
          : rawOwnerName;

      counts[src].orders += 1;
      for (const it of o.items) {
        const rawQty = Number(it.quantity || 0);
        // ספירת היחידות בצ'יפים זהה 1:1 למסך ההזמנות (ללא ניפוח מכפיל מארזים)
        counts[src].units += rawQty;
        const itemProd =
          prodById.get(Number(it.product_id)) ||
          (it.product_name ? prodByName.get(String(it.product_name).trim()) : undefined);
        const resolvedBaseId = Number(itemProd?.base_product_id || itemProd?.id || it.product_id);
        const mult = itemProd?.base_product_id ? Math.max(1, Number(itemProd.units_per_pack) || 1) : 1;
        const bakeryUnits = rawQty * mult;
        maps[src].set(resolvedBaseId, (maps[src].get(resolvedBaseId) || 0) + bakeryUnits);
        let prodBreakdown = breakdowns[src].get(resolvedBaseId);
        if (!prodBreakdown) {
          prodBreakdown = new Map<string, number>();
          breakdowns[src].set(resolvedBaseId, prodBreakdown);
        }
        prodBreakdown.set(payerLabel, (prodBreakdown.get(payerLabel) || 0) + bakeryUnits);
      }
    }
    return { maps, breakdowns, counts };
  }, [products, allProducts, weekOrders, allUsers]);

  // --- פירוק מלא של "שבוע שעבר" לפי משלמים/ספקים, הזמנות ומזדמנים ---
  const prevWeekData = useMemo(() => {
    const productPool = allProducts.length > 0 ? allProducts : products;
    const prodById = new Map<number, AdminProduct>(productPool.map((p) => [Number(p.id), p]));
    const prodByName = new Map<string, AdminProduct>(
      productPool.map((p) => [String(p.name || '').trim(), p])
    );
    const prevDatesFromOrders = Array.from(
      new Set(
        allHistoryOrders
          .map((o) => o.friday_date)
          .filter((d): d is string => Boolean(d) && d < fridayDate)
      )
    ).sort((a, b) => b.localeCompare(a));

    const opsDate = prevOps?.fridayDate || '';
    const ordersDate = prevDatesFromOrders[0] || '';
    const resolvedPrevDate =
      opsDate && ordersDate ? (opsDate >= ordersDate ? opsDate : ordersDate) : opsDate || ordersDate;

    const prevOrders = resolvedPrevDate
      ? allHistoryOrders.filter(
          (o) =>
            o.friday_date === resolvedPrevDate &&
            o.status !== 'cancelled' &&
            o.status !== 'deleted_by_vendor' &&
            o.status !== 'awaiting_approval'
        )
      : [];

    const prevPreorderMap = new Map<number, number>();
    const prevRecurringMap = new Map<number, number>();
    const prevYairMap = new Map<number, number>();
    const prevGiatMap = new Map<number, number>();
    const prevRetailMap = new Map<number, number>();
    const prevPayerBreakdowns = new Map<number, Map<string, number>>();
    const prevCustomerOrdersMap = new Map<number, number>();
    const prevTotalPreorderedMap = new Map<number, number>();

    const addUnits = (map: Map<number, number>, o: Order) => {
      for (const it of o.items) {
        const itemProd =
          prodById.get(Number(it.product_id)) ||
          (it.product_name ? prodByName.get(String(it.product_name).trim()) : undefined);
        const resolvedBaseId = Number(itemProd?.base_product_id || itemProd?.id || it.product_id);
        const mult = itemProd?.base_product_id ? Math.max(1, Number(itemProd.units_per_pack) || 1) : 1;
        const units = Number(it.quantity || 0) * mult;
        map.set(resolvedBaseId, (map.get(resolvedBaseId) || 0) + units);
      }
    };

    const userById = new Map(allUsers.map((u) => [Number(u.id), u]));
    for (const o of prevOrders) {
      const ownerId = o.payer_id != null ? Number(o.payer_id) : o.user_id != null ? Number(o.user_id) : null;
      const owner = ownerId ? userById.get(ownerId) : undefined;
      const isSubsidized =
        o.order_type === 'charity' ||
        owner?.default_pricing_mode === 'cost' ||
        owner?.default_pricing_mode === 'custom';
      const isSupplier = o.order_type === 'supplier' || owner?.role === 'supplier';
      const isRec = isRecurringOrder(o);
      const isRetail = o.order_type === 'customer' && o.price_tier === 'customer_price';

      if (isSubsidized) {
        addUnits(prevYairMap, o);
      } else if (isSupplier) {
        addUnits(prevGiatMap, o);
      } else if (isRec) {
        addUnits(prevRecurringMap, o);
      } else if (isRetail) {
        addUnits(prevRetailMap, o);
      } else {
        addUnits(prevPreorderMap, o);
      }

      // קיבוץ מפורט לשבוע שעבר: ספקים/משלמים מרכזיים בשמם, ושאר הזמנות לקוחות תחת "הזמנות"
      const isMajorPayer = isSupplier || isSubsidized || isRec;
      const payerName = String(owner?.name || o.payer_name || o.recipient_name || 'ספק').trim();
      for (const it of o.items) {
        const itemProd =
          prodById.get(Number(it.product_id)) ||
          (it.product_name ? prodByName.get(String(it.product_name).trim()) : undefined);
        const resolvedBaseId = Number(itemProd?.base_product_id || itemProd?.id || it.product_id);
        const mult = itemProd?.base_product_id ? Math.max(1, Number(itemProd.units_per_pack) || 1) : 1;
        const units = Number(it.quantity || 0) * mult;
        if (units <= 0) continue;
        prevTotalPreorderedMap.set(
          resolvedBaseId,
          (prevTotalPreorderedMap.get(resolvedBaseId) || 0) + units
        );
        if (isMajorPayer) {
          let pMap = prevPayerBreakdowns.get(resolvedBaseId);
          if (!pMap) {
            pMap = new Map<string, number>();
            prevPayerBreakdowns.set(resolvedBaseId, pMap);
          }
          pMap.set(payerName, (pMap.get(payerName) || 0) + units);
        } else if (!isRetail) {
          prevCustomerOrdersMap.set(
            resolvedBaseId,
            (prevCustomerOrdersMap.get(resolvedBaseId) || 0) + units
          );
        }
      }
    }

    return {
      resolvedPrevDate,
      prevPreorderMap,
      prevRecurringMap,
      prevYairMap,
      prevGiatMap,
      prevRetailMap,
      prevPayerBreakdowns,
      prevCustomerOrdersMap,
      prevTotalPreorderedMap,
    };
  }, [products, allProducts, allHistoryOrders, allUsers, fridayDate, prevOps]);

  const applyOrderSources = async (
    nextSources: Record<LoadOrderSourceKey, boolean>,
    mode: 'replace' | 'add' = 'replace'
  ) => {
    const nextSupplierOrdered: Record<number, number> = { ...ops.supplierOrderedQty };
    const nextPlannedPreorder: Record<number, number> = { ...ops.plannedPreorderQty };
    let importedUnits = 0;
    const updates: Array<Promise<void>> = [];
    for (const p of products) {
      const sum =
        (nextSources.preorder ? orderSourcesData.maps.preorder.get(p.id) || 0 : 0) +
        (nextSources.subsidized ? orderSourcesData.maps.subsidized.get(p.id) || 0 : 0) +
        (nextSources.giat ? orderSourcesData.maps.giat.get(p.id) || 0 : 0) +
        (nextSources.special ? orderSourcesData.maps.special.get(p.id) || 0 : 0);
      importedUnits += sum;
      const finalQty = mode === 'add'
        ? Math.max(0, Number(nextSupplierOrdered[p.id]) || 0) + sum
        : sum;
      nextPlannedPreorder[p.id] = mode === 'add'
        ? Math.max(0, Number(nextPlannedPreorder[p.id]) || 0) + sum
        : sum;
      nextSupplierOrdered[p.id] = finalQty;
      updates.push(persistBakeryOrderQty(p.id, finalQty));
    }
    await Promise.all(updates);
    const nextOps: FridayStallOpsRecord = {
      ...ops,
      supplierOrderedQty: nextSupplierOrdered,
      plannedPreorderQty: nextPlannedPreorder,
    };
    setLoadedSources(nextSources);
    setOps(saveFridayOps(nextOps));
    showToast(`נמשכו ${importedUnits} פריטים`);
  };

  // --- חישובי שלב 1: טבלת הזמנה קומפקטית — כל המוצרים הפעילים מהמחירון בדיוק לפי סדר המחירון (כולל זלביה ומוצרים שנוספו מהמחירון) ---
  const step1Rows = useMemo(() => {
    const lockedStatus = ops.bakeryOrderStatus === 'sent' || ops.bakeryOrderStatus === 'picked_up';
    const extraIncludedIds = new Set<number>();
    for (const [k, v] of Object.entries(ops.freeExtraByProduct || {})) {
      if (Number(v) > 0) extraIncludedIds.add(Number(k));
    }
    for (const [k, v] of Object.entries(ops.supplierOrderedQty || {})) {
      if (Number(v) > 0) extraIncludedIds.add(Number(k));
    }
    const basePool = allProducts.length > 0 ? allProducts : products;
    const orderedCatalog = basePool.filter(
      (p) => p.is_active || extraIncludedIds.has(Number(p.id))
    );
    return orderedCatalog.map((p) => {
        const pid = Number(p.id);
        const preorderUnits = loadedSources.preorder ? orderSourcesData.maps.preorder.get(pid) || 0 : 0;
        const subsidizedUnits = loadedSources.subsidized ? orderSourcesData.maps.subsidized.get(pid) || 0 : 0;
        const giatUnits = loadedSources.giat ? orderSourcesData.maps.giat.get(pid) || 0 : 0;
        const specialUnits = loadedSources.special ? orderSourcesData.maps.special.get(pid) || 0 : 0;
        const recurringQty = subsidizedUnits + giatUnits + specialUnits;
        const fridayQty = preorderUnits;
        const closedTotal = preorderUnits + recurringQty;
        const freeExtraQty = Math.max(0, Number(ops.freeExtraByProduct?.[String(p.id)] ?? 0) || 0);

        // פירוט שמות משלם/לקוח/קבוצה לפי הקטגוריות המסומנות בלבד
        const breakdownTotals = new Map<string, number>();
        const activeSourceKeys: LoadOrderSourceKey[] = (
          ['subsidized', 'giat', 'preorder', 'special'] as const
        ).filter((k) => loadedSources[k]);
        for (const k of activeSourceKeys) {
          const perPayer = orderSourcesData.breakdowns[k]?.get(pid);
          if (!perPayer) continue;
          for (const [label, qty] of perPayer.entries()) {
            if (qty > 0) {
              breakdownTotals.set(label, (breakdownTotals.get(label) || 0) + qty);
            }
          }
        }
        const pulledBreakdown = Array.from(breakdownTotals.entries())
          .map(([label, qty]) => ({ label, qty }))
          .sort((a, b) => b.qty - a.qty);

        // 6 רכיבים נפרדים של שבוע שעבר + מלאי שנשאר משישי שעבר (נמשך אוטומטית וניתן לדריסה ידנית)
        const opsPrevOrdered =
          prevOps && prevOps.fridayDate === prevWeekData.resolvedPrevDate
            ? Math.max(0, Number(prevOps.supplierOrderedQty[p.id] ?? 0))
            : 0;
        const prevLeftover =
          prevOps && prevOps.fridayDate === prevWeekData.resolvedPrevDate
            ? Math.max(0, Number(prevOps.leftoverQty[p.id] ?? 0))
            : 0;

        const prevPreorder = prevWeekData.prevPreorderMap.get(pid) || 0;
        const prevRecurring = prevWeekData.prevRecurringMap.get(pid) || 0;
        const prevYair = prevWeekData.prevYairMap.get(pid) || 0;
        const prevGiat = prevWeekData.prevGiatMap.get(pid) || 0;
        const ordersPrevRetail = prevWeekData.prevRetailMap.get(pid) || 0;
        const prevTotalPreordered = prevWeekData.prevTotalPreorderedMap.get(pid) || 0;
        const prevCustomerOrdersQty = prevWeekData.prevCustomerOrdersMap.get(pid) || 0;
        const prevActualSold = opsPrevOrdered > 0 ? Math.max(0, opsPrevOrdered - prevLeftover) : 0;
        const prevWalkinFromSales = Math.max(0, prevActualSold - prevTotalPreordered);
        const prevFreeExtraSaved =
          prevOps && prevOps.fridayDate === prevWeekData.resolvedPrevDate
            ? Math.max(0, Number(prevOps.freeExtraByProduct?.[String(p.id)] ?? 0) || 0)
            : 0;
        const prevRetail =
          prevWalkinFromSales > 0
            ? prevWalkinFromSales
            : Math.max(ordersPrevRetail, prevFreeExtraSaved);

        // פירוט שבוע שעבר לפי משלמים/ספקים, הזמנות ומזדמנים (רק קטגוריות > 0)
        const prevBreakdownParts: Array<{ label: string; qty: number }> = [];
        const prevPayers = prevWeekData.prevPayerBreakdowns.get(pid);
        if (prevPayers) {
          Array.from(prevPayers.entries())
            .filter(([, q]) => q > 0)
            .sort((a, b) => b[1] - a[1])
            .forEach(([label, qty]) => prevBreakdownParts.push({ label, qty }));
        }
        if (prevCustomerOrdersQty > 0) {
          prevBreakdownParts.push({ label: 'הזמנות', qty: prevCustomerOrdersQty });
        }
        if (prevRetail > 0) {
          prevBreakdownParts.push({ label: 'מזדמנים', qty: prevRetail });
        }

        // מלאי משבוע שעבר: נמשך אוטומטית מהשאריות שנשמרו בשישי הקודם, וניתן לדריסה ידנית תמיד
        const prevStock =
          ops.frozenPulledQty && ops.frozenPulledQty[p.id] !== undefined
            ? Math.max(0, Number(ops.frozenPulledQty[p.id]) || 0)
            : prevLeftover;

        // סה״כ שבוע שעבר בהתאם לרכיבים הדלוקים בלבד (טוגל עצמאי לכל רכיב!)
        const activePrevFilteredTotal =
          (activeComponents.prevStock ? prevStock : 0) +
          (activeComponents.prevPreorder ? prevPreorder : 0) +
          (activeComponents.prevRecurring ? prevRecurring : 0) +
          (activeComponents.prevYair ? prevYair : 0) +
          (activeComponents.prevGiat ? prevGiat : 0) +
          (activeComponents.prevRetail ? prevRetail : 0);

        const prevOrderedQty = activePrevFilteredTotal;

        let prevInsight = '';
        let prevInsightTone: 'up' | 'down' | 'neutral' = 'neutral';
        if (prevLeftover > 0) {
          prevInsight = `נשארו ${prevLeftover} שלא נמכרו – מומלץ להפחית`;
          prevInsightTone = 'down';
        } else if (prevRetail > 0 && prevLeftover === 0) {
          prevInsight = `נמכרו ${prevRetail} למזדמנים מעל המוזמן – מומלץ להגדיל`;
          prevInsightTone = 'up';
        } else if (prevOrderedQty > 0) {
          prevInsight = 'נמכר בדיוק לפי המוזמן (0 שאריות)';
          prevInsightTone = 'neutral';
        }

        let recommendedExtra = 0;
        if (prevOrderedQty > 0 || prevLeftover > 0) {
          const prevSoldExtra = Math.max(0, prevRetail - prevLeftover);
          recommendedExtra =
            prevLeftover === 0 && prevRetail > 0
              ? Math.ceil(prevRetail * 1.15)
              : Math.round(prevSoldExtra);
        }

        const recommendedTotal = closedTotal + recommendedExtra;
        // בטיוטה: סה״כ למאפייה = נמשך מההזמנות + תוספת חופשית. בנעול: הכמות הסופית שננעלה
        const finalOrderedQty =
          lockedStatus && ops.supplierOrderedQty[p.id] !== undefined
            ? Math.max(0, Number(ops.supplierOrderedQty[p.id]) || 0)
            : closedTotal + freeExtraQty;

        const diffUnits = finalOrderedQty - prevOrderedQty;
        const diffPct =
          prevOrderedQty > 0 ? Math.round((diffUnits / prevOrderedQty) * 100) : null;
        const frozenPulled = prevStock;
        const incomingStock = finalOrderedQty + frozenPulled;
        const autoRemaining = Math.max(0, incomingStock - closedTotal);

        return {
          product: p,
          supplierKey: getProductSupplierKey(p.name),
          recurringQty,
          fridayQty,
          subsidizedQty: subsidizedUnits,
          giatQty: giatUnits,
          specialQty: specialUnits,
          closedTotal,
          freeExtraQty,
          pulledBreakdown,
          prevBreakdownParts,
          prevOrderedQty,
          prevStock,
          prevPreorder,
          prevRecurring,
          prevYair,
          prevGiat,
          prevRetail,
          prevLeftover,
          prevInsight,
          prevInsightTone,
          recommendedTotal,
          finalOrderedQty,
          frozenPulled,
          incomingStock,
          autoRemaining,
          diffUnits,
          diffPct,
        };
      });
  }, [
    products,
    allProducts,
    loadedSources,
    orderSourcesData,
    prevOps,
    prevWeekData,
    activeComponents,
    ops.supplierOrderedQty,
    ops.freeExtraByProduct,
    ops.bakeryOrderStatus,
    ops.frozenPulledQty,
  ]);

  // כל המוצרים הפעילים במחירון המרכזי בדיוק לפי סדר המחירון
  const activeSupplierRows = useMemo(() => step1Rows, [step1Rows]);
  const manualBakeryItems = ops.manualBakeryItems || [];

  const activeSupplierFooter = useMemo(() => {
    const manualUnits = manualBakeryItems.reduce((s, m) => s + Math.max(0, Number(m.qty) || 0), 0);
    const manualCost = manualBakeryItems.reduce(
      (s, m) => s + Math.max(0, Number(m.qty) || 0) * Math.max(0, Number(m.costPrice) || 0),
      0
    );
    const totalPulledUnits = activeSupplierRows.reduce((s, r) => s + r.closedTotal, 0);
    const totalFreeExtraUnits =
      activeSupplierRows.reduce((s, r) => s + r.freeExtraQty, 0) + manualUnits;
    const totalUnits = activeSupplierRows.reduce((s, r) => s + r.finalOrderedQty, 0) + manualUnits;
    const prevTotalUnits = activeSupplierRows.reduce((s, r) => s + r.prevOrderedQty, 0);
    const totalCost = round2(
      activeSupplierRows.reduce((s, r) => s + r.finalOrderedQty * r.product.cost_price, 0) +
        manualCost
    );
    const totalDiffPct =
      prevTotalUnits > 0 ? Math.round(((totalUnits - prevTotalUnits) / prevTotalUnits) * 100) : null;
    return {
      totalPulledUnits,
      totalFreeExtraUnits,
      totalUnits,
      prevTotalUnits,
      totalCost,
      totalDiffPct,
    };
  }, [activeSupplierRows, manualBakeryItems]);

  // --- ניתוח רווחים באחוזים (ProfitBreakdownModal) ---
  const profitBreakdown = useMemo(() => {
    const selected = activeSupplierRows
      .filter((r) => r.finalOrderedQty > 0)
      .map((r) => {
        const qty = r.finalOrderedQty;
        const unitCost = r.product.cost_price;
        const unitSell = r.product.customer_price;
        const rowCost = round2(qty * unitCost);
        const rowRevenue = round2(qty * unitSell);
        const rowProfit = round2(rowRevenue - rowCost);
        const rowProfitPct = rowRevenue > 0 ? Math.round((rowProfit / rowRevenue) * 100) : 0;
        return {
          product: r.product,
          qty,
          unitCost,
          unitSell,
          rowCost,
          rowRevenue,
          rowProfit,
          rowProfitPct,
        };
      });

    const totalCost = round2(selected.reduce((s, x) => s + x.rowCost, 0));
    const totalRevenue = round2(selected.reduce((s, x) => s + x.rowRevenue, 0));
    const totalProfit = round2(totalRevenue - totalCost);
    const avgProfitPct = totalRevenue > 0 ? Math.round((totalProfit / totalRevenue) * 100) : 0;
    return { rows: selected, totalCost, totalRevenue, totalProfit, avgProfitPct };
  }, [activeSupplierRows]);

  const persistBakeryOrderQty = async (productId: number, quantity: number) => {
    await apiFetch('/api/inventory', {
      method: 'PUT',
      body: JSON.stringify({
        friday_date: fridayDate,
        product_id: productId,
        bakery_order_qty: Math.max(0, Math.round(quantity)),
      }),
    });
  };

  const updateFreeExtraQty = (productId: number, closedTotal: number, nextFreeVal: number) => {
    const safeFree = Math.max(0, Math.round(nextFreeVal));
    const combined = Math.max(0, Math.round(closedTotal + safeFree));
    const next: FridayStallOpsRecord = {
      ...ops,
      freeExtraByProduct: { ...(ops.freeExtraByProduct || {}), [String(productId)]: safeFree },
      supplierOrderedQty: { ...ops.supplierOrderedQty, [productId]: combined },
      plannedPreorderQty: { ...ops.plannedPreorderQty, [productId]: closedTotal },
    };
    setOps(saveFridayOps(next));
    void persistBakeryOrderQty(productId, combined).catch((err: unknown) =>
      setError(err instanceof Error ? err.message : 'שגיאה בסנכרון ההזמנה למלאי')
    );
  };

  const handleAddCatalogBakeryItem = () => {
    const pid = Number(addCatalogProdId);
    const qty = Math.max(1, Math.round(Number(addCatalogQty) || 0));
    if (!pid || qty <= 0) return;
    const existingRow = step1Rows.find((r) => Number(r.product.id) === pid);
    const closedTotal = existingRow?.closedTotal || 0;
    const prevFree = Math.max(0, Number(ops.freeExtraByProduct?.[String(pid)] ?? 0) || 0);
    updateFreeExtraQty(pid, closedTotal, prevFree + qty);
    setAddBakeryItemOpen(false);
    setAddCatalogProdId('');
    setAddCatalogQty('1');
    showToast('✓ המוצר מהמחירון נוסף להזמנת המאפייה');
  };

  const handleAddManualBakeryItem = () => {
    const name = addManualName.trim();
    const qty = Math.max(1, Math.round(Number(addManualQty) || 0));
    const costPrice = round2(Math.max(0, Number(addManualCost) || 0));
    if (!name || qty <= 0) return;
    const nextItems = [
      ...(ops.manualBakeryItems || []),
      { id: `manual-${Date.now()}`, name, qty, costPrice },
    ];
    setOps(saveFridayOps({ ...ops, manualBakeryItems: nextItems }));
    setAddBakeryItemOpen(false);
    setAddManualName('');
    setAddManualQty('1');
    setAddManualCost('');
    showToast(`✓ "${name}" (${qty} יח׳) נוסף להזמנת המאפייה`);
  };

  const updateManualBakeryItemQty = (id: string, nextQty: number) => {
    const safe = Math.max(0, Math.round(nextQty));
    const nextItems = (ops.manualBakeryItems || []).map((m) =>
      m.id === id ? { ...m, qty: safe } : m
    );
    setOps(saveFridayOps({ ...ops, manualBakeryItems: nextItems }));
  };

  const removeManualBakeryItem = (id: string) => {
    const nextItems = (ops.manualBakeryItems || []).filter((m) => m.id !== id);
    setOps(saveFridayOps({ ...ops, manualBakeryItems: nextItems }));
  };

  const updateManualAddedQty = (productId: number, nextVal: number) => {
    const safe = Math.max(0, Math.round(nextVal));
    const next: FridayStallOpsRecord = {
      ...ops,
      manualAddedQty: { ...(ops.manualAddedQty || {}), [productId]: safe },
    };
    setOps(saveFridayOps(next));
  };

  const updatePrevStockQty = (productId: number, nextVal: number) => {
    const safe = Math.max(0, Math.round(nextVal));
    const next: FridayStallOpsRecord = {
      ...ops,
      frozenPulledQty: { ...(ops.frozenPulledQty || {}), [productId]: safe },
    };
    setOps(saveFridayOps(next));
  };

  const updateProductNote = (productId: number, note: string) => {
    const next: FridayStallOpsRecord = {
      ...ops,
      productNotes: { ...(ops.productNotes || {}), [productId]: note },
    };
    setOps(saveFridayOps(next));
  };

  const printBakeryOrder = (mode: 'full' | 'compact') => {
    setPrintModalOpen(false);
    setPrintMode(mode);
    window.setTimeout(() => window.print(), 150);
  };

  const prevFrozenCandidates = useMemo(() => {
    if (!prevOps) return [];
    const prodById = new Map(products.map((p) => [p.id, p]));
    return Object.entries(prevOps.leftoverQty || {})
      .filter(([, q]) => Number(q) > 0)
      .map(([pid, q]) => ({
        productId: Number(pid),
        productName: prodById.get(Number(pid))?.name || `מוצר #${pid}`,
        qty: Math.round(Number(q)),
      }));
  }, [prevOps, products]);

  const requestPullFrozenFromPrev = () => {
    if (!prevOps || prevFrozenCandidates.length === 0) {
      showToast('אין שאריות רשומות משישי קודם למשיכה');
      return;
    }
    const totalPrevUnits = prevFrozenCandidates.reduce((s, c) => s + c.qty, 0);
    const currentFrozenTotal = Object.values(ops.frozenPulledQty || {}).reduce((s, q) => s + (Number(q) || 0), 0);
    setSensitiveConfirm({
      title: 'משיכת מלאי קפוא משישי קודם (*)',
      description: `משיכה ידנית של ${totalPrevUnits} יח׳ משישי ${prevOps.fridayDate}. כל הכמות תיספר במלואה במלאי הנכנס ותסומן בכוכבית (*) לציון "קפוא / משישי קודם".`,
      previousValueLabel: `${currentFrozenTotal} יח׳ קפוא`,
      newValueLabel: `${totalPrevUnits} יח׳ קפוא (*)`,
      confirmLabel: 'משוך קפוא למלאי',
      onConfirm: (reason) => {
        const pulledMap: Record<number, number> = {};
        for (const c of prevFrozenCandidates) {
          pulledMap[c.productId] = c.qty;
        }
        const next: FridayStallOpsRecord = {
          ...ops,
          frozenPulledQty: pulledMap,
          frozenPulledFromDate: prevOps.fridayDate,
        };
        setOps(saveFridayOps(next));
        appendActivityLog({
          actorId: currentUser?.id || 1,
          actorName: currentUser?.name || 'מנהל',
          actorRole: currentUser?.role || 'admin',
          action: 'משיכת מלאי קפוא (*)',
          targetLabel: `שישי ${fridayDate} (משישי ${prevOps.fridayDate})`,
          previousValue: `${currentFrozenTotal} יח׳`,
          newValue: `${totalPrevUnits} יח׳ (*)`,
          reason,
        });
        setSensitiveConfirm(null);
        showToast(`✓ נמשכו ${totalPrevUnits} יח׳ קפואות (*) משישי ${prevOps.fridayDate}`);
      },
    });
  };

  const bakeryLedgerOpenBalance = useMemo(() => {
    const opsByFriday = loadStallOpsState().byFriday || {};
    const ledger = computeBakeryLedger({
      opsByFriday,
      products: allProducts.length > 0 ? allProducts : products,
      transactions: allTransactions,
    });
    return round2(ledger.openBalance);
  }, [allProducts, products, allTransactions, ops]);

  const buildBakeryWhatsAppMessage = (includePrices: boolean, effectiveBalance: number): string => {
    const rows = activeSupplierRows.filter((r) => r.finalOrderedQty > 0);
    const activeManuals = manualBakeryItems.filter((m) => (Number(m.qty) || 0) > 0);
    const totalWaUnits =
      rows.reduce((s, r) => s + r.finalOrderedQty, 0) +
      activeManuals.reduce((s, m) => s + Math.max(0, Number(m.qty) || 0), 0);
    const orderCost = round2(
      rows.reduce((s, r) => s + r.finalOrderedQty * (Number(r.product.cost_price) || 0), 0) +
        activeManuals.reduce(
          (s, m) => s + Math.max(0, Number(m.qty) || 0) * Math.max(0, Number(m.costPrice) || 0),
          0
        )
    );

    const fmtNum = (n: number) => round2(n).toFixed(2);
    const itemLines: string[] = [
      ...rows.map((r) => {
        const note = (ops.productNotes || {})[r.product.id]?.trim();
        const unitCost = round2(Number(r.product.cost_price) || 0);
        const lineTotal = round2(r.finalOrderedQty * unitCost);
        if (includePrices) {
          return `• ${r.product.name}: ${r.finalOrderedQty} יח' × ₪${fmtNum(unitCost)} = ₪${fmtNum(lineTotal)}${note ? ` — הערה: ${note}` : ''}`;
        }
        return `• ${r.product.name}: ${r.finalOrderedQty} יח'${note ? ` — הערה: ${note}` : ''}`;
      }),
      ...activeManuals.map((m) => {
        const qty = Math.max(0, Number(m.qty) || 0);
        const unitCost = round2(Math.max(0, Number(m.costPrice) || 0));
        const lineTotal = round2(qty * unitCost);
        if (includePrices) {
          return `• ${m.name}: ${qty} יח' × ₪${fmtNum(unitCost)} = ₪${fmtNum(lineTotal)}`;
        }
        return `• ${m.name}: ${qty} יח'`;
      }),
    ];

    const footerLines: string[] = [`סה״כ יחידות: ${totalWaUnits}`];
    if (includePrices) {
      footerLines.push(`סה״כ עלות הזמנה: ₪${fmtNum(orderCost)}`);
      if (effectiveBalance > 0) {
        footerLines.push(`חוב קודם למאפייה: +₪${fmtNum(effectiveBalance)}`);
      } else if (effectiveBalance < 0) {
        footerLines.push(`זיכוי קודם מהמאפייה: -₪${fmtNum(Math.abs(effectiveBalance))}`);
      }
      const grandTotal = round2(orderCost + effectiveBalance);
      footerLines.push(`סה״כ לתשלום כולל יתרה: ₪${fmtNum(grandTotal)}`);
    }

    return [
      `הזמנה למאפייה — ${formatFridayLabel(fridayDate)}`,
      `━━━━━━━━━━━━`,
      ...(itemLines.length > 0 ? itemLines : ['• אין פריטים בכמות מעל 0']),
      `━━━━━━━━━━━━`,
      ...footerLines,
    ].join('\n');
  };

  const openBakeryWhatsAppPreview = () => {
    const nextOrdered = { ...ops.supplierOrderedQty };
    const nextPlanned = { ...ops.plannedPreorderQty };
    for (const r of activeSupplierRows) {
      nextOrdered[r.product.id] = r.finalOrderedQty;
      nextPlanned[r.product.id] = r.closedTotal;
    }
    setOps(saveFridayOps({ ...ops, supplierOrderedQty: nextOrdered, plannedPreorderQty: nextPlanned }));

    setWaIncludePrices(true);
    setWaBalanceOverride(null);
    setWaBalanceEditing(false);
    setWaLedgerSyncPrompt(null);
    setWhatsappPreviewText(buildBakeryWhatsAppMessage(true, bakeryLedgerOpenBalance));
    setWhatsappGeneralNote('');
    setDateSendConfirmed(false);
    setWhatsappPreviewOpen(true);
  };

  const handleApplyManualWaBalance = () => {
    const rawAmt = round2(Math.max(0, Number(waBalanceEditAmount) || 0));
    const nextSigned = waBalanceEditKind === 'debt' ? rawAmt : -rawAmt;
    const diff = round2(nextSigned - bakeryLedgerOpenBalance);
    setWaBalanceOverride(nextSigned);
    setWaBalanceEditing(false);
    setWhatsappPreviewText(buildBakeryWhatsAppMessage(waIncludePrices, nextSigned));
    if (Math.abs(diff) >= 0.01) {
      setWaLedgerSyncPrompt({
        prevBalance: bakeryLedgerOpenBalance,
        nextBalance: nextSigned,
        diff,
        reason: waBalanceEditReason.trim(),
      });
    } else {
      setWaLedgerSyncPrompt(null);
    }
  };

  const handleSyncWaBalanceToLedger = async () => {
    if (!waLedgerSyncPrompt) return;
    setWaSyncingLedger(true);
    try {
      const { diff, reason } = waLedgerSyncPrompt;
      const absDiff = round2(Math.abs(diff));
      const baseNote = `התאמת יתרה ידנית מהזמנת מאפייה ${fridayDate}${reason ? ` — ${reason}` : ''}`;
      if (diff > 0) {
        // היתרה גדלה (חוב נוסף למאפייה) -> תנועת התאמת חיוב למאפייה
        await apiFetch('/api/finance/transactions', {
          method: 'POST',
          body: JSON.stringify({
            type: 'income',
            category: 'התאמת חיוב — מאפייה',
            amount: absDiff,
            date: fridayDate,
            friday_date: fridayDate,
            notes: `[מאפייה][חיוב] ${baseNote}`,
          }),
        });
      } else {
        // היתרה קטנה (זיכוי / תשלום נוסף למאפייה) -> תנועת זיכוי למאפייה
        await apiFetch('/api/finance/transactions', {
          method: 'POST',
          body: JSON.stringify({
            type: 'expense',
            category: 'התאמת יתרה — מאפייה',
            amount: absDiff,
            date: fridayDate,
            friday_date: fridayDate,
            notes: `[מאפייה] ${baseNote}`,
          }),
        });
      }
      await loadData(true);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
      setWaBalanceOverride(null);
      setWaLedgerSyncPrompt(null);
      showToast('✓ היתרה עודכנה גם בכרטסת המאפייה ובהנהלת החשבונות');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בעדכון כרטסת המאפייה');
    } finally {
      setWaSyncingLedger(false);
    }
  };

  const sendBakeryWhatsApp = () => {
    const sup = suppliers.bakery;
    const generalNote = whatsappGeneralNote.trim();
    const message = generalNote ? `${whatsappPreviewText}\n\nהערה כללית:\n${generalNote}` : whatsappPreviewText;
    const sentAt = new Date().toISOString();
    setOps(saveFridayOps({ ...ops, lastBakerySentAt: sentAt, bakeryWhatsappSentAt: sentAt }));
    setWhatsappPreviewOpen(false);
    const phone972 = formatIsraeliWhatsAppPhone(bakeryProfile?.phone || sup.phone);
    const url = phone972
      ? `https://wa.me/${phone972}?text=${encodeURIComponent(message)}`
      : buildWhatsAppShareUrl(message, sup.phone || undefined);
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const openSupplierEdit = (key: StallSupplierKey) => {
    const sup = suppliers[key];
    setSupplierForm({ name: sup.name, phone: sup.phone || '', notes: sup.notes || '' });
    setEditSupplierModal(key);
  };

  const handleSaveSupplierContact = (e: React.FormEvent) => {
    e.preventDefault();
    if (!editSupplierModal) return;
    const state = loadStallOpsState();
    state.suppliers[editSupplierModal] = {
      key: editSupplierModal,
      name: supplierForm.name.trim() || state.suppliers[editSupplierModal].name,
      phone: supplierForm.phone.trim(),
      notes: supplierForm.notes.trim(),
    };
    saveStallOpsState(state, true);
    setSuppliers({ ...state.suppliers });
    setEditSupplierModal(null);
    showToast('✓ פרטי הספק עודכנו');
  };

  // --- חישובי שלב 2 & 3: קופה ותקבולים ---
  const updateCashCount = (mode: 'opening' | 'closing', denomKey: string, nextVal: number) => {
    const coinSlot = coinPouchSlots.find((slot) => slot.key === denomKey);
    const safe = Math.min(coinSlot?.max ?? Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(Number(nextVal) || 0)));
    const nextReg: FridayCashRegisterEntry =
      mode === 'opening'
        ? {
            ...register,
            coinPouchSlots,
            openingCounts: { ...register.openingCounts, [denomKey]: safe },
            openingManualTotal: null,
          }
        : {
            ...register,
            coinPouchSlots,
            closingCounts: { ...register.closingCounts, [denomKey]: safe },
            closingManualTotal: null,
          };

    setRegister(saveFridayCashRegister(nextReg));
  };

  const updateCoinPouchSlot = (key: string, field: 'value' | 'max', value: number) => {
    const nextSlots = coinPouchSlots.map((slot) =>
      slot.key === key
        ? {
            ...slot,
            [field]: field === 'value'
              ? ([0.1, 0.5, 1, 2, 5, 10].includes(value) ? value : slot.value)
              : Math.max(0, Math.floor(value)),
          }
        : slot
    );
    setCoinPouchSlots(nextSlots);
    saveCoinPouchSlots(nextSlots);
    const updatedSlot = nextSlots.find((slot) => slot.key === key);
    const clampSlotCount = (counts: Record<string, number>) =>
      field === 'max' && updatedSlot
        ? { ...counts, [key]: Math.min(Number(counts[key]) || 0, updatedSlot.max) }
        : counts;
    setRegister(saveFridayCashRegister({
      ...register,
      coinPouchSlots: nextSlots,
      openingCounts: clampSlotCount(register.openingCounts),
      closingCounts: clampSlotCount(register.closingCounts),
    }));
  };

  const addCoinPouchSlot = () => {
    const nextSlots: CoinPouchSlot[] = [
      ...coinPouchSlots,
      { key: `slot-custom-${Date.now()}`, value: 1, max: 20 },
    ];
    setCoinPouchSlots(nextSlots);
    saveCoinPouchSlots(nextSlots);
    setRegister(saveFridayCashRegister({ ...register, coinPouchSlots: nextSlots }));
  };

  const removeCoinPouchSlot = (key: string) => {
    if (coinPouchSlots.length <= 1) return;
    const nextSlots = coinPouchSlots.filter((s) => s.key !== key);
    setCoinPouchSlots(nextSlots);
    saveCoinPouchSlots(nextSlots);
    const nextOpen = { ...register.openingCounts };
    const nextClose = { ...register.closingCounts };
    delete nextOpen[key];
    delete nextClose[key];
    setRegister(saveFridayCashRegister({
      ...register,
      coinPouchSlots: nextSlots,
      openingCounts: nextOpen,
      closingCounts: nextClose,
    }));
  };

  const updateCashManualTotal = (mode: 'opening' | 'closing', raw: string) => {
    const parsed = raw.trim() === '' ? null : Math.max(0, Number(raw) || 0);
    const nextReg: FridayCashRegisterEntry =
      mode === 'opening'
        ? { ...register, openingManualTotal: parsed }
        : { ...register, closingManualTotal: parsed };
    setRegister(saveFridayCashRegister(nextReg));
  };

  const clearManualAndUnlock = (mode: 'opening' | 'closing') => {
    const nextReg: FridayCashRegisterEntry =
      mode === 'opening'
        ? { ...register, openingManualTotal: null }
        : { ...register, closingManualTotal: null };
    setRegister(saveFridayCashRegister(nextReg));
  };

  const updateCashNotes = (mode: 'opening' | 'closing', notes: string) => {
    setRegister(saveFridayCashRegister({
      ...register,
      ...(mode === 'opening' ? { openingNotes: notes } : { closingNotes: notes }),
    }));
  };

  const fillMaxCoinPouch = () => {
    const openingBills = Object.fromEntries(
      Object.entries(register.openingCounts).filter(([key]) =>
        !coinPouchSlots.some((slot) => slot.key === key) &&
        !['10', '5', '2', '1', '0.5', '2/1', '1-a', '1-b'].includes(key)
      )
    );
    const nextReg: FridayCashRegisterEntry = {
      ...register,
      coinPouchSlots,
      openingCounts: {
        ...openingBills,
        ...Object.fromEntries(coinPouchSlots.map((slot) => [slot.key, slot.max])),
      },
      openingManualTotal: null,
    };
    const saved = saveFridayCashRegister(nextReg);
    setRegister(saved);
    const pouchSum = computeCountsTotal(
      Object.fromEntries(coinPouchSlots.map((slot) => [slot.key, slot.max])),
      coinPouchSlots
    );
    showToast(`✓ פאוץ׳ מטבעות מולא למקסימום (${formatILS(pouchSum)}) — ניתן לערוך חופשית`);
  };

  const resetCashCounts = (mode: 'opening' | 'closing') => {
    const nextReg: FridayCashRegisterEntry =
      mode === 'opening'
        ? { ...register, openingCounts: {}, openingManualTotal: null }
        : { ...register, closingCounts: {}, closingManualTotal: null };
    setRegister(saveFridayCashRegister(nextReg));
  };

  const updateDigitalField = (
    field: 'digitalBit' | 'digitalPaybox' | 'digitalTransfer' | 'digitalOther' | 'digitalOtherNote',
    val: string
  ) => {
    const next: FridayStallOpsRecord = {
      ...ops,
      [field]: field === 'digitalOtherNote' ? val : Math.max(0, Number(val) || 0),
    };
    setOps(saveFridayOps(next));
  };

  const getDigitalEntries = (field: DigitalField): DigitalEntry[] =>
    (ops as OpsWithEntries).digitalEntries?.[field] || [];

  const addDigitalEntry = (field: DigitalField) => {
    const amount = round2(Math.max(0, Number(receiptAmount) || 0));
    if (amount <= 0) return;
    const cur = ops as OpsWithEntries;
    const entry: DigitalEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      label: receiptLabel.trim(),
      amount,
    };
    const next: OpsWithEntries = {
      ...cur,
      [field]: round2((Number(cur[field]) || 0) + amount),
      digitalEntries: { ...(cur.digitalEntries || {}), [field]: [...getDigitalEntries(field), entry] },
    };
    setOps(saveFridayOps(next));
    setReceiptLabel('');
    setReceiptAmount('');
  };

  const removeDigitalEntry = (field: DigitalField, id: string) => {
    const cur = ops as OpsWithEntries;
    const list = getDigitalEntries(field);
    const target = list.find((x) => x.id === id);
    if (!target) return;
    const next: OpsWithEntries = {
      ...cur,
      [field]: Math.max(0, round2((Number(cur[field]) || 0) - target.amount)),
      digitalEntries: { ...(cur.digitalEntries || {}), [field]: list.filter((x) => x.id !== id) },
    };
    setOps(saveFridayOps(next));
  };

  const resetStep = (s: StepId) => {
    const label = STEPS.find((x) => x.id === s)?.short || '';
    if (!window.confirm(`לאפס את כל הנתונים שהוזנו בשלב ${s} (${label})?`)) return;
    if (s === 1) {
      setOps(
        saveFridayOps({ ...ops, supplierOrderedQty: {}, manualAddedQty: {}, plannedPreorderQty: {} })
      );
    } else if (s === 2) {
      resetCashCounts('opening');
    } else if (s === 3) {
      resetCashCounts('closing');
      const next: OpsWithEntries = {
        ...(ops as OpsWithEntries),
        digitalBit: 0,
        digitalPaybox: 0,
        digitalTransfer: 0,
        digitalOther: 0,
        digitalOtherNote: '',
        digitalEntries: {},
      };
      setOps(saveFridayOps(next));
    } else if (s === 4) {
      setOps(saveFridayOps({ ...ops, leftoverQty: {} }));
    } else {
      setOps(saveFridayOps({ ...ops, oneTimeExpenses: [], recurringExpenseOverrides: {} }));
    }
    showToast(`✓ שלב ${s} אופס`);
  };

  const handleClearPulledQuantities = () => {
    void applyOrderSources(
      { preorder: false, subsidized: false, giat: false, special: false },
      'replace'
    );
    showToast('✓ הכמויות המשוכות נוקו');
  };

  const digitalTotal = round2(
    (Number(ops.digitalBit) || 0) +
      (Number(ops.digitalPaybox) || 0) +
      (Number(ops.digitalTransfer) || 0) +
      (Number(ops.digitalOther) || 0)
  );
  const netCashRevenue = round2(register.netCashRevenue);
  const dailyTotalRevenue = round2(netCashRevenue + digitalTotal);

  // חישוב התאמת קופה: יתרת פתיחה + מכירות מזומן בלבד = צפי בקופה מול ספירה בפועל
  const cashSalesFromOrders = useMemo(() => {
    // סכימת תשלומי מזומן מהזמנות שישי + פדיון מזומן מדוכן (אם לא שויך)
    let orderCash = 0;
    for (const o of weekOrders) {
      if (o.order_type === 'charity') continue;
      if ((Number(o.paid_amount) || 0) > 0) {
        orderCash += Number(o.paid_amount) || 0;
      }
    }
    // מכירות מזומן בלבד = סך תקבולים בפועל פחות תקבולים דיגיטליים (לא שלילי)
    return Math.max(0, round2(orderCash - digitalTotal));
  }, [weekOrders, digitalTotal]);

  const expectedCashInDrawer = round2(register.openingTotal + cashSalesFromOrders);
  const cashDrawerVariance = round2(register.closingTotal - expectedCashInDrawer);

  const prevCoinPouch = useMemo(() => {
    if (!prevRegister) return { coins: {} as Record<string, number>, total: 0, date: '' };
    const sourceCounts =
      Object.keys(prevRegister.openingCounts || {}).length > 0
        ? prevRegister.openingCounts
        : prevRegister.closingCounts || {};
    const coins = extractCoinCounts(sourceCounts, prevRegister.coinPouchSlots || loadCoinPouchSlots());
    return {
      coins,
      total: computeCountsTotal(coins, prevRegister.coinPouchSlots || loadCoinPouchSlots()),
      date: prevRegister.fridayDate,
    };
  }, [prevRegister]);

  const loadPreviousCoinPouch = () => {
    if (prevCoinPouch.total <= 0) return;
    const transferred: Record<string, number> = {};
    for (const [sourceKey, quantity] of Object.entries(prevCoinPouch.coins)) {
      const sourceValue =
        prevRegister?.coinPouchSlots?.find((slot) => slot.key === sourceKey)?.value ??
        coinPouchSlots.find((slot) => slot.key === sourceKey)?.value;
      const target = coinPouchSlots.find((slot) => slot.value === sourceValue);
      if (target) transferred[target.key] = (transferred[target.key] || 0) + quantity;
    }
    const nextReg: FridayCashRegisterEntry = {
      ...register,
      coinPouchSlots,
      openingCounts: { ...register.openingCounts, ...transferred },
      openingManualTotal: null,
    };
    const saved = saveFridayCashRegister(nextReg);
    setRegister(saved);
    appendActivityLog({
      actorId: currentUser?.id || 1,
      actorName: currentUser?.name || 'מנהל',
      actorRole: currentUser?.role || 'admin',
      action: 'טעינת פאוץ׳ מטבעות משישי קודם',
      targetLabel: `קופה ${fridayDate}`,
      previousValue: formatILS(register.openingTotal),
      newValue: formatILS(saved.openingTotal),
    });
    showToast(`✓ נטען פאוץ׳ מטבעות (${formatILS(prevCoinPouch.total)}) משישי ${prevCoinPouch.date}`);
  };

  const requestSaveCashStage = (mode: 'opening' | 'closing', closeRegister = false) => {
    const label = mode === 'opening' ? 'פתיחת קופה' : closeRegister ? 'סגירת קופה ונעילה' : 'ספירת סגירת קופה';
    const currentTotal = mode === 'opening' ? register.openingTotal : register.closingTotal;
    const needsWarning = register.isClosed || currentTotal > 0;

    const doSave = async (reason?: string) => {
      const nextReg = closeRegister
        ? saveFridayCashRegister({ ...register, isClosed: true, closedAt: new Date().toISOString() })
        : saveFridayCashRegister(register);
      setRegister(nextReg);
      appendActivityLog({
        actorId: currentUser?.id || 1,
        actorName: currentUser?.name || 'מנהל',
        actorRole: currentUser?.role || 'admin',
        action: label,
        targetLabel: `שישי ${fridayDate}`,
        previousValue: formatILS(currentTotal),
        newValue: formatILS(mode === 'opening' ? nextReg.openingTotal : nextReg.closingTotal),
        ...(reason ? { reason } : {}),
      });
      setSensitiveConfirm(null);
      await handleSaveCurrentToCloud(`✓ ${label} נשמרה בענן`);
    };

    if (needsWarning) {
      setSensitiveConfirm({
        title: `אזהרת עריכה: ${label}`,
        description: register.isClosed
          ? 'הקופה כבר סגורה. כל שינוי בספירת הקופה יישמר בהיסטוריית השינויים (Audit Log).'
          : 'שינוי ושמירה של ספירת הקופה מתועדים בהיסטוריית השינויים. אנא ציין סיבה קצרה.',
        previousValueLabel: formatILS(currentTotal),
        newValueLabel: `${formatILS(currentTotal)}${closeRegister ? ' (נעילת קופה)' : ''}`,
        confirmLabel: closeRegister ? 'סגור ונעל קופה' : 'אשר ושמור ספירה',
        onConfirm: doSave,
      });
    } else {
      void doSave();
    }
  };

  // --- חישובי שלב 4: מלאי שנשאר ופחת חכם לפי מוצר ---
  const updateLeftoverQty = (productId: number, nextVal: number) => {
    const safe = Math.max(0, Math.round(nextVal));
    const next: FridayStallOpsRecord = {
      ...ops,
      leftoverQty: { ...ops.leftoverQty, [productId]: safe },
    };
    setOps(saveFridayOps(next));
  };

  const updateProductWastePct = async (p: AdminProduct, rawPct: string) => {
    const pct = Math.max(0, Math.min(100, Math.round(Number(rawPct) || 0)));
    setProducts((prev) =>
      prev.map((item) => (item.id === p.id ? { ...item, waste_percentage: pct } : item))
    );
    await apiFetch(`/api/products/${p.id}`, {
      method: 'PUT',
      body: JSON.stringify({ waste_percentage: pct }),
    }).catch(() => {});
  };

  const wasteSummary = useMemo(() => {
    let weightedWasteCost = 0;
    let savedNextWeekValue = 0;

    const rows = products
      .filter((p) => !p.base_product_id)
      .map((p) => {
      const wastePct =
        p.waste_percentage !== undefined && p.waste_percentage !== null
          ? p.waste_percentage
          : getDefaultWastePercentage(p.name);
      const leftover = Math.max(0, Number(ops.leftoverQty[p.id]) || 0);
      const frozenPulled = Math.max(0, Number(ops.frozenPulledQty?.[p.id]) || 0);
      const grossLeftoverCost = round2(leftover * p.cost_price);
      const wasteCost = round2(grossLeftoverCost * (wastePct / 100));
      const savedValue = round2(grossLeftoverCost - wasteCost);
      weightedWasteCost += wasteCost;
      savedNextWeekValue += savedValue;
      return {
        product: p,
        wastePct,
        keepPct: 100 - wastePct,
        leftover,
        frozenPulled,
        wasteCost,
        savedValue,
      };
    });

    return {
      rows,
      weightedWasteCost: round2(weightedWasteCost),
      savedNextWeekValue: round2(savedNextWeekValue),
    };
  }, [products, ops.leftoverQty, ops.frozenPulledQty]);

  // --- חישובי שלב 5: סיכום רווח נטו + הוצאות מתחדשות ---
  const addRecurringExpense = (e: React.FormEvent) => {
    e.preventDefault();
    const title = newRecurringTitle.trim();
    const amount = Math.max(0, Number(newRecurringAmount) || 0);
    if (!title || amount <= 0) return;
    const next: RecurringWeeklyExpense[] = [
      ...recurringExpenses,
      { id: `rec-${Date.now()}`, title, amount: round2(amount), isRecurring: true, isActive: true },
    ];
    setRecurringExpenses(next);
    saveRecurringWeeklyExpenses(next, true);
    setNewRecurringTitle('');
    setNewRecurringAmount('');
  };

  const toggleRecurringExpense = (id: string) => {
    const next = recurringExpenses.map((e) => (e.id === id ? { ...e, isActive: !e.isActive } : e));
    setRecurringExpenses(next);
    saveRecurringWeeklyExpenses(next, true);
  };

  const removeRecurringExpense = (id: string) => {
    const next = recurringExpenses.filter((e) => e.id !== id);
    setRecurringExpenses(next);
    saveRecurringWeeklyExpenses(next, true);
  };

  const addOneTimeExpense = (e: React.FormEvent) => {
    e.preventDefault();
    const title = newOneTimeTitle.trim();
    const amount = Math.max(0, Number(newOneTimeAmount) || 0);
    if (!title || amount <= 0) return;
    const next: FridayStallOpsRecord = {
      ...ops,
      oneTimeExpenses: [
        ...ops.oneTimeExpenses,
        { id: `ot-${Date.now()}`, title, amount: round2(amount) },
      ],
    };
    setOps(saveFridayOps(next));
    setNewOneTimeTitle('');
    setNewOneTimeAmount('');
  };

  const removeOneTimeExpense = (id: string) => {
    const next: FridayStallOpsRecord = {
      ...ops,
      oneTimeExpenses: ops.oneTimeExpenses.filter((e) => e.id !== id),
    };
    setOps(saveFridayOps(next));
  };

  const pnlSummary = useMemo(() => {
    const overrides = ops.recurringExpenseOverrides || {};
    const activeRecurringTotal = round2(
      recurringExpenses
        .filter((e) => e.isActive)
        .reduce((s, e) => {
          const ov = overrides[e.id];
          const eff = ov !== undefined && ov !== null && !Number.isNaN(Number(ov)) ? Number(ov) : Number(e.amount) || 0;
          return s + eff;
        }, 0)
    );
    const oneTimeTotal = round2(
      ops.oneTimeExpenses.reduce((s, e) => s + (Number(e.amount) || 0), 0)
    );

    // בניית מפת פחת משוקלל ליחידות לפי אחוז פחת לכל מוצר
    const wasteByProduct: Record<number, number> = {};
    for (const r of wasteSummary.rows) {
      if (r.leftover > 0 && r.wastePct > 0) {
        wasteByProduct[r.product.id] = r.leftover * (r.wastePct / 100);
      }
    }

    // מפת מלאי שנכנס בפועל בשלב 1 (אם 0 — המנוע המרכזי נופל אוטומטית ל-weekOrders ללא 0.00 ₪)
    const inventoryEnteredByProduct: Record<number, number> = {};
    for (const [pidStr, qty] of Object.entries(ops.supplierOrderedQty || {})) {
      const n = Math.max(0, Number(qty) || 0);
      if (n > 0) inventoryEnteredByProduct[Number(pidStr)] = n;
    }

    const baseOrders = allHistoryOrders.length > 0 ? allHistoryOrders : weekOrders;
    const enginePnl = computeFridayPnL({
      fridayDate,
      orders: baseOrders,
      products,
      users: allUsers,
      transactions: allTransactions,
      registerNetCash: netCashRevenue,
      walkInDigital: digitalTotal,
      inventoryEnteredByProduct,
      leftoverByProduct: ops.leftoverQty || {},
      wasteByProduct,
      fixedExpenses: activeRecurringTotal,
      oneTimeExpenses: oneTimeTotal,
    });

    return {
      subsidizedRevenueEstimate: 0,
      preOrdersRevenue: enginePnl.preOrdersRevenue,
      prepaidWalletRevenue: enginePnl.ledgerNonCashPaymentsForFriday,
      totalRevenue: enginePnl.totalRevenue,
      soldCogs: enginePnl.soldCogs,
      weightedWasteCost: enginePnl.wasteCogs,
      activeRecurringTotal: enginePnl.fixedExpenses,
      oneTimeTotal: enginePnl.oneTimeExpenses,
      netProfit: enginePnl.netProfit,
      openReceivables: enginePnl.openReceivables,
    };
  }, [
    weekOrders,
    allHistoryOrders,
    products,
    allUsers,
    allTransactions,
    ops.supplierOrderedQty,
    ops.leftoverQty,
    ops.oneTimeExpenses,
    ops.recurringExpenseOverrides,
    recurringExpenses,
    netCashRevenue,
    digitalTotal,
    fridayDate,
    wasteSummary.rows,
  ]);

  const handleSaveCurrentToCloud = async (successMsg: string) => {
    setSavingCloud(true);
    setError('');
    try {
      const nextOrdered = { ...ops.supplierOrderedQty };
      const nextPlanned = { ...ops.plannedPreorderQty };
      for (const r of step1Rows) {
        if (nextOrdered[r.product.id] === undefined) {
          nextOrdered[r.product.id] = r.finalOrderedQty;
        }
        nextPlanned[r.product.id] = r.closedTotal;
      }
      const saved = saveFridayOps(
        {
          ...ops,
          supplierOrderedQty: nextOrdered,
          plannedPreorderQty: nextPlanned,
          savedAt: new Date().toISOString(),
        },
        false
      );
      setOps(saved);
      saveFridayCashRegister(register);
      saveRecurringWeeklyExpenses(recurringExpenses, false);

      const ok = await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true });
      if (!ok) {
        throw new Error('לא הצלחנו לשמור לענן Supabase. בדקו את החיבור ונסו שוב.');
      }
      showToast(successMsg);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירה לענן');
    } finally {
      setSavingCloud(false);
    }
  };

  // --- רכיב בלוקים מעוצב לשטרות ומטבעות + נעילה חכמה ברישום ידני (שלבים 2 ו-3) ---
  const renderCashBlocksCounter = (mode: 'opening' | 'closing') => {
    const counts = mode === 'opening' ? register.openingCounts : register.closingCounts;
    const manualVal = mode === 'opening' ? register.openingManualTotal : register.closingManualTotal;
    const isManualLocked = manualVal !== null;
    const total = mode === 'opening' ? register.openingTotal : register.closingTotal;
    const countedSum = computeCountsTotal(counts, coinPouchSlots);

    const bills = ISRAELI_DENOMINATIONS.filter((d) => d.kind === 'bill');
    const renderTile = (
      d: { value: number; label: string; kind: 'bill' | 'coin'; colorCls: string; key?: string; max?: number },
      key = String(d.value)
    ) => {
      const pouchSlot = coinPouchSlots.find((slot) => slot.key === key);
      const count = Number(counts[key]) || 0;
      const subtotal = round2(count * d.value);
      return (
        <div
          key={key}
          className={`relative rounded-xl border p-2 transition-all select-none ${
            isManualLocked
              ? 'opacity-45 bg-slate-100 border-slate-200 pointer-events-none'
              : count > 0
              ? 'bg-[#FFF7ED] border-[#C85A17]'
              : 'bg-white border-[#E8D5BE] hover:border-[#C85A17]/60'
          }`}
        >
          {count > 0 && !isManualLocked && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                updateCashCount(mode, key, Math.max(0, count - 1));
              }}
              className="absolute top-1 left-1 w-5 h-5 rounded-md bg-white border border-[#E8D5BE] hover:bg-red-50 hover:text-red-600 text-slate-600 flex items-center justify-center"
              title="הפחת 1"
            >
              <Minus className="w-3 h-3" />
            </button>
          )}

          <div
            role="button"
            tabIndex={isManualLocked ? -1 : 0}
            onClick={() => !isManualLocked && updateCashCount(mode, key, count + 1)}
            onKeyDown={(e) => {
              if (!isManualLocked && (e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) {
                e.preventDefault();
                updateCashCount(mode, key, count + 1);
              }
            }}
            className="w-full text-center pt-1 pb-0.5 active:scale-95 transition-transform cursor-pointer"
          >
            {d.kind === 'bill' && (
              <div className="mb-1 px-0.5">
                <BanknoteArt value={d.value} />
              </div>
            )}
            <div
              className={`text-xs sm:text-sm font-extrabold tabular-nums ${
                d.kind === 'bill' ? 'text-slate-900' : 'text-slate-700'
              }`}
            >
              {d.label}
            </div>
            <div className="mt-1 flex items-center justify-center gap-1" onClick={(e) => e.stopPropagation()}>
              <input
                type="number"
                inputMode="numeric"
                min="0"
                max={pouchSlot?.max}
                dir="ltr"
                disabled={isManualLocked}
                value={count > 0 ? count : ''}
                placeholder="0"
                onFocus={(e) => e.currentTarget.select()}
                onChange={(e) => {
                  const cleaned = e.target.value.replace(/^0+(?=\d)/, '');
                  updateCashCount(mode, key, Math.max(0, Math.floor(Number(cleaned) || 0)));
                }}
                className={`w-12 py-0.5 rounded-md text-center text-[11px] font-extrabold tabular-nums border focus:outline-none ${
                  count > 0
                    ? 'bg-[#C85A17] text-white border-[#C85A17]'
                    : 'bg-[#FAF6F0] text-slate-600 border-[#E8D5BE]'
                }`}
              />
            </div>
            <div className="text-[10px] font-bold text-slate-500 tabular-nums mt-0.5">
              {subtotal > 0 ? formatILS(subtotal) : '₪0'}
            </div>
          </div>
        </div>
      );
    };

    return (
      <div className="space-y-3">
        <label className="block rounded-xl border border-[#E8D5BE] bg-white p-3 text-xs font-bold text-slate-700">
          הערות {mode === 'opening' ? 'פתיחת' : 'סגירת'} קופה
          <textarea
            rows={2}
            value={mode === 'opening' ? register.openingNotes || '' : register.closingNotes || ''}
            onChange={(event) => updateCashNotes(mode, event.target.value)}
            className="mt-1 w-full resize-y rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] px-3 py-2 text-sm font-normal"
          />
        </label>
        {/* שורת סה"כ + רישום ידני עם נעילה אוטומטית */}
        <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="tabular-nums">
              <span className="text-xs font-bold text-slate-500 ml-1.5">
                {mode === 'opening' ? 'סה״כ פתיחה:' : 'סה״כ סגירה:'}
              </span>
              <span className="text-lg font-extrabold text-[#C85A17]">{formatILS(total)}</span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPouchModalOpen(true)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-[11px] font-bold text-amber-950"
              >
                <Coins className="w-3 h-3" />
                <span>הגדרות פאוץ׳</span>
              </button>
              <button
                type="button"
                onClick={() => resetCashCounts(mode)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#E8D5BE] bg-[#FAF6F0] hover:bg-[#F3E9DC] text-[11px] font-bold text-slate-600"
              >
                <RotateCcw className="w-3 h-3" />
                <span>אפס</span>
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-[#F1E6D8]">
            <label className="text-xs font-bold text-slate-700 shrink-0">
              רישום ידני של סה״כ (₪):
            </label>
            <input
              type="number"
              inputMode="decimal"
              min="0"
              step="any"
              dir="ltr"
              placeholder={String(countedSum)}
              value={manualVal === null ? '' : String(manualVal)}
              onFocus={(e) => e.currentTarget.select()}
              onChange={(e) => updateCashManualTotal(mode, stripLeadingZeros(e.target.value))}
              className="w-28 px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] focus:bg-white focus:border-[#C85A17] focus:outline-none text-left text-xs font-extrabold tabular-nums"
            />
            {isManualLocked && (
              <button
                type="button"
                onClick={() => clearManualAndUnlock(mode)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-[11px] font-bold hover:bg-amber-100"
              >
                <RotateCcw className="w-3 h-3" />
                <span>אפס ועבור לספירת שטרות</span>
              </button>
            )}
          </div>

          {isManualLocked && (
            <div className="inline-flex items-center gap-1.5 text-[11px] font-bold text-slate-600 bg-slate-100 px-2.5 py-1 rounded-lg">
              <Lock className="w-3 h-3 text-slate-500" />
              <span>בלוקי השטרות והמטבעות נעולים בזמן רישום סכום ידני</span>
            </div>
          )}
        </div>

        {/* גריד שטרות */}
        <div className="space-y-1.5">
          <div className="text-[11px] font-bold text-slate-500 px-1">שטרות (לחיצה מוסיפה +1)</div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">{bills.map((denomination) => renderTile(denomination))}</div>
        </div>

        {/* גריד מטבעות */}
        <div className="space-y-1.5">
          <div className="text-[11px] font-bold text-slate-500 px-1">מטבעות</div>
          <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
            {coinPouchSlots.map((slot) => renderTile({
              key: slot.key,
              value: slot.value,
              label: `${slot.value} ₪`,
              kind: 'coin',
              colorCls: 'from-slate-200 to-slate-400 border-slate-400 text-slate-900',
              max: slot.max,
            }, slot.key))}
          </div>
        </div>
      </div>
    );
  };

  const handleLockAndSendBakeryOrder = async () => {
    const lockedQtys: Record<number, number> = { ...ops.supplierOrderedQty };
    const nextPlannedPreorder: Record<number, number> = { ...ops.plannedPreorderQty };
    const nextFreeExtra: Record<string, number> = { ...(ops.freeExtraByProduct || {}) };
    const updates: Array<Promise<void>> = [];
    let totalCombined = 0;
    for (const r of step1Rows) {
      const combined = Math.max(0, Math.round(r.closedTotal + r.freeExtraQty));
      lockedQtys[r.product.id] = combined;
      nextPlannedPreorder[r.product.id] = r.closedTotal;
      nextFreeExtra[String(r.product.id)] = r.freeExtraQty;
      totalCombined += combined;
      updates.push(persistBakeryOrderQty(r.product.id, combined));
    }
    await Promise.all(updates).catch(() => {});
    const nowIso = new Date().toISOString();
    const nextOps = saveFridayOps({
      ...ops,
      supplierOrderedQty: lockedQtys,
      plannedPreorderQty: nextPlannedPreorder,
      freeExtraByProduct: nextFreeExtra,
      bakeryOrderStatus: 'sent',
      bakerySentAt: nowIso,
      lastBakerySentAt: nowIso,
    });
    setOps(nextOps);
    await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
    showToast(`✓ חוברו ${totalCombined} יח׳ — הזמנת המאפייה ננעלה ומוכנה לשליחה`);
  };

  const handleMarkBakeryPickedUp = async () => {
    const nowIso = new Date().toISOString();
    const updates: Array<Promise<void>> = [];
    for (const r of step1Rows) {
      updates.push(persistBakeryOrderQty(r.product.id, r.finalOrderedQty));
    }
    await Promise.all(updates).catch(() => {});
    const nextOps = saveFridayOps({
      ...ops,
      bakeryOrderStatus: 'picked_up',
      bakeryPickedUpAt: nowIso,
    });
    setOps(nextOps);
    await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
    showToast('✓ סומן כנמשך מהמאפייה — המלאי, העלויות והרווח עודכנו אוטומטית');
  };

  const handleSaveBakeryQuickQty = async () => {
    const nextOps = saveFridayOps({
      ...ops,
      supplierOrderedQty: { ...ops.supplierOrderedQty, ...bakeryQuickQtyDraft },
    });
    setOps(nextOps);
    setBakeryQuickQtyOpen(false);
    await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
    showToast('✓ הכמויות עודכנו וסונכרנו מיד למלאי, לסיכום ולכספים');
  };

  const handleToggleBakeryWhatsappSent = async (forceIso?: string | null) => {
    const nextVal =
      forceIso !== undefined
        ? forceIso
        : ops.bakeryWhatsappSentAt
        ? null
        : new Date().toISOString();
    const nextOps = saveFridayOps({
      ...ops,
      bakeryWhatsappSentAt: nextVal,
    });
    setOps(nextOps);
    await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
  };

  const timeframeStyle = getFridayTimeframeStyle(fridayDate);
  const bakeryStatus = ops.bakeryOrderStatus || 'draft';
  const isBakeryLocked = bakeryStatus === 'sent' || bakeryStatus === 'picked_up';

  return (
    <div className={`max-w-3xl mx-auto space-y-3 pb-6 transition-colors ${timeframeStyle.containerCls}`}>
      {/* בחירת תאריך שישי מלאה (כפתור "חזור לשישי הקרוב" אחד בלבד בתוך FridaySelector, ללא כפילות "יום שישי") */}
      <div className="flex flex-wrap items-center justify-between gap-2 bg-white rounded-2xl border border-[#E8D5BE] px-3 py-2.5">
        <FridaySelector value={fridayDate} onChange={setFridayDate} />
        {timeframeStyle.bannerText && (
          <div className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl text-[11px] font-extrabold border ${timeframeStyle.bannerCls}`}>
            <span>📅 {timeframeStyle.bannerText}</span>
          </div>
        )}
      </div>

      {/* פס שלבים קומפקטי ונקי (מילה אחת לכל שלב — ללא חיתוך במובייל) */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] p-1 grid grid-cols-5 gap-1">
        {STEPS.map((s) => {
          const active = step === s.id;
          const done = step > s.id;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => setStep(s.id)}
              className={`py-2 px-1 rounded-xl text-center transition-colors ${
                active
                  ? 'bg-[#C85A17] text-white'
                  : done
                  ? 'bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                  : 'text-slate-600 hover:bg-[#FAF6F0]'
              }`}
            >
              <div className="text-[10px] font-extrabold tabular-nums leading-none">{s.id}</div>
              <div className="text-xs font-bold leading-tight mt-0.5">{s.short}</div>
            </button>
          );
        })}
      </div>

      {toast && (
        <div className="px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-extrabold flex items-center justify-between">
          <span>{toast}</span>
          <button type="button" onClick={() => setToast('')} className="opacity-80 hover:opacity-100">
            ✕
          </button>
        </div>
      )}

      {error && (
        <div className="px-3.5 py-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
          {error}
        </div>
      )}

      {/* ==================== שלב 1: בניית הזמנת רכש למאפייה + נעילה ומשיכה ==================== */}
      {step === 1 && isBakeryLocked && (
        <div className="space-y-3">
          {(() => {
            const lockedCatalogPool = allProducts.length > 0 ? allProducts : products;
            const lockedRows = [
              ...lockedCatalogPool
                .filter((p) => (Number(ops.supplierOrderedQty[p.id]) || 0) > 0)
                .map((p) => {
                  const qty = Math.max(0, Number(ops.supplierOrderedQty[p.id]) || 0);
                  return {
                    key: `prod-${p.id}`,
                    name: p.name,
                    unitCost: Number(p.cost_price) || 0,
                    qty,
                    cost: round2(qty * (Number(p.cost_price) || 0)),
                  };
                }),
              ...manualBakeryItems
                .filter((m) => (Number(m.qty) || 0) > 0)
                .map((m) => {
                  const qty = Math.max(0, Number(m.qty) || 0);
                  const unitCost = Math.max(0, Number(m.costPrice) || 0);
                  return {
                    key: m.id,
                    name: `${m.name} (ידני)`,
                    unitCost,
                    qty,
                    cost: round2(qty * unitCost),
                  };
                }),
            ];
            const totalUnits = lockedRows.reduce((s, r) => s + r.qty, 0);
            const totalCost = round2(lockedRows.reduce((s, r) => s + r.cost, 0));

            return (
              <div className="bg-white rounded-3xl border-2 border-emerald-300 overflow-hidden shadow-sm">
                <div className="px-4 py-3.5 bg-emerald-50/80 border-b border-emerald-200 flex flex-wrap items-center justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm sm:text-base font-extrabold text-emerald-950">
                        הזמנת מאפייה משוגרת (נעולה)
                      </span>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[11px] font-extrabold ${
                          bakeryStatus === 'picked_up'
                            ? 'bg-emerald-600 text-white'
                            : 'bg-amber-100 text-amber-950 border border-amber-300'
                        }`}
                      >
                        {bakeryStatus === 'picked_up' ? 'נמשך מהמאפייה ✓' : 'נעולה ונשלחה'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2 flex-wrap text-[11px] text-slate-600">
                      <span>{formatFridayLabel(fridayDate)}</span>
                      {ops.bakeryPickedUpAt && (
                        <span>
                          · נמשך ב-{new Date(ops.bakeryPickedUpAt).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleToggleBakeryWhatsappSent()}
                        className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${
                          ops.bakeryWhatsappSentAt
                            ? 'bg-emerald-100 border-emerald-300 text-emerald-900'
                            : 'bg-white border-slate-200 text-slate-500'
                        }`}
                      >
                        {ops.bakeryWhatsappSentAt
                          ? `נשלח בוואטסאפ ✓ ${new Date(ops.bakeryWhatsappSentAt).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}`
                          : 'סמן נשלח בוואטסאפ'}
                      </button>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 flex-wrap">
                    <ReportExportBar
                      title="הזמנת מאפייה משוגרת"
                      periodLabel={`תקופה: ${formatFridayLabel(fridayDate)}`}
                      filename={`bakery-order-${fridayDate}.csv`}
                      headers={['מוצר', 'כמות', 'עלות ליח׳ (₪)', 'סה״כ עלות (₪)']}
                      rows={lockedRows.map((r) => [r.name, r.qty, r.unitCost, r.cost])}
                      summaryRow={['סה״כ', totalUnits, '', totalCost]}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        void handleToggleBakeryWhatsappSent(new Date().toISOString());
                        openBakeryWhatsAppPreview();
                      }}
                      className="px-3 py-1.5 rounded-xl bg-[#25D366]/15 hover:bg-[#25D366]/25 border border-[#25D366]/40 text-emerald-900 text-xs font-extrabold"
                    >
                      וואטסאפ
                    </button>
                    <button
                      type="button"
                      onClick={() => setBakeryLedgerOpen(true)}
                      className="px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 text-xs font-extrabold"
                    >
                      🥖 כרטסת מאפייה
                    </button>
                    <button
                      type="button"
                      onClick={() => setBakeryEditWarnOpen(true)}
                      className="px-3 py-1.5 rounded-xl border border-[#E8D5BE] bg-white hover:bg-[#FAF6F0] text-slate-800 text-xs font-extrabold"
                    >
                      ערוך הזמנה
                    </button>
                  </div>
                </div>

                <div className="divide-y divide-[#F1E6D8] text-xs tabular-nums">
                  {lockedRows.length === 0 ? (
                    <div className="p-6 text-center text-slate-400">לא הוזנו כמויות בהזמנה זו.</div>
                  ) : (
                    lockedRows.map((r) => (
                      <div key={r.key} className="px-4 py-2.5 flex items-center justify-between gap-2">
                        <span className="font-extrabold text-slate-900">{r.name}</span>
                        <div className="flex items-center gap-4">
                          <span className="px-2.5 py-0.5 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] font-extrabold text-slate-900">
                            {r.qty} יח׳
                          </span>
                          <span className="font-bold text-slate-600 w-20 text-left">
                            {formatILS(r.cost)}
                          </span>
                        </div>
                      </div>
                    ))
                  )}
                </div>

                <div className="px-4 py-3 bg-[#FAF6F0] border-t border-[#E8D5BE] flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-extrabold text-slate-800 tabular-nums">
                    סה״כ: {totalUnits} יח׳ · עלות רכש {formatILS(totalCost)}
                  </div>
                  {bakeryStatus === 'sent' && (
                    <button
                      type="button"
                      onClick={() => void handleMarkBakeryPickedUp()}
                      className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold shadow-sm"
                    >
                      ✓ סמן כנמשך מהמאפייה (עדכן מלאי וכספים)
                    </button>
                  )}
                </div>
              </div>
            );
          })()}

          {/* מודאל אזהרה לפני עריכת הזמנה נעולה/נמשכה */}
          {bakeryEditWarnOpen && (
            <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-3">
              <div className="w-full max-w-md bg-white rounded-3xl border border-[#E8D5BE] p-5 space-y-4 shadow-xl">
                <div className="p-3 rounded-2xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-bold leading-relaxed">
                  ⚠️ ההזמנה כבר נעולה/נמשכה — שינוי ישפיע מיד על המלאי (`2 פתיחה`), העלויות והרווח הנקי (`5 סיכום` ו-`כספים`). כיצד תרצה להמשיך?
                </div>
                <div className="space-y-2">
                  <button
                    type="button"
                    onClick={() => {
                      const draft: Record<number, number> = {};
                      for (const p of products) {
                        draft[p.id] = Math.max(0, Number(ops.supplierOrderedQty[p.id]) || 0);
                      }
                      setBakeryQuickQtyDraft(draft);
                      setBakeryEditWarnOpen(false);
                      setBakeryQuickQtyOpen(true);
                    }}
                    className="w-full py-2.5 px-4 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white text-xs font-extrabold"
                  >
                    1. הוספת / הפחתת כמויות בלבד (נשאר נעול)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const nextOps = saveFridayOps({ ...ops, bakeryOrderStatus: 'draft' });
                      setOps(nextOps);
                      setBakeryEditWarnOpen(false);
                      showToast('ההזמנה נפתחה מחדש למצב הכנה');
                    }}
                    className="w-full py-2.5 px-4 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-950 text-xs font-extrabold"
                  >
                    2. פתח מחדש למצב הכנת הזמנה
                  </button>
                  <button
                    type="button"
                    onClick={() => setBakeryEditWarnOpen(false)}
                    className="w-full py-2 rounded-xl border border-[#E8D5BE] text-slate-600 text-xs font-bold"
                  >
                    ביטול
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* מודאל קומפקטי להוספת/הפחתת כמויות בלבד */}
          {bakeryQuickQtyOpen && (
            <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-3">
              <div className="w-full max-w-md bg-white rounded-3xl border border-[#E8D5BE] p-4 space-y-3 shadow-xl max-h-[85vh] flex flex-col">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-extrabold text-slate-900">הוספת / הפחתת כמויות בהזמנת המאפייה</h4>
                  <button
                    type="button"
                    onClick={() => setBakeryQuickQtyOpen(false)}
                    className="text-slate-500 font-bold px-2"
                  >
                    ✕
                  </button>
                </div>
                <div className="overflow-y-auto divide-y divide-[#F1E6D8] flex-1">
                  {products.map((p) => {
                      const q = bakeryQuickQtyDraft[p.id] ?? 0;
                      return (
                        <div key={p.id} className="py-2 flex items-center justify-between gap-2 text-xs">
                          <span className="font-bold text-slate-800">{p.name}</span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                setBakeryQuickQtyDraft((prev) => ({
                                  ...prev,
                                  [p.id]: Math.max(0, (prev[p.id] ?? 0) - 1),
                                }))
                              }
                              className="w-8 h-8 rounded-lg bg-slate-100 hover:bg-slate-200 font-extrabold"
                            >
                              -
                            </button>
                            <span className="w-10 text-center font-extrabold tabular-nums">{q}</span>
                            <button
                              type="button"
                              onClick={() =>
                                setBakeryQuickQtyDraft((prev) => ({
                                  ...prev,
                                  [p.id]: (prev[p.id] ?? 0) + 1,
                                }))
                              }
                              className="w-8 h-8 rounded-lg bg-[#1E242B] text-white font-extrabold"
                            >
                              +
                            </button>
                          </div>
                        </div>
                      );
                    })}
                </div>
                <button
                  type="button"
                  onClick={() => void handleSaveBakeryQuickQty()}
                  className="w-full py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold"
                >
                  שמור ועדכן מלאי וכספים
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {step === 1 && !isBakeryLocked && (
        <div className="space-y-3">
          {/* כפתור נעילה ושליחה למאפייה */}
          <div className="bg-white rounded-2xl border border-[#E8D5BE] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="space-y-0.5">
              <div className="text-xs font-bold text-slate-600">
                סטטוס הזמנת מאפייה: <strong className="text-slate-900">בהכנה (טיוטה)</strong>
              </div>
              <div className="text-[11px] font-extrabold text-[#9A3412] tabular-nums">
                נמשך {activeSupplierFooter.totalPulledUnits} + תוספת {activeSupplierFooter.totalFreeExtraUnits} = סה״כ {activeSupplierFooter.totalUnits} יח׳
              </div>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => setBakeryLedgerOpen(true)}
                className="px-3 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 text-xs font-extrabold"
              >
                🥖 כרטסת מאפייה
              </button>
              <button
                type="button"
                onClick={() => void handleLockAndSendBakeryOrder()}
                className="px-3.5 py-2 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white text-xs font-extrabold"
              >
                🔒 חבר כמויות ונעל לשליחה למאפייה
              </button>
            </div>
          </div>
          {/* סרגל פעולה קומפקטי באייקונים + בורר משיכה לפי 4 קטגוריות */}
          <div className="sticky top-0 z-20 bg-[#FAF6F0]/95 backdrop-blur-sm py-1.5 -mx-1 px-1 space-y-2">
            <div className="flex items-center justify-between gap-2 bg-white rounded-2xl border border-[#E8D5BE] px-2.5 py-2 shadow-sm">
              <button
                type="button"
                disabled={savingCloud}
                onClick={() => void handleSaveCurrentToCloud('✓ ההזמנה והמלאי נשמרו בענן')}
                className="h-9 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5 shadow-sm whitespace-nowrap"
              >
                <Save className="w-3.5 h-3.5 shrink-0" />
                <span>{savingCloud ? 'שומר...' : 'שמור'}</span>
              </button>

              <div className="flex items-center gap-1.5 relative">
                <IconTooltipButton
                  icon={<Plus className="w-4 h-4 text-[#C85A17]" />}
                  tooltip="הוסף מוצר מהמחירון / ידני"
                  size="md"
                  onClick={() => {
                    setAddBakeryItemMode('catalog');
                    setAddBakeryItemOpen(true);
                  }}
                />
                <IconTooltipButton
                  icon={<Send className="w-4 h-4 text-[#16A34A]" />}
                  tooltip="שלח הזמנת מאפייה בוואטסאפ"
                  variant="success"
                  size="md"
                  onClick={openBakeryWhatsAppPreview}
                />
                <IconTooltipButton
                  icon={<Printer className="w-4 h-4" />}
                  tooltip="הדפסת הזמנת מאפייה"
                  size="md"
                  onClick={() => {
                    const printRows = [
                      ...step1Rows
                        .filter((r) => r.finalOrderedQty > 0)
                        .map((r) => [
                          r.product.name,
                          r.finalOrderedQty,
                          r.product.cost_price,
                          round2(r.finalOrderedQty * r.product.cost_price),
                        ]),
                      ...manualBakeryItems
                        .filter((m) => (Number(m.qty) || 0) > 0)
                        .map((m) => [
                          `${m.name} (ידני)`,
                          m.qty,
                          m.costPrice,
                          round2(m.qty * m.costPrice),
                        ]),
                    ];
                    printHtmlReport({
                      title: 'הזמנת רכש למאפייה',
                      periodLabel: `תקופה: ${formatFridayLabel(fridayDate)}`,
                      headers: ['מוצר', 'כמות', 'עלות ליח׳ (₪)', 'סה״כ (₪)'],
                      rows: printRows,
                      summaryRow: [
                        'סה״כ',
                        activeSupplierFooter.totalUnits,
                        '',
                        activeSupplierFooter.totalCost,
                      ],
                    });
                  }}
                />
                <IconTooltipButton
                  icon={<MoreVertical className="w-4 h-4" />}
                  tooltip="פעולות נוספות (איפוס כמויות)"
                  size="md"
                  onClick={() => setStep1MenuOpen((v) => !v)}
                />
                {step1MenuOpen && (
                  <div className="absolute left-0 top-11 z-40 w-52 bg-white rounded-2xl border border-[#E8D5BE] shadow-xl p-1.5 space-y-1">
                    <button
                      type="button"
                      onClick={() => {
                        setStep1MenuOpen(false);
                        handleClearPulledQuantities();
                      }}
                      className="w-full px-3 py-2 rounded-xl text-right text-xs font-bold text-red-600 hover:bg-red-50 flex items-center gap-2"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>איפוס / נקה כמויות משוכות</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setStep1MenuOpen(false);
                        setPullDraftSources({ ...loadedSources });
                        setPullMode('replace');
                        setPullDataModalOpen(true);
                      }}
                      className="w-full px-3 py-2 rounded-xl text-right text-xs font-bold text-slate-700 hover:bg-[#FAF6F0] flex items-center gap-2"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      <span>משיכת נתונים מתקדמת</span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* בורר משיכה לפי 4 קטגוריות עם מספר יחידות מסונן לשישי זה */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
              {(
                [
                  { key: 'subsidized' as LoadOrderSourceKey, label: 'קבועות מתחדשות' },
                  { key: 'giat' as LoadOrderSourceKey, label: 'הזמנות ספק' },
                  { key: 'preorder' as LoadOrderSourceKey, label: 'הזמנות לקוחות' },
                  { key: 'special' as LoadOrderSourceKey, label: 'הזמנות מיוחדות' },
                ] as const
              ).map(({ key, label }) => {
                const checked = loadedSources[key];
                const unitsCount = orderSourcesData.counts[key]?.units || 0;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      const nextSources = { ...loadedSources, [key]: !checked };
                      setLoadedSources(nextSources);
                      // מאפס דריסות ישנות כך ש-finalOrderedQty ישקף 1:1 את הקטגוריות המסומנות
                      setOps(saveFridayOps({ ...ops, supplierOrderedQty: {} }));
                    }}
                    className={`px-2.5 py-2 rounded-xl border text-right transition-colors flex items-center justify-between gap-1.5 text-[11px] font-extrabold ${
                      checked
                        ? 'bg-[#1E242B] text-white border-[#1E242B]'
                        : 'bg-white text-slate-700 border-[#E8D5BE] hover:bg-[#FFF7ED]'
                    }`}
                  >
                    <span className="truncate">{checked ? '✓ ' : ''}{label}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded-md text-[10px] tabular-nums shrink-0 ${
                        checked ? 'bg-white/20 text-amber-200' : 'bg-[#FAF6F0] text-slate-600'
                      }`}
                    >
                      {unitsCount} יח׳
                    </span>
                  </button>
                );
              })}
            </div>
            {/* שורת סיכום קומפקטית של סך היחידות שנמשכו מהקטגוריות המסומנות */}
            {(() => {
              const allKeys: LoadOrderSourceKey[] = ['subsidized', 'giat', 'preorder', 'special'];
              const totalPulledUnits = allKeys.reduce(
                (sum, k) => sum + (loadedSources[k] ? orderSourcesData.counts[k]?.units || 0 : 0),
                0
              );
              const totalWeekUnits = allKeys.reduce(
                (sum, k) => sum + (orderSourcesData.counts[k]?.units || 0),
                0
              );
              return (
                <div className="flex items-center justify-between px-1 pt-0.5 text-xs font-extrabold text-slate-800 tabular-nums">
                  <span>סה״כ נמשך להזמנה: {totalPulledUnits} יח׳</span>
                  {totalWeekUnits > 0 && totalPulledUnits !== totalWeekUnits && (
                    <span className="text-[11px] font-semibold text-slate-500">
                      מתוך {totalWeekUnits} יח׳ בהזמנות השישי
                    </span>
                  )}
                </div>
              );
            })()}
          </div>

          <div className="flex items-center justify-between gap-2 px-1">
            <div>
              <div className="text-sm font-extrabold text-slate-900">הזמנת רכש למאפייה ומלאי נכנס</div>
              <div className="text-[11px] text-slate-500">
                מלאי נכנס = מלאי משבוע שעבר + כמות היום מהמאפייה
              </div>
            </div>
            <button
              type="button"
              onClick={() => setProfitModalOpen(true)}
              className="px-2.5 py-1.5 rounded-xl bg-white border border-[#E8D5BE] hover:bg-[#FAF6F0] text-slate-700 text-[11px] font-extrabold inline-flex items-center gap-1 shrink-0"
            >
              <BarChart3 className="w-3.5 h-3.5 text-[#C85A17]" />
              <span>רווחים %</span>
            </button>
          </div>

          {/* טבלת מוצרים דקה וקומפקטית (שורה אחת לכל מוצר) */}
          {loading ? (
            <div className="py-8 text-center text-xs text-slate-500">טוען מוצרים...</div>
          ) : (
            <div
              className="bg-white rounded-2xl border border-[#E8D5BE] overflow-hidden"
              style={{ overflowAnchor: 'none' }}
            >
              <div className="overflow-x-auto">
                <table className="w-full text-right text-xs">
                  <thead className="bg-[#FAF6F0] border-b border-[#E8D5BE] text-[11px] font-bold text-slate-600">
                    <tr>
                      <th className="py-2.5 px-3">מוצר</th>
                      <th className="py-2.5 px-2 text-center">שבוע שעבר</th>
                      <th className="py-2.5 px-2 text-center">תוספת חופשית</th>
                      <th className="py-2.5 px-2 text-left">הפרש (%)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F1E6D8]">
                    {activeSupplierRows.map((r) => {
                      const diffLabel =
                        r.diffPct !== null
                          ? `${r.diffUnits > 0 ? '+' : ''}${r.diffUnits} (${r.diffPct > 0 ? '+' : ''}${r.diffPct}%)`
                          : r.finalOrderedQty > 0
                          ? 'חדש'
                          : '—';
                      const diffCls =
                        r.diffPct !== null
                          ? r.diffUnits > 0
                            ? 'text-emerald-700 font-extrabold'
                            : r.diffUnits < 0
                            ? 'text-red-600 font-extrabold'
                            : 'text-slate-400'
                          : 'text-slate-400';

                      const prevDisplayVal = r.prevOrderedQty;
                      const isExpanded = expandedBreakdownProdId === r.product.id;

                      return (
                        <React.Fragment key={r.product.id}>
                        <tr className="hover:bg-[#FFFBF5]">
                          <td className="py-2 px-3">
                            <div className="font-bold text-sm text-slate-900 leading-tight flex items-center gap-1.5 flex-wrap">
                              <span>{r.product.name}</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedNoteProdId(expandedNoteProdId === r.product.id ? null : r.product.id)
                                }
                                className={`w-6 h-6 rounded-lg border inline-flex items-center justify-center ${
                                  (ops.productNotes || {})[r.product.id]?.trim()
                                    ? 'bg-amber-100 border-amber-300 text-amber-800'
                                    : 'bg-white border-[#E8D5BE] text-slate-400'
                                }`}
                                title="הערה למוצר"
                                aria-label={`הערה למוצר ${r.product.name}`}
                              >
                                <StickyNote className="w-3.5 h-3.5" />
                              </button>
                              {r.frozenPulled > 0 && (
                                <span
                                  className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-900 text-[10px] font-extrabold tabular-nums"
                                  title="מלאי משבוע שעבר"
                                >
                                  +{r.frozenPulled} משבוע שעבר
                                </span>
                              )}
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5">
                              <span
                                className={`px-2 py-0.5 rounded-md text-[11px] font-black tabular-nums ${
                                  r.finalOrderedQty > 0
                                    ? 'bg-[#1E242B] text-white'
                                    : 'bg-slate-100 text-slate-500'
                                }`}
                              >
                                סה״כ למאפייה: {r.finalOrderedQty}
                              </span>
                              {r.closedTotal > 0 && (
                                <span className="text-xs font-semibold text-slate-600 leading-snug">
                                  <span className="font-extrabold text-slate-800">נמשך: {r.closedTotal}</span>
                                  {r.pulledBreakdown.length > 0 && (
                                    <span className="text-slate-500">
                                      {' '}({r.pulledBreakdown.map((b) => `${b.label} ×${b.qty}`).join(', ')})
                                    </span>
                                  )}
                                </span>
                              )}
                            </div>
                            <div className="text-[10px] text-slate-500 tabular-nums flex flex-wrap items-center gap-2 mt-0.5">
                              <span>נכנס: {r.incomingStock}</span>
                              <span>· מוזמן: {r.closedTotal}</span>
                              <span className="font-bold text-emerald-700">נותר: {r.autoRemaining}</span>
                              <label className="inline-flex items-center gap-1">
                                <span className="text-sky-800 font-bold">מלאי משבוע שעבר:</span>
                                <input
                                  type="number"
                                  inputMode="numeric"
                                  min="0"
                                  dir="ltr"
                                  value={r.frozenPulled > 0 ? r.frozenPulled : ''}
                                  placeholder="0"
                                  onFocus={(e) => e.currentTarget.select()}
                                  onChange={(e) => {
                                    const cleaned = e.target.value.replace(/^0+(?=\d)/, '');
                                    updatePrevStockQty(r.product.id, Math.max(0, Number(cleaned) || 0));
                                  }}
                                  className="w-11 px-1 py-0.5 rounded border border-sky-300 bg-sky-50/50 text-center text-[10px] font-extrabold text-sky-950"
                                />
                              </label>
                            </div>
                            {r.prevInsight && (
                              <div
                                className={`mt-1 inline-block px-2 py-0.5 rounded-md text-[10px] font-extrabold ${
                                  r.prevInsightTone === 'up'
                                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                    : r.prevInsightTone === 'down'
                                    ? 'bg-amber-50 text-amber-900 border border-amber-200'
                                    : 'bg-slate-100 text-slate-600'
                                }`}
                              >
                                💡 {r.prevInsight}
                              </div>
                            )}
                            {expandedNoteProdId === r.product.id && (
                              <div className="mt-1.5">
                                <input
                                  type="text"
                                  value={(ops.productNotes || {})[r.product.id] || ''}
                                  onChange={(e) => updateProductNote(r.product.id, e.target.value)}
                                  placeholder="הערה למשל: ארוז בנפרד"
                                  className="w-full max-w-xs px-2.5 py-1.5 rounded-lg border border-amber-300 bg-amber-50/70 text-[11px]"
                                />
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-2 text-center font-bold text-slate-600 tabular-nums align-top">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedBreakdownProdId(isExpanded ? null : r.product.id)
                              }
                              className="inline-flex items-center justify-center gap-0.5 px-2 py-1 rounded-lg hover:bg-[#FAF6F0] border border-transparent hover:border-[#E8D5BE] transition-colors"
                              title="לחץ לפירוק רכיבי שבוע שעבר"
                            >
                              <span className={prevDisplayVal > 0 ? 'text-slate-900 font-extrabold' : 'text-slate-400'}>
                                {prevDisplayVal > 0 ? prevDisplayVal : '—'}
                              </span>
                              {isExpanded ? (
                                <ChevronUp className="w-3 h-3 text-[#C85A17]" />
                              ) : (
                                <ChevronDown className="w-3 h-3 text-slate-400" />
                              )}
                            </button>
                            {r.prevBreakdownParts.length > 0 && (
                              <div className="mt-0.5 text-[10px] font-semibold text-slate-500 leading-tight max-w-[160px] mx-auto">
                                {r.prevBreakdownParts.map((part) => `${part.label} ×${part.qty}`).join(' · ')}
                              </div>
                            )}
                          </td>
                          <td className="py-2 px-2">
                            <div className="flex items-center justify-center gap-1">
                              <button
                                type="button"
                                onClick={() =>
                                  updateFreeExtraQty(
                                    r.product.id,
                                    r.closedTotal,
                                    Math.max(0, r.freeExtraQty - 1)
                                  )
                                }
                                className="w-7 h-7 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center"
                                aria-label={`הפחת תוספת חופשית ל-${r.product.name}`}
                              >
                                <Minus className="w-3 h-3" />
                              </button>
                              <input
                                type="number"
                                inputMode="numeric"
                                min="0"
                                dir="ltr"
                                value={r.freeExtraQty > 0 ? r.freeExtraQty : ''}
                                placeholder="0"
                                onFocus={(e) => e.currentTarget.select()}
                                onChange={(e) => {
                                  const cleaned = e.target.value.replace(/^0+(?=\d)/, '');
                                  updateFreeExtraQty(
                                    r.product.id,
                                    r.closedTotal,
                                    Math.max(0, Number(cleaned) || 0)
                                  );
                                }}
                                className="w-11 h-7 text-center rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-extrabold tabular-nums"
                              />
                              <button
                                type="button"
                                onClick={() =>
                                  updateFreeExtraQty(
                                    r.product.id,
                                    r.closedTotal,
                                    r.freeExtraQty + 1
                                  )
                                }
                                className="w-7 h-7 rounded-lg bg-[#C85A17] text-white flex items-center justify-center"
                                aria-label={`הוסף תוספת חופשית ל-${r.product.name}`}
                              >
                                <Plus className="w-3 h-3" />
                              </button>
                            </div>
                          </td>
                          <td className={`py-2 px-2 text-left tabular-nums text-[11px] whitespace-nowrap ${diffCls}`}>
                            {diffLabel}
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr className="bg-[#FDFBF7]">
                            <td colSpan={4} className="px-3 py-2.5 border-t border-dashed border-[#E8D5BE]">
                              <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5 text-center tabular-nums">
                                {(
                                  [
                                    { key: 'prevStock' as BreakdownComponentKey, label: 'מלאי משבוע שעבר', val: r.prevStock, cls: 'bg-sky-50 border-sky-200 text-sky-950' },
                                    { key: 'prevPreorder' as BreakdownComponentKey, label: 'הזמנות מוקדמות שבוע שעבר', val: r.prevPreorder, cls: 'bg-teal-50 border-teal-200 text-teal-950' },
                                    { key: 'prevRecurring' as BreakdownComponentKey, label: 'הזמנות קבועות שבוע שעבר', val: r.prevRecurring, cls: 'bg-indigo-50 border-indigo-200 text-indigo-950' },
                                    { key: 'prevYair' as BreakdownComponentKey, label: 'הזמנות יאיר שרפי', val: r.prevYair, cls: 'bg-purple-50 border-purple-200 text-purple-950' },
                                    { key: 'prevGiat' as BreakdownComponentKey, label: 'הזמנות נחמה גיאת', val: r.prevGiat, cls: 'bg-amber-50 border-amber-200 text-amber-950' },
                                    { key: 'prevRetail' as BreakdownComponentKey, label: 'כמות סחורה למזדמנים', val: r.prevRetail, cls: 'bg-emerald-50 border-emerald-200 text-emerald-950' },
                                  ]
                                ).map((item) => {
                                  const isOn = activeComponents[item.key];
                                  return (
                                    <button
                                      key={item.key}
                                      type="button"
                                      onClick={() =>
                                        setActiveComponents((prev) => ({ ...prev, [item.key]: !prev[item.key] }))
                                      }
                                      className={`p-2 rounded-xl border transition-all ${
                                        isOn ? item.cls : 'bg-slate-100 border-slate-200 text-slate-400 opacity-55 line-through'
                                      }`}
                                    >
                                      <div className="text-[10px] font-bold">{item.label}</div>
                                      <div className="text-sm font-black">{item.val}</div>
                                    </button>
                                  );
                                })}
                              </div>
                            </td>
                          </tr>
                        )}
                        </React.Fragment>
                      );
                    })}
                    {manualBakeryItems.map((m) => (
                      <tr key={m.id} className="bg-amber-50/40 hover:bg-amber-50/70">
                        <td className="py-2 px-3">
                          <div className="font-bold text-sm text-slate-900 flex items-center gap-1.5 flex-wrap">
                            <span>{m.name}</span>
                            <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-extrabold">
                              ידני
                            </span>
                            <button
                              type="button"
                              onClick={() => removeManualBakeryItem(m.id)}
                              className="w-6 h-6 rounded-lg border border-red-200 bg-white text-red-500 hover:bg-red-50 inline-flex items-center justify-center"
                              title="הסר מוצר ידני"
                              aria-label={`הסר ${m.name}`}
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                          <div className="mt-0.5 text-[11px] font-semibold text-slate-500 tabular-nums">
                            עלות ליח׳: {formatILS(m.costPrice)} · סה״כ: {formatILS(round2(m.qty * m.costPrice))}
                          </div>
                        </td>
                        <td className="py-2 px-2 text-center text-slate-400">—</td>
                        <td className="py-2 px-2">
                          <div className="flex items-center justify-center gap-1">
                            <button
                              type="button"
                              onClick={() => updateManualBakeryItemQty(m.id, Math.max(0, m.qty - 1))}
                              className="w-7 h-7 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <input
                              type="number"
                              inputMode="numeric"
                              min="0"
                              dir="ltr"
                              value={m.qty > 0 ? m.qty : ''}
                              placeholder="0"
                              onFocus={(e) => e.currentTarget.select()}
                              onChange={(e) => {
                                const cleaned = e.target.value.replace(/^0+(?=\d)/, '');
                                updateManualBakeryItemQty(m.id, Math.max(0, Number(cleaned) || 0));
                              }}
                              className="w-11 h-7 text-center rounded-lg border border-[#E8D5BE] bg-white text-xs font-extrabold tabular-nums"
                            />
                            <button
                              type="button"
                              onClick={() => updateManualBakeryItemQty(m.id, m.qty + 1)}
                              className="w-7 h-7 rounded-lg bg-[#C85A17] text-white flex items-center justify-center"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>
                        </td>
                        <td className="py-2 px-2 text-left text-[11px] text-slate-400">חדש</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* מודאל הוספת מוצר מהמחירון (כולל מוסתרים) או מוצר ידני חד-פעמי */}
          {addBakeryItemOpen && (
            <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-3">
              <div className="w-full max-w-sm bg-white rounded-3xl border border-[#E8D5BE] p-4 space-y-3 shadow-xl">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-extrabold text-slate-900">הוסף מוצר להזמנת המאפייה</h4>
                  <button
                    type="button"
                    onClick={() => setAddBakeryItemOpen(false)}
                    className="text-slate-500 font-bold px-2"
                  >
                    ✕
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-1.5 bg-[#FAF6F0] p-1 rounded-xl border border-[#E8D5BE]">
                  <button
                    type="button"
                    onClick={() => setAddBakeryItemMode('catalog')}
                    className={`py-1.5 rounded-lg text-xs font-extrabold transition-colors ${
                      addBakeryItemMode === 'catalog'
                        ? 'bg-[#1E242B] text-white'
                        : 'text-slate-600 hover:bg-white'
                    }`}
                  >
                    מהמחירון
                  </button>
                  <button
                    type="button"
                    onClick={() => setAddBakeryItemMode('manual')}
                    className={`py-1.5 rounded-lg text-xs font-extrabold transition-colors ${
                      addBakeryItemMode === 'manual'
                        ? 'bg-[#1E242B] text-white'
                        : 'text-slate-600 hover:bg-white'
                    }`}
                  >
                    מוצר ידני חד-פעמי
                  </button>
                </div>

                {addBakeryItemMode === 'catalog' ? (
                  <div className="space-y-2.5 text-xs">
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">בחר מוצר (כולל מוסתרים/מיוחדים)</label>
                      <select
                        value={addCatalogProdId}
                        onChange={(e) => setAddCatalogProdId(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] font-bold text-slate-900"
                      >
                        <option value="">-- בחר מוצר מהמחירון --</option>
                        {(allProducts.length > 0 ? allProducts : products).map((p) => (
                          <option key={p.id} value={String(p.id)}>
                            {p.name} {p.is_active ? '' : '(מוסתר)'} — עלות {formatILS(p.cost_price)}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">כמות להוספה</label>
                      <input
                        type="number"
                        inputMode="numeric"
                        min="1"
                        dir="ltr"
                        value={addCatalogQty}
                        onChange={(e) => setAddCatalogQty(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] font-extrabold text-center"
                      />
                    </div>
                    <button
                      type="button"
                      disabled={!addCatalogProdId || Number(addCatalogQty) <= 0}
                      onClick={handleAddCatalogBakeryItem}
                      className="w-full py-2.5 rounded-xl bg-[#C85A17] hover:bg-[#b24d12] disabled:opacity-50 text-white text-xs font-extrabold"
                    >
                      הוסף להזמנת המאפייה
                    </button>
                  </div>
                ) : (
                  <div className="space-y-2.5 text-xs">
                    <div>
                      <label className="block font-bold text-slate-700 mb-1">שם המוצר</label>
                      <input
                        type="text"
                        value={addManualName}
                        onChange={(e) => setAddManualName(e.target.value)}
                        placeholder="למשל: זלביה מיוחדת / מאפה חד-פעמי"
                        className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] font-bold"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">כמות</label>
                        <input
                          type="number"
                          inputMode="numeric"
                          min="1"
                          dir="ltr"
                          value={addManualQty}
                          onChange={(e) => setAddManualQty(e.target.value)}
                          className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] font-extrabold text-center"
                        />
                      </div>
                      <div>
                        <label className="block font-bold text-slate-700 mb-1">עלות ליחידה (₪)</label>
                        <input
                          type="number"
                          inputMode="decimal"
                          min="0"
                          step="0.5"
                          dir="ltr"
                          value={addManualCost}
                          onChange={(e) => setAddManualCost(e.target.value)}
                          placeholder="0"
                          className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] font-extrabold text-center"
                        />
                      </div>
                    </div>
                    <button
                      type="button"
                      disabled={!addManualName.trim() || Number(addManualQty) <= 0}
                      onClick={handleAddManualBakeryItem}
                      className="w-full py-2.5 rounded-xl bg-[#C85A17] hover:bg-[#b24d12] disabled:opacity-50 text-white text-xs font-extrabold"
                    >
                      הוסף מוצר ידני להזמנה
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* סרגל סיכום קבוע מעל סרגל הניווט התחתון (לעולם לא חוסם את לשונית "עוד") */}
          <div className="sticky bottom-24 md:bottom-2 z-20 bg-[#1E242B] text-white rounded-2xl px-3.5 py-2.5 shadow-lg space-y-2 mb-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
              <div className="flex items-center gap-2.5">
                <span>
                  פריטים: <strong className="text-amber-300">{activeSupplierFooter.totalUnits}</strong>
                </span>
                <span>·</span>
                <span>
                  עלות: <strong className="text-white">{formatILS(activeSupplierFooter.totalCost)}</strong>
                </span>
              </div>
              {activeSupplierFooter.totalDiffPct !== null && (
                <span
                  className={`font-extrabold ${
                    activeSupplierFooter.totalDiffPct >= 0 ? 'text-emerald-400' : 'text-orange-300'
                  }`}
                >
                  {activeSupplierFooter.totalDiffPct >= 0 ? '+' : ''}
                  {activeSupplierFooter.totalDiffPct}% משבוע שעבר
                </span>
              )}
            </div>

            <div className="grid grid-cols-3 gap-1.5">
              <button
                type="button"
                onClick={() => setProfitModalOpen(true)}
                className="py-2 px-2 rounded-xl bg-white/10 hover:bg-white/15 text-amber-200 text-xs font-extrabold inline-flex items-center justify-center gap-1"
              >
                <BarChart3 className="w-3.5 h-3.5 shrink-0" />
                <span>רווחים %</span>
              </button>
              <button
                type="button"
                disabled={savingCloud}
                onClick={() => void handleSaveCurrentToCloud('✓ ההזמנה נשמרה בענן כהיסטוריה לשבוע הבא')}
                className="py-2 px-2 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-60 text-white text-xs font-extrabold inline-flex items-center justify-center gap-1"
              >
                <Save className="w-3.5 h-3.5 shrink-0" />
                <span>{savingCloud ? 'שומר...' : 'שמור'}</span>
              </button>
              <button
                type="button"
                onClick={openBakeryWhatsAppPreview}
                className="py-2 px-2 rounded-xl bg-[#25D366] hover:bg-[#1EB958] text-white text-xs font-extrabold inline-flex items-center justify-center gap-1"
              >
                <Send className="w-3.5 h-3.5 shrink-0" />
                <span>וואטסאפ</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ==================== שלב 2: פתיחת קופה + פאוץ׳ מטבעות משישי קודם ==================== */}
      {step === 2 && (
        <div className="space-y-3">
          <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2">
              <Coins className="w-4 h-4 text-amber-600 shrink-0" />
              <div>
                <div className="font-extrabold text-slate-900">
                  יתרת פתיחה נוכחית: <span className="text-[#C85A17] tabular-nums">{formatILS(register.openingTotal)}</span>
                </div>
                {prevCoinPouch.total > 0 ? (
                  <div className="text-[11px] text-slate-500 tabular-nums">
                    פאוץ׳ מטבעות משישי קודם ({prevCoinPouch.date}): {formatILS(prevCoinPouch.total)}
                  </div>
                ) : (
                  <div className="text-[11px] text-slate-400">אין היסטוריית פאוץ׳ מטבעות משישי קודם</div>
                )}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={fillMaxCoinPouch}
                className="px-3 py-2 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white font-extrabold text-xs shadow-sm inline-flex items-center gap-1.5"
              >
                <Coins className="w-3.5 h-3.5" />
                <span>מלא פאוץ׳ מטבעות (מקסימום)</span>
              </button>
              <button
                type="button"
                onClick={() => resetCashCounts('opening')}
                className="px-2.5 py-2 rounded-xl bg-white border border-[#E8D5BE] text-slate-600 font-extrabold text-xs inline-flex items-center gap-1"
              >
                <RotateCcw className="w-3 h-3" />
                <span>אפס/נקה</span>
              </button>
              {prevCoinPouch.total > 0 && (
                <button
                  type="button"
                  onClick={loadPreviousCoinPouch}
                  className="px-3 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 font-extrabold text-xs"
                >
                  טען משישי קודם
                </button>
              )}
            </div>
          </div>

          <CashPouchWidget
            stage="opening"
            counts={register.openingCounts}
            manualTotal={register.openingManualTotal}
            notes={register.openingNotes || ''}
            coinPouchSlots={coinPouchSlots}
            onChangeCountsAndManual={(nextCounts, nextManualTotal) => {
              setRegister(
                saveFridayCashRegister({
                  ...register,
                  coinPouchSlots,
                  openingCounts: nextCounts,
                  openingManualTotal: nextManualTotal,
                })
              );
            }}
            onChangeNotes={(nextNotes) => {
              setRegister(saveFridayCashRegister({ ...register, openingNotes: nextNotes }));
            }}
            onChangeSlots={(nextSlots) => {
              setCoinPouchSlots(nextSlots);
              saveCoinPouchSlots(nextSlots);
              setRegister(saveFridayCashRegister({ ...register, coinPouchSlots: nextSlots }));
            }}
            onResetStage={() => resetCashCounts('opening')}
          />
          <div className="flex justify-end">
            <button
              type="button"
              disabled={savingCloud}
              onClick={() => requestSaveCashStage('opening', false)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-extrabold"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingCloud ? 'שומר...' : 'שמור פתיחת קופה'}</span>
            </button>
          </div>
        </div>
      )}

      {/* ==================== שלב 3: סגירה, התאמת קופה (צפי מול ספירה בפועל) ותקבולים ==================== */}
      {step === 3 && (
        <div className="space-y-3">
          {/* כרטיס התאמת קופה אוטומטית: יתרת פתיחה + מכירות מזומן בלבד = צפי בקופה מול ספירה בפועל */}
          <div className="bg-[#1E242B] text-white rounded-2xl p-4 space-y-2.5 text-xs tabular-nums">
            <div className="flex items-center justify-between gap-2">
              <span className="font-extrabold text-amber-200">התאמת סגירת קופה (מזומן בלבד)</span>
              {register.isClosed && (
                <span className="px-2 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-200 text-[10px] font-extrabold inline-flex items-center gap-1">
                  <Lock className="w-3 h-3" />
                  <span>קופה סגורה</span>
                </span>
              )}
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="p-2 rounded-xl bg-white/10">
                <div className="text-[10px] text-slate-300">יתרת פתיחה</div>
                <div className="font-extrabold text-sm">{formatILS(register.openingTotal)}</div>
              </div>
              <div className="p-2 rounded-xl bg-white/10">
                <div className="text-[10px] text-slate-300">+ מכירות מזומן</div>
                <div className="font-extrabold text-sm text-emerald-300">{formatILS(cashSalesFromOrders)}</div>
              </div>
              <div className="p-2 rounded-xl bg-white/10">
                <div className="text-[10px] text-slate-300">= צפי בקופה</div>
                <div className="font-extrabold text-sm text-amber-200">{formatILS(expectedCashInDrawer)}</div>
              </div>
              <div className="p-2 rounded-xl bg-white/10">
                <div className="text-[10px] text-slate-300">פער (ספירה מול צפי)</div>
                <div
                  className={`font-extrabold text-sm ${
                    Math.abs(cashDrawerVariance) < 0.01
                      ? 'text-emerald-300'
                      : cashDrawerVariance > 0
                      ? 'text-sky-300'
                      : 'text-red-300'
                  }`}
                >
                  {cashDrawerVariance > 0 ? '+' : ''}
                  {formatILS(cashDrawerVariance)}
                  {Math.abs(cashDrawerVariance) < 0.01 ? ' ✓' : cashDrawerVariance > 0 ? ' (עודף)' : ' (חוסר)'}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-white/10">
              <span>
                מזומן נטו (סגירה − פתיחה): <strong className="text-emerald-400">{formatILS(netCashRevenue)}</strong>
              </span>
              <span>
                סה״כ פדיון יומי (כולל דיגיטל): <strong className="text-amber-300">{formatILS(dailyTotalRevenue)}</strong>
              </span>
            </div>
          </div>

          {/* ספירת מזומן בסגירה: פאוץ׳ מטבעות + מעטפת שטרות + התאמה ידנית */}
          <CashPouchWidget
            stage="closing"
            counts={register.closingCounts}
            manualTotal={register.closingManualTotal}
            notes={register.closingNotes || ''}
            coinPouchSlots={coinPouchSlots}
            onChangeCountsAndManual={(nextCounts, nextManualTotal) => {
              setRegister(
                saveFridayCashRegister({
                  ...register,
                  coinPouchSlots,
                  closingCounts: nextCounts,
                  closingManualTotal: nextManualTotal,
                })
              );
            }}
            onChangeNotes={(nextNotes) => {
              setRegister(saveFridayCashRegister({ ...register, closingNotes: nextNotes }));
            }}
            onChangeSlots={(nextSlots) => {
              setCoinPouchSlots(nextSlots);
              saveCoinPouchSlots(nextSlots);
              setRegister(saveFridayCashRegister({ ...register, coinPouchSlots: nextSlots }));
            }}
            onResetStage={() => resetCashCounts('closing')}
            digitalTotal={digitalTotal}
            digitalContent={
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {DIGITAL_METHODS.map((m) => {
                    const entries = getDigitalEntries(m.field);
                    return (
                      <div key={m.field} className="space-y-1">
                        <label className="block text-[11px] font-bold text-slate-600">{m.label}</label>
                        <input
                          type="number"
                          inputMode="decimal"
                          min="0"
                          step="any"
                          dir="ltr"
                          {...zeroNumProps(ops[m.field], (raw) => updateDigitalField(m.field, raw))}
                          className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm font-bold tabular-nums"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setReceiptLabel('');
                            setReceiptAmount('');
                            setReceiptModal(m.field);
                          }}
                          className="w-full px-2 py-1 rounded-lg bg-[#FFF7ED] border border-[#E8D5BE] hover:bg-[#FDEBD3] text-[11px] font-extrabold text-[#C85A17] inline-flex items-center justify-center gap-1"
                        >
                          <Plus className="w-3 h-3" />
                          <span>הזנה מהירה{entries.length > 0 ? ` (${entries.length})` : ''}</span>
                        </button>
                      </div>
                    );
                  })}
                </div>
                <input
                  type="text"
                  value={ops.digitalOtherNote}
                  onChange={(e) => updateDigitalField('digitalOtherNote', e.target.value)}
                  placeholder="הערה לתקבול אחר (אופציונלי)"
                  className="w-full px-3 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs"
                />
              </>
            }
          />

          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              disabled={savingCloud}
              onClick={() => requestSaveCashStage('closing', false)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white border border-[#E8D5BE] hover:bg-[#FAF6F0] text-slate-800 text-xs font-extrabold"
            >
              <Save className="w-3.5 h-3.5" />
              <span>שמור ספירת ביניים</span>
            </button>
            <button
              type="button"
              disabled={savingCloud}
              onClick={() => requestSaveCashStage('closing', true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-extrabold"
            >
              <Lock className="w-3.5 h-3.5" />
              <span>{register.isClosed ? 'עדכן סגירת קופה' : 'סגור ונעל קופה'}</span>
            </button>
          </div>
        </div>
      )}

      {/* ==================== שלב 4: שגרה קבועה לסוף שישי — מלאי שנשאר בסוף היום ==================== */}
      {step === 4 && (
        <div className="space-y-3">
          <div className="bg-amber-50/80 rounded-2xl border border-amber-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px] font-bold text-amber-950">
              <strong>שגרה קבועה לסוף שישי — מלאי שנשאר בסוף היום:</strong> הכמויות שמזינים כאן נשמרות תחת {formatFridayLabel(fridayDate)} ונמשכות אוטומטית לשדה ״מלאי משבוע שעבר״ בשישי הבא (ותמיד ניתנות לעריכה ידנית).
            </div>
            <button
              type="button"
              disabled={savingCloud}
              onClick={() => void handleSaveCurrentToCloud('✓ מלאי שנשאר בסוף היום נשמר בענן ויימשך לשישי הבא')}
              className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-extrabold inline-flex items-center gap-1 shrink-0"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingCloud ? 'שומר...' : 'שמור מלאי שנשאר'}</span>
            </button>
          </div>
          <div className="bg-[#FAF6F0] rounded-2xl border border-[#E8D5BE] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
            <span>
              הפסד פחת לרווח והפסד: <strong className="text-red-700">{formatILS(wasteSummary.weightedWasteCost)}</strong>
            </span>
            <span>
              ערך מלאי נשמר (ללא הפסד): <strong className="text-emerald-700">{formatILS(wasteSummary.savedNextWeekValue)}</strong>
            </span>
          </div>

          <div className="bg-white rounded-2xl border border-[#E8D5BE] divide-y divide-[#F1E6D8]">
            {wasteSummary.rows.map((r) => (
              <div
                key={r.product.id}
                className="px-3.5 py-2.5 flex items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-sm text-slate-900">{r.product.name}</span>
                    {r.frozenPulled > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-sky-100 text-sky-900 text-[10px] font-extrabold tabular-nums">
                        +{r.frozenPulled} משבוע שעבר
                      </span>
                    )}
                    <span className="text-[11px] text-slate-500 tabular-nums">
                      עלות {formatILS(r.product.cost_price)}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 mt-1 text-[11px] flex-wrap">
                    <label className="inline-flex items-center gap-1 text-slate-600">
                      <span>פחת:</span>
                      <input
                        type="number"
                        min="0"
                        max="100"
                        dir="ltr"
                        value={r.wastePct}
                        onChange={(e) => void updateProductWastePct(r.product, e.target.value)}
                        className="w-12 px-1.5 py-0.5 rounded border border-[#E8D5BE] bg-[#FDFBF7] text-center font-bold tabular-nums text-xs"
                      />
                      <span>%</span>
                    </label>
                    {r.leftover > 0 && (
                      <>
                        <span className="text-red-700 font-bold tabular-nums">
                          הפסד: {formatILS(r.wasteCost)}
                        </span>
                        {r.keepPct > 0 && (
                          <span className="text-emerald-700 font-bold tabular-nums">
                            נשמר ({r.keepPct}%): {formatILS(r.savedValue)}
                          </span>
                        )}
                      </>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => updateLeftoverQty(r.product.id, Math.max(0, r.leftover - 1))}
                    className="w-8 h-8 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <input
                    type="number"
                    inputMode="numeric"
                    min="0"
                    dir="ltr"
                    value={r.leftover === 0 ? '' : String(r.leftover)}
                    placeholder="0"
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => {
                      const cleaned = e.target.value.replace(/^0+(?=\d)/, '');
                      updateLeftoverQty(r.product.id, Number(cleaned) || 0);
                    }}
                    className="w-12 h-8 text-center rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-extrabold tabular-nums"
                  />
                  <button
                    type="button"
                    onClick={() => updateLeftoverQty(r.product.id, r.leftover + 1)}
                    className="w-8 h-8 rounded-lg bg-[#C85A17] text-white flex items-center justify-center"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ==================== שלב 5: סיכום רווח נטו והוצאות מתחדשות ==================== */}
      {step === 5 && (
        <div className="space-y-3">
          {/* שורת תקופה + כפתורי הדפסה / אקסל / וואטסאפ באייקונים בלבד */}
          <div className="bg-white rounded-2xl border border-[#E8D5BE] px-4 py-2.5 flex items-center justify-between gap-2 flex-wrap">
            <span className="text-xs font-extrabold text-slate-700">
              תקופה: {formatFridayLabel(fridayDate)}
            </span>
            <ReportExportBar
              title="דוח סיכום שישי (5 סיכום)"
              periodLabel={`תקופה: ${formatFridayLabel(fridayDate)}`}
              filename={`friday-summary-${fridayDate}.csv`}
              headers={['סעיף', 'סכום (₪)']}
              rows={[
                ['פדיון כולל', pnlSummary.totalRevenue],
                ['עלות סחורה שנמכרה', -pnlSummary.soldCogs],
                ['עלות פחת משוקללת', -pnlSummary.weightedWasteCost],
                ['הוצאות קבועות מתחדשות', -pnlSummary.activeRecurringTotal],
                ['הוצאות חד-פעמיות', -pnlSummary.oneTimeTotal],
                ['יתרות פתוחות / לגבייה', pnlSummary.openReceivables],
              ]}
              summaryRow={['רווח נטו ליום השישי', pnlSummary.netProfit]}
            />
          </div>

          <div className="bg-white rounded-2xl border border-[#E8D5BE] divide-y divide-[#F1E6D8] overflow-hidden text-sm tabular-nums">
            <button
              type="button"
              onClick={() => setPnlDrilldownTrack('revenue')}
              className="w-full text-right px-4 py-3 flex items-center justify-between gap-2 hover:bg-emerald-50/50 transition-colors cursor-pointer"
            >
              <span className="text-slate-800 font-bold">
                תקבולים (פדיון כולל)
                <span className="mt-0.5 block text-[10px] font-semibold text-slate-400">
                  מזומן נטו {formatILS(netCashRevenue)} + דיגיטל {formatILS(digitalTotal)} + הזמנות מראש {formatILS(pnlSummary.preOrdersRevenue)}
                </span>
              </span>
              <span className="inline-flex items-center gap-1.5 shrink-0">
                <span className="text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 rounded-md">
                  לפירוט ועריכה ‹
                </span>
                <span className="font-extrabold text-emerald-700">{formatILS(pnlSummary.totalRevenue)}</span>
              </span>
            </button>

            <button
              type="button"
              onClick={() => setPnlDrilldownTrack('expenses')}
              className="w-full text-right px-4 py-3 flex items-center justify-between gap-2 hover:bg-red-50/50 transition-colors cursor-pointer"
            >
              <span className="text-slate-800 font-bold">
                הוצאות (עלות סחורה, פחת ותפעול)
                <span className="mt-0.5 block text-[10px] font-semibold text-slate-400">
                  סחורה {formatILS(pnlSummary.soldCogs)} + פחת {formatILS(pnlSummary.weightedWasteCost)} + קבועות {formatILS(pnlSummary.activeRecurringTotal)} + חד-פעמיות {formatILS(pnlSummary.oneTimeTotal)}
                </span>
              </span>
              <span className="inline-flex items-center gap-1.5 shrink-0">
                <span className="text-[10px] font-bold text-red-700 bg-red-50 border border-red-200 px-1.5 py-0.5 rounded-md">
                  לפירוט ועריכה ‹
                </span>
                <span className="font-extrabold text-red-700">
                  -{formatILS(round2(pnlSummary.soldCogs + pnlSummary.weightedWasteCost + pnlSummary.activeRecurringTotal + pnlSummary.oneTimeTotal))}
                </span>
              </span>
            </button>

            <div className="px-4 py-2 flex items-center justify-between text-xs text-slate-600 bg-[#FDFBF7]">
              <span>עלות סחורה שנמכרה</span>
              <span className="font-bold text-slate-900">-{formatILS(pnlSummary.soldCogs)}</span>
            </div>
            <div className="px-4 py-2 flex items-center justify-between text-xs text-slate-600 bg-[#FDFBF7]">
              <span>עלות פחת משוקללת</span>
              <span className="font-bold text-red-700">-{formatILS(pnlSummary.weightedWasteCost)}</span>
            </div>
            <div className="px-4 py-2 flex items-center justify-between text-xs text-slate-600 bg-[#FDFBF7]">
              <span>הוצאות קבועות מתחדשות</span>
              <span className="font-bold text-slate-900">-{formatILS(pnlSummary.activeRecurringTotal)}</span>
            </div>
            <div className="px-4 py-2 flex items-center justify-between text-xs text-slate-600 bg-[#FDFBF7]">
              <span>הוצאות חד-פעמיות ליום זה</span>
              <span className="font-bold text-slate-900">-{formatILS(pnlSummary.oneTimeTotal)}</span>
            </div>
            <div className="px-4 py-3.5 bg-[#FAF6F0] flex items-center justify-between">
              <span className="font-extrabold text-base text-slate-900">רווח נטו ליום השישי</span>
              <span
                className={`font-extrabold text-xl ${
                  pnlSummary.netProfit >= 0 ? 'text-emerald-700' : 'text-red-700'
                }`}
              >
                {formatILS(pnlSummary.netProfit)}
              </span>
            </div>
            <div className="px-4 py-2.5 flex items-center justify-between bg-red-50/60">
              <span className="text-sm font-bold text-red-800">יתרות פתוחות / לקוחות שלא שילמו</span>
              <span className="font-extrabold tabular-nums text-red-800">{formatILS(pnlSummary.openReceivables)}</span>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5 space-y-2.5">
            <div className="text-xs font-extrabold text-slate-800">
              הוצאות קבועות מתחדשות (נמשכות אוטומטית לכל שישי)
            </div>
            {recurringExpenses.length > 0 && (
              <div className="divide-y divide-[#F1E6D8] border border-[#F1E6D8] rounded-xl">
                {recurringExpenses.map((exp) => {
                  const ov = ops.recurringExpenseOverrides?.[exp.id];
                  const hasOv = ov !== undefined && ov !== null && !Number.isNaN(Number(ov));
                  const effectiveVal = hasOv ? Number(ov) : exp.amount;
                  return (
                    <div key={exp.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                      <label className="inline-flex items-center gap-2 cursor-pointer min-w-0">
                        <input
                          type="checkbox"
                          checked={exp.isActive}
                          onChange={() => toggleRecurringExpense(exp.id)}
                          className="w-4 h-4 accent-[#C85A17]"
                        />
                        <span className={exp.isActive ? 'font-bold text-slate-900' : 'line-through text-slate-400'}>
                          {exp.title}
                        </span>
                        {hasOv && effectiveVal !== exp.amount && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-bold">
                            נקודתי לשישי (רגיל: {formatILS(exp.amount)})
                          </span>
                        )}
                      </label>
                      <div className="flex items-center gap-1.5 tabular-nums shrink-0">
                        <input
                          type="number"
                          min="0"
                          step="any"
                          dir="ltr"
                          value={effectiveVal}
                          onChange={(e) => {
                            const raw = e.target.value;
                            const num = Math.max(0, Number(raw) || 0);
                            const nextOverrides = { ...(ops.recurringExpenseOverrides || {}) };
                            if (num === exp.amount) delete nextOverrides[exp.id];
                            else nextOverrides[exp.id] = num;
                            setOps(saveFridayOps({ ...ops, recurringExpenseOverrides: nextOverrides }));
                          }}
                          title="שינוי סכום לשישי זה בלבד (ללא שינוי ברירת המחדל השבועית)"
                          className="w-20 px-2 py-1 rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] text-left font-bold"
                        />
                        <button
                          type="button"
                          onClick={() => removeRecurringExpense(exp.id)}
                          className="p-1 text-slate-400 hover:text-red-600"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
            <form onSubmit={addRecurringExpense} className="flex items-center gap-2">
              <input
                type="text"
                value={newRecurringTitle}
                onChange={(e) => setNewRecurringTitle(e.target.value)}
                placeholder="שם הוצאה מתחדשת (דלק, שכירות...)"
                className="flex-1 px-3 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs"
              />
              <input
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                dir="ltr"
                value={newRecurringAmount}
                onChange={(e) => setNewRecurringAmount(e.target.value)}
                placeholder="₪"
                className="w-20 px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-xs font-bold tabular-nums"
              />
              <button
                type="submit"
                className="px-3 py-1.5 rounded-xl bg-[#1E242B] text-white text-xs font-extrabold shrink-0"
              >
                + הוסף
              </button>
            </form>
          </div>

          <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5 space-y-2.5">
            <div className="text-xs font-extrabold text-slate-800">הוצאות חד-פעמיות ליום זה</div>
            {ops.oneTimeExpenses.length > 0 && (
              <div className="divide-y divide-[#F1E6D8] border border-[#F1E6D8] rounded-xl">
                {ops.oneTimeExpenses.map((exp) => (
                  <div key={exp.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                    <span className="font-bold text-slate-800">{exp.title}</span>
                    <div className="flex items-center gap-2 tabular-nums">
                      <span className="font-bold text-slate-800">{formatILS(exp.amount)}</span>
                      <button
                        type="button"
                        onClick={() => removeOneTimeExpense(exp.id)}
                        className="p-1 text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <form onSubmit={addOneTimeExpense} className="flex items-center gap-2">
              <input
                type="text"
                value={newOneTimeTitle}
                onChange={(e) => setNewOneTimeTitle(e.target.value)}
                placeholder="תיאור הוצאה חד-פעמית"
                className="flex-1 px-3 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs"
              />
              <input
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                dir="ltr"
                value={newOneTimeAmount}
                onChange={(e) => setNewOneTimeAmount(e.target.value)}
                placeholder="₪"
                className="w-20 px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-xs font-bold tabular-nums"
              />
              <button
                type="submit"
                className="px-3 py-1.5 rounded-xl bg-slate-700 text-white text-xs font-extrabold shrink-0"
              >
                + הוסף
              </button>
            </form>
          </div>

          <button
            type="button"
            disabled={savingCloud}
            onClick={() =>
              void handleSaveCurrentToCloud(
                '✓ סיכום יום השישי נשמר בענן וישמש את שלב 1 בשבוע הבא'
              )
            }
            className="w-full py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-extrabold inline-flex items-center justify-center gap-2"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>{savingCloud ? 'שומר בענן...' : 'שמור סיכום יום שישי בענן'}</span>
          </button>
        </div>
      )}

      {/* כפתורי ניווט תחתונים: הקודם / הבא */}
      <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#E8D5BE]">
        <button
          type="button"
          disabled={step === 1}
          onClick={() => setStep((s) => Math.max(1, s - 1) as StepId)}
          className="inline-flex items-center gap-1 px-4 py-2.5 rounded-xl border border-[#E8D5BE] bg-white hover:bg-[#FAF6F0] disabled:opacity-40 text-xs font-extrabold text-slate-700"
        >
          <ChevronRight className="w-4 h-4" />
          <span>הקודם</span>
        </button>

        <button
          type="button"
          onClick={() => resetStep(step)}
          className="inline-flex items-center gap-1 px-3 py-2.5 rounded-xl border border-red-200 bg-white hover:bg-red-50 text-xs font-extrabold text-red-700"
          title={`שלב ${step} מתוך 5`}
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>איפוס שלב {step}</span>
        </button>

        <button
          type="button"
          disabled={step === 5}
          onClick={() => setStep((s) => Math.min(5, s + 1) as StepId)}
          className="inline-flex items-center gap-1 px-4 py-2.5 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-40 text-white text-xs font-extrabold"
        >
          <span>הבא</span>
          <ChevronLeft className="w-4 h-4" />
        </button>
      </div>

      {/* הגדרות פאוץ׳ מטבעות גמיש: הוספה/הסרה של עמודות, בחירת מטבע (0.1..10) וכמות מקסימלית */}
      <BottomSheet
        open={pouchModalOpen}
        onClose={() => setPouchModalOpen(false)}
        title="הגדרות פאוץ׳ מטבעות"
        subtitle={`${coinPouchSlots.length} עמודות · סה״כ פאוץ׳ מלא: ${formatILS(
          computeCountsTotal(
            Object.fromEntries(coinPouchSlots.map((s) => [s.key, s.max])),
            coinPouchSlots
          )
        )}`}
      >
        <div className="space-y-3">
          <div className="space-y-2 max-h-72 overflow-y-auto">
            {coinPouchSlots.map((slot, idx) => (
              <div
                key={slot.key}
                className="p-2.5 rounded-xl border border-[#E8D5BE] bg-white flex items-center gap-2"
              >
                <span className="text-xs font-extrabold text-slate-400 w-6 text-center tabular-nums">
                  {idx + 1}
                </span>
                <select
                  value={slot.value}
                  onChange={(e) => updateCoinPouchSlot(slot.key, 'value', Number(e.target.value))}
                  className="flex-1 px-2 py-1.5 rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-extrabold"
                >
                  {[0.1, 0.5, 1, 2, 5, 10].map((val) => (
                    <option key={val} value={val}>
                      מטבע {val} ₪
                    </option>
                  ))}
                </select>
                <input
                  type="number"
                  inputMode="numeric"
                  min="0"
                  dir="ltr"
                  {...zeroNumProps(slot.max, (raw) =>
                    updateCoinPouchSlot(slot.key, 'max', Math.max(0, Math.floor(Number(raw) || 0)))
                  )}
                  className="w-20 px-2 py-1.5 rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] text-left text-xs font-extrabold tabular-nums"
                  title="כמות מקסימלית בעמודה"
                />
                <span className="text-[11px] font-bold text-slate-500 w-16 text-left tabular-nums">
                  {formatILS(round2(slot.value * slot.max))}
                </span>
                {coinPouchSlots.length > 1 && (
                  <button
                    type="button"
                    onClick={() => removeCoinPouchSlot(slot.key)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                    title="הסר עמודה"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>

          <button
            type="button"
            onClick={addCoinPouchSlot}
            className="w-full py-2 rounded-xl border border-dashed border-[#C85A17] text-[#C85A17] hover:bg-amber-50 text-xs font-extrabold inline-flex items-center justify-center gap-1"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>הוסף עמודת מטבעות</span>
          </button>

          <div className="flex flex-wrap justify-between gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                const defs: CoinPouchSlot[] = [
                  { key: 'slot-half', value: 0.5, max: 20 },
                  { key: 'slot-ten', value: 10, max: 20 },
                  { key: 'slot-five', value: 5, max: 20 },
                  { key: 'slot-selectable', value: 2, max: 25 },
                  { key: 'slot-one-a', value: 1, max: 15 },
                  { key: 'slot-one-b', value: 1, max: 15 },
                ];
                setCoinPouchSlots(defs);
                saveCoinPouchSlots(defs);
                setRegister(saveFridayCashRegister({ ...register, coinPouchSlots: defs }));
              }}
              className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs font-bold text-slate-700"
            >
              ברירת מחדל (6 עמודות)
            </button>
            <button
              type="button"
              onClick={() => {
                fillMaxCoinPouch();
                setPouchModalOpen(false);
              }}
              className="px-3 py-2 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-xs font-extrabold"
            >
              מלא פאוץ׳ בפתיחה לפי ההגדרות
            </button>
          </div>
        </div>
      </BottomSheet>

      {/* הזנת תקבולים מהירה לפי אמצעי תשלום */}
      {receiptModal && (() => {
        const method = DIGITAL_METHODS.find((m) => m.field === receiptModal)!;
        const entries = getDigitalEntries(receiptModal);
        const entriesSum = round2(entries.reduce((s, x) => s + x.amount, 0));
        const total = round2(Number(ops[receiptModal]) || 0);
        const legacy = round2(Math.max(0, total - entriesSum));
        return (
          <BottomSheet
            open
            onClose={() => setReceiptModal(null)}
            title={`תקבולים — ${method.label}`}
            subtitle={`סה״כ: ${formatILS(total)}`}
          >
            <div className="space-y-3">
              <form
                className="flex items-stretch gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  addDigitalEntry(receiptModal);
                }}
              >
                <input
                  type="text"
                  value={receiptLabel}
                  onChange={(e) => setReceiptLabel(e.target.value)}
                  placeholder="מס׳ / שם (אופציונלי)"
                  className="flex-1 min-w-0 px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs"
                />
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  dir="ltr"
                  autoFocus
                  value={receiptAmount}
                  placeholder="₪ 0"
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => setReceiptAmount(stripLeadingZeros(e.target.value))}
                  className="w-24 px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm font-bold tabular-nums"
                />
                <button
                  type="submit"
                  className="px-3 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-xs font-extrabold inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>הוסף / הבא</span>
                </button>
              </form>
              <div className="rounded-xl border border-[#E8D5BE] divide-y divide-[#F1E6D8] bg-white">
                {legacy > 0 && (
                  <div className="px-3 py-2 flex items-center justify-between text-xs text-slate-500">
                    <span>סכום קיים (ללא פירוט)</span>
                    <span className="tabular-nums font-bold">{formatILS(legacy)}</span>
                  </div>
                )}
                {entries.length === 0 && legacy === 0 && (
                  <div className="px-3 py-3 text-center text-xs text-slate-400">עדיין לא הוזנו תקבולים</div>
                )}
                {entries.map((x, i) => (
                  <div key={x.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                    <span className="text-slate-700 truncate">
                      {i + 1}. {x.label || '—'}
                    </span>
                    <span className="flex items-center gap-2">
                      <span className="tabular-nums font-extrabold">{formatILS(x.amount)}</span>
                      <button
                        type="button"
                        onClick={() => removeDigitalEntry(receiptModal, x.id)}
                        className="p-1 rounded-md hover:bg-red-50 text-red-600"
                        title="מחק"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </span>
                  </div>
                ))}
              </div>
              <div className="flex items-center justify-between px-1 text-sm font-extrabold">
                <span>סה״כ {method.label}</span>
                <span className="text-[#C85A17] tabular-nums">{formatILS(total)}</span>
              </div>
            </div>
          </BottomSheet>
        );
      })()}

      <BottomSheet
        open={pullDataModalOpen}
        onClose={() => setPullDataModalOpen(false)}
        title="משוך נתונים להזמנת המאפייה"
        subtitle="הסרת סימון משנה את החישוב בלבד ואינה מוחקת הזמנות"
        maxWidthClass="md:max-w-2xl"
      >
        <div dir="rtl" className="space-y-3">
          <div className="sticky top-0 z-30 -mx-4 -mt-4 space-y-2 border-b border-[#E8D5BE] bg-white/95 px-4 pb-3 pt-3 backdrop-blur">
            <div className="grid grid-cols-3 gap-2">
              <button
                type="button"
                onClick={() => setPullDraftSources({ preorder: true, subsidized: true, giat: true, special: true })}
                className="rounded-xl bg-emerald-600 py-2.5 text-xs font-extrabold text-white"
              >
                סמן הכל
              </button>
              <button
                type="button"
                onClick={() => setPullDraftSources({ preorder: false, subsidized: false, giat: false, special: false })}
                className="rounded-xl border border-slate-300 py-2.5 text-xs font-extrabold text-slate-700"
              >
                בטל בחירה
              </button>
              <button
                type="button"
                onClick={async () => {
                  try {
                    await applyOrderSources(pullDraftSources, pullMode);
                    setPullDataModalOpen(false);
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'שגיאה במשיכת ההזמנות');
                  }
                }}
                className="rounded-xl bg-[#C85A17] py-2.5 text-xs font-extrabold text-white"
              >
                אישור ומשיכה
              </button>
            </div>
            <fieldset className="flex flex-wrap gap-3 text-xs font-bold text-slate-700">
              <legend className="sr-only">אופן העדכון</legend>
              <label className="inline-flex items-center gap-1.5">
                <input type="radio" name="pull-mode" checked={pullMode === 'replace'} onChange={() => setPullMode('replace')} />
                החלף כמויות קיימות
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input type="radio" name="pull-mode" checked={pullMode === 'add'} onChange={() => setPullMode('add')} />
                הוסף לכמויות קיימות
              </label>
            </fieldset>
          </div>
          <div className="grid grid-cols-2 gap-2">
            {PULL_DATA_CATEGORIES.map((category) => {
              const { orders, units } = orderSourcesData.counts[category.key];
              return (
                <label
                  key={category.key}
                  className={`min-h-24 cursor-pointer rounded-2xl border p-3 transition-colors ${
                    pullDraftSources[category.key]
                      ? 'border-emerald-500 bg-emerald-50'
                      : 'border-[#E8D5BE] bg-white'
                  }`}
                >
                  <span className="flex items-start gap-2">
                    <input
                      type="checkbox"
                      checked={pullDraftSources[category.key]}
                      onChange={(event) => setPullDraftSources((current) => ({
                        ...current,
                        [category.key]: event.target.checked,
                      }))}
                      className="mt-0.5 h-4 w-4 accent-emerald-600"
                    />
                    <span className="min-w-0">
                      <span className="block text-sm font-extrabold text-slate-800">{category.label}</span>
                      <span className="mt-1 block text-[11px] text-slate-500">{orders} הזמנות · {units} יח׳</span>
                    </span>
                  </span>
                </label>
              );
            })}
          </div>
        </div>
      </BottomSheet>

      {printMode && (
        <div className="fixed inset-0 z-[100] overflow-y-auto bg-slate-100 p-3 sm:p-8">
          <div className="print-preview-controls sticky top-0 z-10 mx-auto mb-3 flex max-w-4xl items-center justify-between gap-2 rounded-xl bg-white p-3 shadow">
            <button
              type="button"
              onClick={() => setPrintMode(null)}
              className="px-4 py-2 rounded-lg border border-slate-300 text-sm font-bold"
            >
              חזור
            </button>
            <span className="text-sm font-extrabold text-slate-800">
              {printMode === 'full' ? 'הדפס הכל' : 'רק הזמנה בפועל למאפייה'}
            </span>
            <button
              type="button"
              onClick={() => window.print()}
              className="px-4 py-2 rounded-lg bg-slate-800 text-white text-sm font-bold"
            >
              הדפס
            </button>
          </div>
          <article className="bakery-print-document mx-auto max-w-4xl rounded-xl bg-white p-5 shadow sm:p-8">
            <h1 className="mb-1 text-2xl font-extrabold">הזמנה למאפייה</h1>
            <p className="mb-5 text-sm text-slate-600">{formatFridayLabel(fridayDate)}</p>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-right text-sm">
                <thead>
                  <tr>
                    <th className="border border-slate-400 bg-slate-100 p-2">מוצר</th>
                    {printMode === 'full' && (
                      <>
                        <th className="border border-slate-400 bg-slate-100 p-2">מלאי משבוע שעבר</th>
                        <th className="border border-slate-400 bg-slate-100 p-2">מוקדמות היום</th>
                        <th className="border border-slate-400 bg-slate-100 p-2">קבועות/מסובסדות היום</th>
                        <th className="border border-slate-400 bg-slate-100 p-2">מוקדמות</th>
                        <th className="border border-slate-400 bg-slate-100 p-2">קבועות</th>
                        <th className="border border-slate-400 bg-slate-100 p-2">יאיר שרפי</th>
                        <th className="border border-slate-400 bg-slate-100 p-2">נחמה גיאת</th>
                        <th className="border border-slate-400 bg-slate-100 p-2">מזדמנים</th>
                      </>
                    )}
                    <th className="border border-slate-400 bg-slate-100 p-2">כמות למאפייה</th>
                    <th className="border border-slate-400 bg-slate-100 p-2">הערות</th>
                  </tr>
                </thead>
                <tbody>
                  {(printMode === 'full'
                    ? activeSupplierRows
                    : activeSupplierRows.filter((row) => row.finalOrderedQty > 0)
                  ).map((row) => (
                    <tr key={row.product.id}>
                      <td className="border border-slate-400 p-2 font-bold">{row.product.name}</td>
                      {printMode === 'full' && (
                        <>
                          <td className="border border-slate-400 p-2">{row.prevStock}</td>
                          <td className="border border-slate-400 p-2">{row.fridayQty}</td>
                          <td className="border border-slate-400 p-2">{row.recurringQty}</td>
                          <td className="border border-slate-400 p-2">{row.prevPreorder}</td>
                          <td className="border border-slate-400 p-2">{row.prevRecurring}</td>
                          <td className="border border-slate-400 p-2">{row.prevYair}</td>
                          <td className="border border-slate-400 p-2">{row.prevGiat}</td>
                          <td className="border border-slate-400 p-2">{row.prevRetail}</td>
                        </>
                      )}
                      <td className="border border-slate-400 p-2 font-extrabold">{row.finalOrderedQty}</td>
                      <td className="border border-slate-400 p-2">
                        {(ops.productNotes || {})[row.product.id]?.trim() || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-4 font-extrabold">
              סה״כ יחידות להזמנה: {activeSupplierRows.reduce((sum, row) => sum + row.finalOrderedQty, 0)}
            </p>
          </article>
        </div>
      )}

      {/* תצוגה מקדימה לשליחת ההזמנה למאפייה */}
      <BottomSheet
        open={whatsappPreviewOpen}
        onClose={() => setWhatsappPreviewOpen(false)}
        title="תצוגה מקדימה — הזמנה למאפייה"
        subtitle={`תאריך ההזמנה: ${formatFridayLabel(fridayDate)}`}
        maxWidthClass="md:max-w-xl"
      >
        <div dir="rtl" className="space-y-3">
          {(isPastFriday || isFutureFriday) && (
            <div className="rounded-xl border border-orange-300 bg-orange-50 p-3 text-orange-950">
              <div className="font-extrabold text-sm">שימו לב! ההזמנה מיועדת ליום שישי קודם/עתידי ולא לשישי הקרוב.</div>
              <label className="mt-2 flex items-center gap-2 text-xs font-bold">
                <input
                  type="checkbox"
                  checked={dateSendConfirmed}
                  onChange={(e) => setDateSendConfirmed(e.target.checked)}
                  className="w-4 h-4 accent-orange-600"
                />
                אני מאשר לשלוח תאריך זה
              </label>
            </div>
          )}
          {/* כרטיס סיכום עלויות ויתרת מאפייה + עריכה ידנית */}
          {(() => {
            const effectiveBalance =
              waBalanceOverride !== null ? waBalanceOverride : bakeryLedgerOpenBalance;
            const orderCost = activeSupplierFooter.totalCost;
            const grandTotal = round2(orderCost + effectiveBalance);
            return (
              <div className="rounded-2xl border border-[#E8D5BE] bg-[#FAF6F0] p-3 space-y-2 text-xs tabular-nums">
                <div className="flex items-center justify-between font-bold text-slate-700">
                  <span>סה״כ עלות הזמנה ({activeSupplierFooter.totalUnits} יח׳):</span>
                  <span className="font-extrabold text-slate-900">{formatILS(orderCost)}</span>
                </div>

                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    <span
                      className={`font-bold ${
                        effectiveBalance > 0
                          ? 'text-red-700'
                          : effectiveBalance < 0
                            ? 'text-emerald-700'
                            : 'text-slate-600'
                      }`}
                    >
                      {effectiveBalance > 0
                        ? `חוב קודם למאפייה: +${formatILS(effectiveBalance)}`
                        : effectiveBalance < 0
                          ? `זיכוי קודם מהמאפייה: -${formatILS(Math.abs(effectiveBalance))}`
                          : 'יתרה קודמת מול המאפייה: ₪0.00'}
                    </span>
                    {waBalanceOverride !== null && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-extrabold">
                        נערך ידנית
                      </span>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setWaBalanceEditKind(effectiveBalance < 0 ? 'credit' : 'debt');
                      setWaBalanceEditAmount(
                        effectiveBalance !== 0 ? String(round2(Math.abs(effectiveBalance))) : ''
                      );
                      setWaBalanceEditReason('');
                      setWaBalanceEditing((v) => !v);
                    }}
                    className="px-2 py-1 rounded-lg bg-white border border-[#E8D5BE] hover:bg-amber-50 text-slate-700 text-[11px] font-extrabold inline-flex items-center gap-1 shrink-0"
                    title="עריכה ידנית של יתרת המאפייה"
                  >
                    <Edit3 className="w-3 h-3 text-[#C85A17]" />
                    <span>עריכה ידנית</span>
                  </button>
                </div>

                {waBalanceEditing && (
                  <div className="rounded-xl border border-amber-300 bg-white p-2.5 space-y-2">
                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setWaBalanceEditKind('debt')}
                        className={`py-1.5 rounded-lg text-[11px] font-extrabold border ${
                          waBalanceEditKind === 'debt'
                            ? 'bg-red-600 text-white border-red-600'
                            : 'bg-slate-50 text-slate-700 border-slate-200'
                        }`}
                      >
                        חוב למאפייה (+)
                      </button>
                      <button
                        type="button"
                        onClick={() => setWaBalanceEditKind('credit')}
                        className={`py-1.5 rounded-lg text-[11px] font-extrabold border ${
                          waBalanceEditKind === 'credit'
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-slate-50 text-slate-700 border-slate-200'
                        }`}
                      >
                        זיכוי מהמאפייה (-)
                      </button>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="0.5"
                        dir="ltr"
                        value={waBalanceEditAmount}
                        onChange={(e) => setWaBalanceEditAmount(e.target.value)}
                        placeholder="סכום (₪)"
                        className="px-2.5 py-1.5 rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-extrabold text-center"
                      />
                      <input
                        type="text"
                        value={waBalanceEditReason}
                        onChange={(e) => setWaBalanceEditReason(e.target.value)}
                        placeholder="סיבה קצרה (אופציונלי)"
                        className="px-2.5 py-1.5 rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold"
                      />
                    </div>
                    <div className="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setWaBalanceEditing(false)}
                        className="px-2.5 py-1 rounded-lg border border-slate-200 text-slate-600 text-[11px] font-bold"
                      >
                        ביטול
                      </button>
                      <button
                        type="button"
                        onClick={handleApplyManualWaBalance}
                        className="px-3 py-1 rounded-lg bg-[#1E242B] text-white text-[11px] font-extrabold"
                      >
                        החל יתרה
                      </button>
                    </div>
                  </div>
                )}

                <div className="pt-1.5 border-t border-[#E8D5BE] flex items-center justify-between text-sm font-black text-slate-950">
                  <span>סה״כ לתשלום כולל יתרה:</span>
                  <span>{formatILS(grandTotal)}</span>
                </div>
              </div>
            );
          })()}

          {/* שאלה לסנכרון העריכה הידנית לכרטסת המאפייה */}
          {waLedgerSyncPrompt && (
            <div className="rounded-2xl border-2 border-amber-400 bg-amber-50 p-3 space-y-2.5 text-xs text-amber-950">
              <div className="font-extrabold leading-relaxed">
                שינית ידנית את היתרה מול המאפייה (הפרש של {formatILS(Math.abs(waLedgerSyncPrompt.diff))}).
                האם לתקן ולעדכן את זה גם בהנהלת החשבונות (כרטסת מאפייה)?
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={waSyncingLedger}
                  onClick={() => void handleSyncWaBalanceToLedger()}
                  className="px-3 py-1.5 rounded-xl bg-[#1E242B] hover:bg-slate-800 disabled:opacity-50 text-white font-extrabold"
                >
                  {waSyncingLedger ? 'מעדכן...' : 'כן — עדכן גם בהנהלת החשבונות'}
                </button>
                <button
                  type="button"
                  disabled={waSyncingLedger}
                  onClick={() => setWaLedgerSyncPrompt(null)}
                  className="px-3 py-1.5 rounded-xl bg-white border border-amber-300 hover:bg-amber-100 text-amber-950 font-extrabold"
                >
                  לא — רק בהודעה זו
                </button>
              </div>
            </div>
          )}

          {/* מתג הצגת מחירים ויתרה בהודעת הוואטסאפ */}
          <label className="flex items-center gap-2 text-xs font-extrabold text-slate-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={waIncludePrices}
              onChange={(e) => {
                const nextInclude = e.target.checked;
                setWaIncludePrices(nextInclude);
                const effBal =
                  waBalanceOverride !== null ? waBalanceOverride : bakeryLedgerOpenBalance;
                setWhatsappPreviewText(buildBakeryWhatsAppMessage(nextInclude, effBal));
              }}
              className="w-4 h-4 accent-[#C85A17]"
            />
            <span>כלול מחירים ויתרה בהודעת הוואטסאפ</span>
          </label>

          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">הודעה שתישלח</label>
            <textarea
              value={whatsappPreviewText}
              onChange={(e) => setWhatsappPreviewText(e.target.value)}
              rows={10}
              dir="rtl"
              className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm leading-6"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">הערה כללית (אופציונלי)</label>
            <input
              value={whatsappGeneralNote}
              onChange={(e) => setWhatsappGeneralNote(e.target.value)}
              placeholder="הערה שתופיע בסוף ההודעה"
              className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm"
            />
          </div>
          {ops.lastBakerySentAt && (
            <div className="text-[11px] font-bold text-emerald-700">
              נשלח למאפייה: {new Date(ops.lastBakerySentAt).toLocaleString('he-IL', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}
            </div>
          )}
          <button
            type="button"
            disabled={(isPastFriday || isFutureFriday) && !dateSendConfirmed}
            onClick={sendBakeryWhatsApp}
            className="w-full py-3 rounded-xl bg-[#25D366] hover:bg-[#1EB958] disabled:opacity-50 disabled:cursor-not-allowed text-white text-sm font-extrabold inline-flex items-center justify-center gap-2"
          >
            <Send className="w-4 h-4" />
            שלח בוואטסאפ
          </button>
        </div>
      </BottomSheet>

      {/* בחירת מצב הדפסה */}
      <BottomSheet
        open={printModalOpen}
        onClose={() => setPrintModalOpen(false)}
        title="הדפסה"
        subtitle="בחר את גרסת ההדפסה"
        maxWidthClass="md:max-w-md"
      >
        <div dir="rtl" className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button type="button" onClick={() => printBakeryOrder('full')} className="p-4 rounded-2xl border border-[#E8D5BE] bg-[#FAF6F0] text-right hover:border-[#C85A17]">
            <div className="font-extrabold text-slate-900">הדפס הכל</div>
            <div className="text-[11px] text-slate-500 mt-1">פירוק מלא, מלאי, הזמנות והערות</div>
          </button>
          <button type="button" onClick={() => printBakeryOrder('compact')} className="p-4 rounded-2xl border border-emerald-200 bg-emerald-50 text-right hover:border-emerald-500">
            <div className="font-extrabold text-emerald-900">רק הזמנה בפועל למאפייה</div>
            <div className="text-[11px] text-emerald-700 mt-1">מוצרים, כמויות והערות בלבד</div>
          </button>
        </div>
      </BottomSheet>

      {/* חלונית ניתוח רווחים באחוזים (ProfitBreakdownModal — פנימי למנהל בלבד) */}
      <BottomSheet
        open={profitModalOpen}
        onClose={() => setProfitModalOpen(false)}
        title="ניתוח רווחים % — הזמנה למאפייה (פנימי)"
        subtitle={`אחוז רווח ממוצע: ${profitBreakdown.avgProfitPct}%`}
        maxWidthClass="md:max-w-2xl"
      >
        {profitBreakdown.rows.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500">
            לא נבחרו מוצרים בכמות מעל 0 בהזמנה הנוכחית.
          </div>
        ) : (
          <div className="space-y-3">
            <div className="overflow-x-auto border border-[#E8D5BE] rounded-xl">
              <table className="w-full text-right text-xs tabular-nums">
                <thead className="bg-[#FAF6F0] border-b border-[#E8D5BE] text-[11px] font-bold text-slate-600">
                  <tr>
                    <th className="py-2 px-2.5">מוצר</th>
                    <th className="py-2 px-1.5 text-center">כמות</th>
                    <th className="py-2 px-1.5">עלות יח׳</th>
                    <th className="py-2 px-1.5">מכירה יח׳</th>
                    <th className="py-2 px-1.5">רווח (₪)</th>
                    <th className="py-2 px-2 text-left">רווח (%)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1E6D8]">
                  {profitBreakdown.rows.map((row) => (
                    <tr key={row.product.id}>
                      <td className="py-2 px-2.5 font-bold text-slate-900">{row.product.name}</td>
                      <td className="py-2 px-1.5 text-center font-bold">{row.qty}</td>
                      <td className="py-2 px-1.5 text-slate-600">{formatILS(row.unitCost)}</td>
                      <td className="py-2 px-1.5 text-slate-800">{formatILS(row.unitSell)}</td>
                      <td
                        className={`py-2 px-1.5 font-extrabold ${
                          row.rowProfit >= 0 ? 'text-emerald-700' : 'text-red-600'
                        }`}
                      >
                        {formatILS(row.rowProfit)}
                      </td>
                      <td
                        className={`py-2 px-2 text-left font-extrabold ${
                          row.rowProfitPct >= 0 ? 'text-emerald-700' : 'text-red-600'
                        }`}
                      >
                        {row.rowProfitPct}%
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="bg-[#FAF6F0] rounded-xl border border-[#E8D5BE] p-3 grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs tabular-nums">
              <div>
                <div className="text-slate-500">סה״כ עלות</div>
                <div className="font-extrabold text-slate-900 text-sm">{formatILS(profitBreakdown.totalCost)}</div>
              </div>
              <div>
                <div className="text-slate-500">פדיון צפוי</div>
                <div className="font-extrabold text-slate-900 text-sm">{formatILS(profitBreakdown.totalRevenue)}</div>
              </div>
              <div>
                <div className="text-slate-500">רווח צפוי (₪)</div>
                <div className="font-extrabold text-emerald-700 text-sm">{formatILS(profitBreakdown.totalProfit)}</div>
              </div>
              <div>
                <div className="text-slate-500">רווח ממוצע (%)</div>
                <div className="font-extrabold text-[#C85A17] text-sm">{profitBreakdown.avgProfitPct}%</div>
              </div>
            </div>
          </div>
        )}
      </BottomSheet>

      {/* מודאל עריכת פרטי ספק */}
      <BottomSheet
        open={Boolean(editSupplierModal)}
        onClose={() => setEditSupplierModal(null)}
        title="עריכת פרטי ספק להזמנה בוואטסאפ"
        maxWidthClass="md:max-w-sm"
      >
        <form onSubmit={handleSaveSupplierContact} className="space-y-3">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">שם הספק</label>
            <input
              type="text"
              required
              value={supplierForm.name}
              onChange={(e) => setSupplierForm({ ...supplierForm, name: e.target.value })}
              className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-semibold"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">טלפון וואטסאפ (אופציונלי)</label>
            <input
              type="tel"
              inputMode="tel"
              dir="ltr"
              value={supplierForm.phone}
              onChange={(e) => setSupplierForm({ ...supplierForm, phone: e.target.value })}
              placeholder="050-0000000"
              className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm tabular-nums"
            />
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setEditSupplierModal(null)}
              className="px-4 py-2 rounded-xl border border-[#E8D5BE] text-xs font-bold"
            >
              ביטול
            </button>
            <button
              type="submit"
              className="px-5 py-2 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-xs font-extrabold"
            >
              שמור ספק
            </button>
          </div>
        </form>
      </BottomSheet>
      {/* חלונית ניהול מארזים מסובסדים והזמנות מתחדשות (עד 4 שבועות קדימה / יצירה ידנית / דילוג) */}
      <BottomSheet
        open={recurringSheetOpen}
        onClose={() => {
          setRecurringSheetOpen(false);
          void loadData();
        }}
        title="מארזים מסובסדים והזמנות מתחדשות"
        subtitle="ניהול חלוקות קבועות עד 4 שבועות קדימה, יצירה ידנית ודילוג על שבוע ספציפי"
        maxWidthClass="md:max-w-3xl"
      >
        <RecurringSubsidizedSettingsView />
      </BottomSheet>

      {/* אזהרת עריכה לפעולות רגישות (קופה, ספירה, משיכת קפוא) */}
      <SensitiveEditConfirmModal
        open={Boolean(sensitiveConfirm)}
        title={sensitiveConfirm?.title || ''}
        description={sensitiveConfirm?.description || ''}
        previousValueLabel={sensitiveConfirm?.previousValueLabel}
        newValueLabel={sensitiveConfirm?.newValueLabel}
        confirmLabel={sensitiveConfirm?.confirmLabel}
        onCancel={() => setSensitiveConfirm(null)}
        onConfirm={(reason) => sensitiveConfirm?.onConfirm(reason)}
      />
      <BakeryLedgerModal
        open={bakeryLedgerOpen}
        onClose={() => setBakeryLedgerOpen(false)}
        onJumpToBakeryStep1={(fri) => {
          setFridayDate(fri);
          setStep(1);
        }}
        onDataChanged={() => void loadData(true)}
      />
      <PnLDrilldownModal
        open={pnlDrilldownTrack !== null}
        onClose={() => setPnlDrilldownTrack(null)}
        track={pnlDrilldownTrack || 'revenue'}
        fridayDate={fridayDate}
        onNavigateStep={(s) => {
          setPnlDrilldownTrack(null);
          setStep(s);
        }}
        onOpenBakeryLedger={() => {
          setPnlDrilldownTrack(null);
          setBakeryLedgerOpen(true);
        }}
        onDataChanged={() => {
          setOps(loadFridayOps(fridayDate));
          setRegister(loadFridayCashRegister(fridayDate));
          setRecurringExpenses(loadRecurringWeeklyExpenses());
          void loadData(true);
        }}
      />
    </div>
  );
}
