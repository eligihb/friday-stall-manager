import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Plus,
  Minus,
  Send,
  ShoppingBag,
  ClipboardList,
  Wallet,
  CheckCircle2,
  Clock,
  LogOut,
  Share2,
  Copy,
  XCircle,
  Package,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { isProductActiveForPricingMode } from '../lib/storefrontConfig';
import { useAuth } from '../context/AuthContext';
import {
  formatFridayLabel,
  formatHebrewDate,
  formatILS,
  getActiveWeekRange,
  PAYMENT_METHOD_LABELS,
} from '../lib/format';
import { buildWhatsAppShareUrl } from '../lib/whatsappFormat';
import { parseFreeTextNames } from '../lib/payerRecurring';
import { APP_BRAND_NAME } from '../lib/version';
import { FridaySelector } from '../components/FridaySelector';
import type { Order, PaymentMethod, Product, SupplierPaymentReport } from '../types';

type VendorTab = 'new-order' | 'my-orders' | 'balance';
type OrdersPeriodFilter = 'week' | 'month' | 'all';

interface SupplierPortalProps {
  /** מצב קישור ציבורי לצפייה בלבד (#/s/:id) */
  supplierId?: number;
  /** מצב ניהול: פתיחת אותו מסך הזמנת ספק בדיוק עבור ספק נבחר ע"י המנהל */
  adminTargetSupplierId?: number;
  onAdminActionDone?: () => void;
}

interface PortalSupplierInfo {
  id: number;
  name: string;
  phone?: string;
  balance: number;
  notes?: string;
}

