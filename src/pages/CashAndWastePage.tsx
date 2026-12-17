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
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatFridayLabel, formatILS } from '../lib/format';
import { buildWhatsAppShareUrl } from '../lib/whatsappFormat';
import { useFriday } from '../context/FridayContext';
import { FridaySelector } from '../components/FridaySelector';
import { BottomSheet } from '../components/BottomSheet';
import {
  ISRAELI_DENOMINATIONS,
  computeCountsTotal,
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
import type { AdminProduct, Order, SubsidizedOverviewResponse } from '../types';

const STEPS = [
  { id: 1, short: 'הזמנה לספקים' },
  { id: 2, short: 'פתיחת קופה' },
  { id: 3, short: 'סגירה ותקבולים' },
  { id: 4, short: 'מלאי ופחת' },
  { id: 5, short: 'סיכום רווח' },
] as const;

type StepId = 1 | 2 | 3 | 4 | 5;

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function CashAndWastePage() {
  const { fridayDate: globalFriday, refreshTick } = useFriday();
  const [fridayDate, setFridayDate] = useState(globalFriday);
  const [step, setStep] = useState<StepId>(1);

  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [weekOrders, setWeekOrders] = useState<Order[]>([]);
  const [subsidizedOverview, setSubsidizedOverview] = useState<SubsidizedOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [savingCloud, setSavingCloud] = useState(false);
  const [toast, setToast] = useState('');
  const [error, setError] = useState('');

  // מצב תפעולי של יום השישי הנוכחי + קופה + ספקים + הוצאות מתחדשות
  const [ops, setOps] = useState<FridayStallOpsRecord>(() => loadFridayOps(globalFriday));
  const [prevOps, setPrevOps] = useState<FridayStallOpsRecord | null>(() =>
    getPreviousFridayOps(globalFriday)
  );
  const [register, setRegister] = useState<FridayCashRegisterEntry>(() =>
    loadFridayCashRegister(globalFriday)
  );
  const [suppliers, setSuppliers] = useState<Record<StallSupplierKey, StallSupplierContact>>(
    () => loadStallOpsState().suppliers
  );
  const [recurringExpenses, setRecurringExpenses] = useState<RecurringWeeklyExpense[]>(() =>
    loadRecurringWeeklyExpenses()
  );

  // מודאל עריכת פרטי ספק (מאפייה / פיצוחי גיאת)
  const [editSupplierModal, setEditSupplierModal] = useState<StallSupplierKey | null>(null);
  const [supplierForm, setSupplierForm] = useState({ name: '', phone: '', notes: '' });

  // הוספת הוצאה מתחדשת / חד-פעמית בשלב 5
  const [newRecurringTitle, setNewRecurringTitle] = useState('');
  const [newRecurringAmount, setNewRecurringAmount] = useState('');
  const [newOneTimeTitle, setNewOneTimeTitle] = useState('');
  const [newOneTimeAmount, setNewOneTimeAmount] = useState('');

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 3200);
  };

  useEffect(() => {
    setFridayDate(globalFriday);
  }, [globalFriday]);

  useEffect(() => {
    setOps(loadFridayOps(fridayDate));
    setPrevOps(getPreviousFridayOps(fridayDate));
    setRegister(loadFridayCashRegister(fridayDate));
    setSuppliers(loadStallOpsState().suppliers);
    setRecurringExpenses(loadRecurringWeeklyExpenses());
  }, [fridayDate]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [prodRes, ordRes, subRes] = await Promise.all([
        apiFetch<{ products: AdminProduct[] }>('/api/products'),
        apiFetch<{ orders: Order[] }>(`/api/orders?friday_date=${encodeURIComponent(fridayDate)}`),
        apiFetch<SubsidizedOverviewResponse>('/api/subsidized').catch(() => null),
      ]);
      setProducts(prodRes.products.filter((p) => p.is_active));
      setWeekOrders(
        (ordRes.orders || []).filter(
          (o) => o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
        )
      );
      setSubsidizedOverview(subRes);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת נתוני הדוכן');
    } finally {
      setLoading(false);
    }
  }, [fridayDate]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshTick]);

  // --- חישובי שלב 1: פירוט הזמנות מסובסדות + שישי + מנוע לומד משישי קודם ---
  const step1Rows = useMemo(() => {
    const charityQtyByProd = new Map<number, number>();
    const fridayQtyByProd = new Map<number, number>();

    for (const o of weekOrders) {
      const targetMap = o.order_type === 'charity' ? charityQtyByProd : fridayQtyByProd;
      for (const it of o.items) {
        targetMap.set(it.product_id, (targetMap.get(it.product_id) || 0) + Number(it.quantity || 0));
      }
    }

    return products.map((p) => {
      const recurringQty = charityQtyByProd.get(p.id) || 0;
      const fridayQty = fridayQtyByProd.get(p.id) || 0;
      const closedTotal = recurringQty + fridayQty;

      // נתוני למידה משישי קודם
      let prevExtraOrdered: number | null = null;
      let prevExtraSold: number | null = null;
      let prevLeftover: number | null = null;
      let recommendedExtra = 0;

      if (prevOps) {
        const pOrdered = Number(prevOps.supplierOrderedQty[p.id] ?? 0);
        const pPlanned = Number(prevOps.plannedPreorderQty[p.id] ?? 0);
        const pLeft = Number(prevOps.leftoverQty[p.id] ?? 0);
        if (pOrdered > 0 || pLeft > 0) {
          prevExtraOrdered = Math.max(0, pOrdered - pPlanned);
          prevLeftover = pLeft;
          prevExtraSold = Math.max(0, prevExtraOrdered - pLeft);
          if (pLeft === 0 && prevExtraOrdered > 0) {
            recommendedExtra = Math.ceil(prevExtraOrdered * 1.15);
          } else {
            recommendedExtra = Math.max(0, Math.round(prevExtraSold));
          }
        }
      }

      const recommendedTotal = closedTotal + recommendedExtra;
      const finalOrderedQty =
        ops.supplierOrderedQty[p.id] !== undefined
          ? ops.supplierOrderedQty[p.id]
          : recommendedTotal;

      return {
        product: p,
        supplierKey: getProductSupplierKey(p.name),
        recurringQty,
        fridayQty,
        closedTotal,
        prevExtraOrdered,
        prevExtraSold,
        prevLeftover,
        recommendedTotal,
        finalOrderedQty,
      };
    });
  }, [products, weekOrders, prevOps, ops.supplierOrderedQty]);

  const updateSupplierOrderedQty = (productId: number, closedTotal: number, nextVal: number) => {
    const safe = Math.max(0, Math.round(nextVal));
    const next: FridayStallOpsRecord = {
      ...ops,
      supplierOrderedQty: { ...ops.supplierOrderedQty, [productId]: safe },
      plannedPreorderQty: { ...ops.plannedPreorderQty, [productId]: closedTotal },
    };
    setOps(saveFridayOps(next));
  };

  const handleSendSupplierWhatsApp = (supplierKey: StallSupplierKey) => {
    const sup = suppliers[supplierKey];
    const rows = step1Rows.filter((r) => r.supplierKey === supplierKey && r.finalOrderedQty > 0);
    // שמירת הכמויות המתוכננות לפני שליחה כדי שהמנוע הלומד ישתמש בהן בשבוע הבא
    const nextOrdered = { ...ops.supplierOrderedQty };
    const nextPlanned = { ...ops.plannedPreorderQty };
    for (const r of step1Rows) {
      if (r.supplierKey === supplierKey) {
        nextOrdered[r.product.id] = r.finalOrderedQty;
        nextPlanned[r.product.id] = r.closedTotal;
      }
    }
    setOps(saveFridayOps({ ...ops, supplierOrderedQty: nextOrdered, plannedPreorderQty: nextPlanned }));

    const lines: string[] = [
      `הזמנה ל${sup.name} — ${formatFridayLabel(fridayDate)}`,
      `━━━━━━━━━━━━`,
      ...(rows.length > 0
        ? rows.map((r) => `• ${r.product.name}: ${r.finalOrderedQty}`)
        : ['• אין פריטים בכמות מעל 0']),
      `━━━━━━━━━━━━`,
      `סה״כ יחידות: ${rows.reduce((s, r) => s + r.finalOrderedQty, 0)}`,
    ];
    const url = buildWhatsAppShareUrl(lines.join('\n'), sup.phone || undefined);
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
    const safe = Math.max(0, Math.floor(Number(nextVal) || 0));
    const nextReg: FridayCashRegisterEntry =
      mode === 'opening'
        ? {
            ...register,
            openingCounts: { ...register.openingCounts, [denomKey]: safe },
            openingManualTotal: null,
          }
        : {
            ...register,
            closingCounts: { ...register.closingCounts, [denomKey]: safe },
            closingManualTotal: null,
          };
    setRegister(saveFridayCashRegister(nextReg));
  };

  const updateCashManualTotal = (mode: 'opening' | 'closing', raw: string) => {
    const parsed = raw.trim() === '' ? null : Math.max(0, Number(raw) || 0);
    const nextReg: FridayCashRegisterEntry =
      mode === 'opening'
        ? { ...register, openingManualTotal: parsed }
        : { ...register, closingManualTotal: parsed };
    setRegister(saveFridayCashRegister(nextReg));
  };

  const resetCashCounts = (mode: 'opening' | 'closing') => {
    const nextReg: FridayCashRegisterEntry =
      mode === 'opening'
        ? { ...register, openingCounts: {}, openingManualTotal: null }
        : { ...register, closingCounts: {}, closingManualTotal: null };
    setRegister(saveFridayCashRegister(nextReg));
  };

  const updateDigitalField = (
    field: 'digitalBit' | 'digitalPaybox' | 'digitalOther' | 'digitalOtherNote',
    val: string
  ) => {
    const next: FridayStallOpsRecord = {
      ...ops,
      [field]: field === 'digitalOtherNote' ? val : Math.max(0, Number(val) || 0),
    };
    setOps(saveFridayOps(next));
  };

  const digitalTotal = round2(
    (Number(ops.digitalBit) || 0) +
      (Number(ops.digitalPaybox) || 0) +
      (Number(ops.digitalOther) || 0)
  );
  const netCashRevenue = round2(register.netCashRevenue);
  const stallRevenueCombined = round2(netCashRevenue + digitalTotal);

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
    let totalLeftoverUnits = 0;

    const rows = products.map((p) => {
      const wastePct =
        p.waste_percentage !== undefined && p.waste_percentage !== null
          ? p.waste_percentage
          : getDefaultWastePercentage(p.name);
      const leftover = Math.max(0, Number(ops.leftoverQty[p.id]) || 0);
      const grossLeftoverCost = round2(leftover * p.cost_price);
      const wasteCost = round2(grossLeftoverCost * (wastePct / 100));
      const savedValue = round2(grossLeftoverCost - wasteCost);
      weightedWasteCost += wasteCost;
      savedNextWeekValue += savedValue;
      totalLeftoverUnits += leftover;
      return {
        product: p,
        wastePct,
        keepPct: 100 - wastePct,
        leftover,
        wasteCost,
        savedValue,
      };
    });

    return {
      rows,
      weightedWasteCost: round2(weightedWasteCost),
      savedNextWeekValue: round2(savedNextWeekValue),
      totalLeftoverUnits,
    };
  }, [products, ops.leftoverQty]);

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
    // סבסודים/הזמנות מיוחדות לשישי (עלות החבילות המסובסדות או תקבול)
    const charityOrders = weekOrders.filter((o) => o.order_type === 'charity');
    const subsidizedRevenueEstimate = round2(
      charityOrders.reduce((s, o) => s + (Number(o.estimated_cost) || 0), 0)
    );

    // עלות סחורה שנמכרה = (הוזמן לספק או הזמנות סגורות) פחות כמות שנותרה בסוף היום
    let soldCogs = 0;
    for (const r of step1Rows) {
      const ordered = Math.max(r.finalOrderedQty, r.closedTotal);
      const leftover = Math.max(0, Number(ops.leftoverQty[r.product.id]) || 0);
      const soldUnits = Math.max(0, ordered - leftover);
      soldCogs += soldUnits * r.product.cost_price;
    }
    soldCogs = round2(soldCogs);

    const activeRecurringTotal = round2(
      recurringExpenses
        .filter((e) => e.isActive)
        .reduce((s, e) => s + (Number(e.amount) || 0), 0)
    );
    const oneTimeTotal = round2(
      ops.oneTimeExpenses.reduce((s, e) => s + (Number(e.amount) || 0), 0)
    );

    const totalRevenue = round2(stallRevenueCombined + subsidizedRevenueEstimate);
    const totalExpenses = round2(
      soldCogs + wasteSummary.weightedWasteCost + activeRecurringTotal + oneTimeTotal
    );
    const netProfit = round2(totalRevenue - totalExpenses);

    return {
      subsidizedRevenueEstimate,
      totalRevenue,
      soldCogs,
      weightedWasteCost: wasteSummary.weightedWasteCost,
      activeRecurringTotal,
      oneTimeTotal,
      netProfit,
    };
  }, [
    weekOrders,
    step1Rows,
    ops.leftoverQty,
    ops.oneTimeExpenses,
    recurringExpenses,
    stallRevenueCombined,
    wasteSummary.weightedWasteCost,
  ]);

  const handleSaveCurrentToCloud = async (successMsg: string) => {
    setSavingCloud(true);
    setError('');
    try {
      // שמירת כמויות שלב 1 מתוכננות כדי שהשבוע הבא ילמד מהן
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

  // --- רכיב סופר שטרות ומטבעות קומפקטי (לשלב 2 ו-3) ---
  const renderCashCounter = (mode: 'opening' | 'closing') => {
    const counts = mode === 'opening' ? register.openingCounts : register.closingCounts;
    const manualVal = mode === 'opening' ? register.openingManualTotal : register.closingManualTotal;
    const total = mode === 'opening' ? register.openingTotal : register.closingTotal;
    const countedSum = computeCountsTotal(counts);

    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2 bg-[#FAF6F0] rounded-xl px-3.5 py-2.5 border border-[#E8D5BE]">
          <div className="tabular-nums">
            <span className="text-xs font-bold text-slate-600 ml-2">
              {mode === 'opening' ? 'סה״כ פתיחת קופה:' : 'סה״כ סגירת קופה:'}
            </span>
            <span className="text-lg font-extrabold text-[#C85A17]">{formatILS(total)}</span>
          </div>
          <div className="flex items-center gap-2">
            <input
              type="number"
              inputMode="decimal"
              min="0"
              step="any"
              dir="ltr"
              placeholder={String(countedSum)}
              value={manualVal === null ? '' : String(manualVal)}
              onChange={(e) => updateCashManualTotal(mode, e.target.value)}
              className="w-24 px-2.5 py-1 rounded-lg border border-[#E8D5BE] bg-white text-left text-xs font-bold tabular-nums"
              title="סכום ישיר (אופציונלי)"
            />
            <button
              type="button"
              onClick={() => resetCashCounts(mode)}
              className="p-1.5 rounded-lg border border-[#E8D5BE] bg-white hover:bg-slate-50 text-slate-500"
              title="אפס ספירה"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-[#E8D5BE] divide-y divide-[#F1E6D8]">
          {ISRAELI_DENOMINATIONS.map((d) => {
            const key = String(d.value);
            const count = Number(counts[key]) || 0;
            const rowSum = round2(count * d.value);
            return (
              <div
                key={key}
                className="px-3 py-2 flex items-center justify-between gap-2"
              >
                <button
                  type="button"
                  onClick={() => updateCashCount(mode, key, count + 1)}
                  className="inline-flex items-center gap-2 text-right active:scale-95 transition-transform"
                  title="לחץ להוספת יחידה"
                >
                  <span
                    className={`min-w-[54px] text-center px-2 py-1 rounded-lg text-xs font-extrabold tabular-nums border ${
                      d.kind === 'bill'
                        ? 'bg-[#1E242B] text-white border-slate-700'
                        : 'bg-[#FAF6F0] text-slate-900 border-[#D9C5AD]'
                    }`}
                  >
                    {d.label}
                  </span>
                  <span className="text-xs font-bold text-slate-500 tabular-nums">
                    {rowSum > 0 ? formatILS(rowSum) : '₪0'}
                  </span>
                </button>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => updateCashCount(mode, key, Math.max(0, count - 1))}
                    className="w-8 h-8 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center active:scale-95"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <input
                    type="number"
                    inputMode="numeric"
                    min="0"
                    dir="ltr"
                    value={count === 0 ? '' : String(count)}
                    placeholder="0"
                    onChange={(e) => updateCashCount(mode, key, Number(e.target.value) || 0)}
                    className="w-12 h-8 text-center rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-extrabold tabular-nums"
                  />
                  <button
                    type="button"
                    onClick={() => updateCashCount(mode, key, count + 1)}
                    className="w-8 h-8 rounded-lg bg-[#C85A17] text-white flex items-center justify-center active:scale-95"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  return (
    <div className="max-w-3xl mx-auto space-y-3 pb-6">
      {/* כותרת עליונה + בורר יום שישי */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-extrabold text-slate-900">פתיחת וסגירת דוכן</h1>
          <p className="text-xs text-slate-500">{formatFridayLabel(fridayDate)}</p>
        </div>
        <FridaySelector value={fridayDate} onChange={setFridayDate} />
      </div>

      {/* פס שלבים קומפקטי (Stepper: 1 -> 2 -> 3 -> 4 -> 5) */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] p-1.5 grid grid-cols-5 gap-1">
        {STEPS.map((s) => {
          const active = step === s.id;
          const done = step > s.id;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => setStep(s.id)}
              className={`px-1.5 py-2 rounded-xl text-center transition-colors ${
                active
                  ? 'bg-[#C85A17] text-white'
                  : done
                  ? 'bg-emerald-50 text-emerald-900 hover:bg-emerald-100'
                  : 'text-slate-600 hover:bg-[#FAF6F0]'
              }`}
            >
              <div className="text-[11px] font-extrabold tabular-nums">{s.id}</div>
              <div className="text-[10px] sm:text-xs font-bold leading-tight truncate mt-0.5">
                {s.short}
              </div>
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

      {/* ==================== שלב 1: תכנון והזמנה לספקים (מנוע לומד) ==================== */}
      {step === 1 && (
        <div className="space-y-3">
          {/* כפתורי שליחה לספקים עם עריכת פרטים */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {(['bakery', 'giat'] as const).map((supKey) => {
              const sup = suppliers[supKey];
              const totalUnits = step1Rows
                .filter((r) => r.supplierKey === supKey)
                .reduce((s, r) => s + r.finalOrderedQty, 0);
              return (
                <div
                  key={supKey}
                  className="flex items-center gap-1.5 bg-white rounded-xl border border-[#E8D5BE] p-1.5"
                >
                  <button
                    type="button"
                    onClick={() => handleSendSupplierWhatsApp(supKey)}
                    className="flex-1 py-2 px-3 rounded-lg bg-[#25D366] hover:bg-[#1EB958] text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
                  >
                    <Send className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">
                      שלח הזמנה ל{sup.name} ({totalUnits} יח׳)
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openSupplierEdit(supKey)}
                    className="p-2 rounded-lg border border-[#E8D5BE] bg-[#FAF6F0] hover:bg-[#F3E9DC] text-slate-600"
                    title={`ערוך טלפון/פרטי ${sup.name}`}
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                </div>
              );
            })}
          </div>

          {loading ? (
            <div className="py-8 text-center text-xs text-slate-500">טוען נתוני הזמנות...</div>
          ) : (
            (['bakery', 'giat'] as const).map((supKey) => {
              const rows = step1Rows.filter((r) => r.supplierKey === supKey);
              if (rows.length === 0) return null;
              return (
                <div key={supKey} className="bg-white rounded-2xl border border-[#E8D5BE] overflow-hidden">
                  <div className="px-3.5 py-2 bg-[#FAF6F0] border-b border-[#E8D5BE] flex items-center justify-between text-xs font-extrabold text-slate-800">
                    <span>{suppliers[supKey].name}</span>
                    <span className="tabular-nums text-[#C85A17]">
                      סה״כ להזמנה: {rows.reduce((s, r) => s + r.finalOrderedQty, 0)} יח׳
                    </span>
                  </div>
                  <div className="divide-y divide-[#F1E6D8]">
                    {rows.map((r) => (
                      <div
                        key={r.product.id}
                        className="px-3.5 py-2.5 flex items-center justify-between gap-2"
                      >
                        <div className="min-w-0">
                          <div className="font-bold text-sm text-slate-900 truncate">
                            {r.product.name}
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-600 mt-0.5 tabular-nums">
                            <span>מסובסדות: <strong>{r.recurringQty}</strong></span>
                            <span>·</span>
                            <span>שישי: <strong>{r.fridayQty}</strong></span>
                            <span>·</span>
                            <span className="text-[#8A330B] font-bold">
                              המלצה: {r.recommendedTotal}
                            </span>
                          </div>
                          <div className="text-[10px] text-slate-500 mt-0.5 tabular-nums">
                            {r.prevExtraOrdered !== null
                              ? `שישי קודם (חופשי): הוזמן ${r.prevExtraOrdered} · נמכר ${r.prevExtraSold} · נשאר ${r.prevLeftover}`
                              : 'אין נתוני שישי קודם עדיין'}
                          </div>
                        </div>

                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              updateSupplierOrderedQty(
                                r.product.id,
                                r.closedTotal,
                                Math.max(0, r.finalOrderedQty - 1)
                              )
                            }
                            className="w-8 h-8 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <input
                            type="number"
                            inputMode="numeric"
                            min="0"
                            dir="ltr"
                            value={r.finalOrderedQty}
                            onChange={(e) =>
                              updateSupplierOrderedQty(
                                r.product.id,
                                r.closedTotal,
                                Number(e.target.value) || 0
                              )
                            }
                            className="w-12 h-8 text-center rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-extrabold tabular-nums"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              updateSupplierOrderedQty(
                                r.product.id,
                                r.closedTotal,
                                r.finalOrderedQty + 1
                              )
                            }
                            className="w-8 h-8 rounded-lg bg-[#C85A17] text-white flex items-center justify-center"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* ==================== שלב 2: פתיחת קופה ==================== */}
      {step === 2 && (
        <div className="space-y-3">
          {renderCashCounter('opening')}
          <div className="flex justify-end">
            <button
              type="button"
              disabled={savingCloud}
              onClick={() => void handleSaveCurrentToCloud('✓ סכום פתיחת הקופה נשמר בענן')}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-extrabold"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingCloud ? 'שומר...' : 'שמור פתיחת קופה בענן'}</span>
            </button>
          </div>
        </div>
      )}

      {/* ==================== שלב 3: תקבולים וסגירת קופה ==================== */}
      {step === 3 && (
        <div className="space-y-3">
          {/* שורת סיכום חיה */}
          <div className="bg-[#1E242B] text-white rounded-2xl px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
            <div>
              <span className="text-slate-300 ml-1.5">פדיון מזומן נטו (סגירה פחות פתיחה):</span>
              <strong className="text-sm text-emerald-400">{formatILS(netCashRevenue)}</strong>
            </div>
            <div>
              <span className="text-slate-300 ml-1.5">סה״כ פדיון כולל (מזומן + דיגיטל):</span>
              <strong className="text-base text-amber-300">{formatILS(stallRevenueCombined)}</strong>
            </div>
          </div>

          {/* תקבולים דיגיטליים */}
          <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5 space-y-2.5">
            <div className="text-xs font-extrabold text-slate-800">תקבולים דיגיטליים</div>
            <div className="grid grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">Bit (₪)</label>
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  dir="ltr"
                  value={ops.digitalBit || ''}
                  placeholder="0"
                  onChange={(e) => updateDigitalField('digitalBit', e.target.value)}
                  className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm font-bold tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">PayBox (₪)</label>
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  dir="ltr"
                  value={ops.digitalPaybox || ''}
                  placeholder="0"
                  onChange={(e) => updateDigitalField('digitalPaybox', e.target.value)}
                  className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm font-bold tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">אחר (₪)</label>
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="any"
                  dir="ltr"
                  value={ops.digitalOther || ''}
                  placeholder="0"
                  onChange={(e) => updateDigitalField('digitalOther', e.target.value)}
                  className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm font-bold tabular-nums"
                />
              </div>
            </div>
            <input
              type="text"
              value={ops.digitalOtherNote}
              onChange={(e) => updateDigitalField('digitalOtherNote', e.target.value)}
              placeholder="הערה לתקבול אחר (למשל העברה בנקאית / אשראי)"
              className="w-full px-3 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs"
            />
          </div>

          {/* ספירת מזומן בסגירת קופה */}
          {renderCashCounter('closing')}
        </div>
      )}

      {/* ==================== שלב 4: מלאי שנשאר ופחת חכם לפי מוצר ==================== */}
      {step === 4 && (
        <div className="space-y-3">
          <div className="bg-[#FAF6F0] rounded-2xl border border-[#E8D5BE] px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
            <span>
              עלות פחת משוקללת: <strong className="text-red-700">{formatILS(wasteSummary.weightedWasteCost)}</strong>
            </span>
            <span>
              מלאי נשמר לשבוע הבא: <strong className="text-emerald-700">{formatILS(wasteSummary.savedNextWeekValue)}</strong>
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
                    onChange={(e) => updateLeftoverQty(r.product.id, Number(e.target.value) || 0)}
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

      {/* ==================== שלב 5: סיכום רווח נטו והוצאות קבועות מתחדשות ==================== */}
      {step === 5 && (
        <div className="space-y-3">
          {/* סיכום רווח והפסד חד וברור */}
          <div className="bg-white rounded-2xl border border-[#E8D5BE] divide-y divide-[#F1E6D8] overflow-hidden text-sm tabular-nums">
            <div className="px-4 py-2.5 flex items-center justify-between">
              <span className="text-slate-600">
                פדיון כולל (מזומן נטו + ביט + פייבוקס + אחר{pnlSummary.subsidizedRevenueEstimate > 0 ? ' + סבסודים' : ''})
              </span>
              <span className="font-extrabold text-emerald-700">{formatILS(pnlSummary.totalRevenue)}</span>
            </div>
            <div className="px-4 py-2.5 flex items-center justify-between">
              <span className="text-slate-600">עלות סחורה שנמכרה</span>
              <span className="font-bold text-slate-900">-{formatILS(pnlSummary.soldCogs)}</span>
            </div>
            <div className="px-4 py-2.5 flex items-center justify-between">
              <span className="text-slate-600">עלות פחת משוקללת</span>
              <span className="font-bold text-red-700">-{formatILS(pnlSummary.weightedWasteCost)}</span>
            </div>
            <div className="px-4 py-2.5 flex items-center justify-between">
              <span className="text-slate-600">הוצאות קבועות מתחדשות</span>
              <span className="font-bold text-slate-900">-{formatILS(pnlSummary.activeRecurringTotal)}</span>
            </div>
            <div className="px-4 py-2.5 flex items-center justify-between">
              <span className="text-slate-600">הוצאות חד-פעמיות ליום זה</span>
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
          </div>

          {/* הוצאות קבועות מתחדשות (נמשכות אוטומטית לכל יום שישי) */}
          <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5 space-y-2.5">
            <div className="text-xs font-extrabold text-slate-800">
              הוצאות קבועות מתחדשות (שכירות, דלק, אריזות — נמשכות אוטומטית לכל שישי)
            </div>
            {recurringExpenses.length > 0 && (
              <div className="divide-y divide-[#F1E6D8] border border-[#F1E6D8] rounded-xl">
                {recurringExpenses.map((exp) => (
                  <div key={exp.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                    <label className="inline-flex items-center gap-2 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={exp.isActive}
                        onChange={() => toggleRecurringExpense(exp.id)}
                        className="w-4 h-4 accent-[#C85A17]"
                      />
                      <span className={exp.isActive ? 'font-bold text-slate-900' : 'line-through text-slate-400'}>
                        {exp.title}
                      </span>
                    </label>
                    <div className="flex items-center gap-2 tabular-nums">
                      <span className="font-bold text-slate-800">{formatILS(exp.amount)}</span>
                      <button
                        type="button"
                        onClick={() => removeRecurringExpense(exp.id)}
                        className="p-1 text-slate-400 hover:text-red-600"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
            <form onSubmit={addRecurringExpense} className="flex items-center gap-2">
              <input
                type="text"
                value={newRecurringTitle}
                onChange={(e) => setNewRecurringTitle(e.target.value)}
                placeholder="שם הוצאה מתחדשת (למשל דלק)"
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

          {/* הוצאות חד-פעמיות ליום זה */}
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
                '✓ סיכום יום השישי נשמר בענן וישמש את המנוע הלומד בשבוע הבא'
              )
            }
            className="w-full py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-sm font-extrabold inline-flex items-center justify-center gap-2"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>{savingCloud ? 'שומר בענן...' : 'שמור סיכום יום שישי בענן'}</span>
          </button>

          {subsidizedOverview && (
            <div className="text-[11px] text-slate-500 text-center">
              נתונים אלו נשמרים כהיסטוריה שבועית ב-Supabase ומזינים אוטומטית את המלצות שלב 1 בשבוע הבא.
            </div>
          )}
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

        <span className="text-xs font-bold text-slate-500 tabular-nums">
          שלב {step} מתוך 5
        </span>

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

      {/* מודאל עריכת פרטי ספק (מאפייה / פיצוחי גיאת) */}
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
    </div>
  );
}
