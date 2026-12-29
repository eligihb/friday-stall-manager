import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Plus,
  Coins,
  ClipboardList,
  Sparkles,
  Archive,
  Users,
  RefreshCw,
  History,
  Flame,
  Wallet,
  CheckCircle2,
  Share2,
  TrendingUp,
  Clock,
  PackageCheck,
  Truck,
  Send,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { getOrderPaymentSummary } from '../lib/accountingEngine';
import { computeEffectiveOrderTotal, formatFridayLabel, formatILS, getNextFridayISO } from '../lib/format';
import { ensureInitialCloudHydration } from '../lib/supabaseSync';
import { formatAuditTimestamp, loadActivityLog, type ActivityLogEntry } from '../lib/activityLog';
import { loadFridayCashRegister } from '../lib/cashRegisterStore';
import { useFriday } from '../context/FridayContext';
import { useAuth } from '../context/AuthContext';
import { FridaySelector } from '../components/FridaySelector';
import { UnifiedOrderFlow } from '../components/UnifiedOrderFlow';
import { WhatsAppShareModal } from '../components/WhatsAppShareModal';
import type { AdminTab } from '../components/Layout';
import type { AdminProduct, Order, Transaction } from '../types';

interface AdminDashboardProps {
  onNavigate: (tab: AdminTab) => void;
}