interface SupplierBundleGroup {
  key: string;
  title: string;
  fridayDate: string;
  orders: Order[];
  totalAmount: number;
  namedCount: number;
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function SupplierPortal({
  supplierId,
  adminTargetSupplierId,
  onAdminActionDone,
}: SupplierPortalProps) {
  const { user, logout } = useAuth();
  const isPublicViewOnly = Boolean(supplierId) && !adminTargetSupplierId;
  const isAdminMode =
    Boolean(adminTargetSupplierId) && (user?.role === 'admin' || user?.role === 'staff');
  const canApprovePayments =
    isAdminMode && (user?.role === 'admin' || user?.roleLabel === 'מנהל');

  const [activeTab, setActiveTab] = useState<VendorTab>(
    isPublicViewOnly ? 'my-orders' : 'new-order'
  );
  const [selectedFriday, setSelectedFriday] = useState<string>(() => getActiveWeekRange().fridayDate);
  const [periodFilter, setPeriodFilter] = useState<OrdersPeriodFilter>('week');

  const [supplier, setSupplier] = useState<PortalSupplierInfo | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [payments, setPayments] = useState<SupplierPaymentReport[]>([]);

  const [quantities, setQuantities] = useState<Record<number, number>>({});
  const [orderNotes, setOrderNotes] = useState('');
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('transfer');
  const [payNotes, setPayNotes] = useState('');

  // מודאל טעינת שמות שבועית לאגד מארזים (כולל — 10 מארזים)
  const [namesBundle, setNamesBundle] = useState<SupplierBundleGroup | null>(null);
  const [namesRaw, setNamesRaw] = useState('');
  const [namesParsed, setNamesParsed] = useState<string[]>([]);
  const [savingNames, setSavingNames] = useState(false);

  const [loading, setLoading] = useState(true);
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [submittingPay, setSubmittingPay] = useState(false);
  const [approvingId, setApprovingId] = useState<number | null>(null);
  const [orderActionId, setOrderActionId] = useState<number | null>(null);
  const [toast, setToast] = useState('');
  const [error, setError] = useState('');

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 3500);
  };

  const loadPortal = useCallback(async () => {
    setLoading(true);
    try {
      if (isPublicViewOnly && supplierId) {
        const res = await apiFetch<{
          supplier: {
            id: number;
            name: string;
            phone?: string;
            notes?: string;
            open_balance: number;
          } | null;
          orders: Order[];
        }>(`/api/public/supplier-portal?supplier_id=${supplierId}`);
        if (res.supplier) {
          setSupplier({
            id: res.supplier.id,
            name: res.supplier.name,
            phone: res.supplier.phone,
            balance: -Math.max(0, Number(res.supplier.open_balance) || 0),
            notes: res.supplier.notes,
          });
        }
        setOrders(res.orders || []);
        setProducts([]);
        setPayments([]);
      } else {
        const qs = adminTargetSupplierId ? `?supplier_id=${adminTargetSupplierId}` : '';
        const res = await apiFetch<{
          supplier: PortalSupplierInfo;
          products: Product[];
          orders: Order[];
          payments: SupplierPaymentReport[];
        }>(`/api/supplier/portal${qs}`);
        setSupplier(res.supplier);
        setProducts((res.products || []).filter((p) => isProductActiveForPricingMode(p)));
        setOrders(res.orders || []);
        setPayments(res.payments || []);
      }
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת פורטל הספק');
    } finally {
      setLoading(false);
    }
  }, [isPublicViewOnly, supplierId, adminTargetSupplierId]);

  useEffect(() => {
    void loadPortal();
  }, [loadPortal]);

  const getVendorPrice = (p: Product): number => {
    const sp = Number(p.supplier_price);
    if (!Number.isNaN(sp) && sp > 0) return sp;
    return Number(p.customer_price) || 0;
  };

  const getRegularPrice = (p: Product): number => {
    return Number(p.customer_price) || Number(p.preorder_price) || getVendorPrice(p);
  };

  const draftSummary = useMemo(() => {
    let totalUnits = 0;
    let totalAmount = 0;
    let totalRegularAmount = 0;
    const selectedLines: Array<{ product: Product; qty: number; unitPrice: number }> = [];
    for (const p of products) {
      const q = Math.max(0, Number(quantities[p.id]) || 0);
      if (q > 0) {
        const up = getVendorPrice(p);
        const reg = getRegularPrice(p);
        totalUnits += q;
        totalAmount += q * up;
        totalRegularAmount += q * Math.max(reg, up);
        selectedLines.push({ product: p, qty: q, unitPrice: up });
      }
    }
    const roundedTotal = round2(totalAmount);
    const roundedReg = round2(totalRegularAmount);
    const totalSavings = round2(Math.max(0, roundedReg - roundedTotal));
    const savingsPct = roundedReg > 0 ? Math.round((totalSavings / roundedReg) * 100) : 0;
    return {
      totalUnits,
      totalAmount: roundedTotal,
      totalRegularAmount: roundedReg,
      totalSavings,
      savingsPct,
      selectedLines,
    };
  }, [products, quantities]);

  // סינון הזמנות לפי שישי נבחר / חודש / הכל
  const filteredOrders = useMemo(() => {
    const active = orders.filter((o) => o.status !== 'cancelled' && o.status !== 'deleted_by_vendor');
    if (periodFilter === 'week') {
      return active.filter((o) => o.friday_date === selectedFriday);
    }
    if (periodFilter === 'month') {
      const ym = selectedFriday.slice(0, 7);
      return active.filter((o) => String(o.friday_date || '').startsWith(`${ym}-`));
    }
    return active;
  }, [orders, periodFilter, selectedFriday]);

  // קיבוץ אוטומטי של אגד מארזים (כמו כולל — 10 מארזים) לכרטיס אחד מסודר (קריאה בלבד + טעינת שמות)
  const groupedDisplay = useMemo(() => {
    const bundleMap = new Map<string, Order[]>();
    const singles: Order[] = [];

    for (const o of filteredOrders) {
      const tplPrefix = o.recurring_template_id
        ? String(o.recurring_template_id).split(':').slice(0, 2).join(':')
        : '';
      const bKey = o.bundle_id
        ? `${o.friday_date}|${o.bundle_id}`
        : tplPrefix
          ? `${o.friday_date}|${tplPrefix}`
          : '';
      if (bKey) {
        const arr = bundleMap.get(bKey) || [];
        arr.push(o);
        bundleMap.set(bKey, arr);
      } else {
        singles.push(o);
      }
    }

    const bundles: SupplierBundleGroup[] = [];
    for (const [key, list] of bundleMap.entries()) {
      if (list.length > 1) {
        const sorted = [...list].sort((a, b) => a.id - b.id);
        const first = sorted[0];
        const cleanTitle = String(first.bundle_name || first.recipient_name || 'אגד מארזים')
          .replace(/\s*#\d+.*$/, '')
          .trim();
        const namedCount = sorted.filter(
          (x) =>
            Boolean(x.recipient_name) &&
            !/^(מארז\s*#?\d+|כולל\s*#?\d+|\d{3})$/.test(String(x.recipient_name).trim())
        ).length;
        bundles.push({
          key,
          title: cleanTitle || 'אגד מארזים',
          fridayDate: first.friday_date,
          orders: sorted,
          totalAmount: round2(sorted.reduce((s, x) => s + (Number(x.total_amount) || 0), 0)),
          namedCount,
        });
      } else {
        singles.push(...list);
      }
    }
    return { bundles, singles };
  }, [filteredOrders]);

  // שכפול הזמנה קודמת לתוך טופס "הזמנה חדשה"
  const lastSupplierOrder = useMemo(() => {
    return (
      orders
        .filter(
          (o) =>
            o.status !== 'cancelled' &&
            o.status !== 'deleted_by_vendor' &&
            !o.bundle_id &&
            (o.items || []).length > 0
        )
        .sort((a, b) => b.id - a.id)[0] || null
    );
  }, [orders]);

  const handleDuplicateOrderToForm = (srcOrder: Order) => {
    const nextQ: Record<number, number> = {};
    for (const it of srcOrder.items || []) {
      const pid = Number(it.product_id);
      if (pid > 0 && Number(it.quantity) > 0) {
        nextQ[pid] = (nextQ[pid] || 0) + Number(it.quantity);
      }
    }
    setQuantities(nextQ);
    setOrderNotes(srcOrder.notes || '');
    setActiveTab('new-order');
    notify(`✓ שוכפלה הזמנה #${srcOrder.id} לשישי ${formatFridayLabel(selectedFriday)} — ניתן לעדכן ולשלוח`);
  };

  const buildOrderWhatsAppText = (
    supName: string,
    friDate: string,
    lines: Array<{ name: string; qty: number; unitPrice: number }>,
    total: number
  ) => {
    return [
      `*${APP_BRAND_NAME} — סיכום הזמנת ספק*`,
      `ספק: ${supName}`,
      `${formatFridayLabel(friDate)}`,
      `━━━━━━━━━━━━`,
      ...lines.map((l) => `• ${l.qty} × ${l.name} — ${formatILS(l.qty * l.unitPrice)}`),
      `━━━━━━━━━━━━`,
      `*סה״כ לתשלום: ${formatILS(total)}*`,
    ].join('\n');
  };

  const handleSubmitOrder = async (sendWhatsAppAfter = false) => {
    if (draftSummary.selectedLines.length === 0) {
      setError('יש לבחור לפחות מוצר אחד להזמנה');
      return;
    }
    setSubmittingOrder(true);
    setError('');
    try {
      const items = draftSummary.selectedLines.map((l) => ({
        product_id: l.product.id,
        quantity: l.qty,
      }));
      const res = await apiFetch<{ ok: boolean; status?: string }>('/api/supplier/orders', {
        method: 'POST',
        body: JSON.stringify({
          ...(adminTargetSupplierId ? { supplier_id: adminTargetSupplierId } : {}),
          friday_date: selectedFriday,
          items,
          notes: orderNotes.trim(),
        }),
      });

      if (sendWhatsAppAfter && supplier) {
        const waText = buildOrderWhatsAppText(
          supplier.name,
          selectedFriday,
          draftSummary.selectedLines.map((l) => ({
            name: l.product.name,
            qty: l.qty,
            unitPrice: l.unitPrice,
          })),
          draftSummary.totalAmount
        );
        window.open(
          buildWhatsAppShareUrl(waText, supplier.phone || undefined),
          '_blank',
          'noopener,noreferrer'
        );
      }

      setQuantities({});
      setOrderNotes('');
      await loadPortal();
      onAdminActionDone?.();
      setPeriodFilter('week');
      setActiveTab('my-orders');
      notify(
        res.status === 'awaiting_approval'
          ? `✓ ההזמנה ל-${formatFridayLabel(selectedFriday)} נשלחה וממתינה לאישור מנהל`
          : `✓ ההזמנה ל-${formatFridayLabel(selectedFriday)} נשמרה בענן`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת ההזמנה');
    } finally {
      setSubmittingOrder(false);
    }
  };

  const handleAdminOrderDecision = async (orderId: number, decision: 'approve' | 'reject') => {
    setOrderActionId(orderId);
    setError('');
    try {
      await apiFetch(`/api/supplier/orders/${orderId}/${decision}`, { method: 'POST' });
      await loadPortal();
      onAdminActionDone?.();
      notify(
        decision === 'approve'
          ? `✓ הזמנה #${orderId} אושרה ונכנסה לייצור ולכרטסת`
          : `הזמנה #${orderId} נדחתה`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בעדכון סטטוס ההזמנה');
    } finally {
      setOrderActionId(null);
    }
  };

  const handleOpenBundleNames = (bundle: SupplierBundleGroup) => {
    const existing = bundle.orders.map((o) => {
      const n = String(o.recipient_name || '').trim();
      return /^(מארז\s*#?\d+|כולל\s*#?\d+|\d{3})$/.test(n) ? '' : n;
    });
    const nonEmpty = existing.filter(Boolean);
    setNamesBundle(bundle);
    setNamesRaw(nonEmpty.join('\n'));
    setNamesParsed(nonEmpty);
  };

  const handleSaveBundleNames = async () => {
    if (!namesBundle) return;
    const parsed = parseFreeTextNames(namesRaw);
    setSavingNames(true);
    setError('');
    try {
      await apiFetch('/api/supplier/bundle-names', {
        method: 'POST',
        body: JSON.stringify({
          order_ids: namesBundle.orders.map((o) => o.id),
          names: parsed.slice(0, namesBundle.orders.length),
        }),
      });
      setNamesBundle(null);
      await loadPortal();
      onAdminActionDone?.();
      notify(`✓ נשמרו ${Math.min(parsed.length, namesBundle.orders.length)} שמות לאגד ונשמרו בענן`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת השמות');
    } finally {
      setSavingNames(false);
    }
  };

  const handleReportPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(payAmount) || 0;
    if (amt <= 0) {
      setError('יש להזין סכום תשלום חיובי');
      return;
    }
    setSubmittingPay(true);
    setError('');
    try {
      await apiFetch('/api/supplier/payment-reports', {
        method: 'POST',
        body: JSON.stringify({
          ...(adminTargetSupplierId ? { supplier_id: adminTargetSupplierId } : {}),
          amount: amt,
          payment_method: payMethod,
          notes: payNotes.trim(),
        }),
      });
      setPayAmount('');
      setPayNotes('');
      await loadPortal();
      onAdminActionDone?.();
      notify('✓ הדיווח נשמר בסטטוס "ממתין לאישור מנהל" (אינו משנה יתרה עד לאישור)');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בדיווח התשלום');
    } finally {
      setSubmittingPay(false);
    }
  };

  const handlePaymentDecision = async (reportId: number, decision: 'approve' | 'reject') => {
    if (!canApprovePayments) return;
    setApprovingId(reportId);
    setError('');
    try {
      await apiFetch(`/api/supplier/payment-reports/${reportId}/${decision}`, {
        method: 'POST',
      });
      await loadPortal();
      onAdminActionDone?.();
      notify(
        decision === 'approve'
          ? '✓ התשלום אושר ונכנס רשמית ליתרת הספק'
          : 'דיווח התשלום נדחה'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בעדכון התשלום');
    } finally {
      setApprovingId(null);
    }
  };

  const openDebt = supplier && supplier.balance < 0 ? Math.abs(supplier.balance) : 0;
  const creditBalance = supplier && supplier.balance > 0 ? supplier.balance : 0;
  const pendingPaymentsCount = payments.filter((p) => p.status === 'pending').length;
  const isStandaloneVendor = !isAdminMode && !isPublicViewOnly && user?.role === 'supplier';

  return (
    <div className={isAdminMode ? 'space-y-3' : 'max-w-xl mx-auto space-y-3 pb-10'}>
      {/* כותרת עליונה בפורטל ספק עצמאי (#/vendor) */}
      {isStandaloneVendor && (
        <div className="bg-[#1E242B] text-white rounded-2xl px-4 py-3 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs text-amber-300 font-bold">{APP_BRAND_NAME} · פורטל ספק</div>
            <div className="text-base font-extrabold truncate">{supplier?.name || user?.name}</div>
          </div>
          <button
            type="button"
            onClick={() => void logout()}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white/10 hover:bg-red-500/25 text-xs font-bold text-slate-200 shrink-0"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>התנתק</span>
          </button>
        </div>
      )}

      {/* פס יתרה מצטברת בראש המסך */}
      {supplier && (
        <div
          className={`rounded-2xl border px-4 py-3 flex items-center justify-between gap-2 tabular-nums ${
            openDebt > 0
              ? 'bg-red-50/80 border-red-200 text-red-900'
              : 'bg-emerald-50/80 border-emerald-200 text-emerald-900'
          }`}
        >
          <div>
            <div className="text-[11px] font-bold opacity-80">יתרה מצטברת — {supplier.name}</div>
            <div className="text-lg font-extrabold">
              {openDebt > 0
                ? `חוב פתוח: ${formatILS(openDebt)}`
                : creditBalance > 0
                ? `יתרת זכות: ${formatILS(creditBalance)}`
                : 'מאוזן (₪0.00)'}
            </div>
          </div>
          {pendingPaymentsCount > 0 && (
            <button
              type="button"
              onClick={() => setActiveTab('balance')}
              className="px-2.5 py-1 rounded-xl bg-amber-100 border border-amber-300 text-amber-950 text-[11px] font-extrabold"
            >
              {pendingPaymentsCount} תשלום ממתין לאישור
            </button>
          )}
        </div>
      )}

      {/* 3 לשוניות פשוטות: הזמנה חדשה | ההזמנות שלי | יתרה ותשלומים */}
      {!isPublicViewOnly && (
        <div className="bg-white rounded-2xl border border-[#E8D5BE] p-1 grid grid-cols-3 gap-1">
          <button
            type="button"
            onClick={() => setActiveTab('new-order')}
            className={`py-2 px-2 rounded-xl text-xs font-extrabold inline-flex items-center justify-center gap-1.5 transition-colors ${
              activeTab === 'new-order'
                ? 'bg-[#C85A17] text-white'
                : 'text-slate-600 hover:bg-[#FAF6F0]'
            }`}
          >
            <ShoppingBag className="w-3.5 h-3.5 shrink-0" />
            <span>הזמנה חדשה</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('my-orders')}
            className={`py-2 px-2 rounded-xl text-xs font-extrabold inline-flex items-center justify-center gap-1.5 transition-colors ${
              activeTab === 'my-orders'
                ? 'bg-[#C85A17] text-white'
                : 'text-slate-600 hover:bg-[#FAF6F0]'
            }`}
          >
            <ClipboardList className="w-3.5 h-3.5 shrink-0" />
            <span>ההזמנות שלי</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('balance')}
            className={`py-2 px-2 rounded-xl text-xs font-extrabold inline-flex items-center justify-center gap-1.5 transition-colors ${
              activeTab === 'balance'
                ? 'bg-[#C85A17] text-white'
                : 'text-slate-600 hover:bg-[#FAF6F0]'
            }`}
          >
            <Wallet className="w-3.5 h-3.5 shrink-0" />
            <span>יתרה ותשלומים</span>
          </button>
        </div>
      )}

      {toast && (
        <div className="px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-extrabold">
          {toast}
        </div>
      )}
      {error && (
        <div className="px-3.5 py-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
          {error}
        </div>
      )}

      {/* ==================== לשונית 1: הזמנה חדשה ==================== */}
      {activeTab === 'new-order' && !isPublicViewOnly && (
        <div className="space-y-3">
          {/* ניווט שבועות אחיד וממורכז + כפתור שכפול משבוע קודם */}
          <div className="bg-white rounded-2xl border border-[#E8D5BE] p-2.5 space-y-2">
            <div className="w-full flex justify-center">
              <FridaySelector value={selectedFriday} onChange={setSelectedFriday} />
            </div>
            {lastSupplierOrder && (
              <div className="flex justify-center pt-1 border-t border-[#F1E6D8]">
                <button
                  type="button"
                  onClick={() => handleDuplicateOrderToForm(lastSupplierOrder)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] text-slate-800 text-xs font-extrabold"
                >
                  <Copy className="w-3.5 h-3.5 text-[#C85A17]" />
                  <span>📋 שכפל משבוע קודם (#{lastSupplierOrder.id})</span>
                </button>
              </div>
            )}
          </div>

          {loading ? (
            <div className="py-8 text-center text-xs text-slate-500">טוען מחירון ספק...</div>
          ) : (
            <div className="bg-white rounded-2xl border border-[#E8D5BE] divide-y divide-[#F1E6D8] overflow-hidden">
              {products.map((p) => {
                const q = Math.max(0, Number(quantities[p.id]) || 0);
                const unitPrice = getVendorPrice(p);
                const regPrice = getRegularPrice(p);
                const hasDiscount = regPrice > unitPrice + 0.01;
                const discountPct = hasDiscount
                  ? Math.round(((regPrice - unitPrice) / regPrice) * 100)
                  : 0;

                return (
                  <div
                    key={p.id}
                    className={`px-3.5 py-2.5 flex items-center justify-between gap-2 ${
                      q > 0 ? 'bg-[#FFF7ED]/60' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-sm text-slate-900 truncate">{p.name}</div>
                      <div className="flex items-center gap-1.5 flex-wrap text-xs tabular-nums mt-0.5">
                        {hasDiscount && (
                          <span className="line-through text-slate-400 text-[11px]">
                            {formatILS(regPrice)}
                          </span>
                        )}
                        <span className="font-extrabold text-slate-900">{formatILS(unitPrice)}</span>
                        {hasDiscount && discountPct > 0 && (
                          <span
                            dir="ltr"
                            className="px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-800 text-[10px] font-black"
                          >
                            -{discountPct}%
                          </span>
                        )}
                        {q > 0 && (
                          <span className="text-[#C85A17] font-extrabold mr-1">
                            · סה״כ {formatILS(q * unitPrice)}
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setQuantities((prev) => ({
                            ...prev,
                            [p.id]: Math.max(0, (Number(prev[p.id]) || 0) - 1),
                          }))
                        }
                        className="w-8 h-8 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center active:scale-95"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <input
                        type="number"
                        inputMode="numeric"
                        min="0"
                        dir="ltr"
                        value={q === 0 ? '' : String(q)}
                        placeholder="0"
                        onChange={(e) =>
                          setQuantities((prev) => ({
                            ...prev,
                            [p.id]: Math.max(0, Math.round(Number(e.target.value) || 0)),
                          }))
                        }
                        className="w-12 h-8 text-center rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-extrabold tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setQuantities((prev) => ({
                            ...prev,
                            [p.id]: (Number(prev[p.id]) || 0) + 1,
                          }))
                        }
                        className="w-8 h-8 rounded-lg bg-[#C85A17] text-white flex items-center justify-center active:scale-95"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <input
            type="text"
            value={orderNotes}
            onChange={(e) => setOrderNotes(e.target.value)}
            placeholder="הערה להזמנה (אופציונלי)"
            className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE] bg-white text-xs"
          />

          <div className="bg-[#1E242B] text-white rounded-2xl p-3.5 space-y-2.5">
            <div className="flex items-center justify-between text-sm tabular-nums">
              <span>סה״כ להזמנה ({draftSummary.totalUnits} יח׳):</span>
              <strong className="text-lg text-amber-300">{formatILS(draftSummary.totalAmount)}</strong>
            </div>
            {draftSummary.totalSavings > 0 && (
              <div className="flex items-center justify-between text-xs text-emerald-300 font-bold tabular-nums">
                <span>חיסכון מול מחיר רגיל ({formatILS(draftSummary.totalRegularAmount)}):</span>
                <span>
                  {formatILS(draftSummary.totalSavings)} (-{draftSummary.savingsPct}%)
                </span>
              </div>
            )}
            {!isAdminMode && (
              <div className="text-[11px] text-amber-200/90">
                * הזמנה נוספת תישלח לאישור מנהל לפני כניסה לייצור ולכרטסת.
              </div>
            )}

            <div className={`grid gap-2 ${isAdminMode ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'}`}>
              <button
                type="button"
                disabled={submittingOrder || draftSummary.totalUnits === 0}
                onClick={() => void handleSubmitOrder(false)}
                className="py-2.5 px-4 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                <span>
                  {submittingOrder
                    ? 'שומר בענן...'
                    : isAdminMode
                      ? 'שמור הזמנת ספק'
                      : 'שלח הזמנה לאישור מנהל'}
                </span>
              </button>

              {isAdminMode && (
                <button
                  type="button"
                  disabled={submittingOrder || draftSummary.totalUnits === 0}
                  onClick={() => void handleSubmitOrder(true)}
                  className="py-2.5 px-4 rounded-xl bg-[#25D366] hover:bg-[#1EB958] disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  <span>שמור ושלח סיכום בוואטסאפ</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== לשונית 2: ההזמנות שלי ==================== */}
      {(activeTab === 'my-orders' || isPublicViewOnly) && (
        <div className="space-y-3">
          {/* בורר שבוע אחיד וממורכז + מתג שבוע/חודש/הכל */}
          <div className="bg-white rounded-2xl border border-[#E8D5BE] p-2.5 space-y-2">
            <div className="w-full flex justify-center">
              <FridaySelector value={selectedFriday} onChange={setSelectedFriday} />
            </div>
            <div className="flex items-center justify-between gap-2 pt-1 border-t border-[#F1E6D8]">
              <span className="text-xs font-extrabold text-slate-700">
                הזמנות ({groupedDisplay.bundles.length + groupedDisplay.singles.length})
              </span>
              <div className="inline-flex items-center bg-[#FAF6F0] p-0.5 rounded-xl border border-[#E8D5BE]">
                {(
                  [
                    ['week', 'שבוע נבחר'],
                    ['month', 'חודש'],
                    ['all', 'הכל'],
                  ] as const
                ).map(([key, lbl]) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setPeriodFilter(key)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold ${
                      periodFilter === key
                        ? 'bg-[#1E242B] text-white'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </div>
          </div>

          {groupedDisplay.bundles.length === 0 && groupedDisplay.singles.length === 0 ? (
            <div className="bg-white rounded-2xl border border-[#E8D5BE] py-8 text-center text-xs text-slate-500">
              אין הזמנות בתקופה שנבחרה.
            </div>
          ) : (
            <div className="space-y-2.5">
              {/* כרטיסי אגד מארזים (קריאה בלבד + טעינת שמות ע״י הספק) */}
              {groupedDisplay.bundles.map((bundle) => (
                <div
                  key={bundle.key}
                  className="bg-white rounded-2xl border-2 border-purple-200 p-3.5 space-y-2 shadow-sm"
                >
                  <div className="flex items-start justify-between gap-2 flex-wrap">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <Package className="w-4 h-4 text-purple-700 shrink-0" />
                        <span className="font-extrabold text-sm text-slate-900">
                          {bundle.title} — {bundle.orders.length} מארזים
                        </span>
                        <span className="px-2 py-0.5 rounded-full bg-purple-100 text-purple-900 text-[10px] font-extrabold">
                          אגד קבוע (צפייה בלבד)
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                        {formatFridayLabel(bundle.fridayDate)} · סה״כ{' '}
                        <strong className="text-slate-900">{formatILS(bundle.totalAmount)}</strong>
                      </div>
                    </div>

                    {!isPublicViewOnly && (
                      <button
                        type="button"
                        onClick={() => handleOpenBundleNames(bundle)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 text-xs font-extrabold tabular-nums shrink-0"
                      >
                        <span>📋 טען שמות</span>
                        <span className="px-1.5 py-0.5 rounded-md bg-white text-[10px]">
                          {bundle.namedCount}/{bundle.orders.length}
                        </span>
                      </button>
                    )}
                  </div>

                  {/* תצוגה קומפקטית של תכולת מארז לדוגמה */}
                  {bundle.orders[0]?.items?.length > 0 && (
                    <div className="text-[11px] text-slate-600 bg-[#FAF6F0] rounded-xl px-2.5 py-1.5 border border-[#EFE4D6]">
                      תכולת כל מארז:{' '}
                      {bundle.orders[0].items
                        .map((it) => `${it.quantity}× ${it.product_name}`)
                        .join(' · ')}
                    </div>
                  )}
                </div>
              ))}

              {/* הזמנות בודדות / נוספות */}
              {groupedDisplay.singles.length > 0 && (
                <div className="bg-white rounded-2xl border border-[#E8D5BE] divide-y divide-[#F1E6D8] overflow-hidden">
                  {groupedDisplay.singles.map((o) => {
                    const isAwaiting = o.status === 'awaiting_approval';
                    return (
                      <div
                        key={o.id}
                        className={`p-3.5 space-y-2 ${isAwaiting ? 'bg-amber-50/50' : ''}`}
                      >
                        <div className="flex items-center justify-between gap-2 tabular-nums flex-wrap">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-extrabold text-sm text-slate-900">
                              {formatFridayLabel(o.friday_date)}
                            </span>
                            <span className="text-xs text-slate-400">#{o.id}</span>
                            {isAwaiting && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-950 text-[10px] font-extrabold">
                                <Clock className="w-3 h-3" />
                                <span>ממתין לאישור מנהל</span>
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-1.5">
                            <span className="font-extrabold text-sm text-[#C85A17]">
                              {formatILS(o.total_amount)}
                            </span>
                            {!isPublicViewOnly && (o.items || []).length > 0 && (
                              <button
                                type="button"
                                onClick={() => handleDuplicateOrderToForm(o)}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] text-slate-700 text-[11px] font-extrabold"
                                title="שכפל הזמנה זו לשבוע הנבחר"
                              >
                                <Copy className="w-3 h-3 text-[#C85A17]" />
                                <span>שכפל</span>
                              </button>
                            )}
                            {isAdminMode && supplier && (
                              <button
                                type="button"
                                onClick={() => {
                                  const txt = buildOrderWhatsAppText(
                                    supplier.name,
                                    o.friday_date,
                                    (o.items || []).map((it) => ({
                                      name: it.product_name,
                                      qty: it.quantity,
                                      unitPrice: it.unit_price_snapshot,
                                    })),
                                    o.total_amount
                                  );
                                  window.open(
                                    buildWhatsAppShareUrl(txt, supplier.phone || undefined),
                                    '_blank',
                                    'noopener,noreferrer'
                                  );
                                }}
                                className="p-1.5 rounded-lg bg-[#25D366]/15 hover:bg-[#25D366]/25 text-emerald-900"
                                title="שלח סיכום הזמנה בוואטסאפ"
                              >
                                <Share2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </div>

                        <div className="text-xs text-slate-600">
                          {(o.items || [])
                            .map((it) => `${it.quantity} × ${it.product_name}`)
                            .join(' · ')}
                        </div>

                        {isAwaiting && isAdminMode && (
                          <div className="flex items-center gap-2 pt-1">
                            <button
                              type="button"
                              disabled={orderActionId === o.id}
                              onClick={() => void handleAdminOrderDecision(o.id, 'approve')}
                              className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center gap-1"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              <span>✓ אשר והכנס לייצור וכרטסת</span>
                            </button>
                            <button
                              type="button"
                              disabled={orderActionId === o.id}
                              onClick={() => void handleAdminOrderDecision(o.id, 'reject')}
                              className="px-3 py-1.5 rounded-xl bg-white border border-red-200 hover:bg-red-50 text-red-700 text-xs font-extrabold inline-flex items-center gap-1"
                            >
                              <XCircle className="w-3.5 h-3.5" />
                              <span>✕ דחה</span>
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* ==================== לשונית 3: יתרה ותשלומים ==================== */}
      {activeTab === 'balance' && !isPublicViewOnly && (
        <div className="space-y-3">
          {/* טופס דיווח על תשלום (העברה / ביט / פייבוקס / מזומן — באישור מנהל בלבד) */}
          <form
            onSubmit={handleReportPayment}
            className="bg-white rounded-2xl border border-[#E8D5BE] p-4 space-y-2.5"
          >
            <div className="text-xs font-extrabold text-slate-900">דווח על תשלום</div>
            <p className="text-[11px] text-slate-500">
              התשלום יישמר בסטטוס ״ממתין לאישור מנהל״ ואינו מקוזז מהיתרה הרשמית עד לאישור המנהל.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="number"
                inputMode="decimal"
                min="1"
                step="any"
                required
                dir="ltr"
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                placeholder="סכום (₪)"
                className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm font-bold tabular-nums"
              />
              <select
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}
                className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold text-slate-800"
              >
                <option value="transfer">העברה בנקאית</option>
                <option value="bit">ביט (Bit)</option>
                <option value="paybox">פייבוקס (PayBox)</option>
                <option value="cash">מזומן</option>
              </select>
            </div>
            <input
              type="text"
              value={payNotes}
              onChange={(e) => setPayNotes(e.target.value)}
              placeholder="הערה (אופציונלי — למשל אסמכתא / תאריך)"
              className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs"
            />
            <button
              type="submit"
              disabled={submittingPay}
              className="w-full py-2.5 rounded-xl bg-[#1E242B] hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-extrabold"
            >
              {submittingPay ? 'שולח דיווח...' : 'דווח על תשלום'}
            </button>
          </form>

          {/* היסטוריית דיווחי תשלומים */}
          <div className="bg-white rounded-2xl border border-[#E8D5BE] overflow-hidden">
            <div className="px-4 py-2.5 bg-[#FAF6F0] border-b border-[#E8D5BE] text-xs font-extrabold text-slate-800">
              היסטוריית דיווחי תשלומים ({payments.length})
            </div>

            {payments.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">טרם דווחו תשלומים.</div>
            ) : (
              <div className="divide-y divide-[#F1E6D8]">
                {payments.map((rep) => {
                  const isPending = rep.status === 'pending';
                  const isRejected = rep.status === 'rejected';
                  return (
                    <div
                      key={rep.id}
                      className="px-4 py-3 flex items-center justify-between gap-2 text-xs tabular-nums flex-wrap"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-extrabold text-sm text-slate-900">
                            {formatILS(rep.amount)}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-bold">
                            {PAYMENT_METHOD_LABELS[rep.payment_method] || rep.payment_method}
                          </span>
                          {isPending ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-extrabold">
                              <Clock className="w-3 h-3" />
                              <span>ממתין לאישור מנהל</span>
                            </span>
                          ) : isRejected ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-100 border border-red-200 text-red-800 text-[10px] font-extrabold">
                              <XCircle className="w-3 h-3" />
                              <span>נדחה</span>
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 border border-emerald-300 text-emerald-800 text-[10px] font-extrabold">
                              <CheckCircle2 className="w-3 h-3" />
                              <span>אושר</span>
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {formatHebrewDate(rep.created_at.slice(0, 10))}
                          {rep.notes ? ` · ${rep.notes}` : ''}
                        </div>
                      </div>

                      {isPending && canApprovePayments && (
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={approvingId === rep.id}
                            onClick={() => void handlePaymentDecision(rep.id, 'approve')}
                            className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-extrabold"
                          >
                            ✓ אשר תשלום
                          </button>
                          <button
                            type="button"
                            disabled={approvingId === rep.id}
                            onClick={() => void handlePaymentDecision(rep.id, 'reject')}
                            className="px-2.5 py-1.5 rounded-xl bg-white border border-red-200 hover:bg-red-50 disabled:opacity-50 text-red-700 text-xs font-extrabold"
                          >
                            ✕ דחה
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== מודאל טעינת שמות לאגד מארזים ==================== */}
      {namesBundle && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-3">
          <div
            dir="rtl"
            className="w-full max-w-md bg-white rounded-3xl border border-[#E8D5BE] p-4 space-y-3 shadow-xl max-h-[85vh] flex flex-col text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-extrabold text-slate-900">
                  📋 טען שמות — {namesBundle.title} ({namesBundle.orders.length} מארזים)
                </h4>
                <div className="text-[11px] text-slate-500">
                  {formatFridayLabel(namesBundle.fridayDate)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setNamesBundle(null)}
                className="text-slate-500 font-bold px-2"
              >
                ✕
              </button>
            </div>

            <div className="space-y-1.5">
              <textarea
                rows={4}
                value={namesRaw}
                onChange={(e) => {
                  setNamesRaw(e.target.value);
                  setNamesParsed(parseFreeTextNames(e.target.value));
                }}
                placeholder="הדבק רשימת שמות (שם בכל שורה או מופרד בפסיקים — מספור ורווחים מנוקים אוטומטית)..."
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs min-h-[88px]"
              />
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setNamesParsed(parseFreeTextNames(namesRaw))}
                  className="px-3 py-1.5 rounded-xl bg-[#C85A17] hover:bg-[#b24d12] text-white font-extrabold"
                >
                  טען
                </button>
                <span className="font-extrabold tabular-nums">
                  {namesParsed.length === namesBundle.orders.length ? (
                    <span className="text-emerald-700">
                      ✓ {namesParsed.length}/{namesBundle.orders.length} שמות
                    </span>
                  ) : namesParsed.length < namesBundle.orders.length ? (
                    <span className="text-amber-700">
                      חסרים {namesBundle.orders.length - namesParsed.length} ({namesParsed.length}/{namesBundle.orders.length})
                    </span>
                  ) : (
                    <span className="text-red-600">
                      עודף של {namesParsed.length - namesBundle.orders.length} (יישמרו {namesBundle.orders.length} הראשונים)
                    </span>
                  )}
                </span>
              </div>
            </div>

            <div className="overflow-y-auto flex-1 rounded-2xl border border-[#E8D5BE] bg-[#FAF6F0] p-2.5 space-y-1 max-h-48">
              {namesBundle.orders.map((ord, idx) => {
                const nm = namesParsed[idx] || '';
                return (
                  <div
                    key={ord.id}
                    className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-white border border-[#EFE4D6] text-[11px]"
                  >
                    <span className="font-black text-slate-400 tabular-nums w-5">{idx + 1}.</span>
                    <span className={`flex-1 font-bold truncate ${nm ? 'text-slate-900' : 'text-slate-400 italic'}`}>
                      {nm || `מארז #${idx + 1}`}
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1 border-t border-[#F1E6D8]">
              <button
                type="button"
                onClick={() => setNamesBundle(null)}
                className="px-3 py-2 rounded-xl border border-[#E8D5BE] text-slate-600 font-bold"
              >
                ביטול
              </button>
              <button
                type="button"
                disabled={savingNames || namesParsed.length === 0}
                onClick={() => void handleSaveBundleNames()}
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-extrabold"
              >
                {savingNames ? 'שומר...' : 'שמור שמות'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
