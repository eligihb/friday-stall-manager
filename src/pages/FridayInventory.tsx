import React, { useEffect, useState, useMemo } from 'react';
import { ChefHat, Check, Plus, Save } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatFridayLabel, formatILS, getNextFridayISO } from '../lib/format';
import { loadFridayOps } from '../lib/stallOpsStore';
import { FridaySelector } from '../components/FridaySelector';
import type { AdminProduct, FridayInventoryItem } from '../types';

function shiftDays(iso: string, days: number): string {
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function FridayInventory() {
  const [fridayDate, setFridayDate] = useState(getNextFridayISO());
  const [refFridayDate, setRefFridayDate] = useState(() => shiftDays(getNextFridayISO(), -7));
  const [items, setItems] = useState<FridayInventoryItem[]>([]);
  const [allCatalogProducts, setAllCatalogProducts] = useState<AdminProduct[]>([]);
  const [refItems, setRefItems] = useState<FridayInventoryItem[]>([]);
  const [extras, setExtras] = useState<Record<number, number>>({});
  const [savingId, setSavingId] = useState<number | null>(null);
  const [savedId, setSavedId] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [addPickerOpen, setAddPickerOpen] = useState(false);
  const [selectedCatalogId, setSelectedCatalogId] = useState('');
  const [selectedCatalogQty, setSelectedCatalogQty] = useState('1');

  useEffect(() => {
    setRefFridayDate(shiftDays(fridayDate, -7));
  }, [fridayDate]);

  const load = async () => {
    setLoading(true);
    try {
      const [res, prodRes] = await Promise.all([
        apiFetch<{ items: FridayInventoryItem[] }>(`/api/inventory?friday_date=${fridayDate}`),
        apiFetch<{ products: AdminProduct[] }>('/api/products').catch(() => ({ products: [] as AdminProduct[] })),
      ]);
      setItems(res.items);
      setAllCatalogProducts(prodRes.products || []);
      const map: Record<number, number> = {};
      for (const it of res.items) {
        map[it.product_id] = it.extra_stall_qty;
      }
      setExtras(map);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [fridayDate]);

  useEffect(() => {
    apiFetch<{ items: FridayInventoryItem[] }>(`/api/inventory?friday_date=${refFridayDate}`)
      .then((r) => setRefItems(r.items || []))
      .catch(() => setRefItems([]));
  }, [refFridayDate]);

  const refMetricsByProduct = useMemo(() => {
    const ops = loadFridayOps(refFridayDate);
    const map = new Map<number, { casualSold: number; leftover: number }>();
    for (const r of refItems) {
      const leftover = Math.max(0, Number(ops.leftoverQty?.[r.product_id] ?? 0));
      const suppliedExtra = Math.max(
        r.extra_stall_qty,
        Math.max(0, Number(ops.supplierOrderedQty?.[r.product_id] ?? 0) - r.ordered_total)
      );
      const casualSold = Math.max(0, suppliedExtra - leftover);
      map.set(r.product_id, { casualSold, leftover });
    }
    return map;
  }, [refItems, refFridayDate]);

  const saveExtra = async (item: FridayInventoryItem, overrideQty?: number) => {
    const qty = Math.max(0, Math.floor(Number(overrideQty ?? extras[item.product_id] ?? 0)));
    setSavingId(item.product_id);
    try {
      await apiFetch('/api/inventory', {
        method: 'PUT',
        body: JSON.stringify({
          friday_date: fridayDate,
          product_id: item.product_id,
          extra_stall_qty: qty,
        }),
      });
      setItems((prev) =>
        prev.map((row) =>
          row.product_id === item.product_id
            ? { ...row, extra_stall_qty: qty, total_to_bake: row.ordered_total + qty }
            : row
        )
      );
      setSavedId(item.product_id);
      setTimeout(() => setSavedId((cur) => (cur === item.product_id ? null : cur)), 1500);
    } finally {
      setSavingId(null);
    }
  };

  const handleAddFromCatalog = async () => {
    const pid = Number(selectedCatalogId);
    const qty = Math.max(0, Math.floor(Number(selectedCatalogQty) || 0));
    const prod = allCatalogProducts.find((p) => p.id === pid);
    if (!prod) return;
    const existing = items.find((i) => i.product_id === pid);
    if (existing) {
      const nextQty = (extras[pid] ?? existing.extra_stall_qty) + qty;
      setExtras((prev) => ({ ...prev, [pid]: nextQty }));
      await saveExtra(existing, nextQty);
    } else {
      const newItem: FridayInventoryItem = {
        product_id: prod.id,
        product_name: prod.name,
        cost_price: prod.cost_price,
        customer_price: prod.customer_price,
        supplier_qty: 0,
        customer_qty: 0,
        charity_qty: 0,
        ordered_total: 0,
        extra_stall_qty: qty,
        total_to_bake: qty,
      };
      setItems((prev) => [...prev, newItem]);
      setExtras((prev) => ({ ...prev, [pid]: qty }));
      await saveExtra(newItem, qty);
    }
    setAddPickerOpen(false);
    setSelectedCatalogId('');
    setSelectedCatalogQty('1');
  };

  const totals = useMemo(() => {
    return items.reduce(
      (acc, it) => {
        const extra = extras[it.product_id] ?? it.extra_stall_qty;
        const bake = it.ordered_total + extra;
        acc.ordered += it.ordered_total;
        acc.extra += extra;
        acc.bake += bake;
        acc.estCost += bake * it.cost_price;
        acc.estExtraRevenue += extra * it.customer_price;
        return acc;
      },
      { ordered: 0, extra: 0, bake: 0, estCost: 0, estExtraRevenue: 0 }
    );
  }, [items, extras]);

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="font-serif text-3xl font-bold text-slateink-800">סיכום רכש מהמאפייה וליקוט</h2>
          <p className="text-sm text-slate-600 mt-1">
            ריכוז אוטומטי של כלל ההזמנות מהמחירון המרכזי + השוואה לשישי ייחוס.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <FridaySelector value={fridayDate} onChange={setFridayDate} label="שישי:" />
          <FridaySelector value={refFridayDate} onChange={setRefFridayDate} label="השווה לשישי:" />
          <button
            type="button"
            onClick={() => setAddPickerOpen((v) => !v)}
            className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white text-xs font-extrabold"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>הוסף מוצר מהמחירון</span>
          </button>
        </div>
      </div>

      {addPickerOpen && (
        <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5 flex flex-wrap items-center gap-2">
          <span className="text-xs font-extrabold text-slate-700">בחר מוצר מהמחירון המרכזי:</span>
          <select
            value={selectedCatalogId}
            onChange={(e) => setSelectedCatalogId(e.target.value)}
            className="flex-1 min-w-[180px] px-3 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold"
          >
            <option value="">-- בחר מוצר --</option>
            {allCatalogProducts.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} (עלות {formatILS(p.cost_price)})
              </option>
            ))}
          </select>
          <input
            type="number"
            min="0"
            dir="ltr"
            value={selectedCatalogQty}
            onChange={(e) => setSelectedCatalogQty(e.target.value)}
            className="w-20 px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] text-center text-xs font-extrabold tabular-nums"
            placeholder="כמות"
          />
          <button
            type="button"
            disabled={!selectedCatalogId}
            onClick={() => void handleAddFromCatalog()}
            className="px-3.5 py-1.5 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-40 text-white text-xs font-extrabold"
          >
            הוסף להזמנה
          </button>
        </div>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 tabular-nums">
        <div className="bg-white rounded-2xl p-4 border border-[#E8D5BE]/80 shadow-soft">
          <div className="text-xs font-semibold text-slate-500">מוזמן מראש</div>
          <div className="text-2xl font-extrabold text-slate-900 mt-1.5">{totals.ordered}</div>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-[#E8D5BE]/80 shadow-soft">
          <div className="text-xs font-semibold text-slate-500">אקסטרה לדוכן</div>
          <div className="text-2xl font-extrabold text-[#C85A17] mt-1.5">{totals.extra}</div>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-[#E8D5BE]/80 shadow-soft">
          <div className="text-xs font-semibold text-slate-500">סה״כ לרכש מהמאפייה</div>
          <div className="text-2xl font-extrabold text-emerald-700 mt-1.5">{totals.bake}</div>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-[#E8D5BE]/80 shadow-soft">
          <div className="text-xs font-semibold text-slate-500">עלות רכש משוערת</div>
          <div className="text-2xl font-extrabold text-slate-900 mt-1.5">{formatILS(totals.estCost)}</div>
        </div>
      </div>

      {loading ? (
        <div className="bg-white rounded-2xl p-10 text-center text-slate-400 border border-[#E8D5BE]">
          טוען סיכום רכש וליקוט...
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-[#E8D5BE]/80 shadow-soft overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-[#F3E9DC]/70 text-slate-700 border-b border-[#E8D5BE] text-xs">
                  <th className="text-right py-3 px-4 font-bold">מוצר</th>
                  <th className="text-center py-3 px-2 font-bold">ספקים</th>
                  <th className="text-center py-3 px-2 font-bold">לקוחות</th>
                  <th className="text-center py-3 px-2 font-bold">מסובסדות</th>
                  <th className="text-center py-3 px-2 font-bold bg-sky-50/70" title={formatFridayLabel(refFridayDate)}>
                    נמכר למזדמנים ({refFridayDate.slice(5)})
                  </th>
                  <th className="text-center py-3 px-2 font-bold bg-amber-50/70" title={formatFridayLabel(refFridayDate)}>
                    נשאר / פחת ({refFridayDate.slice(5)})
                  </th>
                  <th className="text-center py-3 px-2 font-bold">אקסטרה לדוכן</th>
                  <th className="text-center py-3 px-3 font-bold bg-[#FFF7ED]">סה״כ לליקוט ורכש</th>
                  <th className="text-center py-3 px-2 font-bold">שמירה</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F3E9DC] tabular-nums">
                {items.map((it) => {
                  const curExtra = extras[it.product_id] ?? it.extra_stall_qty;
                  const dirty = curExtra !== it.extra_stall_qty;
                  const totalBake = it.ordered_total + curExtra;
                  const ref = refMetricsByProduct.get(it.product_id) || { casualSold: 0, leftover: 0 };
                  return (
                    <tr key={it.product_id} className="hover:bg-[#FDFBF7]">
                      <td className="py-3 px-4 font-bold text-slate-900">{it.product_name}</td>
                      <td className="py-3 px-2 text-center text-slate-700 font-semibold">{it.supplier_qty}</td>
                      <td className="py-3 px-2 text-center text-slate-700 font-semibold">{it.customer_qty}</td>
                      <td className="py-3 px-2 text-center text-purple-700 font-semibold">{it.charity_qty}</td>
                      <td className="py-3 px-2 text-center bg-sky-50/40 font-bold text-sky-900">
                        {ref.casualSold || '—'}
                      </td>
                      <td className="py-3 px-2 text-center bg-amber-50/40 font-bold text-amber-900">
                        {ref.leftover || '—'}
                      </td>
                      <td className="py-3 px-2 text-center">
                        <input
                          type="number"
                          inputMode="numeric"
                          min="0"
                          value={curExtra}
                          onChange={(e) =>
                            setExtras((prev) => ({
                              ...prev,
                              [it.product_id]: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                            }))
                          }
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' && dirty) void saveExtra(it);
                          }}
                          className="w-20 text-center py-1.5 rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] focus:bg-white focus:border-[#C85A17] font-bold"
                        />
                      </td>
                      <td className="py-3 px-3 text-center bg-[#FFF7ED]/70 font-extrabold text-base text-[#8A330B]">
                        <span className="inline-flex items-center gap-1.5">
                          <ChefHat className="w-4 h-4 text-[#C85A17]" />
                          {totalBake}
                        </span>
                      </td>
                      <td className="py-3 px-2 text-center">
                        {dirty ? (
                          <button
                            type="button"
                            disabled={savingId === it.product_id}
                            onClick={() => void saveExtra(it)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#C85A17] text-white text-xs font-bold"
                          >
                            <Save className="w-3.5 h-3.5" />
                            <span>שמור</span>
                          </button>
                        ) : savedId === it.product_id ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700 text-xs font-bold">
                            <Check className="w-4 h-4" />
                            נשמר
                          </span>
                        ) : (
                          <span className="text-slate-300">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