export function AdminDashboard({ onNavigate }: AdminDashboardProps) {
  const { user } = useAuth();
  const isOwner = user?.role === 'admin';
  const { fridayDate, setFridayDate, refreshTick } = useFriday();

  const [orders, setOrders] = useState<Order[]>([]);
  const [futureOrders, setFutureOrders] = useState<Order[]>([]);
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [recentLogs, setRecentLogs] = useState<ActivityLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [newOrderOpen, setNewOrderOpen] = useState(false);
  const [waShareOpen, setWaShareOpen] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const nextFri = getNextFridayISO();
      const [ordRes, allOrdRes, prodRes, txRes] = await Promise.all([
        apiFetch<{ orders: Order[] }>(
          `/api/orders?friday_date=${encodeURIComponent(fridayDate)}`
        ),
        apiFetch<{ orders: Order[] }>('/api/orders').catch(() => ({ orders: [] as Order[] })),
        apiFetch<{ products: AdminProduct[] }>('/api/products').catch(() => ({ products: [] as AdminProduct[] })),
        apiFetch<{ transactions: Transaction[] }>('/api/finance/transactions').catch(() => ({ transactions: [] as Transaction[] })),
      ]);
      setOrders(
        (ordRes.orders || []).filter(
          (o) => o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
        )
      );
      setFutureOrders(
        (allOrdRes.orders || [])
          .filter(
            (o) =>
              o.status !== 'cancelled' &&
              o.status !== 'deleted_by_vendor' &&
              Boolean(o.friday_date) &&
              o.friday_date > nextFri
          )
          .sort((a, b) => a.friday_date.localeCompare(b.friday_date))
      );
      setProducts(prodRes.products || []);
      setTransactions(txRes.transactions || []);
      if (isOwner) {
        setRecentLogs(loadActivityLog().slice(0, 6));
      }
    } finally {
      setLoading(false);
    }
  }, [fridayDate, isOwner]);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshTick]);

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await ensureInitialCloudHydration(true).catch(() => false);
      await loadData();
    } finally {
      setRefreshing(false);
    }
  };

  const metrics = useMemo(() => {
    const reg = loadFridayCashRegister(fridayDate);
    const prodMap = new Map(products.map((p) => [p.id, p]));

    const totalOrders = orders.length;
    const specialOrdersCount = orders.filter((o) => o.order_type === 'special').length;
    const pendingCount = orders.filter((o) => o.status === 'pending' || o.status === 'awaiting_approval').length;
    const receivedCount = orders.filter((o) => o.status === 'received').length;
    const readyCount = orders.filter((o) => o.status === 'ready').length;
    const deliveredCount = orders.filter((o) => o.status === 'delivered').length;

    let unitsToBake = 0;
    for (const o of orders) {
      for (const it of o.items || []) {
        const p = prodMap.get(it.product_id);
        const mult = p?.base_product_id ? Math.max(1, Number(p.units_per_pack) || 1) : 1;
        unitsToBake += (Number(it.quantity) || 0) * mult;
      }
    }

    const billableOrders = orders.filter((o) => o.order_type !== 'charity' && !o.is_test_order);
    let expectedRevenue = 0;
    let collectedAmount = 0;
    for (const o of billableOrders) {
      const effTotal = computeEffectiveOrderTotal(o);
      const paySum = getOrderPaymentSummary(o, transactions, { effectiveTotalOverride: effTotal });
      expectedRevenue += paySum.orderTotal;
      collectedAmount += Math.min(paySum.orderTotal, paySum.paidAmount);
    }
    expectedRevenue = Math.round(expectedRevenue * 100) / 100;
    collectedAmount = Math.round(collectedAmount * 100) / 100;
    const unpaidAmount = Math.max(0, Math.round((expectedRevenue - collectedAmount) * 100) / 100);
    const collectionPct =
      expectedRevenue > 0 ? Math.min(100, Math.round((collectedAmount / expectedRevenue) * 100)) : 0;

    return {
      openingCash: reg.openingTotal || 0,
      totalOrders,
      specialOrdersCount,
      pendingCount,
      receivedCount,
      readyCount,
      deliveredCount,
      unitsToBake,
      expectedRevenue,
      collectedAmount,
      unpaidAmount,
      collectionPct,
    };
  }, [orders, products, transactions, fridayDate]);

  const openOrdersWithStatus = (status: 'pending' | 'received' | 'ready' | 'delivered') => {
    try {
      sessionStorage.setItem('fsm_orders_initial_status', status);
    } catch {
      // ignore
    }
    onNavigate('customer-orders');
  };

  const openSpecialSales = () => {
    try {
      sessionStorage.setItem('fsm_orders_initial_filter', 'special');
    } catch {
      // ignore
    }
    onNavigate('customer-orders');
  };

  return (
    <div className="max-w-3xl mx-auto space-y-2.5">
      {/* כותרת עליונה צפופה + בורר תאריך נמוך + 2 כפתורי פעולה חיים */}
      <div className="space-y-2">
        <div className="flex items-center justify-between gap-2 py-0.5">
          <h1 className="text-lg font-black text-slate-900">מסך ניהול ראשי</h1>
          <div className="flex items-center gap-1.5">
            {futureOrders.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setFridayDate(futureOrders[0].friday_date);
                  onNavigate('customer-orders');
                }}
                className="inline-flex items-center gap-1 px-2 h-8 rounded-xl bg-purple-100 hover:bg-purple-200 border border-purple-300 text-purple-950 text-[11px] font-extrabold"
                title={`לחץ לצפייה בהזמנה העתידית הקרובה (${formatFridayLabel(futureOrders[0].friday_date)})`}
              >
                <span>📅 עתידיות: {futureOrders.length}</span>
              </button>
            )}
            <button
              type="button"
              disabled={refreshing}
              onClick={handleRefresh}
              className="w-8 h-8 rounded-xl bg-white border border-[#DFC7AC] hover:bg-[#FAF6F0] text-slate-700 disabled:opacity-50 inline-flex items-center justify-center shrink-0 shadow-xs"
              title="רענן מהענן"
              aria-label="רענן מהענן"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* בורר תאריך קומפקטי (~40px) */}
        <div className="w-full min-h-[40px] flex items-center justify-center bg-white rounded-xl border border-[#DFC7AC] px-2.5 py-1 shadow-xs">
          <FridaySelector value={fridayDate} onChange={setFridayDate} />
        </div>

        {/* שני כפתורי פעולה חיים וברורים (~40px) */}
        <div className="grid grid-cols-2 gap-2 w-full">
          <button
            type="button"
            onClick={() => onNavigate('eliyah-handoff')}
            className="h-10 w-full px-2.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 shadow-xs transition-colors"
          >
            <Send className="w-3.5 h-3.5 text-[#C85A17] shrink-0" />
            <span className="truncate">העברת לקוחות לאליה</span>
          </button>
          <button
            type="button"
            onClick={() => setWaShareOpen(true)}
            className="h-10 w-full px-2.5 rounded-xl bg-emerald-100/80 hover:bg-emerald-200/80 border border-emerald-400 text-emerald-950 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 shadow-xs transition-colors"
          >
            <Share2 className="w-3.5 h-3.5 text-emerald-700 shrink-0" />
            <span className="truncate">שתף לוואטסאפ</span>
          </button>
        </div>
      </div>

      {/* 4 סטטוסי הזמנות — שורה אחת צפופה (grid-cols-4, ~62px) עם צבעוניות חיה */}
      <div className="grid grid-cols-4 gap-1.5 tabular-nums">
        <button
          type="button"
          onClick={() => openOrdersWithStatus('pending')}
          className="min-h-[62px] rounded-xl border border-amber-300 border-t-[3px] border-t-amber-500 bg-amber-50 hover:bg-amber-100 px-1.5 py-1.5 flex flex-col items-center justify-center gap-0.5 shadow-xs transition-colors"
        >
          <div className="flex items-center gap-1 text-[11px] font-extrabold text-amber-950">
            <Clock className="w-3 h-3 text-amber-600 shrink-0" />
            <span>ממתינות</span>
          </div>
          <div className="text-xl font-black text-amber-900 leading-tight">
            {loading ? '—' : metrics.pendingCount}
          </div>
        </button>

        <button
          type="button"
          onClick={() => openOrdersWithStatus('received')}
          className="min-h-[62px] rounded-xl border border-sky-300 border-t-[3px] border-t-sky-500 bg-sky-50 hover:bg-sky-100 px-1.5 py-1.5 flex flex-col items-center justify-center gap-0.5 shadow-xs transition-colors"
        >
          <div className="flex items-center gap-1 text-[11px] font-extrabold text-sky-950">
            <CheckCircle2 className="w-3 h-3 text-sky-600 shrink-0" />
            <span>התקבלו</span>
          </div>
          <div className="text-xl font-black text-sky-900 leading-tight">
            {loading ? '—' : metrics.receivedCount}
          </div>
        </button>

        <button
          type="button"
          onClick={() => openOrdersWithStatus('ready')}
          className="min-h-[62px] rounded-xl border border-emerald-300 border-t-[3px] border-t-emerald-500 bg-emerald-50 hover:bg-emerald-100 px-1.5 py-1.5 flex flex-col items-center justify-center gap-0.5 shadow-xs transition-colors"
        >
          <div className="flex items-center gap-1 text-[11px] font-extrabold text-emerald-950">
            <PackageCheck className="w-3 h-3 text-emerald-600 shrink-0" />
            <span>מוכנות</span>
          </div>
          <div className="text-xl font-black text-emerald-900 leading-tight">
            {loading ? '—' : metrics.readyCount}
          </div>
        </button>

        <button
          type="button"
          onClick={() => openOrdersWithStatus('delivered')}
          className="min-h-[62px] rounded-xl border border-teal-300 border-t-[3px] border-t-teal-700 bg-teal-50/80 hover:bg-teal-100/80 px-1.5 py-1.5 flex flex-col items-center justify-center gap-0.5 shadow-xs transition-colors"
        >
          <div className="flex items-center gap-1 text-[11px] font-extrabold text-teal-950">
            <Truck className="w-3 h-3 text-teal-700 shrink-0" />
            <span>נמסרו</span>
          </div>
          <div className="text-xl font-black text-teal-900 leading-tight">
            {loading ? '—' : metrics.deliveredCount}
          </div>
        </button>
      </div>

      {/* 4 מדדי קופה, הזמנות ואפייה — גריד 2×2 אופקי נמוך (~54px) + סטטוס גבייה קומפקטי */}
      <div className="grid grid-cols-2 gap-2 tabular-nums">
        <button
          type="button"
          onClick={() => onNavigate('cash-waste')}
          className="min-h-[54px] bg-white hover:bg-[#FFFBF5] rounded-xl border border-[#DFC7AC] px-2.5 py-2 flex items-center justify-between gap-2 shadow-xs transition-colors"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <Coins className="w-4 h-4 text-amber-600 shrink-0" />
            <span className="text-[11px] font-extrabold text-slate-600 truncate">יתרת קופה</span>
          </div>
          <span className="text-sm font-black text-slate-900 shrink-0">
            {loading ? '—' : formatILS(metrics.openingCash)}
          </span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('customer-orders')}
          className="min-h-[54px] bg-white hover:bg-[#FFFBF5] rounded-xl border border-[#DFC7AC] px-2.5 py-2 flex items-center justify-between gap-2 shadow-xs transition-colors"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <ClipboardList className="w-4 h-4 text-[#C85A17] shrink-0" />
            <span className="text-[11px] font-extrabold text-slate-600 truncate">סה״כ הזמנות</span>
          </div>
          <span className="text-base font-black text-slate-900 shrink-0">
            {loading ? '—' : metrics.totalOrders}
          </span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('cash-waste')}
          className="min-h-[54px] bg-orange-50/80 hover:bg-orange-100/80 rounded-xl border border-orange-300 px-2.5 py-2 flex items-center justify-between gap-2 shadow-xs transition-colors"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <Flame className="w-4 h-4 text-orange-600 shrink-0" />
            <span className="text-[11px] font-extrabold text-orange-950 truncate">יחידות לאפייה</span>
          </div>
          <span className="text-base font-black text-[#9A3412] shrink-0">
            {loading ? '—' : metrics.unitsToBake}
          </span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('finance')}
          className="min-h-[54px] bg-emerald-50/80 hover:bg-emerald-100/80 rounded-xl border border-emerald-300 px-2.5 py-2 flex items-center justify-between gap-2 shadow-xs transition-colors"
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <Wallet className="w-4 h-4 text-emerald-700 shrink-0" />
            <span className="text-[11px] font-extrabold text-emerald-950 truncate">הכנסות צפויות</span>
          </div>
          <span className="text-sm font-black text-emerald-800 shrink-0">
            {loading ? '—' : formatILS(metrics.expectedRevenue)}
          </span>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('customer-orders')}
          className="col-span-2 bg-white rounded-xl border border-[#DFC7AC] px-3 py-2 text-right hover:border-[#C85A17] shadow-xs transition-colors space-y-1.5"
        >
          <div className="flex items-center justify-between gap-2 text-[11px] font-extrabold text-slate-700">
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
              <span>סטטוס גבייה</span>
            </span>
            <span className="font-black text-slate-900">{metrics.collectionPct}%</span>
          </div>
          <div className="w-full h-2 rounded-full bg-[#EFE4D6] overflow-hidden">
            <div
              className="h-full rounded-full bg-emerald-600 transition-all duration-300"
              style={{ width: `${metrics.collectionPct}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-xs font-extrabold">
            <span className="text-emerald-700">שולם: {formatILS(metrics.collectedAmount)}</span>
            <span className={metrics.unpaidAmount > 0 ? 'text-red-700' : 'text-slate-500'}>
              לגבייה: {formatILS(metrics.unpaidAmount)}
            </span>
          </div>
        </button>
      </div>

      {/* כרטיסיות ניווט למסכי עבודה ייעודיים */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5">
        <button
          type="button"
          onClick={() => onNavigate('cash-waste')}
          className="bg-white hover:bg-[#FFFBF5] rounded-2xl border border-[#E8D5BE] p-3.5 flex items-center gap-3 text-right transition-colors active:scale-[0.99]"
        >
          <div className="w-10 h-10 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 flex items-center justify-center shrink-0">
            <Coins className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="font-extrabold text-sm text-slate-900">ניהול שישי</div>
            <div className="text-[11px] text-slate-500 truncate">קופה, מלאי, קפוא ופחת</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('customer-orders')}
          className="bg-white hover:bg-[#FFFBF5] rounded-2xl border border-[#E8D5BE] p-3.5 flex items-center gap-3 text-right transition-colors active:scale-[0.99]"
        >
          <div className="w-10 h-10 rounded-xl bg-[#FFF7ED] border border-[#E8D5BE] text-[#C85A17] flex items-center justify-center shrink-0">
            <ClipboardList className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="font-extrabold text-sm text-slate-900">הזמנות לשישי</div>
            <div className="text-[11px] text-slate-500 truncate">חיפוש, סינון וניהול</div>
          </div>
        </button>

        <button
          type="button"
          onClick={openSpecialSales}
          className="bg-white hover:bg-[#FFFBF5] rounded-2xl border border-[#E8D5BE] p-3.5 flex items-center gap-3 text-right transition-colors active:scale-[0.99]"
        >
          <div className="w-10 h-10 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-800 flex items-center justify-center shrink-0">
            <Sparkles className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="font-extrabold text-sm text-slate-900">מכירות מיוחדות</div>
            <div className="text-[11px] text-slate-500 truncate">
              {metrics.specialOrdersCount > 0 ? `${metrics.specialOrdersCount} לשישי זה` : 'בית כנסת / שבת חתן'}
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('archive')}
          className="bg-white hover:bg-[#FFFBF5] rounded-2xl border border-[#E8D5BE] p-3.5 flex items-center gap-3 text-right transition-colors active:scale-[0.99]"
        >
          <div className="w-10 h-10 rounded-xl bg-slate-100 border border-slate-200 text-slate-700 flex items-center justify-center shrink-0">
            <Archive className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="font-extrabold text-sm text-slate-900">הזמנות ישנות / ארכיון</div>
            <div className="text-[11px] text-slate-500 truncate">היסטוריית שבועות קודמים</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('users')}
          className="bg-white hover:bg-[#FFFBF5] rounded-2xl border border-[#E8D5BE] p-3.5 flex items-center gap-3 text-right transition-colors active:scale-[0.99]"
        >
          <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 text-[#8A330B] flex items-center justify-center shrink-0">
            <Users className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="font-extrabold text-sm text-slate-900">ספר לקוחות וגופים</div>
            <div className="text-[11px] text-slate-500 truncate">פרטיים, עסקים, מאפייה ומסובסדים</div>
          </div>
        </button>

        {isOwner && (
          <button
            type="button"
            onClick={() => onNavigate('profitability')}
            className="bg-white hover:bg-[#FFFBF5] rounded-2xl border border-[#E8D5BE] p-3.5 flex items-center gap-3 text-right transition-colors active:scale-[0.99]"
          >
            <div className="w-10 h-10 rounded-xl bg-teal-50 border border-teal-200 text-teal-800 flex items-center justify-center shrink-0">
              <TrendingUp className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="font-extrabold text-sm text-slate-900">חישובים ותובנות רווחיות</div>
              <div className="text-[11px] text-slate-500 truncate">עלות, רווח %, סימולטור הנחה</div>
            </div>
          </button>
        )}
      </div>

      {/* היסטוריית שינויים אחרונה (Audit Log) — למנהל ראשי בלבד */}
      {isOwner && (
        <div className="bg-white rounded-2xl border border-[#E8D5BE] overflow-hidden">
          <div className="px-4 py-2.5 bg-[#FAF6F0] border-b border-[#E8D5BE] flex items-center justify-between text-xs font-extrabold text-slate-800">
            <span className="inline-flex items-center gap-1.5">
              <History className="w-3.5 h-3.5 text-[#C85A17]" />
              <span>היסטוריית שינויים (Audit Log)</span>
            </span>
            <span className="text-[10px] text-slate-500 font-semibold">גלוי למנהל ראשי בלבד</span>
          </div>
          {recentLogs.length === 0 ? (
            <div className="p-4 text-center text-xs text-slate-400">
              אין שינויים מתועדים עדיין.
            </div>
          ) : (
            <div className="divide-y divide-[#F1E6D8]">
              {recentLogs.map((log) => (
                <div
                  key={log.id}
                  className="px-4 py-2.5 space-y-0.5 text-xs"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 truncate">
                      <strong className="text-slate-900">{log.actorName}</strong>
                      <span className="text-slate-400 mx-1.5">·</span>
                      <span className="font-semibold text-slate-700">{log.action}</span>
                      {log.targetLabel && (
                        <span className="text-slate-500"> ({log.targetLabel})</span>
                      )}
                    </div>
                    <span className="text-[10px] text-slate-400 tabular-nums shrink-0">
                      {formatAuditTimestamp(log.timestamp)}
                    </span>
                  </div>
                  {(log.previousValue || log.newValue || log.reason) && (
                    <div className="text-[11px] text-slate-500 flex flex-wrap gap-2 tabular-nums">
                      {log.previousValue && log.newValue && (
                        <span>
                          {log.previousValue} → <strong className="text-slate-800">{log.newValue}</strong>
                        </span>
                      )}
                      {log.reason && <span className="text-amber-800">סיבה: {log.reason}</span>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <UnifiedOrderFlow
        open={newOrderOpen}
        onClose={() => setNewOrderOpen(false)}
        mode="create"
        role="manager"
        onOrderSaved={() => void loadData()}
      />

      <WhatsAppShareModal
        open={waShareOpen}
        onClose={() => setWaShareOpen(false)}
        onOpenHandoff={() => {
          setWaShareOpen(false);
          onNavigate('eliyah-handoff');
        }}
      />
    </div>
  );
}
