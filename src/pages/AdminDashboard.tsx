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
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { computeEffectiveOrderTotal, formatFridayLabel, formatILS } from '../lib/format';
import { ensureInitialCloudHydration } from '../lib/supabaseSync';
import { formatAuditTimestamp, loadActivityLog, type ActivityLogEntry } from '../lib/activityLog';
import { loadFridayCashRegister } from '../lib/cashRegisterStore';
import { useFriday } from '../context/FridayContext';
import { useAuth } from '../context/AuthContext';
import { FridaySelector } from '../components/FridaySelector';
import { QuickAdminOrderModal } from '../components/QuickAdminOrderModal';
import type { AdminTab } from '../components/Layout';
import type { AdminProduct, Order } from '../types';

interface AdminDashboardProps {
  onNavigate: (tab: AdminTab) => void;
}

export function AdminDashboard({ onNavigate }: AdminDashboardProps) {
  const { user } = useAuth();
  const isOwner = user?.role === 'admin';
  const { fridayDate, setFridayDate, refreshTick } = useFriday();

  const [orders, setOrders] = useState<Order[]>([]);
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [recentLogs, setRecentLogs] = useState<ActivityLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [newOrderOpen, setNewOrderOpen] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [ordRes, prodRes] = await Promise.all([
        apiFetch<{ orders: Order[] }>(
          `/api/orders?friday_date=${encodeURIComponent(fridayDate)}`
        ),
        apiFetch<{ products: AdminProduct[] }>('/api/products').catch(() => ({ products: [] as AdminProduct[] })),
      ]);
      setOrders(
        (ordRes.orders || []).filter(
          (o) => o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
        )
      );
      setProducts(prodRes.products || []);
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

    let unitsToBake = 0;
    for (const o of orders) {
      for (const it of o.items || []) {
        const p = prodMap.get(it.product_id);
        const mult = p?.base_product_id ? Math.max(1, Number(p.units_per_pack) || 1) : 1;
        unitsToBake += (Number(it.quantity) || 0) * mult;
      }
    }

    const billableOrders = orders.filter((o) => o.order_type !== 'charity');
    const expectedRevenue = Math.round(
      billableOrders.reduce((s, o) => s + computeEffectiveOrderTotal(o), 0) * 100
    ) / 100;
    const collectedAmount = Math.round(
      billableOrders.reduce((s, o) => s + (Number(o.paid_amount) || 0), 0) * 100
    ) / 100;
    const unpaidAmount = Math.max(0, Math.round((expectedRevenue - collectedAmount) * 100) / 100);
    const collectionPct =
      expectedRevenue > 0 ? Math.min(100, Math.round((collectedAmount / expectedRevenue) * 100)) : 0;

    return {
      openingCash: reg.openingTotal || 0,
      totalOrders,
      specialOrdersCount,
      unitsToBake,
      expectedRevenue,
      collectedAmount,
      unpaidAmount,
      collectionPct,
    };
  }, [orders, products, fridayDate]);

  const openSpecialSales = () => {
    try {
      sessionStorage.setItem('fsm_orders_initial_filter', 'special');
    } catch {
      // ignore
    }
    onNavigate('customer-orders');
  };

  return (
    <div className="max-w-3xl mx-auto space-y-4">
      {/* כותרת עליונה נקייה + בורר שבוע + רענון */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-extrabold text-slate-900">מסך ניהול ראשי</h1>
          <p className="text-xs text-slate-500">{formatFridayLabel(fridayDate)}</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={refreshing}
            onClick={handleRefresh}
            className="p-2 rounded-xl bg-white border border-[#E8D5BE] hover:bg-[#FAF6F0] text-slate-600 disabled:opacity-50"
            title="רענן מהענן"
          >
            <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
          </button>
          <FridaySelector value={fridayDate} onChange={setFridayDate} />
        </div>
      </div>

      {/* כפתור ראשי אחד בלבד: + הזמנה חדשה */}
      <button
        type="button"
        onClick={() => setNewOrderOpen(true)}
        className="w-full py-3.5 px-5 rounded-2xl bg-[#C85A17] hover:bg-[#A9440F] text-white font-extrabold text-base flex items-center justify-center gap-2 shadow-sm active:scale-[0.99] transition-all"
      >
        <Plus className="w-5 h-5" />
        <span>+ הזמנה חדשה</span>
      </button>

      {/* כרטיסי סיכום ויזואליים (KPIs) לשישי הקרוב */}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 tabular-nums">
        <button
          type="button"
          onClick={() => onNavigate('cash-waste')}
          className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5 text-right hover:border-[#C85A17] transition-colors"
        >
          <div className="flex items-center justify-between text-[11px] font-bold text-slate-500">
            <span>יתרת פתיחה קופה</span>
            <Coins className="w-3.5 h-3.5 text-amber-600" />
          </div>
          <div className="text-xl font-extrabold text-slate-900 mt-1">
            {loading ? '—' : formatILS(metrics.openingCash)}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('customer-orders')}
          className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5 text-right hover:border-[#C85A17] transition-colors"
        >
          <div className="flex items-center justify-between text-[11px] font-bold text-slate-500">
            <span>סה״כ הזמנות</span>
            <ClipboardList className="w-3.5 h-3.5 text-[#C85A17]" />
          </div>
          <div className="text-xl font-extrabold text-slate-900 mt-1">
            {loading ? '—' : metrics.totalOrders}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('cash-waste')}
          className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5 text-right hover:border-[#C85A17] transition-colors"
        >
          <div className="flex items-center justify-between text-[11px] font-bold text-slate-500">
            <span>יחידות לאפייה</span>
            <Flame className="w-3.5 h-3.5 text-orange-600" />
          </div>
          <div className="text-xl font-extrabold text-[#8A330B] mt-1">
            {loading ? '—' : metrics.unitsToBake}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('finance')}
          className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5 text-right hover:border-[#C85A17] transition-colors"
        >
          <div className="flex items-center justify-between text-[11px] font-bold text-slate-500">
            <span>הכנסות צפויות</span>
            <Wallet className="w-3.5 h-3.5 text-emerald-700" />
          </div>
          <div className="text-xl font-extrabold text-emerald-700 mt-1 truncate">
            {loading ? '—' : formatILS(metrics.expectedRevenue)}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('customer-orders')}
          className="col-span-2 bg-white rounded-2xl border border-[#E8D5BE] p-3.5 text-right hover:border-[#C85A17] transition-colors space-y-2"
        >
          <div className="flex items-center justify-between gap-2 text-[11px] font-bold text-slate-500">
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
              <span>סטטוס גבייה</span>
            </span>
            <span className="font-extrabold text-slate-800">{metrics.collectionPct}%</span>
          </div>
          <div className="w-full h-2 rounded-full bg-[#F3E9DC] overflow-hidden">
            <div
              className="h-full rounded-full bg-emerald-600 transition-all duration-300"
              style={{ width: `${metrics.collectionPct}%` }}
            />
          </div>
          <div className="flex items-center justify-between text-xs font-bold">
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
          className="col-span-2 sm:col-span-2 bg-white hover:bg-[#FFFBF5] rounded-2xl border border-[#E8D5BE] p-3.5 flex items-center gap-3 text-right transition-colors active:scale-[0.99]"
        >
          <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 text-[#8A330B] flex items-center justify-center shrink-0">
            <Users className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="font-extrabold text-sm text-slate-900">ספר לקוחות וגופים</div>
            <div className="text-[11px] text-slate-500 truncate">פרטיים, עסקים, מאפייה, מסובסדים וכוללים</div>
          </div>
        </button>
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

      <QuickAdminOrderModal
        open={newOrderOpen}
        onClose={() => setNewOrderOpen(false)}
        onOrderSaved={() => void loadData()}
      />
    </div>
  );
}
