import React, { useEffect, useMemo, useState } from 'react';
import { getIsraelTodayISO } from '../lib/israelDate';
import { Calendar, CheckCircle2, Save } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatFridayLabel, formatILS, getFridaysRange } from '../lib/format';
import { pushLocalStateToCloud } from '../lib/supabaseSync';
import { BottomSheet } from './BottomSheet';
import { FridaySelector } from './FridaySelector';
import type { AdminProduct } from '../types';

interface PastFridayQuickSummaryModalProps {
  open: boolean;
  onClose: () => void;
  initialFridayDate?: string;
  onSaved?: (fridayDate: string) => void;
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function getDefaultPreviousFriday(): string {
  const list = getFridaysRange(8, 2);
  const today = getIsraelTodayISO();
  const past = list.filter((d) => d < today);
  return past[past.length - 1] || list[0] || today;
}

export function PastFridayQuickSummaryModal({
  open,
  onClose,
  initialFridayDate,
  onSaved,
}: PastFridayQuickSummaryModalProps) {
  const [targetFriday, setTargetFriday] = useState<string>(
    () => initialFridayDate || getDefaultPreviousFriday()
  );
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [preorderQty, setPreorderQty] = useState<Record<number, number>>({});
  const [retailQty, setRetailQty] = useState<Record<number, number>>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setError('');
    setPreorderQty({});
    setRetailQty({});
    if (initialFridayDate) {
      setTargetFriday(initialFridayDate);
    } else {
      setTargetFriday(getDefaultPreviousFriday());
    }
    let active = true;
    setLoading(true);
    apiFetch<{ products: AdminProduct[] }>('/api/products')
      .then((res) => {
        if (!active) return;
        setProducts((res.products || []).filter((p) => p.is_active));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [open, initialFridayDate]);

  const summary = useMemo(() => {
    let preUnits = 0;
    let preRev = 0;
    let preCost = 0;
    let retUnits = 0;
    let retRev = 0;
    let retCost = 0;

    for (const p of products) {
      const pq = Math.max(0, Number(preorderQty[p.id]) || 0);
      const rq = Math.max(0, Number(retailQty[p.id]) || 0);
      if (pq > 0) {
        preUnits += pq;
        preRev += pq * p.preorder_price;
        preCost += pq * p.cost_price;
      }
      if (rq > 0) {
        retUnits += rq;
        retRev += rq * p.customer_price;
        retCost += rq * p.cost_price;
      }
    }

    preRev = round2(preRev);
    preCost = round2(preCost);
    const preProfit = round2(preRev - preCost);
    const prePct = preRev > 0 ? Math.round((preProfit / preRev) * 100) : 0;

    retRev = round2(retRev);
    retCost = round2(retCost);
    const retProfit = round2(retRev - retCost);
    const retPct = retRev > 0 ? Math.round((retProfit / retRev) * 100) : 0;

    const totalRev = round2(preRev + retRev);
    const totalCost = round2(preCost + retCost);
    const totalProfit = round2(totalRev - totalCost);
    const totalPct = totalRev > 0 ? Math.round((totalProfit / totalRev) * 100) : 0;

    return {
      preUnits,
      preRev,
      preCost,
      preProfit,
      prePct,
      retUnits,
      retRev,
      retCost,
      retProfit,
      retPct,
      totalRev,
      totalCost,
      totalProfit,
      totalPct,
    };
  }, [products, preorderQty, retailQty]);

  const handleSave = async () => {
    const preItems = products
      .filter((p) => (Number(preorderQty[p.id]) || 0) > 0)
      .map((p) => ({
        product_id: p.id,
        quantity: Number(preorderQty[p.id]),
        unit_price: p.preorder_price,
      }));
    const retItems = products
      .filter((p) => (Number(retailQty[p.id]) || 0) > 0)
      .map((p) => ({
        product_id: p.id,
        quantity: Number(retailQty[p.id]),
        unit_price: p.customer_price,
      }));

    if (preItems.length === 0 && retItems.length === 0) {
      setError('יש להזין כמות לפחות למוצר אחד (בהזמנה מוקדמת או במזדמן)');
      return;
    }

    setSaving(true);
    setError('');
    try {
      const shortDate = targetFriday.split('-').reverse().slice(0, 2).join('/');
      if (preItems.length > 0) {
        const res = await apiFetch<{ id: number }>('/api/orders', {
          method: 'POST',
          body: JSON.stringify({
            friday_date: targetFriday,
            order_type: 'customer',
            price_tier: 'preorder_price',
            recipient_name: `ריכוז הזמנות מוקדמות (${shortDate})`,
            paid_amount: summary.preRev,
            payment_method: 'cash',
            notes: 'הוזן דרך ריכוז מהיר בדיעבד — מסלול הזמנה מוקדמת',
            items: preItems,
          }),
        });
        if (res?.id) {
          await apiFetch(`/api/orders/${res.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'delivered' }),
          }).catch(() => {});
        }
      }

      if (retItems.length > 0) {
        const res = await apiFetch<{ id: number }>('/api/orders', {
          method: 'POST',
          body: JSON.stringify({
            friday_date: targetFriday,
            order_type: 'customer',
            price_tier: 'customer_price',
            recipient_name: `ריכוז מכירות מזדמן / דוכן (${shortDate})`,
            paid_amount: summary.retRev,
            payment_method: 'cash',
            notes: 'הוזן דרך ריכוז מהיר בדיעבד — מסלול לקוח מזדמן',
            items: retItems,
          }),
        });
        if (res?.id) {
          await apiFetch(`/api/orders/${res.id}`, {
            method: 'PATCH',
            body: JSON.stringify({ status: 'delivered' }),
          }).catch(() => {});
        }
      }

      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      onSaved?.(targetFriday);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת הריכוז');
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="הזנת ריכוז מהיר לשישי קודם"
      subtitle="תיעוד מכירות בדיעבד לפי מסלול (הזמנה מוקדמת מול מזדמן) לחישוב רווח מדויק"
      maxWidthClass="md:max-w-3xl"
    >
      <div className="space-y-4">
        {/* כפתורי שמירה וביטול נגישים בראש החלונית */}
        <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#EFE4D6]">
          <button
            type="button"
            disabled={saving || (summary.preUnits === 0 && summary.retUnits === 0)}
            onClick={() => void handleSave()}
            className="flex-1 py-2 px-4 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5 shadow-sm"
          >
            {saving ? <Save className="w-3.5 h-3.5 animate-pulse" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
            <span>{saving ? 'שומר ומעדכן דוחות...' : 'שמור ריכוז לשישי הנבחר'}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="py-2 px-3.5 rounded-xl border border-[#E8D5BE] bg-white hover:bg-[#FAF6F0] text-xs font-bold text-slate-700"
          >
            ביטול
          </button>
        </div>

        {/* בחירת תאריך שישי */}
        <div className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-extrabold text-slate-800">
            <Calendar className="w-4 h-4 text-[#C85A17]" />
            <span>שישי לתיעוד: {formatFridayLabel(targetFriday)}</span>
          </div>
          <FridaySelector value={targetFriday} onChange={setTargetFriday} label="בחר שישי:" />
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
            {error}
          </div>
        )}

        {/* טבלת הזנת כמויות לפי מסלול */}
        <div className="border border-[#E8D5BE] rounded-2xl overflow-hidden bg-white">
          <div className="max-h-[45vh] overflow-auto">
            {loading ? (
              <div className="p-8 text-center text-xs text-slate-400">טוען מוצרים...</div>
            ) : (
              <table className="w-full text-right text-xs border-collapse tabular-nums">
                <thead className="sticky top-0 z-10 bg-[#F3E9DC] text-slate-800 border-b border-[#E8D5BE]">
                  <tr>
                    <th className="py-2 px-3 font-extrabold">מוצר</th>
                    <th className="py-2 px-2 text-center font-extrabold text-teal-900">
                      הזמנה מוקדמת (כמות)
                    </th>
                    <th className="py-2 px-2 text-center font-extrabold text-emerald-900">
                      מזדמן / דוכן (כמות)
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1E6D8]">
                  {products.map((p) => (
                    <tr key={p.id} className="hover:bg-[#FDFBF7]">
                      <td className="py-1.5 px-3">
                        <div className="font-extrabold text-slate-900">{p.name}</div>
                        <div className="text-[10px] text-slate-500">
                          עלות {formatILS(p.cost_price)} · מוקדמת {formatILS(p.preorder_price)} · מזדמן{' '}
                          {formatILS(p.customer_price)}
                        </div>
                      </td>
                      <td className="py-1.5 px-2 text-center">
                        <input
                          type="number"
                          min={0}
                          inputMode="numeric"
                          dir="ltr"
                          value={preorderQty[p.id] || ''}
                          onChange={(e) =>
                            setPreorderQty((prev) => ({
                              ...prev,
                              [p.id]: Math.max(0, Number(e.target.value) || 0),
                            }))
                          }
                          placeholder="0"
                          className="w-20 px-2 py-1.5 rounded-lg border border-teal-300 bg-teal-50/40 text-center font-extrabold text-teal-950 focus:bg-white focus:outline-none focus:ring-2 focus:ring-teal-500/30"
                        />
                      </td>
                      <td className="py-1.5 px-2 text-center">
                        <input
                          type="number"
                          min={0}
                          inputMode="numeric"
                          dir="ltr"
                          value={retailQty[p.id] || ''}
                          onChange={(e) =>
                            setRetailQty((prev) => ({
                              ...prev,
                              [p.id]: Math.max(0, Number(e.target.value) || 0),
                            }))
                          }
                          placeholder="0"
                          className="w-20 px-2 py-1.5 rounded-lg border border-emerald-300 bg-emerald-50/40 text-center font-extrabold text-emerald-950 focus:bg-white focus:outline-none focus:ring-2 focus:ring-emerald-500/30"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>

        {/* סיכום חי מופרד לפי מסלול */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 tabular-nums">
          <div className="p-3 rounded-2xl bg-teal-50 border border-teal-200">
            <div className="text-[11px] font-extrabold text-teal-900">הזמנות מוקדמות ({summary.preUnits} יח׳)</div>
            <div className="text-xs text-teal-800 mt-0.5">
              הכנסה: <strong>{formatILS(summary.preRev)}</strong> · עלות: {formatILS(summary.preCost)}
            </div>
            <div className="text-sm font-black text-teal-950 mt-0.5">
              רווח נקי: {formatILS(summary.preProfit)} ({summary.prePct}%)
            </div>
          </div>
          <div className="p-3 rounded-2xl bg-emerald-50 border border-emerald-200">
            <div className="text-[11px] font-extrabold text-emerald-900">מזדמן / דוכן ({summary.retUnits} יח׳)</div>
            <div className="text-xs text-emerald-800 mt-0.5">
              הכנסה: <strong>{formatILS(summary.retRev)}</strong> · עלות: {formatILS(summary.retCost)}
            </div>
            <div className="text-sm font-black text-emerald-950 mt-0.5">
              רווח נקי: {formatILS(summary.retProfit)} ({summary.retPct}%)
            </div>
          </div>
          <div className="p-3 rounded-2xl bg-[#2B1B12] text-white">
            <div className="text-[11px] font-bold text-amber-200">סה״כ רווח משוקלל</div>
            <div className="text-xs text-stone-300 mt-0.5">
              הכנסה: {formatILS(summary.totalRev)} · עלות: {formatILS(summary.totalCost)}
            </div>
            <div className="text-base font-black text-amber-300 mt-0.5">
              {formatILS(summary.totalProfit)} ({summary.totalPct}%)
            </div>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 rounded-xl border border-[#E8D5BE] bg-white text-xs font-bold text-slate-700"
          >
            ביטול
          </button>
          <button
            type="button"
            disabled={saving || (summary.preUnits === 0 && summary.retUnits === 0)}
            onClick={() => void handleSave()}
            className="px-5 py-2.5 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center gap-1.5"
          >
            {saving ? <Save className="w-4 h-4 animate-pulse" /> : <CheckCircle2 className="w-4 h-4" />}
            <span>{saving ? 'שומר ומעדכן דוחות...' : 'שמור ריכוז לשישי הנבחר'}</span>
          </button>
        </div>
      </div>
    </BottomSheet>
  );
}
