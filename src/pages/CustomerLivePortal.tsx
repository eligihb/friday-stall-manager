import React, { useEffect, useMemo, useState } from 'react';
import {
  Flame,
  Clock,
  Plus,
  History,
  Wallet,
  XCircle,
  AlertTriangle,
  Lock,
  ExternalLink,
  CheckCircle2,
  X,
  Tag,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  buildSellerOrderWhatsAppUrl,
  isOrderHiddenFromCustomer,
  SELLER_WHATSAPP_MISSING_ERROR,
} from '../lib/businessConfig';
import { getOrderProgressMeta } from '../lib/orderProgress';
import {
  authenticateCustomerPortal,
  fetchCustomerPortalData,
  fetchProofSignedUrl,
  fetchPublicCatalog,
  getStoredPortalSessionToken,
  type CustomerPortalProofMeta,
} from '../lib/publicEdgeApi';
import {
  computeEffectiveOrderTotal,
  computeOrderPromoSavings,
  formatFridayLabel,
  formatILS,
  isBeforeFridayCancelCutoff,
  ORDER_STATUS_LABELS,
} from '../lib/format';
import { deriveOrderPaymentSummary, isCancelPendingStatus } from '../lib/orderState';
import { computeUserLedger, resolveOrderLedgerCoverage } from '../lib/accountingEngine';
import type { Transaction } from '../types';
import { CUSTOMER_LOCKED_MESSAGE } from '../lib/orderLifecycle';
import {
  buildWhatsAppShareUrl,
  formatCancelRequestWhatsApp,
} from '../lib/whatsappFormat';
import { QuickCustomerPayBox } from '../components/QuickCustomerPayBox';
import { useFriday } from '../context/FridayContext';
import { APP_BRAND_NAME } from '../lib/version';
import type { BusinessSettings, Order, OrderStatus, User } from '../types';

interface CustomerLivePortalProps {
  customerId?: number;
  portalToken?: string | null;
  isSecurePortal?: boolean;
}

const PROGRESS_STEPS: Array<{ key: OrderStatus; label: string; color: string; step: number }> = [
  { key: 'pending', label: 'ממתין', color: 'bg-red-600', step: 1 },
  { key: 'received', label: 'התקבל', color: 'bg-blue-600', step: 2 },
  { key: 'ready', label: 'מוכן למסירה', color: 'bg-orange-500', step: 3 },
  { key: 'delivered', label: 'נמסר', color: 'bg-emerald-600', step: 4 },
];

function getStepIndex(status: OrderStatus): number {
  if (status === 'awaiting_approval' || status === 'pending') return 1;
  if (status === 'received') return 2;
  if (status === 'ready') return 3;
  return 4;
}

function getPaymentBadge(
  order: Order,
  transactions: Transaction[] = [],
  coverage?: ReturnType<typeof resolveOrderLedgerCoverage> | null
): { label: string; cls: string } {
  if (order.status === 'cancelled' || order.status === 'deleted_by_vendor') {
    return {
      label: order.cancelled_by === 'customer' ? 'בוטלה ע"י הלקוח' : 'בוטלה ע"י המוכר',
      cls: 'bg-slate-200 text-slate-700 border-slate-300',
    };
  }
  if (order.status === 'cancel_requested' || order.status === 'cancel_pending') {
    return { label: 'ממתין לאישור ביטול', cls: 'bg-orange-100 text-orange-900 border-orange-300' };
  }
  const derived = deriveOrderPaymentSummary(order, transactions, {
    effectiveTotalOverride: computeEffectiveOrderTotal(order),
    coverage,
  });
  if (derived.badge === 'paid_full') {
    return { label: derived.label, cls: 'bg-emerald-100 text-emerald-800 border-emerald-300' };
  }
  if (derived.badge === 'paid_partial') {
    return { label: derived.label, cls: 'bg-amber-100 text-amber-900 border-amber-300' };
  }
  if (derived.badge === 'pending_approval') {
    return {
      label: derived.label,
      cls: 'bg-sky-100 text-sky-900 border-sky-300',
    };
  }
  if (derived.badge === 'pay_at_stall') {
    return { label: 'לתשלום בדוכן', cls: 'bg-slate-100 text-slate-700 border-slate-300' };
  }
  return { label: 'טרם שולם', cls: 'bg-red-100 text-red-800 border-red-300' };
}

