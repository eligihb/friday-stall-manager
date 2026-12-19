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
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { isProductActiveForPricingMode } from '../lib/storefrontConfig';
import { useAuth } from '../context/AuthContext';
import {
  formatFridayLabel,
  formatHebrewDate,
  formatILS,
  getActiveWeekRange,
} from '../lib/format';
import { buildWhatsAppShareUrl } from '../lib/whatsappFormat';
import { APP_BRAND_NAME } from '../lib/version';
import type { Order, Product, SupplierPaymentReport } from '../types';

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
  const [periodFilter, setPeriodFilter] = useState<OrdersPeriodFilter>('month');

  const [supplier, setSupplier] = useState<PortalSupplierInfo | null>(null);
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [payments, setPayments] = useState<SupplierPaymentReport[]>([]);

  const [quantities, setQuantities] = useState<Record<number, number>>({});
  const [orderNotes, setOrderNotes] = useState('');
  const [cashAmount, setCashAmount] = useState('');
  const [cashNotes, setCashNotes] = useState('');

  const [loading, setLoading] = useState(true);
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [submittingCash, setSubmittingCash] = useState(false);
  const [approvingId, setApprovingId] = useState<number | null>(null);
  const [toast, setToast] = useState('');
  const [error, setError] = useState('');

  const activeFriday = useMemo(() => getActiveWeekRange().fridayDate, []);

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

  const draftSummary = useMemo(() => {
    let totalUnits = 0;
    let totalAmount = 0;
    const selectedLines: Array<{ product: Product; qty: number; unitPrice: number }> = [];
    for (const p of products) {
      const q = Math.max(0, Number(quantities[p.id]) || 0);
      if (q > 0) {
        const up = getVendorPrice(p);
        totalUnits += q;
        totalAmount += q * up;
        selectedLines.push({ product: p, qty: q, unitPrice: up });
      }
    }
    return {
      totalUnits,
      totalAmount: Math.round(totalAmount * 100) / 100,
      selectedLines,
    };
  }, [products, quantities]);

  const filteredOrders = useMemo(() => {
    if (periodFilter === 'week') {
      return orders.filter((o) => o.friday_date === activeFriday);
    }
    if (periodFilter === 'month') {
      const cutoff = new Date();
      cutoff.setDate(cutoff.getDate() - 31);
      const cutoffIso = cutoff.toISOString().slice(0, 10);
      return orders.filter((o) => (o.friday_date || '') >= cutoffIso);
    }
    return orders;
  }, [orders, periodFilter, activeFriday]);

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
      await apiFetch('/api/supplier/orders', {
        method: 'POST',
        body: JSON.stringify({
          ...(adminTargetSupplierId ? { supplier_id: adminTargetSupplierId } : {}),
          friday_date: activeFriday,
          items,
          notes: orderNotes.trim(),
        }),
      });

      if (sendWhatsAppAfter && supplier) {
        const waText = buildOrderWhatsAppText(
          supplier.name,
          activeFriday,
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
      setActiveTab('my-orders');
      notify(`✓ ההזמנה ל-${formatFridayLabel(activeFriday)} נשמרה בענן`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת ההזמנה');
    } finally {
      setSubmittingOrder(false);
    }
  };

  const handleReportCashPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(cashAmount) || 0;
    if (amt <= 0) {
      setError('יש להזין סכום תשלום חיובי');
      return;
    }
    setSubmittingCash(true);
    setError('');
    try {
      await apiFetch('/api/supplier/payment-reports', {
        method: 'POST',
        body: JSON.stringify({
          ...(adminTargetSupplierId ? { supplier_id: adminTargetSupplierId } : {}),
          amount: amt,
          notes: cashNotes.trim(),
        }),
      });
      setCashAmount('');
      setCashNotes('');
      await loadPortal();
      onAdminActionDone?.();
      notify('✓ הדיווח נשמר בסטטוס "ממתין לאישור"');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בדיווח התשלום');
    } finally {
      setSubmittingCash(false);
    }
  };

  const handleApprovePayment = async (reportId: number) => {
    if (!canApprovePayments) return;
    setApprovingId(reportId);
    setError('');
    try {
      await apiFetch(`/api/supplier/payment-reports/${reportId}/approve`, {
        method: 'POST',
      });
      await loadPortal();
      onAdminActionDone?.();
      notify('✓ התשלום אושר וקוזז מיד מיתרת החוב של הספק');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה באישור התשלום');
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
            <div className="text-[11px] font-bold opacity-80">
              יתרה מצטברת — {supplier.name}
            </div>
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
              {pendingPaymentsCount} ממתין לאישור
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

      {/* ==================== לשונית 1: הזמנה חדשה (כל המוצרים במחירון הספק) ==================== */}
      {activeTab === 'new-order' && !isPublicViewOnly && (
        <div className="space-y-3">
          <div className="text-xs font-bold text-slate-600 px-1">
            הזמנה ל-{formatFridayLabel(activeFriday)} · מחירון ספק
          </div>

          {loading ? (
            <div className="py-8 text-center text-xs text-slate-500">טוען מחירון ספק...</div>
          ) : (
            <div className="bg-white rounded-2xl border border-[#E8D5BE] divide-y divide-[#F1E6D8] overflow-hidden">
              {products.map((p) => {
                const q = Math.max(0, Number(quantities[p.id]) || 0);
                const unitPrice = getVendorPrice(p);
                return (
                  <div
                    key={p.id}
                    className={`px-3.5 py-2.5 flex items-center justify-between gap-2 ${
                      q > 0 ? 'bg-[#FFF7ED]/60' : ''
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-sm text-slate-900 truncate">{p.name}</div>
                      <div className="text-xs text-slate-500 tabular-nums">
                        {formatILS(unitPrice)} ליח׳
                        {q > 0 && (
                          <span className="text-[#C85A17] font-extrabold mr-2">
                            סה״כ {formatILS(q * unitPrice)}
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
              <strong className="text-lg text-amber-300">
                {formatILS(draftSummary.totalAmount)}
              </strong>
            </div>

            <div className={`grid gap-2 ${isAdminMode ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'}`}>
              <button
                type="button"
                disabled={submittingOrder || draftSummary.totalUnits === 0}
                onClick={() => void handleSubmitOrder(false)}
                className="py-2.5 px-4 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
              >
                <Send className="w-3.5 h-3.5" />
                <span>{submittingOrder ? 'שומר בענן...' : 'שלח הזמנה'}</span>
              </button>

              {isAdminMode && (
                <button
                  type="button"
                  disabled={submittingOrder || draftSummary.totalUnits === 0}
                  onClick={() => void handleSubmitOrder(true)}
                  className="py-2.5 px-4 rounded-xl bg-[#25D366] hover:bg-[#1EB958] disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
                >
                  <Share2 className="w-3.5 h-3.5" />
                  <span>שמור ושלח סיכום לספק בוואטסאפ</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ==================== לשונית 2: ההזמנות שלי (שבוע / חודש) ==================== */}
      {(activeTab === 'my-orders' || isPublicViewOnly) && (
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold text-slate-700">
              הזמנות ({filteredOrders.length})
            </span>
            <div className="inline-flex items-center bg-white p-1 rounded-xl border border-[#E8D5BE]">
              {(
                [
                  ['week', 'שבוע'],
                  ['month', 'חודש'],
                  ['all', 'הכל'],
                ] as const
              ).map(([key, lbl]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setPeriodFilter(key)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold ${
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

          {filteredOrders.length === 0 ? (
            <div className="bg-white rounded-2xl border border-[#E8D5BE] py-8 text-center text-xs text-slate-500">
              אין הזמנות בתקופה שנבחרה.
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-[#E8D5BE] divide-y divide-[#F1E6D8] overflow-hidden">
              {filteredOrders.map((o) => (
                <div key={o.id} className="p-3.5 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 tabular-nums">
                    <div>
                      <span className="font-extrabold text-sm text-slate-900">
                        {formatFridayLabel(o.friday_date)}
                      </span>
                      <span className="text-xs text-slate-400 mr-1.5">#{o.id}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="font-extrabold text-sm text-[#C85A17]">
                        {formatILS(o.total_amount)}
                      </span>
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
                          title="שלח סיכום הזמנה לספק בוואטסאפ"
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
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* ==================== לשונית 3: יתרה ותשלומים (כולל דיווח תשלום במזומן) ==================== */}
      {activeTab === 'balance' && !isPublicViewOnly && (
        <div className="space-y-3">
          {/* טופס דיווח תשלום במזומן ע"י הספק */}
          <form
            onSubmit={handleReportCashPayment}
            className="bg-white rounded-2xl border border-[#E8D5BE] p-4 space-y-2.5"
          >
            <div className="text-xs font-extrabold text-slate-900">
              דיווח על תשלום במזומן
            </div>
            <p className="text-[11px] text-slate-500">
              התשלום יישמר בסטטוס ״ממתין לאישור״ ויקוזז מהיתרה המצטברת מיד עם אישור המנהל.
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <input
                type="number"
                inputMode="decimal"
                min="1"
                step="any"
                required
                dir="ltr"
                value={cashAmount}
                onChange={(e) => setCashAmount(e.target.value)}
                placeholder="סכום ששולם במזומן (₪)"
                className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm font-bold tabular-nums"
              />
              <input
                type="text"
                value={cashNotes}
                onChange={(e) => setCashNotes(e.target.value)}
                placeholder="הערה (אופציונלי)"
                className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs"
              />
            </div>
            <button
              type="submit"
              disabled={submittingCash}
              className="w-full py-2.5 rounded-xl bg-[#1E242B] hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-extrabold"
            >
              {submittingCash ? 'שולח דיווח...' : 'דווח על תשלום במזומן'}
            </button>
          </form>

          {/* היסטוריית תשלומים עם סטטוס ממתין לאישור / אושר */}
          <div className="bg-white rounded-2xl border border-[#E8D5BE] overflow-hidden">
            <div className="px-4 py-2.5 bg-[#FAF6F0] border-b border-[#E8D5BE] text-xs font-extrabold text-slate-800">
              היסטוריית תשלומים ({payments.length})
            </div>

            {payments.length === 0 ? (
              <div className="py-8 text-center text-xs text-slate-400">
                טרם נרשמו תשלומים.
              </div>
            ) : (
              <div className="divide-y divide-[#F1E6D8]">
                {payments.map((rep) => {
                  const isPending = rep.status === 'pending';
                  return (
                    <div
                      key={rep.id}
                      className="px-4 py-3 flex items-center justify-between gap-2 text-xs tabular-nums"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-extrabold text-sm text-slate-900">
                            {formatILS(rep.amount)}
                          </span>
                          {isPending ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-extrabold">
                              <Clock className="w-3 h-3" />
                              <span>ממתין לאישור</span>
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
                        <button
                          type="button"
                          disabled={approvingId === rep.id}
                          onClick={() => void handleApprovePayment(rep.id)}
                          className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-extrabold shrink-0"
                        >
                          {approvingId === rep.id ? 'מאשר...' : '✓ אשר תשלום'}
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
