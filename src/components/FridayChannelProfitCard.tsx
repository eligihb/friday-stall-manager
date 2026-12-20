import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Calendar, ClipboardPlus, Layers, RefreshCw } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { downloadCsv } from '../lib/csvExport';
import { computeEffectiveOrderTotal, formatFridayLabel, formatILS } from '../lib/format';
import { useFriday } from '../context/FridayContext';
import { FridaySelector } from './FridaySelector';
import { TableExportActions } from './TableExportActions';
import { PastFridayQuickSummaryModal } from './PastFridayQuickSummaryModal';
import type { AdminProduct, Order } from '../types';

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

type ChannelKey = 'preorder' | 'retail' | 'wholesale' | 'special' | 'charity';

interface ChannelBucket {
  key: ChannelKey;
  label: string;
  subtitle: string;
  ordersCount: number;
  units: number;
  revenue: number;
  cost: number;
  profit: number;
  marginPct: number;
}

function classifyOrderChannel(order: Order, prodMap: Map<number, AdminProduct>): ChannelKey {
  if (order.order_type === 'charity') return 'charity';
  if (order.order_type === 'supplier') return 'wholesale';
  if (order.order_type === 'special') return 'special';
  if (order.price_tier === 'customer_price') return 'retail';
  if (order.price_tier === 'preorder_price') return 'preorder';

  // הזמנות ישנות לפני שמירת price_tier: זיהוי אוטומטי לפי השוואת מחיר בפועל למחירון מוקדמת מול מזדמן
  let retailVotes = 0;
  let preorderVotes = 0;
  for (const it of order.items || []) {
    const p = prodMap.get(it.product_id);
    if (!p || p.customer_price === p.preorder_price) continue;
    const distRetail = Math.abs(it.unit_price_snapshot - p.customer_price);
    const distPre = Math.abs(it.unit_price_snapshot - p.preorder_price);
    if (distRetail < distPre) retailVotes += it.quantity;
    else preorderVotes += it.quantity;
  }
  return retailVotes > preorderVotes ? 'retail' : 'preorder';
}

interface FridayChannelProfitCardProps {
  /** אופציונלי: תאריך שישי חיצוני (למשל מתוך דוח). אם לא מועבר, מנוהל עצמאית עם בורר שישי */
  externalFridayDate?: string;
}

