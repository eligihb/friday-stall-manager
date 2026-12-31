import React, { useEffect, useState } from 'react';
import { CheckCircle2, Edit3, MessageCircle, Package } from 'lucide-react';
import { BottomSheet } from './BottomSheet';
import { computeEffectiveOrderTotal, formatFridayLabel, formatILS, ORDER_STATUS_LABELS } from '../lib/format';
import { apiFetch } from '../lib/api';
import type { Order, OrderStatus } from '../types';

export interface OrderBundleGroup {
  bundleKey: string;
  bundleName: string;
  payerName: string;
  fridayDate: string;
  orders: Order[];
  totalAmount: number;
  deliveredCount: number;
}

interface BundleOrdersModalProps {
  bundle: OrderBundleGroup | null;
  onClose: () => void;
  onCycleStatus: (order: Order, nextStatus: OrderStatus) => Promise<void> | void;
  onEditOrder: (order: Order) => void;
  onMarkAllDelivered: (orders: Order[]) => Promise<void>;
  onBulkStatusChange?: (orders: Order[], nextStatus: OrderStatus) => Promise<void>;
}

export function BundleOrdersModal({
  bundle,
  onClose,
  onCycleStatus,
  onEditOrder,
  onMarkAllDelivered,
  onBulkStatusChange,
}: BundleOrdersModalProps) {
  const [markingAll, setMarkingAll] = useState(false);
  const [bundleWaSentAt, setBundleWaSentAt] = useState<string | null>(
    () => bundle?.orders.find((o) => o.whatsapp_sent_at)?.whatsapp_sent_at || null
  );

  useEffect(() => {
    setBundleWaSentAt(bundle?.orders.find((o) => o.whatsapp_sent_at)?.whatsapp_sent_at || null);
  }, [bundle?.bundleKey]);

  if (!bundle) return null;

  const effectiveWaSentAt =
    bundleWaSentAt ?? bundle.orders.find((o) => o.whatsapp_sent_at)?.whatsapp_sent_at ?? null;

  const handleBundleWhatsApp = async (toggleOnly = false) => {
    const nextIso = toggleOnly && effectiveWaSentAt ? null : new Date().toISOString();
    setBundleWaSentAt(nextIso);
    for (const ord of bundle.orders) {
      await apiFetch(`/api/orders/${ord.id}`, {
        method: 'PUT',
        body: JSON.stringify({ whatsapp_sent_at: nextIso }),
      }).catch(() => {});
    }
    if (!toggleOnly) {
      const lines = [
        `*אגד הזמנות — ${bundle.bundleName}*`,
        `משלם: ${bundle.payerName} · ${formatFridayLabel(bundle.fridayDate)}`,
        `${bundle.orders.length} מארזים · סה״כ ${formatILS(bundle.totalAmount)}`,
        '──────────────',
        ...bundle.orders.map((o, idx) => `${idx + 1}. ${o.recipient_name}`),
      ];
      window.open(`https://wa.me/?text=${encodeURIComponent(lines.join('\n'))}`, '_blank', 'noopener,noreferrer');
    }
  };

  const remainingToDeliver = bundle.orders.filter(
    (o) => o.status !== 'delivered' && o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
  );

  const handleAllDelivered = async () => {
    if (remainingToDeliver.length === 0) return;
    setMarkingAll(true);
    try {
      await onMarkAllDelivered(remainingToDeliver);
    } finally {
      setMarkingAll(false);
    }
  };

  const handleAllStatus = async (nextStatus: OrderStatus) => {
    if (!onBulkStatusChange) return;
    setMarkingAll(true);
    try {
      await onBulkStatusChange(bundle.orders, nextStatus);
    } finally {
      setMarkingAll(false);
    }
  };

  return (
    <BottomSheet
      open={Boolean(bundle)}
      onClose={onClose}
      title={`אגד הזמנות — ${bundle.bundleName}`}
      maxWidthClass="md:max-w-xl"
    >
      <div className="space-y-3">
        {/* כותרת סיכום + כפתור סמן את כל האגד כנמסר */}
        <div className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] flex flex-wrap items-center justify-between gap-2">
          <div className="space-y-0.5">
            <div className="text-xs font-extrabold text-slate-900 flex items-center gap-1.5">
              <Package className="w-4 h-4 text-[#C85A17]" />
              <span>
                {bundle.payerName} · {bundle.orders.length} מארזים
              </span>
            </div>
            <div className="text-[11px] text-slate-600 tabular-nums">
              {formatFridayLabel(bundle.fridayDate)} · סה״כ{' '}
              <strong className="text-slate-900">{formatILS(bundle.totalAmount)}</strong> · נמסרו{' '}
              <strong>
                {bundle.deliveredCount}/{bundle.orders.length}
              </strong>
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap">
            <button
              type="button"
              onClick={() => void handleBundleWhatsApp(false)}
              className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl bg-[#25D366]/15 hover:bg-[#25D366]/25 border border-[#25D366]/40 text-emerald-900 text-xs font-extrabold"
            >
              <MessageCircle className="w-3.5 h-3.5 text-[#128C7E]" />
              <span>וואטסאפ</span>
            </button>
            <button
              type="button"
              onClick={() => void handleBundleWhatsApp(true)}
              className={`px-2 py-1.5 rounded-xl border text-[11px] font-extrabold ${
                effectiveWaSentAt
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                  : 'bg-white border-slate-200 text-slate-500'
              }`}
            >
              {effectiveWaSentAt
                ? `נשלח בוואטסאפ ✓ ${new Date(effectiveWaSentAt).toLocaleTimeString('he-IL', { hour: '2-digit', minute: '2-digit' })}`
                : 'סמן נשלח'}
            </button>
          {remainingToDeliver.length > 0 ? (
            <button
              type="button"
              disabled={markingAll}
              onClick={() => void handleAllDelivered()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-extrabold"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>{markingAll ? 'מעדכן...' : `סמן את כל האגד כנמסר (${remainingToDeliver.length})`}</span>
            </button>
          ) : (
            <span className="px-3 py-1.5 rounded-xl bg-emerald-100 text-emerald-900 text-xs font-extrabold">
              ✓ כל האגד נמסר
            </span>
          )}
          </div>
        </div>

        {/* שינוי סטטוס מהיר לכל האגד בלחיצה אחת */}
        {onBulkStatusChange && (
          <div className="flex items-center gap-1.5 flex-wrap">
            <span className="text-[11px] font-bold text-slate-500">סטטוס לכל האגד:</span>
            {(
              [
                ['pending', 'ממתין', 'bg-amber-50 text-amber-900 border-amber-200'],
                ['received', 'פעילה / התקבל', 'bg-blue-50 text-blue-900 border-blue-200'],
                ['ready', 'מוכן', 'bg-purple-50 text-purple-900 border-purple-200'],
                ['delivered', 'נמסר', 'bg-emerald-50 text-emerald-900 border-emerald-200'],
                ['cancelled', 'מבוטלת', 'bg-red-50 text-red-700 border-red-200'],
              ] as const
            ).map(([st, lbl, cls]) => (
              <button
                key={st}
                type="button"
                disabled={markingAll}
                onClick={() => void handleAllStatus(st)}
                className={`px-2.5 py-1 rounded-lg border text-[11px] font-extrabold disabled:opacity-50 ${cls}`}
              >
                {lbl}
              </button>
            ))}
          </div>
        )}

        {/* רשימת תתי-ההזמנות באגד */}
        <div className="divide-y divide-[#F1E6D8] border border-[#E8D5BE] rounded-2xl overflow-hidden bg-white max-h-[60vh] overflow-y-auto">
          {bundle.orders.map((ord) => {
            const isDelivered = ord.status === 'delivered';
            const ordTotal =
              ord.order_type === 'charity'
                ? ord.total_subsidy_amount ??
                  (ord.items || []).reduce(
                    (s, it) => s + it.quantity * (it.cost_price_snapshot ?? it.unit_price_snapshot),
                    0
                  )
                : computeEffectiveOrderTotal(ord);

            return (
              <div
                key={ord.id}
                className={`p-3 flex items-center justify-between gap-2 ${
                  isDelivered ? 'bg-emerald-50/40' : 'hover:bg-[#FDFBF7]'
                }`}
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5 flex-wrap text-xs">
                    <span className="font-extrabold text-slate-900">{ord.recipient_name}</span>
                    <span className="text-slate-400 tabular-nums">#{ord.id}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${
                        isDelivered
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-amber-100 text-amber-900'
                      }`}
                    >
                      {ORDER_STATUS_LABELS[ord.status]}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 truncate">
                    {(ord.items || []).map((it) => `${it.quantity}× ${it.product_name}`).join(' · ')}
                  </div>
                  <div className="text-[11px] font-bold text-slate-700 tabular-nums">
                    {formatILS(Math.round(ordTotal * 100) / 100)}
                  </div>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onEditOrder(ord);
                    }}
                    className="p-2 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] hover:bg-[#F3E9DC] text-slate-700"
                    title="ערוך תת-הזמנה"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                  </button>
                  {!isDelivered ? (
                    <button
                      type="button"
                      onClick={() => void onCycleStatus(ord, 'delivered')}
                      className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-extrabold"
                    >
                      סמן נמסר
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => void onCycleStatus(ord, 'ready')}
                      className="px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-white text-slate-600 text-[11px] font-bold"
                    >
                      החזר
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </BottomSheet>
  );
}
