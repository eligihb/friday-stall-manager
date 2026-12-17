import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Zap,
  ChefHat,
  ClipboardPaste,
  Coins,
  RefreshCw,
  History,
  CheckCircle2,
  Clock,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { computeEffectiveOrderTotal, formatFridayLabel, formatILS } from '../lib/format';
import { ensureInitialCloudHydration } from '../lib/supabaseSync';
import { formatAuditTimestamp, loadActivityLog, type ActivityLogEntry } from '../lib/activityLog';
import { useFriday } from '../context/FridayContext';
import { useAuth } from '../context/AuthContext';
import { FridaySelector } from '../components/FridaySelector';
import { QuickAdminOrderModal } from '../components/QuickAdminOrderModal';
import type { AdminTab } from '../components/Layout';
import type { Order } from '../types';

interface AdminDashboardProps {
  onNavigate: (tab: AdminTab) => void;
}

export function AdminDashboard({ onNavigate }: AdminDashboardProps) {
  const { user } = useAuth();
  const isOwner = user?.role === 'admin';
  const { fridayDate, setFridayDate, refreshTick } = useFriday();

  const [orders, setOrders] = useState<Order[]>([]);
  const [recentLogs, setRecentLogs] = useState<ActivityLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [quickAdminOpen, setQuickAdminOpen] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ orders: Order[] }>(
        `/api/orders?friday_date=${encodeURIComponent(fridayDate)}`
      );
      setOrders(
        (res.orders || []).filter(
          (o) => o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
        )
      );
      if (isOwner) {
        setRecentLogs(loadActivityLog().slice(0, 5));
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
    const totalOrders = orders.length;
    const pendingOrders = orders.filter(
      (o) => o.status === 'pending' || o.status === 'awaiting_approval'
    ).length;
    const handledOrders = Math.max(0, totalOrders - pendingOrders);
    const expectedRevenue = orders
      .filter((o) => o.order_type !== 'charity')
      .reduce((s, o) => s + computeEffectiveOrderTotal(o), 0);
    const progressPct = totalOrders > 0 ? Math.round((handledOrders / totalOrders) * 100) : 0;
    return {
      totalOrders,
      pendingOrders,
      handledOrders,
      expectedRevenue,
      progressPct,
    };
  }, [orders]);

  const openCharityPaste = () => {
    try {
      sessionStorage.setItem('fsm_open_charity_paste', '1');
    } catch {
      // ignore
    }
    onNavigate('charity-orders');
  };

  return (
    <div className="max-w-3xl mx-auto space-y-4">
      {/* 1. כותרת קומפקטית + בורר שבוע + רענון */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-extrabold text-slate-900">מסך ראשי</h1>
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

      {/* 3 מדדים לשבוע הפעיל בשורה אחת נקייה */}
      <div className="grid grid-cols-3 gap-2.5 tabular-nums">
        <button
          type="button"
          onClick={() => onNavigate('customer-orders')}
          className="bg-white rounded-2xl border border-[#E8D5BE] px-3.5 py-3 text-right hover:border-[#C85A17] transition-colors"
        >
          <div className="text-[11px] font-bold text-slate-500">סה״כ הזמנות</div>
          <div className="text-xl font-extrabold text-slate-900 mt-0.5">
            {loading ? '—' : metrics.totalOrders}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('customer-orders')}
          className="bg-white rounded-2xl border border-[#E8D5BE] px-3.5 py-3 text-right hover:border-[#C85A17] transition-colors"
        >
          <div className="text-[11px] font-bold text-slate-500">ממתינות לאישור</div>
          <div
            className={`text-xl font-extrabold mt-0.5 ${
              metrics.pendingOrders > 0 ? 'text-[#C85A17]' : 'text-emerald-700'
            }`}
          >
            {loading ? '—' : metrics.pendingOrders}
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('finance')}
          className="bg-white rounded-2xl border border-[#E8D5BE] px-3.5 py-3 text-right hover:border-[#C85A17] transition-colors"
        >
          <div className="text-[11px] font-bold text-slate-500">פדיון צפוי</div>
          <div className="text-lg sm:text-xl font-extrabold text-emerald-700 mt-0.5 truncate">
            {loading ? '—' : formatILS(metrics.expectedRevenue)}
          </div>
        </button>
      </div>

      {/* 2. גריד פעולות מהירות (4 כפתורים מקושרים ליום העבודה) */}
      <div className="grid grid-cols-2 gap-2.5">
        <button
          type="button"
          onClick={() => setQuickAdminOpen(true)}
          className="bg-white hover:bg-[#FFFBF5] rounded-2xl border border-[#E8D5BE] p-3.5 flex items-center gap-3 text-right transition-colors active:scale-[0.99]"
        >
          <div className="w-10 h-10 rounded-xl bg-[#C85A17] text-white flex items-center justify-center shrink-0">
            <Zap className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="font-extrabold text-sm text-slate-900">הזמנה מהירה</div>
            <div className="text-[11px] text-slate-500 truncate">הזנה רצופה ללקוחות</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('order-planning')}
          className="bg-white hover:bg-[#FFFBF5] rounded-2xl border border-[#E8D5BE] p-3.5 flex items-center gap-3 text-right transition-colors active:scale-[0.99]"
        >
          <div className="w-10 h-10 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-[#8A330B] flex items-center justify-center shrink-0">
            <ChefHat className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="font-extrabold text-sm text-slate-900">הזמנה למאפייה</div>
            <div className="text-[11px] text-slate-500 truncate">תכנון כמויות ורכש</div>
          </div>
        </button>

        <button
          type="button"
          onClick={openCharityPaste}
          className="bg-white hover:bg-[#FFFBF5] rounded-2xl border border-[#E8D5BE] p-3.5 flex items-center gap-3 text-right transition-colors active:scale-[0.99]"
        >
          <div className="w-10 h-10 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-purple-800 flex items-center justify-center shrink-0">
            <ClipboardPaste className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="font-extrabold text-sm text-slate-900">ייבוא רשימת כולל</div>
            <div className="text-[11px] text-slate-500 truncate">הדבקת טקסט חופשי</div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigate('cash-waste')}
          className="bg-white hover:bg-[#FFFBF5] rounded-2xl border border-[#E8D5BE] p-3.5 flex items-center gap-3 text-right transition-colors active:scale-[0.99]"
        >
          <div className="w-10 h-10 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-emerald-800 flex items-center justify-center shrink-0">
            <Coins className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <div className="font-extrabold text-sm text-slate-900">תפעול יום שישי</div>
            <div className="text-[11px] text-slate-500 truncate">קופה, תקבולים ופחת</div>
          </div>
        </button>
      </div>

      {/* 3. סיכום קצר "מצב דוכן היום" */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] p-4 space-y-2.5">
        <div className="flex items-center justify-between gap-2 text-xs">
          <span className="font-extrabold text-slate-900">מצב דוכן היום</span>
          <span className="font-bold text-slate-600 tabular-nums">
            טופלו {metrics.handledOrders} מתוך {metrics.totalOrders} ({metrics.progressPct}%)
          </span>
        </div>
        <div className="w-full h-2.5 rounded-full bg-[#F3E9DC] overflow-hidden">
          <div
            className="h-full rounded-full bg-emerald-600 transition-all duration-300"
            style={{ width: `${metrics.progressPct}%` }}
          />
        </div>
        <div className="flex items-center justify-between text-[11px] text-slate-500 tabular-nums">
          <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>אושרו / בטיפול: {metrics.handledOrders}</span>
          </span>
          <span className="inline-flex items-center gap-1 text-[#8A330B] font-semibold">
            <Clock className="w-3.5 h-3.5" />
            <span>ממתינות: {metrics.pendingOrders}</span>
          </span>
        </div>
      </div>

      {/* 4. פעילות אחרונה — למנהל ראשי (owner) בלבד */}
      {isOwner && (
        <div className="bg-white rounded-2xl border border-[#E8D5BE] overflow-hidden">
          <div className="px-4 py-2.5 bg-[#FAF6F0] border-b border-[#E8D5BE] flex items-center justify-between text-xs font-extrabold text-slate-800">
            <span className="inline-flex items-center gap-1.5">
              <History className="w-3.5 h-3.5 text-[#C85A17]" />
              <span>פעילות אחרונה</span>
            </span>
            <span className="text-[10px] text-slate-500 font-semibold">גלוי למנהל ראשי בלבד</span>
          </div>
          {recentLogs.length === 0 ? (
            <div className="p-4 text-center text-xs text-slate-400">
              אין פעילות רשומה עדיין.
            </div>
          ) : (
            <div className="divide-y divide-[#F1E6D8]">
              {recentLogs.map((log) => (
                <div
                  key={log.id}
                  className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs"
                >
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
              ))}
            </div>
          )}
        </div>
      )}

      <QuickAdminOrderModal
        open={quickAdminOpen}
        onClose={() => setQuickAdminOpen(false)}
        onOrderSaved={() => void loadData()}
      />
    </div>
  );
}