export function FridayChannelProfitCard({ externalFridayDate }: FridayChannelProfitCardProps) {
  const { fridayDate: globalFriday, refreshTick, triggerRefresh } = useFriday();
  const [selectedFriday, setSelectedFriday] = useState<string>(externalFridayDate || globalFriday);
  const [orders, setOrders] = useState<Order[]>([]);
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [quickSummaryOpen, setQuickSummaryOpen] = useState(false);

  useEffect(() => {
    if (externalFridayDate) {
      setSelectedFriday(externalFridayDate);
    }
  }, [externalFridayDate]);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [ordRes, prodRes] = await Promise.all([
        apiFetch<{ orders: Order[] }>(
          `/api/orders?friday_date=${encodeURIComponent(selectedFriday)}`
        ).catch(() => ({ orders: [] as Order[] })),
        apiFetch<{ products: AdminProduct[] }>('/api/products').catch(() => ({ products: [] as AdminProduct[] })),
      ]);
      setOrders(
        (ordRes.orders || []).filter(
          (o) => o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
        )
      );
      setProducts(prodRes.products || []);
    } finally {
      setLoading(false);
    }
  }, [selectedFriday]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshTick]);

  const breakdown = useMemo(() => {
    const prodMap = new Map(products.map((p) => [p.id, p]));
    const init = (key: ChannelKey, label: string, subtitle: string): ChannelBucket => ({
      key,
      label,
      subtitle,
      ordersCount: 0,
      units: 0,
      revenue: 0,
      cost: 0,
      profit: 0,
      marginPct: 0,
    });

    const buckets: Record<ChannelKey, ChannelBucket> = {
      preorder: init('preorder', 'הזמנות מוקדמות', 'מרווח מוקדמת (קטן יותר)'),
      retail: init('retail', 'קונים מזדמנים / דוכן', 'מחיר דוכן מלא'),
      wholesale: init('wholesale', 'ספקים ולקוחות גדולים', 'מחירון ספק'),
      special: init('special', 'מכירות מיוחדות', 'אירועים / בית כנסת / חודשי'),
      charity: init('charity', 'כולל ומשפחות (יאיר שרפי)', 'סעיף נפרד — עלות סחורה'),
    };

    for (const o of orders) {
      const ch = classifyOrderChannel(o, prodMap);
      const b = buckets[ch];
      b.ordersCount += 1;
      const rev = ch === 'charity' ? 0 : computeEffectiveOrderTotal(o);
      let ordCost = 0;
      let ordUnits = 0;
      for (const it of o.items || []) {
        const q = Number(it.quantity) || 0;
        const p = prodMap.get(it.product_id);
        const unitCost =
          it.cost_price_snapshot !== undefined && it.cost_price_snapshot !== null
            ? Number(it.cost_price_snapshot)
            : Number(p?.cost_price) || 0;
        ordUnits += q;
        ordCost += q * unitCost;
      }
      b.units += ordUnits;
      b.revenue = round2(b.revenue + rev);
      b.cost = round2(b.cost + ordCost);
    }

    for (const b of Object.values(buckets)) {
      b.profit = chProfit(b);
      b.marginPct = b.revenue > 0 ? Math.round((b.profit / b.revenue) * 100) : 0;
    }

    const commercial = [buckets.preorder, buckets.retail, buckets.wholesale, buckets.special];
    const commercialRevenue = round2(commercial.reduce((s, b) => s + b.revenue, 0));
    const commercialCost = round2(commercial.reduce((s, b) => s + b.cost, 0));
    const commercialProfit = round2(commercialRevenue - commercialCost);
    const commercialMarginPct =
      commercialRevenue > 0 ? Math.round((commercialProfit / commercialRevenue) * 100) : 0;

    const charityCost = buckets.charity.cost;
    const netAfterCharity = round2(commercialProfit - charityCost);

    return {
      commercial,
      charity: buckets.charity,
      commercialRevenue,
      commercialCost,
      commercialProfit,
      commercialMarginPct,
      charityCost,
      netAfterCharity,
    };
  }, [orders, products]);

  function chProfit(b: ChannelBucket): number {
    return b.key === 'charity' ? round2(-b.cost) : round2(b.revenue - b.cost);
  }

  return (
    <div className="bg-white rounded-2xl border border-[#E8D5BE] shadow-sm overflow-hidden">
      <div className="p-4 border-b border-[#EFE4D6] bg-[#FAF6F0]/70 flex flex-wrap items-center justify-between gap-2.5">
        <div>
          <div className="flex items-center gap-2">
            <Layers className="w-4 h-4 text-[#C85A17]" />
            <h2 className="text-sm sm:text-base font-extrabold text-slate-900">
              פיצול רווחיות לפי מסלול — {formatFridayLabel(selectedFriday)}
            </h2>
          </div>
          <p className="text-[11px] text-slate-500 mt-0.5">
            הפרדה מלאה בין הזמנות מוקדמות (מרווח נמוך יותר), קונים מזדמנים, ספקים, מכירות מיוחדות וכולל/משפחות
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 print:hidden">
          {!externalFridayDate && (
            <FridaySelector value={selectedFriday} onChange={setSelectedFriday} label="שישי:" />
          )}
          <button
            type="button"
            onClick={() => setQuickSummaryOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#2B1B12] hover:bg-[#3d281c] text-amber-50 text-xs font-extrabold"
          >
            <ClipboardPlus className="w-3.5 h-3.5 text-amber-300" />
            <span>הזנת ריכוז מהיר לשישי קודם</span>
          </button>
          <TableExportActions
            compact
            onExportExcel={() =>
              downloadCsv(
                `רווחיות-לפי-מסלול-${selectedFriday}.csv`,
                ['מסלול', 'הזמנות', 'יחידות', 'הכנסה (₪)', 'עלות ייצור (₪)', 'רווח נקי (₪)', 'מרווח (%)'],
                [
                  ...breakdown.commercial.map((b) => [
                    b.label,
                    b.ordersCount,
                    b.units,
                    b.revenue,
                    b.cost,
                    b.profit,
                    `${b.marginPct}%`,
                  ]),
                  [
                    'סה״כ מסחרי משוקלל',
                    breakdown.commercial.reduce((s, b) => s + b.ordersCount, 0),
                    breakdown.commercial.reduce((s, b) => s + b.units, 0),
                    breakdown.commercialRevenue,
                    breakdown.commercialCost,
                    breakdown.commercialProfit,
                    `${breakdown.commercialMarginPct}%`,
                  ],
                  [
                    breakdown.charity.label,
                    breakdown.charity.ordersCount,
                    breakdown.charity.units,
                    0,
                    breakdown.charityCost,
                    -breakdown.charityCost,
                    '—',
                  ],
                  [
                    'רווח נקי לאחר הפחתת כולל ומשפחות',
                    '',
                    '',
                    breakdown.commercialRevenue,
                    round2(breakdown.commercialCost + breakdown.charityCost),
                    breakdown.netAfterCharity,
                    '',
                  ],
                ]
              )
            }
          />
          <button
            type="button"
            onClick={() => void loadData()}
            className="p-2 rounded-xl border border-[#E8D5BE] bg-white text-slate-600 hover:bg-[#FAF6F0]"
            title="רענן נתונים"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      <div className="overflow-x-auto">
        {loading ? (
          <div className="p-6 text-center text-xs text-slate-400">מחשב פיצול רווחיות ליום השישי...</div>
        ) : (
          <table className="w-full text-right text-xs border-collapse tabular-nums">
            <thead>
              <tr className="bg-[#F3E9DC]/70 text-slate-700 border-b border-[#E8D5BE]">
                <th className="py-2 px-3 font-extrabold">מסלול מכירה</th>
                <th className="py-2 px-2 text-center font-extrabold">הזמנות / יח׳</th>
                <th className="py-2 px-2.5 font-extrabold">הכנסה</th>
                <th className="py-2 px-2.5 font-extrabold">עלות ייצור</th>
                <th className="py-2 px-3 font-extrabold">רווח נקי (₪ / %)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F1E6D8]">
              {breakdown.commercial.map((b) => (
                <tr
                  key={b.key}
                  className={
                    b.key === 'preorder'
                      ? 'bg-teal-50/45'
                      : b.key === 'retail'
                      ? 'bg-emerald-50/45'
                      : 'bg-white'
                  }
                >
                  <td className="py-2.5 px-3">
                    <div className="font-extrabold text-slate-900">{b.label}</div>
                    <div className="text-[10px] text-slate-500">{b.subtitle}</div>
                  </td>
                  <td className="py-2.5 px-2 text-center font-bold text-slate-700">
                    {b.ordersCount} הזמ׳ · {b.units} יח׳
                  </td>
                  <td className="py-2.5 px-2.5 font-extrabold text-slate-900">{formatILS(b.revenue)}</td>
                  <td className="py-2.5 px-2.5 font-semibold text-slate-600">{formatILS(b.cost)}</td>
                  <td className="py-2.5 px-3">
                    <span
                      className={`font-black ${
                        b.profit >= 0 ? 'text-emerald-700' : 'text-red-700'
                      }`}
                    >
                      {formatILS(b.profit)}
                    </span>{' '}
                    <span className="text-[10px] font-bold text-slate-500">({b.marginPct}%)</span>
                  </td>
                </tr>
              ))}

              {/* סה״כ רווח משוקלל ממכירות מסחריות */}
              <tr className="bg-[#FAF6F0] font-extrabold border-t-2 border-[#E8D5BE]">
                <td className="py-2.5 px-3 text-slate-900">סה״כ מכירות מסחריות (משוקלל)</td>
                <td className="py-2.5 px-2 text-center text-slate-700">
                  {breakdown.commercial.reduce((s, b) => s + b.ordersCount, 0)} הזמ׳ ·{' '}
                  {breakdown.commercial.reduce((s, b) => s + b.units, 0)} יח׳
                </td>
                <td className="py-2.5 px-2.5 text-slate-900">{formatILS(breakdown.commercialRevenue)}</td>
                <td className="py-2.5 px-2.5 text-slate-700">{formatILS(breakdown.commercialCost)}</td>
                <td className="py-2.5 px-3 text-emerald-800">
                  {formatILS(breakdown.commercialProfit)}{' '}
                  <span className="text-[10px] font-bold">({breakdown.commercialMarginPct}%)</span>
                </td>
              </tr>

              {/* סעיף נפרד: כולל ומשפחות (יאיר שרפי) */}
              <tr className="bg-purple-50/55">
                <td className="py-2.5 px-3">
                  <div className="font-extrabold text-purple-950">{breakdown.charity.label}</div>
                  <div className="text-[10px] text-purple-700">מוצג בסעיף נפרד — אינו מעוות את הרווח הרגיל</div>
                </td>
                <td className="py-2.5 px-2 text-center font-bold text-purple-900">
                  {breakdown.charity.ordersCount} הזמ׳ · {breakdown.charity.units} יח׳
                </td>
                <td className="py-2.5 px-2.5 text-purple-800 font-semibold">—</td>
                <td className="py-2.5 px-2.5 font-extrabold text-purple-900">
                  {formatILS(breakdown.charityCost)}
                </td>
                <td className="py-2.5 px-3 font-extrabold text-purple-900">
                  {breakdown.charityCost > 0 ? `-${formatILS(breakdown.charityCost)}` : formatILS(0)}
                </td>
              </tr>

              {/* שורה תחתונה: רווח נקי משוקלל לאחר כולל ומשפחות */}
              <tr className="bg-[#2B1B12] text-white font-black">
                <td className="py-2.5 px-3 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-amber-300" />
                  <span>רווח נקי משוקלל ליום השישי (לאחר עלות כולל ומשפחות)</span>
                </td>
                <td className="py-2.5 px-2 text-center text-stone-300">—</td>
                <td className="py-2.5 px-2.5 text-amber-100">{formatILS(breakdown.commercialRevenue)}</td>
                <td className="py-2.5 px-2.5 text-stone-300">
                  {formatILS(round2(breakdown.commercialCost + breakdown.charityCost))}
                </td>
                <td className="py-2.5 px-3 text-amber-300 text-sm">
                  {formatILS(breakdown.netAfterCharity)}
                </td>
              </tr>
            </tbody>
          </table>
        )}
      </div>

      <PastFridayQuickSummaryModal
        open={quickSummaryOpen}
        onClose={() => setQuickSummaryOpen(false)}
        initialFridayDate={selectedFriday}
        onSaved={(savedDate) => {
          setSelectedFriday(savedDate);
          triggerRefresh();
          void loadData();
        }}
      />
    </div>
  );
}
