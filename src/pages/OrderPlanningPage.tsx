import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChefHat,
  Plus,
  Minus,
  Save,
  Copy,
  Check,
  Share2,
  RotateCcw,
  CheckCircle2,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { downloadCsv } from '../lib/csvExport';
import { formatFridayLabel, formatILS, getFridayTimeframeStyle } from '../lib/format';
import { buildWhatsAppShareUrl, formatProductionWhatsApp } from '../lib/whatsappFormat';
import { loadFridayOps } from '../lib/stallOpsStore';
import { useFriday } from '../context/FridayContext';
import { FridaySelector } from '../components/FridaySelector';
import { TableExportActions } from '../components/TableExportActions';
import type { AdminProduct, BusinessSettings, FridayInventoryItem } from '../types';

interface PlanningItem {
  product_id: number;
  product_name: string;
  cost_price: number;
  customer_price: number;
  customer_qty: number;
  supplier_qty: number;
  package_qty: number;
  closed_total: number;
  has_history: boolean;
  history_weeks_count: number;
  avg_free_sold: number;
  last_waste: number;
  recommended_extra: number;
  recommendation_reason: string;
  extra_stall_qty: number;
  has_saved_extra: boolean;
}

export function OrderPlanningPage() {
  const { fridayDate, setFridayDate, refreshTick, triggerRefresh } = useFriday();
  const [items, setItems] = useState<PlanningItem[]>([]);
  const [historyFridays, setHistoryFridays] = useState<string[]>([]);
  const [extras, setExtras] = useState<Record<number, number>>({});
  const [settings, setSettings] = useState<BusinessSettings | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState('');
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [planRes, setRes] = await Promise.all([
        apiFetch<{ friday_date: string; history_fridays: string[]; items: PlanningItem[] }>(
          `/api/planning?friday_date=${fridayDate}`
        ),
        apiFetch<{ settings: BusinessSettings }>('/api/settings'),
      ]);
      setItems(planRes.items || []);
      setHistoryFridays(planRes.history_fridays || []);
      setSettings(setRes.settings);

      const initialExtras: Record<number, number> = {};
      for (const it of planRes.items || []) {
        initialExtras[it.product_id] = it.has_saved_extra
          ? it.extra_stall_qty
          : it.recommended_extra;
      }
      setExtras(initialExtras);
      setIgnoredRowIds({});
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת תכנון ההזמנה');
    } finally {
      setLoading(false);
    }
  }, [fridayDate]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshTick]);

  const [ignoreClosedOrders, setIgnoreClosedOrders] = useState(false);
  const [ignoredRowIds, setIgnoredRowIds] = useState<Record<number, boolean>>({});
  const [refFridayDate, setRefFridayDate] = useState(() => {
    const d = new Date(`${fridayDate}T12:00:00`);
    d.setDate(d.getDate() - 7);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });
  const [refInventoryItems, setRefInventoryItems] = useState<FridayInventoryItem[]>([]);
  const [catalogProducts, setCatalogProducts] = useState<AdminProduct[]>([]);
  const [addCatalogOpen, setAddCatalogOpen] = useState(false);
  const [pickedCatalogId, setPickedCatalogId] = useState('');
  const [pickedCatalogQty, setPickedCatalogQty] = useState('1');

  useEffect(() => {
    const d = new Date(`${fridayDate}T12:00:00`);
    if (!Number.isNaN(d.getTime())) {
      d.setDate(d.getDate() - 7);
      setRefFridayDate(
        `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      );
    }
  }, [fridayDate]);

  useEffect(() => {
    apiFetch<{ items: FridayInventoryItem[] }>(`/api/inventory?friday_date=${refFridayDate}`)
      .then((r) => setRefInventoryItems(r.items || []))
      .catch(() => setRefInventoryItems([]));
  }, [refFridayDate]);

  useEffect(() => {
    apiFetch<{ products: AdminProduct[] }>('/api/products')
      .then((r) => setCatalogProducts(r.products || []))
      .catch(() => {});
  }, [refreshTick]);

  const refMetricsByProduct = useMemo(() => {
    const ops = loadFridayOps(refFridayDate);
    const map = new Map<number, { casualSold: number; leftover: number }>();
    for (const r of refInventoryItems) {
      const leftover = Math.max(0, Number(ops.leftoverQty?.[r.product_id] ?? 0));
      const suppliedExtra = Math.max(
        r.extra_stall_qty,
        Math.max(0, Number(ops.supplierOrderedQty?.[r.product_id] ?? 0) - r.ordered_total)
      );
      map.set(r.product_id, {
        casualSold: Math.max(0, suppliedExtra - leftover),
        leftover,
      });
    }
    return map;
  }, [refInventoryItems, refFridayDate]);

  const handleAddProductFromCatalog = () => {
    const pid = Number(pickedCatalogId);
    const qty = Math.max(0, Math.floor(Number(pickedCatalogQty) || 0));
    const prod = catalogProducts.find((p) => p.id === pid);
    if (!prod) return;
    if (!items.some((it) => it.product_id === pid)) {
      setItems((prev) => [
        ...prev,
        {
          product_id: prod.id,
          product_name: prod.name,
          cost_price: prod.cost_price,
          customer_price: prod.customer_price,
          customer_qty: 0,
          supplier_qty: 0,
          package_qty: 0,
          closed_total: 0,
          extra_stall_qty: qty,
          has_saved_extra: true,
          recommended_extra: 0,
          recommendation_reason: 'נוסף מהמחירון המרכזי',
          avg_free_sold: 0,
          last_waste: 0,
          last_extra: 0,
          has_history: false,
          history_weeks_count: 0,
        },
      ]);
    }
    setExtras((prev) => ({ ...prev, [pid]: (prev[pid] ?? 0) + qty }));
    setAddCatalogOpen(false);
    setPickedCatalogId('');
    setPickedCatalogQty('1');
    setSavedMsg('');
  };

  const getEffectiveClosed = (it: PlanningItem) =>
    ignoreClosedOrders || ignoredRowIds[it.product_id] ? 0 : it.closed_total;

  const setExtraFor = (productId: number, value: number) => {
    const clean = Math.max(0, Math.floor(Number(value) || 0));
    setExtras((prev) => ({ ...prev, [productId]: clean }));
    setSavedMsg('');
  };

  const resetRowToZero = (productId: number) => {
    setExtras((prev) => ({ ...prev, [productId]: 0 }));
    setIgnoredRowIds((prev) => ({ ...prev, [productId]: true }));
    setSavedMsg('');
  };

  const resetAllExtrasToZero = () => {
    const next: Record<number, number> = {};
    for (const it of items) next[it.product_id] = 0;
    setExtras(next);
    setSavedMsg('');
  };

  const applyAllRecommendations = () => {
    const next: Record<number, number> = {};
    for (const it of items) {
      next[it.product_id] = it.recommended_extra;
    }
    setExtras(next);
    setIgnoreClosedOrders(false);
    setIgnoredRowIds({});
    setSavedMsg('');
  };

  const handleSavePlan = async () => {
    setSaving(true);
    setError('');
    setSavedMsg('');
    try {
      await apiFetch('/api/planning', {
        method: 'PUT',
        body: JSON.stringify({
          friday_date: fridayDate,
          items: items.map((it) => ({
            product_id: it.product_id,
            extra_stall_qty: extras[it.product_id] ?? 0,
          })),
        }),
      });
      triggerRefresh();
      setSavedMsg('התכנון נשמר וסונכרן לענן');
      setTimeout(() => setSavedMsg(''), 3000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת התכנון');
    } finally {
      setSaving(false);
    }
  };

  const summary = useMemo(() => {
    let customerUnits = 0;
    let supplierUnits = 0;
    let packageUnits = 0;
    let closedUnits = 0;
    let extraUnits = 0;
    let totalCost = 0;

    for (const it of items) {
      const ex = extras[it.product_id] ?? 0;
      const closed = getEffectiveClosed(it);
      const total = closed + ex;
      if (closed > 0) {
        customerUnits += it.customer_qty;
        supplierUnits += it.supplier_qty;
        packageUnits += it.package_qty;
      }
      closedUnits += closed;
      extraUnits += ex;
      totalCost += total * it.cost_price;
    }

    return {
      customerUnits,
      supplierUnits,
      packageUnits,
      closedUnits,
      extraUnits,
      grandTotalUnits: closedUnits + extraUnits,
      totalCost: Math.round(totalCost * 100) / 100,
    };
  }, [items, extras, ignoreClosedOrders, ignoredRowIds]);

  const whatsappText = useMemo(() => {
    const invItems: FridayInventoryItem[] = items.map((it) => {
      const ex = extras[it.product_id] ?? 0;
      const closed = getEffectiveClosed(it);
      return {
        product_id: it.product_id,
        product_name: it.product_name,
        cost_price: it.cost_price,
        customer_price: it.customer_price,
        supplier_qty: closed > 0 ? it.supplier_qty : 0,
        customer_qty: closed > 0 ? it.customer_qty : 0,
        charity_qty: closed > 0 ? it.package_qty : 0,
        ordered_total: closed,
        extra_stall_qty: ex,
        total_to_bake: closed + ex,
      };
    });
    return formatProductionWhatsApp(fridayDate, invItems, settings);
  }, [items, extras, ignoreClosedOrders, ignoredRowIds, fridayDate, settings]);

  const whatsappUrl = useMemo(() => buildWhatsAppShareUrl(whatsappText), [whatsappText]);

  const handleCopyWhatsApp = async () => {
    await navigator.clipboard.writeText(whatsappText);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const timeframeStyle = getFridayTimeframeStyle(fridayDate);

  return (
    <div className={`space-y-5 transition-colors ${timeframeStyle.containerCls}`}>
      {timeframeStyle.bannerText && (
        <div className={`px-3.5 py-2 rounded-2xl border text-xs font-extrabold ${timeframeStyle.bannerCls}`}>
          📅 {timeframeStyle.bannerText}
        </div>
      )}
      {/* כותרת ופעולות */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div>
          <h2 className="font-serif text-3xl font-bold text-slateink-800 flex items-center gap-2.5">
            <ChefHat className="w-7 h-7 text-[#C85A17]" />
            <span>תכנון הזמנה למאפייה</span>
          </h2>
          <p className="text-sm text-slate-600 mt-1">
            ריכוז הזמנות סגורות ל-{formatFridayLabel(fridayDate)} + המלצה למכירה חופשית לפי{' '}
            {historyFridays.length > 0
              ? `${historyFridays.length} שבועות קודמים`
              : 'אומדן התחלתי'}
            .
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <TableExportActions
            onExportExcel={() =>
              downloadCsv(
                `תכנון-מאפייה-${fridayDate}.csv`,
                ['מוצר', 'הזמנות לקוחות', 'הזמנות ספקים', 'מסובסדות', 'סה״כ סגור', 'תוספת לדוכן', 'סה״כ לאפייה', 'עלות ליח׳', 'סה״כ עלות'],
                items.map((it) => {
                  const ex = extras[it.product_id] ?? 0;
                  const tot = it.closed_total + ex;
                  return [
                    it.product_name,
                    it.customer_qty,
                    it.supplier_qty,
                    it.package_qty,
                    it.closed_total,
                    ex,
                    tot,
                    it.cost_price,
                    Math.round(tot * it.cost_price * 100) / 100,
                  ];
                })
              )
            }
          />
          <FridaySelector value={fridayDate} onChange={setFridayDate} />
          <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white border border-[#E8D5BE] text-[11px] font-bold text-slate-700">
            <span>השוואה:</span>
            <input
              type="date"
              dir="ltr"
              value={refFridayDate}
              onChange={(e) => setRefFridayDate(e.target.value)}
              className="bg-transparent text-xs font-extrabold tabular-nums focus:outline-none"
            />
          </label>
          <button
            type="button"
            onClick={() => setAddCatalogOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white text-xs font-extrabold"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>הוסף מוצר מהמחירון</span>
          </button>
          <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-[#E8D5BE] text-xs font-extrabold text-slate-800 cursor-pointer">
            <input
              type="checkbox"
              checked={ignoreClosedOrders}
              onChange={(e) => {
                setIgnoreClosedOrders(e.target.checked);
                if (!e.target.checked) setIgnoredRowIds({});
              }}
              className="w-4 h-4 accent-[#C85A17]"
            />
            <span>הזמנה נקייה (התעלם מהזמנות סגורות)</span>
          </label>
          <button
            type="button"
            onClick={resetAllExtrasToZero}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white hover:bg-red-50 border border-red-200 text-xs font-extrabold text-red-700"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>אפס תוספות ל-0</span>
          </button>
          <button
            type="button"
            onClick={applyAllRecommendations}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white hover:bg-[#FAF6F0] border border-[#E8D5BE] text-xs font-extrabold text-slate-700"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>אפס להמלצות</span>
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSavePlan}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-60 text-white text-xs font-extrabold"
          >
            <Save className="w-4 h-4" />
            <span>{saving ? 'שומר...' : 'שמור תכנון בענן'}</span>
          </button>
        </div>
      </div>

      {addCatalogOpen && (
        <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5 flex flex-wrap items-center gap-2">
          <span className="text-xs font-extrabold text-slate-700">בחר מוצר מהמחירון המרכזי:</span>
          <select
            value={pickedCatalogId}
            onChange={(e) => setPickedCatalogId(e.target.value)}
            className="flex-1 min-w-[180px] px-3 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold"
          >
            <option value="">-- בחר מוצר --</option>
            {catalogProducts.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} (עלות {formatILS(p.cost_price)})
              </option>
            ))}
          </select>
          <input
            type="number"
            min="0"
            dir="ltr"
            value={pickedCatalogQty}
            onChange={(e) => setPickedCatalogQty(e.target.value)}
            className="w-20 px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] text-center text-xs font-extrabold tabular-nums"
          />
          <button
            type="button"
            disabled={!pickedCatalogId}
            onClick={handleAddProductFromCatalog}
            className="px-3.5 py-1.5 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-40 text-white text-xs font-extrabold"
          >
            הוסף להזמנה
          </button>
        </div>
      )}

      {savedMsg && (
        <div className="px-4 py-3 rounded-2xl bg-emerald-50 border border-emerald-300 text-emerald-900 text-xs font-extrabold flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
          <span>{savedMsg}</span>
        </div>
      )}

      {error && (
        <div className="px-4 py-3 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-sm font-bold">
          {error}
        </div>
      )}

      {/* כרטיסי סיכום */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
        <div className="bg-white rounded-2xl p-4 border border-[#E8D5BE]/80 shadow-soft">
          <div className="text-xs font-bold text-slate-500">הזמנות סגורות</div>
          <div className="text-2xl font-extrabold text-slate-900 mt-1">
            {summary.closedUnits.toLocaleString('he-IL')}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            פרטיים: {summary.customerUnits} · ספקים: {summary.supplierUnits} · מארזים: {summary.packageUnits}
          </div>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-[#E8D5BE]/80 shadow-soft">
          <div className="text-xs font-bold text-slate-500">תוספת למכירה חופשית</div>
          <div className="text-2xl font-extrabold text-amber-700 mt-1">
            {summary.extraUnits.toLocaleString('he-IL')}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">מלאי חופשי לדוכן</div>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-[#E8D5BE]/80 shadow-soft">
          <div className="text-xs font-bold text-slate-500">סה״כ להזמנה למאפייה</div>
          <div className="text-2xl font-extrabold text-[#C85A17] mt-1">
            {summary.grandTotalUnits.toLocaleString('he-IL')}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">סגורות + תוספת לדוכן</div>
        </div>

        <div className="bg-white rounded-2xl p-4 border border-[#E8D5BE]/80 shadow-soft">
          <div className="text-xs font-bold text-slate-500">עלות משוערת במזומן</div>
          <div className="text-2xl font-extrabold text-emerald-700 mt-1">
            {formatILS(summary.totalCost)}
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">לפי מחירי עלות במחירון</div>
        </div>
      </div>

      {/* טבלת תכנון מוצרים */}
      {loading ? (
        <div className="bg-white rounded-2xl p-10 text-center text-slate-400 border border-[#E8D5BE]">
          טוען נתוני תכנון והיסטוריה...
        </div>
      ) : (
        <div className="bg-white rounded-3xl border border-[#E8D5BE] shadow-soft overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-right text-sm">
              <thead className="bg-[#FAF6F0] border-b border-[#E8D5BE] text-xs font-extrabold text-slate-600">
                <tr>
                  <th className="py-3 px-4">מוצר</th>
                  <th className="py-3 px-2.5 text-center">פרטיים</th>
                  <th className="py-3 px-2.5 text-center">ספקים</th>
                  <th className="py-3 px-2.5 text-center">פירוק מארזים</th>
                  <th className="py-3 px-3 text-center">סה״כ סגורות</th>
                  <th className="py-3 px-2.5 text-center bg-sky-50/70">נמכר למזדמנים ({refFridayDate.slice(5)})</th>
                  <th className="py-3 px-2.5 text-center bg-amber-50/70">נשאר / פחת ({refFridayDate.slice(5)})</th>
                  <th className="py-3 px-3">המלצה למכירה חופשית</th>
                  <th className="py-3 px-3 text-center">תוספת לדוכן (ידני)</th>
                  <th className="py-3 px-4 text-center">סה״כ להזמנה</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F3E9DC] tabular-nums">
                {items.map((it) => {
                  const extraVal = extras[it.product_id] ?? 0;
                  const effectiveClosed = getEffectiveClosed(it);
                  const finalTotal = effectiveClosed + extraVal;
                  return (
                    <tr
                      key={it.product_id}
                      className={finalTotal > 0 ? 'bg-white hover:bg-[#FFFBF5]' : 'bg-slate-50/40'}
                    >
                      <td className="py-3 px-4">
                        <div className="font-bold text-slate-900">{it.product_name}</div>
                        <div className="text-[11px] text-slate-500">
                          עלות: {formatILS(it.cost_price)}
                        </div>
                      </td>
                      <td className="py-3 px-2.5 text-center font-semibold text-slate-700">
                        {effectiveClosed > 0 ? (it.customer_qty || '—') : '—'}
                      </td>
                      <td className="py-3 px-2.5 text-center font-semibold text-slate-700">
                        {effectiveClosed > 0 ? (it.supplier_qty || '—') : '—'}
                      </td>
                      <td className="py-3 px-2.5 text-center font-semibold text-purple-800">
                        {effectiveClosed > 0 ? (it.package_qty || '—') : '—'}
                      </td>
                      <td className="py-3 px-3 text-center font-extrabold text-slate-900">
                        {effectiveClosed}
                      </td>
                      <td className="py-3 px-2.5 text-center bg-sky-50/40 font-bold text-sky-900">
                        {refMetricsByProduct.get(it.product_id)?.casualSold || '—'}
                      </td>
                      <td className="py-3 px-2.5 text-center bg-amber-50/40 font-bold text-amber-900">
                        {refMetricsByProduct.get(it.product_id)?.leftover || '—'}
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-2">
                          <span className="font-extrabold text-slate-900">
                            {it.recommended_extra} יח׳
                          </span>
                          {extraVal !== it.recommended_extra && (
                            <button
                              type="button"
                              onClick={() => setExtraFor(it.product_id, it.recommended_extra)}
                              className="text-[10px] font-bold text-[#C85A17] hover:underline"
                            >
                              החל
                            </button>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          {it.recommendation_reason}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setExtraFor(it.product_id, extraVal - 1)}
                            className="w-7 h-7 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center hover:bg-[#F3E9DC]"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <input
                            type="number"
                            min="0"
                            inputMode="numeric"
                            dir="ltr"
                            value={extraVal}
                            onChange={(e) => setExtraFor(it.product_id, Number(e.target.value))}
                            className="w-14 h-7 rounded-lg border border-[#E8D5BE] bg-white text-center font-extrabold text-xs focus:border-[#C85A17] focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => setExtraFor(it.product_id, extraVal + 1)}
                            className="w-7 h-7 rounded-lg bg-[#C85A17] text-white flex items-center justify-center hover:bg-[#A9440F]"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-center">
                        <div className="inline-flex items-center gap-1.5">
                          <span
                            className={`inline-block min-w-[44px] px-2.5 py-1 rounded-xl font-extrabold text-sm ${
                              finalTotal > 0
                                ? 'bg-[#2B1B12] text-amber-50'
                                : 'bg-slate-100 text-slate-400'
                            }`}
                          >
                            {finalTotal}
                          </span>
                          {finalTotal > 0 && (
                            <button
                              type="button"
                              onClick={() => resetRowToZero(it.product_id)}
                              className="px-1.5 py-1 rounded-lg border border-red-200 text-red-600 hover:bg-red-50 text-[10px] font-bold"
                              title="אפס שורה זו ל-0"
                            >
                              0
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot className="bg-[#FAF6F0] border-t-2 border-[#E8D5BE] font-extrabold text-xs tabular-nums">
                <tr>
                  <td className="py-3.5 px-4 text-slate-900">סה״כ</td>
                  <td className="py-3.5 px-2.5 text-center">{summary.customerUnits}</td>
                  <td className="py-3.5 px-2.5 text-center">{summary.supplierUnits}</td>
                  <td className="py-3.5 px-2.5 text-center text-purple-800">{summary.packageUnits}</td>
                  <td className="py-3.5 px-3 text-center text-slate-900">{summary.closedUnits}</td>
                  <td className="py-3.5 px-2.5 text-center text-slate-400">—</td>
                  <td className="py-3.5 px-2.5 text-center text-slate-400">—</td>
                  <td className="py-3.5 px-3 text-slate-500">
                    עלות: {formatILS(summary.totalCost)}
                  </td>
                  <td className="py-3.5 px-3 text-center text-amber-800">{summary.extraUnits}</td>
                  <td className="py-3.5 px-4 text-center text-base text-[#C85A17]">
                    {summary.grandTotalUnits}
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        </div>
      )}

      {/* סרגל שליחה והעתקה למאפייה */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="text-xs text-slate-600">
          <span className="font-extrabold text-slate-900">שליחת הזמנה למאפייה:</span>{' '}
          {summary.grandTotalUnits} יחידות בסה״כ ({formatILS(summary.totalCost)} עלות משוערת)
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleCopyWhatsApp}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#FAF6F0] hover:bg-[#F3E9DC] border border-[#E8D5BE] text-xs font-extrabold text-slate-800"
          >
            {copied ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
            <span>{copied ? 'ההזמנה הועתקה' : 'העתק הזמנה'}</span>
          </button>
          <a
            href={whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#25D366] hover:bg-[#1EB958] text-white text-xs font-extrabold"
          >
            <Share2 className="w-4 h-4" />
            <span>שלח הזמנה בוואטסאפ</span>
          </a>
        </div>
      </div>
    </div>
  );
}
