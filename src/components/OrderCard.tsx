import React, { useState } from 'react';
import {
  CreditCard,
  Share2,
  Copy,
  Check,
  Edit3,
  Trash2,
  BookOpen,
  FileText,
  CheckCircle2,
  Link2,
  XCircle,
  AlertTriangle,
  RotateCcw,
} from 'lucide-react';
import {
  computeEffectiveOrderTotal,
  formatFridayLabel,
  formatILS,
  isOrderPrepayPendingVerification,
  ORDER_STATUS_LABELS,
  ORDER_TYPE_LABELS,
} from '../lib/format';
import { buildCustomerPortalUrl, buildWhatsAppShareUrl, formatOrderWhatsApp } from '../lib/whatsappFormat';
import { getOrderPaymentMeta } from '../lib/paymentMeta';
import { useContactDrawer } from '../context/ContactDrawerContext';
import { useAuth } from '../context/AuthContext';
import { formatAuditTimestamp } from '../lib/activityLog';
import { getPaymentVisualState } from './SupplierInvoiceSheet';
import type { BusinessSettings, Order, OrderStatus, OrderType } from '../types';

const STATUS_STAGES: Array<{ key: OrderStatus; label: string; activeCls: string; barCls: string; step: number }> = [
  { key: 'pending', label: 'ממתין', activeCls: 'bg-red-600 text-white border-red-600', barCls: 'bg-red-600', step: 1 },
  { key: 'received', label: 'התקבל', activeCls: 'bg-blue-600 text-white border-blue-600', barCls: 'bg-blue-600', step: 2 },
  { key: 'ready', label: 'מוכן למסירה', activeCls: 'bg-orange-500 text-white border-orange-500', barCls: 'bg-orange-500', step: 3 },
  { key: 'delivered', label: 'נמסר', activeCls: 'bg-emerald-600 text-white border-emerald-600', barCls: 'bg-emerald-600', step: 4 },
];

interface OrderCardProps {
  order: Order;
  bizSettings?: BusinessSettings;
  showFridayDate?: boolean;
  onCycleStatus: (order: Order, nextStatus: OrderStatus) => void;
  onQuickPay?: (order: Order) => void;
  onOpenInvoice?: (order: Order) => void;
  onEdit?: (order: Order) => void;
  onDelete?: (orderId: number, order?: Order) => void | Promise<void>;
  onPermanentDelete?: (orderId: number, order?: Order) => void | Promise<void>;
  onOpenLedger?: (userId: number) => void;
}

