import React, { useEffect, useMemo, useState } from 'react';
import { getIsraelTodayISO } from '../lib/israelDate';
import { TrendingUp, Percent, AlertTriangle, Award, Calculator, Lock } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { downloadCsv } from '../lib/csvExport';
import { formatILS, getNextFridayISO } from '../lib/format';
import { computeFridayPnL, resolveAccountingFriday } from '../lib/accountingEngine';
import { loadAllCashRegisters } from '../lib/cashRegisterStore';
import { loadStallOpsState } from '../lib/stallOpsStore';
import { useAuth } from '../context/AuthContext';
import { TableExportActions } from '../components/TableExportActions';
import { FridayChannelProfitCard } from '../components/FridayChannelProfitCard';
import {
  PeriodSelector,
  createDefaultPeriodSelection,
  resolvePeriodSelection,
  type PeriodSelection,
} from '../components/PeriodSelector';
import type { AdminProduct, Order, Transaction, User } from '../types';

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function calcMargin(sell: number, cost: number): { profit: number; pct: number } {
  const profit = round2(sell - cost);
  const pct = sell > 0 ? Math.round((profit / sell) * 100) : 0;
  return { profit, pct };
}

export function ProfitabilityInsightsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin' || Boolean(user?.permissions?.viewProfitLoss);

  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [periodSel, setPeriodSel] = useState<PeriodSelection>(() =>
    createDefaultPeriodSelection(getNextFridayISO())
  );
  const [loading, setLoading] = useState(true);
  const [simChannel, setSimChannel] = useState<'customer' | 'preorder' | 'supplier'>('customer');
  const [simDiscountMode, setSimDiscountMode] = useState<'percent' | 'fixed'>('percent');
  const [simDiscountValue, setSimDiscountValue] = useState('10');

  useEffect(() => {
    setLoading(true);
    Promise.all([
      apiFetch<{ products: AdminProduct[] }>('/api/products'),
      apiFetch<{ orders: Order[] }>('/api/orders').catch(() => ({ orders: [] as Order[] })),
      apiFetch<{ users: User[] }>('/api/users').catch(() => ({ users: [] as User[] })),
      apiFetch<{ transactions: Transaction[] }>('/api/finance/transactions').catch(() => ({
        transactions: [] as Transaction[],
      })),
    ])
      .then(([prodRes, ordRes, usrRes, txRes]) => {
        const active = (prodRes.products || [])
          .filter((p) => p.is_active)
          .sort((a, b) => (a.sort_order ?? a.id) - (b.sort_order ?? b.id) || a.id - b.id);
        setProducts(active);
        setOrders(ordRes.orders || []);
        setUsers(usrRes.users || []);
        setTransactions(txRes.transactions || []);
      })
      .finally(() => setLoading(false));
  }, []);

  const availableFridays = useMemo(() => {
    const set = new Set<string>();
    for (const o of orders) {
      const f = o.friday_date || (o.delivery_date ? resolveAccountingFriday(o.delivery_date) : '');
      if (f) set.add(f);
    }
    Object.keys(loadStallOpsState().byFriday || {}).forEach((d) => set.add(d));
    return Array.from(set).sort();
  }, [orders]);

  const resolvedPeriod = useMemo(
    () => resolvePeriodSelection(periodSel, availableFridays),
    [periodSel, availableFridays]
  );

  const periodSummary = useMemo(() => {
    const opsByFriday = loadStallOpsState().byFriday || {};
    const cashRegs = loadAllCashRegisters();
    let totalOrders = 0;
    let totalRevenue = 0;
    let totalCost = 0;
    let netProfit = 0;

    for (const fri of resolvedPeriod.fridays) {
      const dayOrders = orders.filter((o) => {
        const eff = o.friday_date || (o.delivery_date ? resolveAccountingFriday(o.delivery_date) : '');
        return eff === fri && o.status !== 'cancelled' && o.status !== 'deleted_by_vendor' && o.status !== 'awaiting_approval';
      });
      totalOrders += dayOrders.length;
      const ops = opsByFriday[fri];
      const reg = cashRegs[fri];
      const walkInDigital = ops
        ? (Number(ops.digitalBit) || 0) +
          (Number(ops.digitalPaybox) || 0) +
          (Number(ops.digitalTransfer) || 0) +
          (Number(ops.digitalOther) || 0)
        : 0;
      const invEntered: Record<number, number> = {};
      for (const [pid, qty] of Object.entries(ops?.supplierOrderedQty || {})) {
        const n = Math.max(0, Number(qty) || 0);
        if (n > 0) invEntered[Number(pid)] = n;
      }
      const oneTime = (ops?.oneTimeExpenses || []).reduce((s, e) => s + (Number(e.amount) || 0), 0);
      const pnl = computeFridayPnL({
        fridayDate: fri,
        orders,
        products,
        users,
        transactions,
        registerNetCash: Math.max(0, Number(reg?.netCashRevenue) || 0),
        walkInDigital,
        inventoryEnteredByProduct: invEntered,
        leftoverByProduct: ops?.leftoverQty || {},
        wasteByProduct: {},
        fixedExpenses: 0,
        oneTimeExpenses: oneTime,
      });
      totalRevenue += pnl.totalRevenue;
      totalCost += pnl.soldCogs + pnl.wasteCogs + pnl.fixedExpenses + pnl.oneTimeExpenses;
      netProfit += pnl.netProfit;
    }

    totalRevenue = round2(totalRevenue);
    totalCost = round2(totalCost);
    netProfit = round2(netProfit);
    const marginPct = totalRevenue > 0 ? Math.round((netProfit / totalRevenue) * 100) : 0;
    return { totalOrders, totalRevenue, totalCost, netProfit, marginPct };
  }, [resolvedPeriod.fridays, orders, products, users, transactions]);

  const rows = useMemo(() => {
    const discVal = Math.max(0, Number(simDiscountValue) || 0);
    return products.map((p) => {
      const cust = calcMargin(p.customer_price, p.cost_price);
      const pre = calcMargin(p.preorder_price, p.cost_price);
      const sup = calcMargin(p.supplier_price, p.cost_price);

      const baseSell =
        simChannel === 'customer'
          ? p.customer_price
          : simChannel === 'preorder'
          ? p.preorder_price
          : p.supplier_price;
      const baseProfit = round2(baseSell - p.cost_price);
      const discountILS =
        simDiscountMode === 'percent'
          ? round2((baseSell * Math.min(100, discVal)) / 100)
          : round2(discVal);
      const postSell = Math.max(0, round2(baseSell - discountILS));
      const postProfit = round2(postSell - p.cost_price);
      const postPct = postSell > 0 ? Math.round((postProfit / postSell) * 100) : 0;
      const profitCutPct =
        baseProfit > 0 ? Math.min(100, Math.round(((baseProfit - postProfit) / baseProfit) * 100)) : 0;

      return {
        product: p,
        cust,
        pre,
        sup,
        baseSell,
        baseProfit,
        discountILS,
        postSell,
        postProfit,
        postPct,
        profitCutPct,
      };
    });
  }, [products, simChannel, simDiscountMode, simDiscountValue]);

  const insights = useMemo(() => {
    if (rows.length === 0) return null;
    const bestProfitILS = [...rows].sort((a, b) => b.cust.profit - a.cust.profit)[0];
    const bestMarginPct = [...rows].sort((a, b) => b.cust.pct - a.cust.pct)[0];
    const avgCustPct = Math.round(rows.reduce((s, r) => s + r.cust.pct, 0) / rows.length);
    const avgPrePct = Math.round(rows.reduce((s, r) => s + r.pre.pct, 0) / rows.length);
    const avgSupPct = Math.round(rows.reduce((s, r) => s + r.sup.pct, 0) / rows.length);
    const lowMarginCount = rows.filter((r) => r.pre.pct < 35).length;
    return { bestProfitILS, bestMarginPct, avgCustPct, avgPrePct, avgSupPct, lowMarginCount };
  }, [rows]);

  if (!isAdmin) {
    return (
      <div className="max-w-lg mx-auto bg-white rounded-2xl border border-amber-300 p-6 text-center space-y-2">
        <Lock className="w-8 h-8 text-amber-600 mx-auto" />
        <h2 className="text-base font-extrabold text-slate-900">מסך זה זמין למנהל בלבד</h2>
        <p className="text-xs text-slate-500">נתוני עלות ייצור ורווחיות חסויים ומורשים להנהלה בלבד.</p>
      </div>
    );
  }

  return (
    <div className="max-w-5xl mx-auto space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h1 className="text-xl font-extrabold text-slate-900">חישובים ותובנות רווחיות</h1>
          <p className="text-xs text-slate-500">
            עלות ייצור, רווח בשקלים ובאחוזים בכל מסלול (מזדמן, מוקדמת, ספק) וסימולטור השפעת הנחות על הרווח הנקי
          </p>
        </div>
        <TableExportActions
          onExportExcel={() =>
            downloadCsv(
              `חישובי-רווחיות-${getIsraelTodayISO()}.csv`,
              [
                'שם מוצר',
                'מחיר עלות',
                'מחיר מזדמן',
                'רווח מזדמן (₪)',
                'רווח מזדמן (%)',
                'מחיר מוקדמת',
                'רווח מוקדמת (₪)',
                'רווח מוקדמת (%)',
                'מחיר ספק',
                'רווח ספק (₪)',
                'רווח ספק (%)',
              ],
              rows.map((r) => [
                r.product.name,
                r.product.cost_price,
                r.product.customer_price,
                r.cust.profit,
                `${r.cust.pct}%`,
                r.product.preorder_price,
                r.pre.profit,
                `${r.pre.pct}%`,
                r.product.supplier_price,
                r.sup.profit,
                `${r.sup.pct}%`,
              ])
            )
          }
        />
      </div>

      {/* בורר תקופה אחיד + סיכום מצטבר של התקופה הנבחרת */}
      <PeriodSelector
        value={periodSel}
        onChange={setPeriodSel}
        availableFridays={availableFridays}
      />
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 tabular-nums">
        <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3">
          <div className="text-[11px] font-bold text-slate-500">הזמנות ({resolvedPeriod.label})</div>
          <div className="text-lg font-black text-slate-900 mt-0.5">{periodSummary.totalOrders}</div>
        </div>
        <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3">
          <div className="text-[11px] font-bold text-slate-500">הכנסה כוללת</div>
          <div className="text-lg font-black text-emerald-700 mt-0.5">{formatILS(periodSummary.totalRevenue)}</div>
        </div>
        <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3">
          <div className="text-[11px] font-bold text-slate-500">עלות והוצאות</div>
          <div className="text-lg font-black text-red-700 mt-0.5">{formatILS(periodSummary.totalCost)}</div>
        </div>
        <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3">
          <div className="text-[11px] font-bold text-slate-500">רווח נקי</div>
          <div className={`text-lg font-black mt-0.5 ${periodSummary.netProfit >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>
            {formatILS(periodSummary.netProfit)}
          </div>
        </div>
        <div className="col-span-2 sm:col-span-1 bg-[#FAF6F0] rounded-2xl border border-[#E8D5BE] p-3">
          <div className="text-[11px] font-bold text-slate-600">% רווח מצטבר</div>
          <div className="text-lg font-black text-[#C85A17] mt-0.5">{periodSummary.marginPct}%</div>
        </div>
      </div>

      {/* פיצול רווחיות ליום שישי לפי מסלול (כולל הזמנות מוקדמות + ריכוז מהיר לשישי קודם) */}
      <FridayChannelProfitCard />

      {/* כרטיסי תובנות קצרים בראש המסך */}
      {insights && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 tabular-nums">
          <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5">
            <div className="flex items-center justify-between text-[11px] font-bold text-slate-500">
              <span>הכי רווחי (₪)</span>
              <Award className="w-4 h-4 text-[#C85A17]" />
            </div>
            <div className="font-extrabold text-sm text-slate-900 mt-1 truncate">
              {insights.bestProfitILS.product.name}
            </div>
            <div className="text-xs font-extrabold text-emerald-700 mt-0.5">
              +{formatILS(insights.bestProfitILS.cust.profit)} ({insights.bestProfitILS.cust.pct}%)
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5">
            <div className="flex items-center justify-between text-[11px] font-bold text-slate-500">
              <span>שולי רווח גבוהים (%)</span>
              <TrendingUp className="w-4 h-4 text-emerald-600" />
            </div>
            <div className="font-extrabold text-sm text-slate-900 mt-1 truncate">
              {insights.bestMarginPct.product.name}
            </div>
            <div className="text-xs font-extrabold text-emerald-700 mt-0.5">
              {insights.bestMarginPct.cust.pct}% ({formatILS(insights.bestMarginPct.cust.profit)})
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5">
            <div className="flex items-center justify-between text-[11px] font-bold text-slate-500">
              <span>ממוצע רווחיות</span>
              <Percent className="w-4 h-4 text-sky-600" />
            </div>
            <div className="text-xs font-bold text-slate-800 mt-1 space-y-0.5">
              <div>מזדמן: <strong className="text-emerald-700">{insights.avgCustPct}%</strong></div>
              <div>מוקדמת: <strong className="text-teal-700">{insights.avgPrePct}%</strong> · ספק: <strong className="text-[#8A330B]">{insights.avgSupPct}%</strong></div>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5">
            <div className="flex items-center justify-between text-[11px] font-bold text-slate-500">
              <span>מוצרים במרווח נמוך</span>
              <AlertTriangle className="w-4 h-4 text-amber-600" />
            </div>
            <div className="text-xl font-extrabold text-amber-800 mt-1">
              {insights.lowMarginCount}
            </div>
            <div className="text-[10px] text-slate-500">מתחת ל-35% בהזמנה מוקדמת</div>
          </div>
        </div>
      )}

      {/* סימולטור הנחה מהיר — כמה כסף "נחתך" מהרווח הנקי */}
      <div className="bg-amber-50/80 rounded-2xl border border-amber-200 p-3.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-extrabold text-amber-950">
            <Calculator className="w-4 h-4 text-[#C85A17]" />
            <span>סימולטור הנחה מהיר — בדיקת חיתוך הרווח הנקי</span>
          </div>
          <div className="inline-flex p-0.5 rounded-xl bg-white border border-amber-200 text-[11px] font-extrabold">
            {(
              [
                ['customer', 'מזדמן'],
                ['preorder', 'מוקדמת'],
                ['supplier', 'ספק'],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setSimChannel(k)}
                className={`px-2.5 py-1 rounded-lg ${
                  simChannel === k ? 'bg-[#1E242B] text-white' : 'text-slate-600'
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <div className="inline-flex p-0.5 rounded-xl bg-white border border-amber-200 font-extrabold">
            <button
              type="button"
              onClick={() => setSimDiscountMode('percent')}
              className={`px-2.5 py-1 rounded-lg ${
                simDiscountMode === 'percent' ? 'bg-[#C85A17] text-white' : 'text-slate-600'
              }`}
            >
              הנחה ב-%
            </button>
            <button
              type="button"
              onClick={() => setSimDiscountMode('fixed')}
              className={`px-2.5 py-1 rounded-lg ${
                simDiscountMode === 'fixed' ? 'bg-[#C85A17] text-white' : 'text-slate-600'
              }`}
            >
              הנחה ב-₪ ליח׳
            </button>
          </div>

          <input
            type="number"
            min="0"
            max={simDiscountMode === 'percent' ? 100 : 100}
            step="0.5"
            dir="ltr"
            value={simDiscountValue}
            onChange={(e) => setSimDiscountValue(e.target.value)}
            className="w-24 px-3 py-1.5 rounded-xl border border-amber-300 bg-white text-left font-extrabold tabular-nums"
          />
          <span className="text-[11px] font-bold text-amber-900">
            עמודת הסימולטור בטבלה למטה מציגה כמה רווח נשאר וכמה % מהרווח הנקי נחתך בעקבות ההנחה.
          </span>
        </div>
      </div>

      {/* טבלת רווחיות מלאה לכל מוצר לפי sort_order */}
      {loading ? (
        <div className="bg-white rounded-2xl p-10 text-center text-xs text-slate-400 border border-[#E8D5BE]">
          טוען נתוני רווחיות...
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-[#E8D5BE] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-right text-xs border-collapse tabular-nums">
              <thead>
                <tr className="bg-[#FAF6F0] border-b border-[#E8D5BE] text-slate-700 font-extrabold">
                  <th className="py-2.5 px-3">מוצר</th>
                  <th className="py-2.5 px-2 text-center bg-slate-100/70">עלות</th>
                  <th className="py-2.5 px-2 text-center">מזדמן (רווח / %)</th>
                  <th className="py-2.5 px-2 text-center">מוקדמת (רווח / %)</th>
                  <th className="py-2.5 px-2 text-center">ספק (רווח / %)</th>
                  <th className="py-2.5 px-2.5 text-center bg-amber-50/90 text-amber-950">
                    אחרי הנחת סימולטור
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1E6D8]">
                {rows.map((r) => (
                  <tr key={r.product.id} className="hover:bg-[#FFFBF5]">
                    <td className="py-2 px-3 font-extrabold text-slate-900 whitespace-nowrap">
                      {r.product.name}
                    </td>
                    <td className="py-2 px-2 text-center font-bold text-slate-600 bg-slate-50/70 whitespace-nowrap">
                      {formatILS(r.product.cost_price)}
                    </td>
                    <td className="py-2 px-2 text-center whitespace-nowrap">
                      <div className="font-extrabold text-emerald-700">
                        {formatILS(r.cust.profit)} ({r.cust.pct}%)
                      </div>
                      <div className="text-[10px] text-slate-400">מחיר {formatILS(r.product.customer_price)}</div>
                    </td>
                    <td className="py-2 px-2 text-center whitespace-nowrap">
                      <div className={`font-extrabold ${r.pre.pct < 35 ? 'text-amber-700' : 'text-teal-700'}`}>
                        {formatILS(r.pre.profit)} ({r.pre.pct}%)
                      </div>
                      <div className="text-[10px] text-slate-400">מחיר {formatILS(r.product.preorder_price)}</div>
                    </td>
                    <td className="py-2 px-2 text-center whitespace-nowrap">
                      <div className="font-extrabold text-[#8A330B]">
                        {formatILS(r.sup.profit)} ({r.sup.pct}%)
                      </div>
                      <div className="text-[10px] text-slate-400">מחיר {formatILS(r.product.supplier_price)}</div>
                    </td>
                    <td className="py-2 px-2.5 text-center bg-amber-50/50 whitespace-nowrap">
                      <div className={`font-extrabold ${r.postProfit <= 0 ? 'text-red-700' : 'text-slate-900'}`}>
                        {formatILS(r.postProfit)} ({r.postPct}%)
                      </div>
                      <div className="text-[10px] font-bold text-red-700">
                        נחתך: -{formatILS(r.discountILS)} ({r.profitCutPct}% מהרווח)
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