export function CustomerLivePortal({
  customerId,
  portalToken,
  isSecurePortal = false,
}: CustomerLivePortalProps) {
  const { refreshTick } = useFriday();
  const [customer, setCustomer] = useState<User | null>(null);
  const [orders, setOrders] = useState<Order[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [edgeProofs, setEdgeProofs] = useState<CustomerPortalProofMeta[]>([]);
  const [loadingProofId, setLoadingProofId] = useState<string | null>(null);

  const customerLedger = useMemo(
    () =>
      customer
        ? computeUserLedger({
            userId: customer.id,
            users: [customer],
            orders,
            transactions,
            products: [],
          })
        : null,
    [customer, orders, transactions]
  );

  const getOrderDerived = (ord: Order) => {
    const effTotal = computeEffectiveOrderTotal(ord);
    const cov = resolveOrderLedgerCoverage({
      order: ord,
      ownerUser: customer,
      userLedger: customerLedger,
      effectiveTotal: effTotal,
    });
    return {
      cov,
      derived: deriveOrderPaymentSummary(ord, transactions, {
        effectiveTotalOverride: effTotal,
        coverage: cov,
      }),
    };
  };
  const [settings, setSettings] = useState<BusinessSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  // טאב תצוגה: 'active_order' (ברירת מחדל — ההזמנה הפעילה בראש המסך) | 'history' (היסטוריית הזמנות ותשלומים)
  const [activeTab, setActiveTab] = useState<'active_order' | 'history'>('active_order');
  const [selectedOrderId, setSelectedOrderId] = useState<number | null>(null);

  // מודאל ביטול הזמנה (עם אישור כפול)
  const [cancelTarget, setCancelTarget] = useState<Order | null>(null);
  const [cancelConfirmStep, setCancelConfirmStep] = useState<1 | 2>(1);
  const [cancelling, setCancelling] = useState(false);
  const [cancelWaUrl, setCancelWaUrl] = useState<string>('');
  const [cancelNoticeOrderId, setCancelNoticeOrderId] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');
    const loadFromCloudThenLocal = async () => {
      try {
        // שלב 3: אימות קישור אישי #/p/<token> — החלפת טוקן בסשן sessionStorage וניקוי מה-URL
        if (portalToken) {
          try {
            await authenticateCustomerPortal(portalToken);
          } catch (authErr) {
            if (!active) return;
            setCustomer(null);
            setOrders([]);
            setTransactions([]);
            setEdgeProofs([]);
            setError(
              authErr instanceof Error
                ? authErr.message
                : 'הקישור האישי אינו תקף או שפג תוקפו. יש לבקש קישור חדש מהמוכר.'
            );
            return;
          }
        }

        // ניתוק מלא מ-stall_sync: אם קיים סשן פורטל מאומת (#/p/<token> או #/portal) — שולפים דרך Edge Function מאובטחת בלבד
        let histRes: { customer: User | null; orders: Order[]; transactions?: Transaction[] } = {
          customer: null,
          orders: [],
          transactions: [],
        };
        let loadedEdgeProofs: CustomerPortalProofMeta[] = [];

        if (isSecurePortal || getStoredPortalSessionToken()) {
          const edgeData = await fetchCustomerPortalData().catch(() => null);
          if (edgeData?.customer) {
            histRes = {
              customer: {
                id: edgeData.customer.id,
                name: edgeData.customer.name,
                phone: edgeData.customer.phone,
                email: '',
                role: 'customer',
                balance: edgeData.customer.balance,
                notes: '',
              },
              orders: (edgeData.orders || []) as Order[],
              transactions: (edgeData.transactions || []) as Transaction[],
            };
            loadedEdgeProofs = Array.isArray(edgeData.proofs) ? edgeData.proofs : [];
          } else if (isSecurePortal) {
            // Fail-closed: במסלול פורטל מאובטח (#/p/:token או #/portal) אסור ליפול אחורה ל-customer-history!
            if (!active) return;
            setCustomer(null);
            setOrders([]);
            setTransactions([]);
            setEdgeProofs([]);
            setError('סשן האזור האישי פג או שאינו מאומת. יש להיכנס מחדש דרך הקישור האישי שנשלח אליך.');
            return;
          }
        }

        if (!histRes.customer && !isSecurePortal && typeof customerId === 'number' && customerId > 0) {
          histRes = await apiFetch<{ customer: User | null; orders: Order[]; transactions?: Transaction[] }>(
            `/api/public/customer-history?customer_id=${customerId}`
          ).catch(() => ({ customer: null as User | null, orders: [] as Order[], transactions: [] as Transaction[] }));
        }

        let sfRes: {
          business_name?: string;
          admin_whatsapp_phone?: string;
          whatsapp_footer?: string;
        } = {
          business_name: APP_BRAND_NAME,
          admin_whatsapp_phone: '',
          whatsapp_footer: '',
        };

        try {
          const pubCat = await fetchPublicCatalog();
          sfRes = {
            business_name: pubCat.businessPublic?.businessName || APP_BRAND_NAME,
            admin_whatsapp_phone: '',
            whatsapp_footer: '',
          };
        } catch {
          if (!isSecurePortal) {
            sfRes = await apiFetch<{
              business_name?: string;
              admin_whatsapp_phone?: string;
              whatsapp_footer?: string;
            }>('/api/public/storefront').catch(() => sfRes);
          }
        }

        if (!active) return;
        setCustomer(histRes.customer);
        setTransactions(histRes.transactions || []);
        setEdgeProofs(loadedEdgeProofs);
        const sorted = [...(histRes.orders || [])]
          .filter((o) => !isOrderHiddenFromCustomer(o))
          .sort((a, b) => b.friday_date.localeCompare(a.friday_date) || b.id - a.id);
        setOrders(sorted);
        if (sorted.length > 0) {
          setSelectedOrderId(sorted[0].id);
        }
        setSettings({
          business_name: sfRes.business_name || APP_BRAND_NAME,
          admin_whatsapp_phone: sfRes.admin_whatsapp_phone || '',
          default_delivery_fee: 0,
          whatsapp_footer: sfRes.whatsapp_footer || '',
        });
      } catch (err) {
        if (active) setError(err instanceof Error ? err.message : 'שגיאה בטעינת האזור האישי');
      } finally {
        if (active) setLoading(false);
      }
    };
    void loadFromCloudThenLocal();
    return () => {
      active = false;
    };
  }, [customerId, portalToken, isSecurePortal, refreshTick]);

  const handleOpenSignedProof = async (proofId: string) => {
    setLoadingProofId(proofId);
    setError('');
    try {
      const signed = await fetchProofSignedUrl(proofId, false);
      if (signed?.signedUrl) {
        window.open(signed.signedUrl, '_blank', 'noopener,noreferrer');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'לא ניתן לפתוח את האסמכתא כרגע');
    } finally {
      setLoadingProofId(null);
    }
  };

  // הזמנות לסרגל העליון הלחיץ (כולל הזמנות שבוטלו כדי שהלקוח תמיד יראה את הסטטוס ולא תיעלם לו הזמנה)
  const activeBarOrders = useMemo(() => orders.slice(0, 8), [orders]);

  // ההזמנה הממוקדת כרגע בראש המסך
  const focusedOrder = useMemo(() => {
    if (selectedOrderId !== null) {
      const found = orders.find((o) => o.id === selectedOrderId);
      if (found) return found;
    }
    return orders[0] || null;
  }, [orders, selectedOrderId]);

  // חישוב 3 נתוני סיכום חשבון אישי (מוצגים בטאב "היסטוריית הזמנות ותשלומים")
  const accountSummary = useMemo(() => {
    const valid = orders.filter(
      (o) => o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
    );
    const totalOrdered = valid.reduce((s, o) => s + (Number(o.total_amount) || 0), 0);
    const totalPaid = valid.reduce((s, o) => s + (Number(o.paid_amount) || 0), 0);
    const balanceDue = Math.max(0, totalOrdered - totalPaid);
    return { totalOrdered, totalPaid, balanceDue };
  }, [orders]);

  const handleStartEditOrder = (order: Order) => {
    try {
      localStorage.setItem('ht_edit_order_draft_v1', JSON.stringify(order));
      if (customer) {
        localStorage.setItem(
          'ht_public_customer_profile_v1',
          JSON.stringify({
            customerId: customer.id,
            name: customer.name,
            phone: customer.phone || '',
          })
        );
      }
    } catch {
      // ignore
    }
    window.location.hash = `#/menu?editOrder=${order.id}`;
  };

  const handleConfirmCancelRequest = async () => {
    if (!cancelTarget) return;
    setCancelling(true);
    setError('');
    try {
      await apiFetch('/api/public/cancel-order', {
        method: 'POST',
        body: JSON.stringify({ order_id: cancelTarget.id, direct_cancel: true }),
      });

      setOrders((prev) =>
        prev.map((o) =>
          o.id === cancelTarget.id
            ? { ...o, status: 'cancelled', total_amount: 0, paid_amount: 0 }
            : o
        )
      );

      const waText = formatCancelRequestWhatsApp({
        id: cancelTarget.id,
        business_name: settings?.business_name || APP_BRAND_NAME,
        recipient_name: customer?.name || cancelTarget.recipient_name || `לקוח${customerId ? ` #${customerId}` : ''}`,
        phone: customer?.phone || '',
        friday_date: cancelTarget.friday_date,
        items: cancelTarget.items,
        total_amount: cancelTarget.total_amount,
        notes: cancelTarget.notes,
      });
      const waUrl = buildSellerOrderWhatsAppUrl(settings, waText);
      if (!waUrl) {
        setError(SELLER_WHATSAPP_MISSING_ERROR);
      }
      setCancelWaUrl(waUrl || '');
      setCancelNoticeOrderId(cancelTarget.id);
      setCancelTarget(null);
      setCancelConfirmStep(1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'לא ניתן לבטל את ההזמנה');
      setCancelTarget(null);
      setCancelConfirmStep(1);
    } finally {
      setCancelling(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-[#FAF6F0] flex items-center justify-center p-4">
        <div className="text-center">
          <div className="w-10 h-10 border-4 border-[#C85A17] border-t-transparent rounded-full animate-spin mx-auto" />
          <p className="mt-3 text-sm font-bold text-slate-600">🔄 טוען פרטי הזמנה...</p>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#FAF6F0] text-[#1E242B] pb-16">
      {/* סרגל עליון צף וקומפקטי */}
      <header className="sticky top-0 z-40 bg-[#1E242B] text-white px-4 py-3 border-b border-white/10">
        <div className="max-w-2xl mx-auto flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-[#C85A17] flex items-center justify-center shrink-0">
              <Flame className="w-4 h-4 text-white" />
            </div>
            <div className="min-w-0">
              <div className="font-extrabold text-xs sm:text-sm text-amber-100 truncate">
                שלום {customer ? customer.name : `לקוח${customerId ? ` #${customerId}` : ''}`}
              </div>
              <p className="text-[11px] text-slate-300 truncate">
                {settings?.business_name || APP_BRAND_NAME}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <a
              href="#/menu"
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-xs font-extrabold transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>לתפריט והזמנה</span>
            </a>
          </div>
        </div>
      </header>

      <main className="max-w-2xl mx-auto p-4 space-y-4">
        {error && (
          <div className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-sm font-bold">
            {error}
          </div>
        )}

        {/* סרגל הזמנות פעילות/חדשות לחיץ בראש המסך */}
        {activeBarOrders.length > 0 && (
          <div className="bg-white rounded-2xl border border-[#E8D5BE] p-2.5 shadow-soft space-y-1.5">
            <div className="text-[11px] font-extrabold text-slate-500 px-1">
              הזמנות שלך (לחץ על הזמנה למעבר וצפייה):
            </div>
            <div className="flex items-center gap-2 overflow-x-auto pb-1 no-scrollbar">
              {activeBarOrders.map((ord) => {
                const isSelected =
                  activeTab === 'active_order' && focusedOrder?.id === ord.id;
                return (
                  <button
                    key={ord.id}
                    type="button"
                    onClick={() => {
                      setSelectedOrderId(ord.id);
                      setActiveTab('active_order');
                    }}
                    className={`px-3 py-1.5 rounded-xl text-xs font-extrabold whitespace-nowrap border transition-all flex items-center gap-1.5 tabular-nums ${
                      isSelected
                        ? 'bg-[#2B1B12] text-amber-50 border-[#2B1B12] shadow-sm'
                        : 'bg-[#FAF6F0] text-slate-800 border-[#E8D5BE] hover:border-[#C85A17]'
                    }`}
                  >
                    <span>הזמנה #{ord.id}</span>
                    <span>•</span>
                    <span className={isSelected ? 'text-amber-300' : 'text-[#C85A17]'}>
                      {formatILS(ord.total_amount)}
                    </span>
                    <span>•</span>
                    <span>{ORDER_STATUS_LABELS[ord.status]}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* בורר 2 טאבים ראשיים (50% / 50%): ההזמנה הפעילה | היסטוריית הזמנות ותשלומים */}
        <div className="grid grid-cols-2 gap-2 p-1.5 rounded-2xl bg-white border border-[#E8D5BE] shadow-soft">
          <button
            type="button"
            onClick={() => setActiveTab('active_order')}
            className={`py-2.5 px-3 rounded-xl text-xs sm:text-sm font-extrabold transition-all flex items-center justify-center gap-1.5 ${
              activeTab === 'active_order'
                ? 'bg-[#C85A17] text-white shadow-sm'
                : 'text-slate-600 hover:bg-[#FAF6F0]'
            }`}
          >
            <Clock className="w-4 h-4 shrink-0" />
            <span>ההזמנה הפעילה לשישי</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('history')}
            className={`py-2.5 px-3 rounded-xl text-xs sm:text-sm font-extrabold transition-all flex items-center justify-center gap-1.5 ${
              activeTab === 'history'
                ? 'bg-[#2B1B12] text-amber-50 shadow-sm'
                : 'text-slate-600 hover:bg-[#FAF6F0]'
            }`}
          >
            <History className="w-4 h-4 shrink-0" />
            <span>היסטוריית הזמנות ותשלומים</span>
          </button>
        </div>

        {/* הודעת אישור ביטול הזמנה */}
        {cancelWaUrl && cancelNoticeOrderId && (
          <div className="p-4 rounded-2xl bg-emerald-50 border border-emerald-300 space-y-2.5">
            <div className="flex items-center gap-2 text-emerald-950 font-extrabold text-sm">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
              <span>הזמנה #{cancelNoticeOrderId} בוטלה בהצלחה בענן ובדוכן</span>
            </div>
            <a
              href={cancelWaUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="w-full py-2.5 px-4 rounded-xl bg-[#25D366] hover:bg-[#1EB958] text-white font-extrabold text-sm flex items-center justify-center gap-2 shadow-sm"
            >
              <ExternalLink className="w-4 h-4" />
              <span>עדכן את המוכר בוואטסאפ על הביטול</span>
            </a>
          </div>
        )}

        {/* =================================================================
            טאב 1 (ברירת מחדל): ההזמנה הפעילה לשישי הקרוב בראש המסך
        ================================================================= */}
        {activeTab === 'active_order' ? (
          <section
            className={`rounded-3xl border shadow-soft p-4 sm:p-5 space-y-4 transition-all ${
              focusedOrder?.status === 'cancelled' || focusedOrder?.status === 'deleted_by_vendor'
                ? 'bg-slate-100/90 border-slate-300 opacity-85 grayscale-[60%]'
                : 'bg-white border-[#E8D5BE]'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="font-serif text-xl font-bold text-slate-900 flex items-center gap-2">
                <Clock className="w-5 h-5 text-[#C85A17]" />
                <span>
                  {focusedOrder
                    ? `הזמנה #${focusedOrder.id} — ${formatFridayLabel(focusedOrder.friday_date)}`
                    : 'ההזמנה הפעילה לשישי הקרוב'}
                </span>
              </h2>
              {focusedOrder && (
                <span className="text-xs font-extrabold px-2.5 py-1 rounded-full bg-[#FAF6F0] border border-[#E8D5BE] tabular-nums">
                  #{focusedOrder.id}
                </span>
              )}
            </div>

            {!focusedOrder ? (
              <div className="py-6 text-center space-y-3">
                <p className="text-sm text-slate-500">אין כרגע הזמנה פעילה.</p>
                <a
                  href="#/menu"
                  className="inline-flex items-center gap-2 px-5 py-3 rounded-2xl bg-[#C85A17] hover:bg-[#A9440F] text-white font-extrabold text-sm shadow-sm transition-colors"
                >
                  <Plus className="w-4 h-4" />
                  <span>+ הוסף הזמנה חדשה מהתפריט</span>
                </a>
              </div>
            ) : (() => {
              const effectiveTotal = computeEffectiveOrderTotal(focusedOrder);
              const unpaid = Math.max(0, effectiveTotal - focusedOrder.paid_amount);
              const { cov: focusedCov, derived: focusedDerived } = getOrderDerived(focusedOrder);
              const payBadge = getPaymentBadge(
                { ...focusedOrder, total_amount: effectiveTotal },
                transactions,
                focusedCov
              );
              const canStillCancel = isBeforeFridayCancelCutoff(
                focusedOrder.friday_date,
                new Date(),
                Boolean(focusedOrder.allow_late_override)
              );
              const isCancelledOrDeleted =
                focusedOrder.status === 'cancelled' || focusedOrder.status === 'deleted_by_vendor';
              const isCancelableStatus =
                focusedOrder.status !== 'delivered' &&
                !isCancelledOrDeleted &&
                !isCancelPendingStatus(focusedOrder.status);
              const savings = computeOrderPromoSavings({
                ...focusedOrder,
                total_amount: effectiveTotal,
              });

              return (
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-2 flex-wrap text-xs">
                    <div className="text-slate-600 font-semibold">
                      סטטוס הזמנה:{' '}
                      <strong className="text-slate-900">
                        {ORDER_STATUS_LABELS[focusedOrder.status]}
                      </strong>
                    </div>
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-[11px] font-extrabold border ${payBadge.cls}`}
                    >
                      {payBadge.label}
                    </span>
                  </div>

                  {/* סרגל התקדמות חי 4 שלבים מול המוכר או באנר ביטול */}
                  {isCancelPendingStatus(focusedOrder.status) ? (
                    <div className="p-3 rounded-2xl bg-orange-50 border border-orange-300 flex items-center gap-2 text-xs font-extrabold text-orange-900">
                      <AlertTriangle className="w-4 h-4 text-orange-600 shrink-0" />
                      <span>בקשת הביטול נשלחה — ממתין לאישור מוכר</span>
                    </div>
                  ) : isCancelledOrDeleted ? (
                    <div className="p-4 rounded-2xl bg-slate-200/90 border border-slate-400/70 space-y-3 text-center">
                      <div className="text-sm font-extrabold text-slate-800">
                        {focusedOrder.cancelled_by === 'customer'
                          ? `❌ הזמנה #${focusedOrder.id} בוטלה על ידי הלקוח`
                          : `❌ הזמנה #${focusedOrder.id} בוטלה על ידי המוכר`}
                      </div>
                      <p className="text-xs text-slate-600">
                        הזמנה זו אינה פעילה עוד וחיובה אופס ל-₪0.00.
                      </p>
                      <a
                        href="#/menu"
                        className="inline-flex items-center justify-center gap-1.5 px-5 py-2.5 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-xs font-extrabold shadow-sm transition-colors"
                      >
                        <Plus className="w-4 h-4" />
                        <span>+ צור הזמנה חדשה</span>
                      </a>
                    </div>
                  ) : (
                    (() => {
                      const curStep = getStepIndex(focusedOrder.status);
                      const prog = getOrderProgressMeta(focusedOrder.status);
                      return (
                        <div className="space-y-2">
                          <div className="flex items-center justify-between text-xs font-extrabold tabular-nums">
                            <span className={`px-2 py-0.5 rounded-full ${prog.badgeCls}`}>
                              שלב נוכחי: {prog.shortLabel}
                            </span>
                            <span className="text-slate-700">{prog.percent}%</span>
                          </div>
                          <div className="w-full h-2.5 rounded-full bg-slate-100 overflow-hidden">
                            <div
                              className={`h-full rounded-full transition-all duration-300 ${prog.barCls}`}
                              style={{ width: `${prog.percent}%` }}
                            />
                          </div>
                          <div className="grid grid-cols-4 text-center text-[11px] font-bold">
                            {PROGRESS_STEPS.map((st) => (
                              <span
                                key={st.key}
                                className={st.step <= curStep ? 'text-slate-900' : 'text-slate-400'}
                              >
                                {st.label}
                              </span>
                            ))}
                          </div>
                        </div>
                      );
                    })()
                  )}

                  {/* פירוט פריטים */}
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {focusedOrder.items.map((it) => (
                      <span
                        key={it.id}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FAF6F0] border border-[#E8D5BE] text-xs font-bold"
                      >
                        <span className="text-[#C85A17]">{it.quantity}×</span>
                        <span>{it.product_name}</span>
                      </span>
                    ))}
                  </div>

                  {/* תגית חיסכון ממבצעים באחוזים (%) ובשקלים */}
                  {savings.savedAmount > 0 && (
                    <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-900 text-xs font-extrabold flex items-center justify-between gap-2 tabular-nums">
                      <span className="flex items-center gap-1.5">
                        <Tag className="w-4 h-4 text-emerald-700 shrink-0" />
                        <span>
                          חיסכון של {savings.percent}% ({formatILS(savings.savedAmount)})
                        </span>
                      </span>
                      <span className="text-[11px] text-slate-400 line-through">
                        {formatILS(savings.fullPrice)}
                      </span>
                    </div>
                  )}

                  {/* סיכום סכום ושולם */}
                  <div className="flex items-center justify-between pt-2 border-t border-[#F3E9DC] text-sm tabular-nums">
                    <div className="space-y-0.5">
                      <div className="text-slate-600 font-semibold">סה״כ להזמנה:</div>
                      <div
                        className={`text-xs font-bold ${
                          focusedDerived.approvedPaid > 0
                            ? 'text-emerald-700'
                            : focusedDerived.badge === 'pending_approval'
                            ? 'text-sky-800'
                            : 'text-red-600'
                        }`}
                      >
                        {isCancelledOrDeleted
                          ? focusedOrder.cancelled_by === 'customer'
                            ? `הזמנה #${focusedOrder.id} בוטלה על ידי הלקוח (₪0.00)`
                            : `הזמנה #${focusedOrder.id} בוטלה על ידי המוכר (₪0.00)`
                          : focusedDerived.approvedPaid > 0
                          ? `${focusedDerived.label} (${formatILS(focusedDerived.approvedPaid)} מתוך ${formatILS(
                              effectiveTotal
                            )})${focusedDerived.balanceDue > 0 ? ` · נותר: ${formatILS(focusedDerived.balanceDue)}` : ''}`
                          : focusedDerived.badge === 'pending_approval'
                          ? `${focusedDerived.label} — התשלום יאושר ויעודכן בחשבונך מיד לאחר שהמוכר יאמת את ההעברה`
                          : `לא שולם (₪0.00 מתוך ${formatILS(effectiveTotal)})`}
                      </div>
                    </div>
                    <span className="font-extrabold text-xl text-[#C85A17]">
                      {formatILS(effectiveTotal)}
                    </span>
                  </div>

                  {/* אסמכתאות שמורות מה-Private Bucket (נפתחות דרך Signed URL זמני ל-90 שניות) */}
                  {edgeProofs.filter((p) => p.order_id === focusedOrder.id).length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {edgeProofs
                        .filter((p) => p.order_id === focusedOrder.id)
                        .map((proof, idx) => (
                          <button
                            key={proof.id}
                            type="button"
                            disabled={loadingProofId === proof.id}
                            onClick={() => void handleOpenSignedProof(proof.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 border border-sky-200 text-sky-900 text-[11px] font-bold transition-colors disabled:opacity-50"
                          >
                            <ExternalLink className="w-3 h-3 shrink-0" />
                            <span>
                              {loadingProofId === proof.id
                                ? 'פותח אסמכתא...'
                                : `צפה באסמכתא #${idx + 1} (${proof.status === 'approved' ? 'אושרה' : proof.status === 'rejected' ? 'נדחתה' : 'ממתינה'})`}
                            </span>
                          </button>
                        ))}
                    </div>
                  )}

                  {/* קוביית התשלום מוצגת מתחת להזמנה אך ורק אם ההזמנה טרם שולמה במלואה */}
                  {unpaid > 0.01 &&
                    !isCancelledOrDeleted &&
                    !isCancelPendingStatus(focusedOrder.status) && (
                      <QuickCustomerPayBox
                        amountToPay={unpaid}
                        title={`תשלום עבור הזמנה #${focusedOrder.id}`}
                      />
                    )}

                  {/* אפשרויות עריכה וביטול הזמנה (עד חמישי 23:59 בלבד, אלא אם המנהל פתח אישור חריג) */}
                  {isCancelableStatus && (
                    <div className="pt-2 border-t border-[#F3E9DC] space-y-2">
                      {canStillCancel ? (
                        <div className="grid grid-cols-2 gap-2.5">
                          <button
                            type="button"
                            onClick={() => handleStartEditOrder(focusedOrder)}
                            className="py-2.5 px-3 rounded-xl bg-[#FAF6F0] hover:bg-[#F3E9DC] border border-[#E8D5BE] text-[#8A330B] text-xs font-extrabold flex items-center justify-center gap-1.5 transition-colors text-center"
                          >
                            <span>✏️ עדכן הזמנה</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setCancelConfirmStep(1);
                              setCancelTarget(focusedOrder);
                            }}
                            className="py-2.5 px-3 rounded-xl border border-red-200 bg-red-50/70 hover:bg-red-100 text-red-700 text-xs font-extrabold flex items-center justify-center gap-1.5 transition-colors"
                          >
                            <span>🗑️ בטל הזמנה</span>
                          </button>
                        </div>
                      ) : (
                        <div className="p-3.5 rounded-2xl bg-slate-100 border border-slate-200 space-y-2.5 text-center">
                          <div className="text-slate-700 text-xs font-bold flex items-center justify-center gap-1.5">
                            <Lock className="w-4 h-4 shrink-0 text-slate-500" />
                            <span>{CUSTOMER_LOCKED_MESSAGE}</span>
                          </div>
                          {(() => {
                            const sellerHref = buildSellerOrderWhatsAppUrl(
                              settings,
                              `שלום, לגבי הזמנה #${focusedOrder.id} (${
                                customer?.name || focusedOrder.recipient_name
                              }) ל-${formatFridayLabel(focusedOrder.friday_date)}: אשמח לעדכן / לשאול לגבי ההזמנה.`
                            );
                            if (!sellerHref) {
                              return (
                                <div className="text-[11px] font-bold text-red-700">
                                  {SELLER_WHATSAPP_MISSING_ERROR}
                                </div>
                              );
                            }
                            return (
                              <a
                                href={sellerHref}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="w-full py-2.5 px-4 rounded-xl bg-[#25D366] hover:bg-[#1EB958] text-white font-extrabold text-xs inline-flex items-center justify-center gap-1.5 shadow-sm transition-colors"
                              >
                                <ExternalLink className="w-4 h-4 shrink-0" />
                                <span>💬 פנייה ישירה למוכר בוואטסאפ</span>
                              </a>
                            );
                          })()}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}
          </section>
        ) : (
          /* =================================================================
              טאב 2 (נפרד): היסטוריית הזמנות ותשלומים + סיכום חשבון כולל
          ================================================================= */
          <div className="space-y-4">
            {/* כרטיס סיכום חשבון אישי כולל */}
            <section className="bg-white rounded-3xl border border-[#E8D5BE] shadow-soft p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <h2 className="font-serif text-xl font-bold text-slate-900 flex items-center gap-2">
                  <Wallet className="w-5 h-5 text-[#C85A17]" />
                  <span>סיכום חשבון ותשלומים כולל</span>
                </h2>
                <a
                  href="#/menu"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-xs font-extrabold shadow-sm transition-colors"
                >
                  <Plus className="w-4 h-4" />
                  <span>+ הזמנה חדשה</span>
                </a>
              </div>

              <div className="grid grid-cols-3 gap-2.5 text-center tabular-nums">
                <div className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE]">
                  <div className="text-[11px] font-bold text-slate-500">סה״כ הזמנות</div>
                  <div className="text-lg sm:text-xl font-extrabold text-slate-900 mt-1">
                    {formatILS(accountSummary.totalOrdered)}
                  </div>
                </div>
                <div className="p-3 rounded-2xl bg-emerald-50/70 border border-emerald-200">
                  <div className="text-[11px] font-bold text-emerald-700">שולם בפועל</div>
                  <div className="text-lg sm:text-xl font-extrabold text-emerald-700 mt-1">
                    {formatILS(accountSummary.totalPaid)}
                  </div>
                </div>
                <div
                  className={`p-3 rounded-2xl border ${
                    accountSummary.balanceDue > 0
                      ? 'bg-red-50/80 border-red-200'
                      : 'bg-emerald-50/70 border-emerald-200'
                  }`}
                >
                  <div
                    className={`text-[11px] font-bold ${
                      accountSummary.balanceDue > 0 ? 'text-red-700' : 'text-emerald-700'
                    }`}
                  >
                    יתרה/חוב בפועל
                  </div>
                  <div
                    className={`text-lg sm:text-xl font-extrabold mt-1 ${
                      accountSummary.balanceDue > 0 ? 'text-red-600' : 'text-emerald-700'
                    }`}
                  >
                    {formatILS(accountSummary.balanceDue)}
                  </div>
                </div>
              </div>
            </section>

            {/* רשימת כל ההזמנות והתשלומים של הלקוח */}
            <section className="bg-white rounded-3xl border border-[#E8D5BE] shadow-soft p-4 sm:p-5 space-y-3">
              <div className="flex items-center justify-between">
                <h2 className="font-serif text-xl font-bold text-slate-900 flex items-center gap-2">
                  <History className="w-5 h-5 text-[#C85A17]" />
                  <span>כל ההזמנות והתשלומים</span>
                </h2>
                <span className="text-xs font-bold text-slate-500">{orders.length} הזמנות</span>
              </div>

              {orders.length === 0 ? (
                <div className="py-4 text-center text-xs text-slate-500">
                  עדיין אין הזמנות בהיסטוריה.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {orders.map((o) => {
                    const { cov: oCov, derived: oDerived } = getOrderDerived(o);
                    const badge = getPaymentBadge(o, transactions, oCov);
                    const savings = computeOrderPromoSavings(o);
                    return (
                      <div
                        key={o.id}
                        onClick={() => {
                          setSelectedOrderId(o.id);
                          setActiveTab('active_order');
                        }}
                        className="p-3.5 rounded-2xl bg-[#FAF6F0] hover:bg-[#FFF7ED] border border-[#E8D5BE]/80 space-y-2 cursor-pointer transition-colors"
                      >
                        <div className="flex items-center justify-between gap-2 flex-wrap">
                          <div className="text-xs">
                            <span className="font-extrabold text-slate-900">
                              {formatFridayLabel(o.friday_date)}
                            </span>
                            <span className="text-slate-500 mr-1.5 tabular-nums font-bold">
                              · הזמנה #{o.id}
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <span
                              className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${badge.cls}`}
                            >
                              {badge.label}
                            </span>
                            <span className="font-extrabold text-sm text-slate-900 tabular-nums">
                              {formatILS(o.total_amount)}
                            </span>
                          </div>
                        </div>
                        {o.items.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {o.items.map((it) => (
                              <span
                                key={it.id}
                                className="px-2 py-0.5 rounded-full bg-white border border-[#E8D5BE]/70 text-[11px] font-semibold text-slate-700"
                              >
                                {it.quantity}× {it.product_name}
                              </span>
                            ))}
                          </div>
                        )}
                        {savings.savedAmount > 0 && (
                          <div className="text-[11px] font-extrabold text-emerald-700">
                            חיסכון {savings.percent}% ({formatILS(savings.savedAmount)})
                          </div>
                        )}
                        <div className="flex items-center justify-between pt-1.5 border-t border-[#E8D5BE]/60 text-[11px] font-bold tabular-nums">
                          <span className="text-slate-500">מצב תשלום להזמנה:</span>
                          <span
                            className={
                              o.status === 'cancelled' || o.status === 'deleted_by_vendor'
                                ? 'text-slate-500'
                                : oDerived.approvedPaid > 0
                                ? 'text-emerald-700'
                                : oDerived.badge === 'pending_approval'
                                ? 'text-sky-800'
                                : 'text-red-600'
                            }
                          >
                            {o.status === 'cancelled' || o.status === 'deleted_by_vendor'
                              ? o.cancelled_by === 'customer'
                                ? 'בוטלה על ידי הלקוח (₪0.00)'
                                : 'בוטלה על ידי המוכר (₪0.00)'
                              : oDerived.approvedPaid > 0
                              ? `${oDerived.label} (${formatILS(oDerived.approvedPaid)} מתוך ${formatILS(o.total_amount)})`
                              : oDerived.badge === 'pending_approval'
                              ? oDerived.label
                              : `לא שולם (₪0.00 מתוך ${formatILS(o.total_amount)})`}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        )}
      </main>

      {/* חלונית ביטול הזמנה עם אישור כפול */}
      {cancelTarget && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
          <div className="max-w-sm w-full bg-white rounded-3xl border border-[#E8D5BE] shadow-card p-5 space-y-4">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-center gap-2 text-red-700">
                <AlertTriangle className="w-5 h-5 shrink-0" />
                <h3 className="font-serif text-lg font-extrabold">
                  {cancelConfirmStep === 1
                    ? `ביטול הזמנה #${cancelTarget.id}`
                    : `אישור סופי לביטול הזמנה #${cancelTarget.id}`}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCancelTarget(null);
                  setCancelConfirmStep(1);
                }}
                className="p-1 rounded-lg text-slate-400 hover:text-slate-700"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {cancelConfirmStep === 1 ? (
              <>
                <p className="text-xs text-slate-600 leading-relaxed">
                  האם ברצונך לבטל את הזמנה <strong>#{cancelTarget.id}</strong> (
                  {formatILS(cancelTarget.total_amount)}) ל-
                  {formatFridayLabel(cancelTarget.friday_date)}?
                </p>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setCancelTarget(null);
                      setCancelConfirmStep(1);
                    }}
                    className="py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-slate-700 font-bold text-xs"
                  >
                    חזור
                  </button>
                  <button
                    type="button"
                    onClick={() => setCancelConfirmStep(2)}
                    className="py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-extrabold text-xs"
                  >
                    המשך לביטול
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-900 font-bold leading-relaxed">
                  ⚠️ אישור כפול: לחיצה על הכפתור תבטל את ההזמנה מיידית בענן ותעדכן את הדוכן (חיוב ההזמנה יאופס ל-₪0.00). האם אתה בטוח?
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={cancelling}
                    onClick={() => setCancelConfirmStep(1)}
                    className="py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-slate-700 font-bold text-xs"
                  >
                    לא, שמור הזמנה
                  </button>
                  <button
                    type="button"
                    disabled={cancelling}
                    onClick={handleConfirmCancelRequest}
                    className="py-2.5 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white font-extrabold text-xs"
                  >
                    {cancelling ? 'מבטל בענן...' : '🗑️ כן, בטל סופית'}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