export function OrderCard({
  order,
  bizSettings,
  showFridayDate = false,
  onCycleStatus,
  onQuickPay,
  onOpenInvoice,
  onEdit,
  onDelete,
  onPermanentDelete,
  onOpenLedger,
}: OrderCardProps) {
  const { openContactById } = useContactDrawer();
  const { user: currentUser } = useAuth();
  const isOwner = currentUser?.role === 'admin';
  const [showAuditPopup, setShowAuditPopup] = useState(false);
  const [copied, setCopied] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [approvedNotice, setApprovedNotice] = useState(false);
  const [showChanges, setShowChanges] = useState(false);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [confirmPermanentDeleteOpen, setConfirmPermanentDeleteOpen] = useState(false);
  const isInactiveOrder = order.status === 'cancelled' || order.status === 'deleted_by_vendor';
  const [deleting, setDeleting] = useState(false);
  const paymentMeta = getOrderPaymentMeta(order.id);
  const prepayPendingVerify = isOrderPrepayPendingVerification(order);
  const isPendingStatus = order.status === 'pending' || order.status === 'awaiting_approval';
  const effectiveTotal = computeEffectiveOrderTotal(order);
  const hasCustomerEditDiff = Boolean(
    order.last_edited_by_customer_at &&
      order.previous_items &&
      order.previous_items.length > 0
  );

  // חישוב מדויק של מה שנוסף, הוסר או השתנה בכמויות לעומת ההזמנה הקודמת
  const customerEditDiff = React.useMemo(() => {
    if (!hasCustomerEditDiff || !order.previous_items) return null;
    const prevMap = new Map<number, { name: string; qty: number; price: number }>();
    for (const pit of order.previous_items) {
      const existing = prevMap.get(pit.product_id);
      prevMap.set(pit.product_id, {
        name: pit.product_name,
        qty: (existing?.qty || 0) + pit.quantity,
        price: pit.unit_price,
      });
    }
    const currMap = new Map<number, { name: string; qty: number; price: number }>();
    for (const cit of order.items) {
      const existing = currMap.get(cit.product_id);
      currMap.set(cit.product_id, {
        name: cit.product_name,
        qty: (existing?.qty || 0) + cit.quantity,
        price: cit.unit_price_snapshot,
      });
    }

    const added: Array<{ name: string; qty: number }> = [];
    const removed: Array<{ name: string; qty: number }> = [];
    const changed: Array<{ name: string; oldQty: number; newQty: number }> = [];

    for (const [pid, curr] of currMap.entries()) {
      const prev = prevMap.get(pid);
      if (!prev) {
        added.push({ name: curr.name, qty: curr.qty });
      } else if (prev.qty !== curr.qty) {
        changed.push({ name: curr.name, oldQty: prev.qty, newQty: curr.qty });
      }
    }
    for (const [pid, prev] of prevMap.entries()) {
      if (!currMap.has(pid)) {
        removed.push({ name: prev.name, qty: prev.qty });
      }
    }

    const prevTotal =
      typeof order.previous_total === 'number' && order.previous_total > 0
        ? order.previous_total
        : order.previous_items.reduce((s, it) => s + it.quantity * it.unit_price, 0);
    const totalDiff = Math.round((effectiveTotal - prevTotal) * 100) / 100;

    return { added, removed, changed, prevTotal, totalDiff };
  }, [hasCustomerEditDiff, order.previous_items, order.previous_total, order.items, effectiveTotal]);

  const triggerApproveOrder = () => {
    onCycleStatus(order, 'received');
    setApprovedNotice(true);
    setTimeout(() => setApprovedNotice(false), 2600);
  };

  const handleCardBodyClick = () => {
    if (isPendingStatus) {
      triggerApproveOrder();
    } else if (onEdit) {
      onEdit(order);
    }
  };

  const getNextAndPrevStage = (
    status: OrderStatus
  ): {
    nextStatus: OrderStatus | null;
    nextLabel: string;
    nextBtnCls: string;
    prevStatus: OrderStatus | null;
  } => {
    if (status === 'pending' || status === 'awaiting_approval') {
      return {
        nextStatus: 'received',
        nextLabel: 'אשר הזמנה',
        nextBtnCls: 'bg-blue-600 hover:bg-blue-700 text-white',
        prevStatus: null,
      };
    }
    if (status === 'received') {
      return {
        nextStatus: 'ready',
        nextLabel: 'מוכן למסירה',
        nextBtnCls: 'bg-orange-500 hover:bg-orange-600 text-white',
        prevStatus: 'pending',
      };
    }
    if (status === 'ready') {
      return {
        nextStatus: 'delivered',
        nextLabel: 'סמן כנמסר',
        nextBtnCls: 'bg-emerald-600 hover:bg-emerald-700 text-white',
        prevStatus: 'received',
      };
    }
    if (status === 'delivered') {
      return {
        nextStatus: null,
        nextLabel: 'נמסר ללקוח ✓',
        nextBtnCls: 'bg-emerald-100 text-emerald-800 border border-emerald-300',
        prevStatus: 'ready',
      };
    }
    return {
      nextStatus: null,
      nextLabel: '',
      nextBtnCls: '',
      prevStatus: null,
    };
  };

  const stageFlow = getNextAndPrevStage(order.status);
  const paidMethodDisplay = paymentMeta?.methodLabel || 'מלא';

  const handleCopyCustomerLink = async () => {
    if (!order.user_id) return;
    const base = buildCustomerPortalUrl(order.user_id);
    const targetUrl =
      order.order_type === 'supplier' ? base.replace(/#\/c\//, '#/s/') : base;
    await navigator.clipboard.writeText(targetUrl);
    setCopiedLink(true);
    setTimeout(() => setCopiedLink(false), 1800);
  };

  const isCharity = order.order_type === 'charity';
  const payState = getPaymentVisualState(order);

  const typeBadgeCls = (t: OrderType) => {
    if (t === 'supplier') return 'bg-orange-100 text-[#8A330B]';
    if (t === 'charity') return 'bg-purple-100 text-purple-800';
    if (t === 'special_sale') return 'bg-amber-100 text-amber-900 border border-amber-300';
    return 'bg-sky-100 text-sky-800';
  };

  const resolvedPhone = (() => {
    const direct = String(order.user_phone || '').trim();
    if (direct.replace(/\D/g, '').length >= 7) return direct;
    const match = String(order.notes || '').match(/טלפון:\s*([0-9+\-\s]{7,})/);
    return match ? match[1].trim() : '';
  })();
  const hasPhone = resolvedPhone.replace(/\D/g, '').length >= 7;

  const waText = formatOrderWhatsApp(order, bizSettings);
  const waUrl = hasPhone ? buildWhatsAppShareUrl(waText, resolvedPhone) : '';

  const handleCopy = async () => {
    await navigator.clipboard.writeText(waText);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div
      onClick={handleCardBodyClick}
      title={isPendingStatus ? 'לחץ על הכרטיס לאישור מהיר של ההזמנה' : undefined}
      className={`bg-white rounded-2xl border shadow-soft p-4 flex flex-col justify-between transition-all ${
        isPendingStatus ? 'cursor-pointer hover:border-blue-400' : ''
      } ${
        isInactiveOrder
          ? 'border-slate-300 bg-slate-100/80 opacity-75 grayscale'
          : order.status === 'cancel_requested'
          ? 'border-orange-400 bg-orange-50/30 ring-1 ring-orange-300'
          : order.status === 'delivered'
          ? 'border-emerald-200 bg-emerald-50/15'
          : order.status === 'ready'
          ? 'border-amber-300'
          : order.status === 'received'
          ? 'border-sky-300'
          : 'border-[#E8D5BE]/85'
      }`}
    >
      <div>
        {approvedNotice && (
          <div className="mb-2.5 px-3 py-1.5 rounded-xl bg-emerald-600 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 shadow-sm animate-pulse">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>ההזמנה אושרה ✓</span>
          </div>
        )}

        {/* כותרת הכרטיסייה — לחיצה על שם לקוח פותחת כרטסת, לחיצה על גוף ההזמנה במצב ממתין מאשרת מיד */}
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              {order.user_id ? (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    openContactById(order.user_id!);
                  }}
                  className="font-bold text-base text-slate-900 hover:text-[#C85A17] hover:underline truncate text-right"
                  title="פתח וערוך כרטיס לקוח/ספק"
                >
                  {order.recipient_name}
                </button>
              ) : (
                <span className="font-bold text-base text-slate-900 truncate">{order.recipient_name}</span>
              )}
              <span className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${typeBadgeCls(order.order_type)}`}>
                {order.order_type === 'charity'
                  ? 'מסובסד'
                  : order.order_type === 'special_sale'
                  ? order.special_sale_label
                    ? `מכירה מיוחדת · ${order.special_sale_label}`
                    : 'מכירה מיוחדת'
                  : ORDER_TYPE_LABELS[order.order_type]}
              </span>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${
                  order.source === 'auto'
                    ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                    : 'bg-slate-100 text-slate-700 border-slate-300'
                }`}
              >
                {order.source === 'auto' ? 'אוטומטי' : 'ידני'}
              </span>
            </div>
            <div className="text-xs text-slate-500 mt-0.5 tabular-nums flex items-center gap-1.5 flex-wrap">
              <span>#{order.id}</span>
              {showFridayDate && <span>· {formatFridayLabel(order.friday_date)}</span>}
              <span className="font-semibold text-slate-700">· {ORDER_STATUS_LABELS[order.status]}</span>
              {isPendingStatus && (
                <span className="text-[10px] font-extrabold text-blue-700 bg-blue-50 border border-blue-200 px-1.5 py-0.2 rounded-md">
                  לחץ לאישור מהיר
                </span>
              )}
              {isOwner && (order.created_by || order.updated_by) && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowAuditPopup((v) => !v);
                  }}
                  className="px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-600 text-[10px] font-bold"
                  title="היסטוריית יצירה/עדכון (גלוי למנהל ראשי בלבד)"
                >
                  {(order.updated_by?.name || order.created_by?.name || '').slice(0, 12)}
                </button>
              )}
            </div>
            {isOwner && showAuditPopup && (order.created_by || order.updated_by) && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="mt-1 px-2.5 py-1.5 rounded-lg bg-slate-100 border border-slate-200 text-[10px] text-slate-700 space-y-0.5"
              >
                {order.created_by && (
                  <div>
                    נוצר ע״י <strong>{order.created_by.name}</strong> ({order.created_at})
                  </div>
                )}
                {order.updated_by && (
                  <div>
                    עודכן ע״י <strong>{order.updated_by.name}</strong>{' '}
                    {order.updated_at ? `(${formatAuditTimestamp(order.updated_at)})` : ''}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* סכום + תגית תשלום לחיצה הפותחת חלונית אישור תשלום */}
          <div className="text-left shrink-0 tabular-nums space-y-1">
            <div className="font-extrabold text-lg text-slate-900 leading-tight">
              {isCharity || isInactiveOrder ? '₪0.00' : formatILS(effectiveTotal)}
            </div>
            {!isCharity && !isInactiveOrder ? (
              <div className="flex flex-col items-end gap-1">
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onQuickPay?.(order);
                  }}
                  className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-extrabold border transition-transform hover:scale-105 ${
                    prepayPendingVerify
                      ? 'bg-orange-100 text-orange-950 border-orange-400'
                      : payState.badgeCls
                  }`}
                >
                  {payState.status === 'paid'
                    ? `✅ שולם (${paidMethodDisplay})`
                    : payState.status === 'partial'
                    ? 'שולם חלקית'
                    : prepayPendingVerify
                    ? '⏳ ממתין לאימות תשלום'
                    : 'לא שולם'}
                </button>
                {payState.status === 'partial' && (
                  <span className="text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-amber-100 text-amber-950">
                    שולם חלקית: {formatILS(order.paid_amount)} מתוך {formatILS(effectiveTotal)}
                  </span>
                )}
                {order.paid_amount > 0 && paymentMeta && (
                  <span className="text-[10px] font-bold text-slate-500">
                    {paymentMeta.methodLabel} · {paymentMeta.paidTime}
                  </span>
                )}
                {Boolean(order.admin_discount_amount && order.admin_discount_amount > 0) && (
                  <span className="text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200">
                    הנחת מנהל: -{formatILS(order.admin_discount_amount!)}
                    {order.admin_discount_reason ? ` (${order.admin_discount_reason})` : ''}
                  </span>
                )}
              </div>
            ) : isInactiveOrder ? (
              <span className="inline-block px-2 py-0.5 rounded-full text-[11px] font-extrabold bg-slate-200 text-slate-700 border border-slate-300">
                {order.status === 'deleted_by_vendor'
                  ? '🗑️ בסל מחזור'
                  : order.cancelled_by === 'customer'
                  ? 'בוטלה ע"י הלקוח'
                  : 'בוטלה ע"י המוכר'}
              </span>
            ) : (
              <div className="text-[11px] font-bold text-purple-800">
                עלות {formatILS(order.estimated_cost ?? 0)}
              </div>
            )}
          </div>
        </div>

        {/* סרגל התקדמות ויזואלי 4 שלבים */}
        {order.status !== 'cancel_requested' &&
          !isInactiveOrder &&
          (() => {
            const normalizedKey: OrderStatus =
              order.status === 'awaiting_approval' ? 'pending' : order.status;
            const currentStage =
              STATUS_STAGES.find((s) => s.key === normalizedKey) || STATUS_STAGES[0];
            return (
              <div className="mt-2.5">
                <div className="w-full h-2 rounded-full bg-slate-100 overflow-hidden flex gap-0.5">
                  {STATUS_STAGES.map((st) => (
                    <div
                      key={st.key}
                      className={`flex-1 h-full transition-colors ${
                        st.step <= currentStage.step ? currentStage.barCls : 'bg-slate-200'
                      }`}
                    />
                  ))}
                </div>
              </div>
            );
          })()}

        {/* תגית עודכן ע"י הלקוח + כפתור הצג שינויים */}
        {hasCustomerEditDiff && customerEditDiff && order.status !== 'cancelled' && (
          <div
            className="mt-2.5 p-2.5 rounded-xl bg-blue-50 border border-blue-200 space-y-2"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-xs font-extrabold text-blue-900">
                ✏️ עודכן ע&quot;י הלקוח
              </span>
              <button
                type="button"
                onClick={() => setShowChanges((v) => !v)}
                className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-extrabold transition-colors"
              >
                {showChanges ? 'הסתר שינויים' : 'הצג שינויים'}
              </button>
            </div>

            {showChanges && (
              <div className="pt-2 border-t border-blue-200/80 space-y-1.5 text-xs">
                {customerEditDiff.added.map((it, idx) => (
                  <div key={`add-${idx}`} className="text-emerald-800 font-bold">
                    ➕ נוסף: {it.qty}× {it.name}
                  </div>
                ))}
                {customerEditDiff.removed.map((it, idx) => (
                  <div key={`rem-${idx}`} className="text-red-700 font-bold line-through">
                    ➖ הוסר: {it.qty}× {it.name}
                  </div>
                ))}
                {customerEditDiff.changed.map((it, idx) => (
                  <div key={`chg-${idx}`} className="text-amber-900 font-bold">
                    🔄 שונה: {it.name} ({it.oldQty} ← {it.newQty})
                  </div>
                ))}
                {customerEditDiff.added.length === 0 &&
                  customerEditDiff.removed.length === 0 &&
                  customerEditDiff.changed.length === 0 && (
                    <div className="text-slate-600 font-semibold">עודכנו הערות או פרטי הזמנה</div>
                  )}
                <div className="pt-1.5 border-t border-blue-200/60 flex items-center justify-between text-[11px] font-extrabold tabular-nums">
                  <span className="text-slate-600">
                    סה״כ קודם: {formatILS(customerEditDiff.prevTotal)} ← חדש: {formatILS(effectiveTotal)}
                  </span>
                  <span
                    className={
                      customerEditDiff.totalDiff > 0
             
