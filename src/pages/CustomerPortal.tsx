import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  CreditCard,
  LayoutGrid,
  List,
  MessageCircle,
  Minus,
  Package,
  Plus,
  RotateCcw,
  ShoppingBag,
  Sparkles,
  Upload,
  User as UserIcon,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { ORDERS_WHATSAPP_PHONE } from '../lib/constants';
import {
  formatFridayLabel,
  formatHebrewDate,
  formatILS,
  formatOrderCode,
  getNextFridayISO,
  getUpcomingFridays,
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
} from '../lib/format';
import { buildWhatsAppShareUrl } from '../lib/whatsappFormat';
import {
  groupCustomerCatalogProducts,
  type CustomerMenuCategory,
  type CustomerProductGroup,
} from '../lib/productArtwork';
import { BottomSheet } from '../components/BottomSheet';
import { PaymentProofUpload, PaymentProofViewerButton } from '../components/PaymentProofUpload';
import type { BusinessSettings, Order, Product, Transaction } from '../types';

type PortalTab = 'new_order' | 'my_orders' | 'payments' | 'profile';

const CATEGORY_CHIPS: Array<{ key: CustomerMenuCategory; label: string }> = [
  { key: 'all', label: 'הכל' },
  { key: 'pastries', label: '🫓 מאפים' },
  { key: 'condiments', label: '🍯 חילבה וסחוג' },
  { key: 'packs', label: '📦 מארזים' },
];

function formatDDMM(iso: string): string {
  if (!iso || iso.length < 10) return iso;
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

export function CustomerPortal() {
  const { user, refreshUser } = useAuth();
  const upcomingFriday = useMemo(() => getNextFridayISO(), []);
  const fridayOptions = useMemo(() => getUpcomingFridays(5), []);

  const [activeTab, setActiveTab] = useState<PortalTab>('new_order');
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [bizSettings, setBizSettings] = useState<BusinessSettings | null>(null);
  const [loading, setLoading] = useState(true);

  // תפריט והזמנה חדשה
  const [fridayDate, setFridayDate] = useState<string>(upcomingFriday);
  const [showOtherFridayPicker, setShowOtherFridayPicker] = useState(false);
  const [category, setCategory] = useState<CustomerMenuCategory>('all');
  const [viewMode, setViewMode] = useState<'carousel' | 'list'>('carousel');
  const [selectedVariantByGroup, setSelectedVariantByGroup] = useState<Record<string, number>>({});
  const [stepperQtyByGroup, setStepperQtyByGroup] = useState<Record<string, number>>({});
  const [cart, setCart] = useState<Record<number, number>>({});
  const [notes, setNotes] = useState('');
  const [cartDrawerOpen, setCartDrawerOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [toastMsg, setToastMsg] = useState('');

  // אנימציית העפה לסל + קפיצת מונה
  const [cartBounce, setCartBounce] = useState(false);
  const [flyingBadge, setFlyingBadge] = useState<{ id: number; label: string } | null>(null);
  const swipeStartRef = useRef<{ x: number; y: number; groupKey: string } | null>(null);
  const [swipeUpOffsetByGroup, setSwipeUpOffsetByGroup] = useState<Record<string, number>>({});

  // מודאל מוצר מלא עם דפדוף ימינה/שמאלה
  const [activeModalGroupIdx, setActiveModalGroupIdx] = useState<number | null>(null);
  const modalSwipeXRef = useRef<number | null>(null);

  // מסך אישור אחרי שליחת הזמנה + העלאת אסמכתא
  const [justSubmittedOrder, setJustSubmittedOrder] = useState<{
    id: number;
    friday_date: string;
    total_amount: number;
    items: Array<{ name: string; quantity: number; unitPrice: number }>;
    notes: string;
  } | null>(null);
  const [proofTargetOrder, setProofTargetOrder] = useState<{
    id: number;
    amount: number;
    friday_date: string;
    existingImage?: string | null;
  } | null>(null);
  const [proofImage, setProofImage] = useState<string | null>(null);
  const [proofMethod, setProofMethod] = useState<'bit' | 'paybox' | 'transfer'>('bit');
  const [proofUploading, setProofUploading] = useState(false);
  const [proofError, setProofError] = useState('');

  // הפרטים שלי
  const [profileName, setProfileName] = useState('');
  const [profilePhone, setProfilePhone] = useState('');
  const [profileNotes, setProfileNotes] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [profileSavedMsg, setProfileSavedMsg] = useState('');

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => setToastMsg((prev) => (prev === msg ? '' : prev)), 3200);
  }, []);

  const loadData = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    try {
      const uidQuery = `?user_id=${encodeURIComponent(String(user.id))}`;
      const [pRes, oRes, txRes, sRes] = await Promise.all([
        apiFetch<{ products: Product[] }>('/api/products'),
        apiFetch<{ orders: Order[] }>(`/api/orders${uidQuery}`),
        apiFetch<{ transactions: Transaction[] }>(`/api/me/transactions${uidQuery}`).catch(() => ({
          transactions: [] as Transaction[],
        })),
        apiFetch<{ settings: BusinessSettings }>('/api/settings').catch(() => ({ settings: null })),
      ]);
      setProducts(pRes.products || []);
      setOrders(oRes.orders || []);
      setTransactions(txRes.transactions || []);
      if (sRes.settings) setBizSettings(sRes.settings);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'שגיאה בטעינת הנתונים');
    } finally {
      setLoading(false);
    }
  }, [user, showToast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (user) {
      setProfileName(user.name || '');
      setProfilePhone(user.phone || '');
      setProfileNotes(user.notes || '');
      if (!notes && user.notes) {
        setNotes(user.notes);
      }
    }
  }, [user]);

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const allGroups = useMemo(() => groupCustomerCatalogProducts(products), [products]);

  const visibleGroups = useMemo(() => {
    if (category === 'all') return allGroups;
    if (category === 'packs') return allGroups.filter((g) => g.category === 'packs' || g.hasPackVariant);
    return allGroups.filter((g) => g.category === category);
  }, [allGroups, category]);

  const getActiveVariant = useCallback(
    (g: CustomerProductGroup) => {
      const idx = selectedVariantByGroup[g.key] ?? 0;
      return g.variants[idx] || g.variants[0];
    },
    [selectedVariantByGroup]
  );

  const getStepperQty = useCallback(
    (groupKey: string) => Math.max(1, stepperQtyByGroup[groupKey] ?? 1),
    [stepperQtyByGroup]
  );

  const addToCart = useCallback(
    (productId: number, qty: number, label: string) => {
      if (qty <= 0) return;
      setCart((prev) => ({ ...prev, [productId]: (prev[productId] || 0) + qty }));
      setCartBounce(true);
      setFlyingBadge({ id: Date.now(), label: `+${qty} ${label}` });
      try {
        navigator.vibrate?.(15);
      } catch {
        // ignore vibrate errors
      }
      window.setTimeout(() => setCartBounce(false), 380);
      window.setTimeout(() => setFlyingBadge(null), 700);
    },
    []
  );

  const updateCartQty = (productId: number, delta: number) => {
    setCart((prev) => {
      const next = (prev[productId] || 0) + delta;
      if (next <= 0) {
        const copy = { ...prev };
        delete copy[productId];
        return copy;
      }
      return { ...prev, [productId]: next };
    });
  };

  const cartItems = useMemo(() => {
    return Object.entries(cart)
      .filter(([, q]) => q > 0)
      .map(([pidStr, quantity]) => {
        const p = productById.get(Number(pidStr));
        const unitPrice = Number(p?.preorder_price || p?.customer_price || 0);
        return {
          product_id: Number(pidStr),
          name: p?.name || `מוצר #${pidStr}`,
          quantity,
          unitPrice,
          lineTotal: Math.round(unitPrice * quantity * 100) / 100,
        };
      });
  }, [cart, productById]);

  const cartTotalUnits = useMemo(() => cartItems.reduce((s, it) => s + it.quantity, 0), [cartItems]);
  const cartTotalAmount = useMemo(
    () => Math.round(cartItems.reduce((s, it) => s + it.lineTotal, 0) * 100) / 100,
    [cartItems]
  );

  // שחזור הזמנה אחרונה בלחיצה אחת
  const lastReorderableOrder = useMemo(() => {
    return orders.find(
      (o) =>
        !o.is_test_order &&
        o.status !== 'cancelled' &&
        o.status !== 'deleted_by_vendor' &&
        Array.isArray(o.items) &&
        o.items.length > 0
    );
  }, [orders]);

  const handleQuickReorder = () => {
    if (!lastReorderableOrder) return;
    const nextCart: Record<number, number> = {};
    let loaded = 0;
    for (const it of lastReorderableOrder.items) {
      if (productById.has(it.product_id) && it.quantity > 0) {
        nextCart[it.product_id] = (nextCart[it.product_id] || 0) + it.quantity;
        loaded += it.quantity;
      }
    }
    if (loaded > 0) {
      setCart(nextCart);
      setCartDrawerOpen(true);
      showToast(`שוחזרו ${loaded} פריטים מהזמנה #${lastReorderableOrder.id} ⚡`);
    }
  };

  // מיפוי תנועות ממתינות ומאושרות לפי הזמנה (מקור אמת אחד: db.transactions)
  const txByOrderId = useMemo(() => {
    const map = new Map<number, { approved: number; pendingTx: Transaction | null; list: Transaction[] }>();
    for (const t of transactions) {
      if (t.type !== 'income') continue;
      const oid = t.order_id ? Number(t.order_id) : null;
      if (!oid) continue;
      const entry = map.get(oid) || { approved: 0, pendingTx: null, list: [] };
      entry.list.push(t);
      if (t.status === 'pending') {
        entry.pendingTx = t;
      } else {
        entry.approved = Math.round((entry.approved + (Number(t.amount) || 0)) * 100) / 100;
      }
      map.set(oid, entry);
    }
    return map;
  }, [transactions]);

  const getOrderPaymentBadge = (o: Order) => {
    const txInfo = txByOrderId.get(o.id);
    const approvedPaid = Math.max(txInfo?.approved ?? 0, Number(o.paid_amount) || 0);
    const total = Number(o.total_amount) || 0;
    if (total > 0 && approvedPaid >= total - 0.01) {
      return {
        state: 'paid' as const,
        label: 'שולם',
        dotCls: 'bg-emerald-500',
        pillCls: 'bg-emerald-50 text-emerald-800 border-emerald-200',
        paid: total,
        pendingTx: txInfo?.pendingTx || null,
      };
    }
    if (txInfo?.pendingTx) {
      return {
        state: 'pending' as const,
        label: 'ממתין לאישור תשלום',
        dotCls: 'bg-sky-500',
        pillCls: 'bg-sky-50 text-sky-900 border-sky-300',
        paid: approvedPaid,
        pendingTx: txInfo.pendingTx,
      };
    }
    if (approvedPaid > 0.01) {
      return {
        state: 'partial' as const,
        label: 'שולם חלקית',
        dotCls: 'bg-amber-500',
        pillCls: 'bg-amber-50 text-amber-900 border-amber-300',
        paid: approvedPaid,
        pendingTx: null,
      };
    }
    return {
      state: 'unpaid' as const,
      label: 'לא שולם',
      dotCls: 'bg-stone-300',
      pillCls: 'bg-stone-100 text-stone-700 border-stone-200',
      paid: 0,
      pendingTx: null,
    };
  };

  // שליחת הזמנה מוקדמת (עובד גם ללקוח אמיתי וגם במצב "צופה כ: אורלי")
  const handleSubmitOrder = async () => {
    if (!user || cartItems.length === 0) return;
    setSubmitting(true);
    setSubmitError('');
    try {
      const res = await apiFetch<{ id: number; total_amount: number }>('/api/orders', {
        method: 'POST',
        body: JSON.stringify({
          friday_date: fridayDate,
          user_id: user.id,
          recipient_name: user.name,
          items: cartItems.map((it) => ({ product_id: it.product_id, quantity: it.quantity })),
          notes: notes.trim(),
        }),
      });
      const snapshot = {
        id: res.id,
        friday_date: fridayDate,
        total_amount: res.total_amount ?? cartTotalAmount,
        items: cartItems.map((it) => ({ name: it.name, quantity: it.quantity, unitPrice: it.unitPrice })),
        notes: notes.trim(),
      };
      setCart({});
      setCartDrawerOpen(false);
      setJustSubmittedOrder(snapshot);
      await loadData();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'שגיאה בשליחת ההזמנה. נסה שוב.');
    } finally {
      setSubmitting(false);
    }
  };

  // העלאת תצלום ביט/אסמכתא (נשמר ב-db.transactions בסטטוס pending)
  const handleUploadProof = async () => {
    if (!proofTargetOrder) return;
    if (!proofImage) {
      setProofError('יש לבחור צילום מסך של התשלום לפני השליחה');
      return;
    }
    setProofUploading(true);
    setProofError('');
    try {
      await apiFetch(`/api/orders/${proofTargetOrder.id}/payment-proof`, {
        method: 'POST',
        body: JSON.stringify({
          payment_proof_image: proofImage,
          payment_method: proofMethod,
          amount: proofTargetOrder.amount,
        }),
      });
      setProofTargetOrder(null);
      setProofImage(null);
      await loadData();
      showToast('האסמכתא נשלחה! הסטטוס עודכן ל"ממתין לאישור תשלום" ✓');
    } catch (err) {
      setProofError(err instanceof Error ? err.message : 'שגיאה בשליחת האסמכתא');
    } finally {
      setProofUploading(false);
    }
  };

  // שמירת פרטים אישיים
  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setSavingProfile(true);
    setProfileSavedMsg('');
    try {
      await apiFetch('/api/me/profile', {
        method: 'PUT',
        body: JSON.stringify({
          user_id: user.id,
          name: profileName.trim(),
          phone: profilePhone.trim(),
          notes: profileNotes.trim(),
        }),
      });
      await refreshUser().catch(() => {});
      setProfileSavedMsg('הפרטים נשמרו בהצלחה ✓');
      showToast('הפרטים עודכנו ✓');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'שגיאה בשמירת הפרטים');
    } finally {
      setSavingProfile(false);
    }
  };

  // בניית קישור וואטסאפ למוכר (גיבוי — תמיד למספר של אליה כהן בלבד)
  const buildSellerWhatsAppLink = (params: {
    orderId: number;
    friday: string;
    total: number;
    items: Array<{ name: string; quantity: number }>;
    orderNotes?: string;
  }) => {
    const lines = [
      `שלום אליה! הזמנה מוקדמת ${formatOrderCode(params.orderId)}`,
      `לקוח: ${user?.name || ''}${user?.phone ? ` (${user.phone})` : ''}`,
      `תאריך: יום שישי ${formatDDMM(params.friday)}`,
      '',
      ...params.items.map((it) => `• ${it.name} × ${it.quantity}`),
      '',
      `סה״כ: ${formatILS(params.total)}`,
      params.orderNotes ? `הערה: ${params.orderNotes}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    return buildWhatsAppShareUrl(lines, ORDERS_WHATSAPP_PHONE);
  };

  // סיכום לשונית תשלומים
  const paymentsSummary = useMemo(() => {
    const activeOrders = orders.filter(
      (o) => !o.is_test_order && o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
    );
    const totalBilled = Math.round(activeOrders.reduce((s, o) => s + (Number(o.total_amount) || 0), 0) * 100) / 100;
    const approvedPaid = Math.round(
      transactions
        .filter((t) => t.type === 'income' && t.status !== 'pending')
        .reduce((s, t) => s + (Number(t.amount) || 0), 0) * 100
    ) / 100;
    const pendingSum = Math.round(
      transactions
        .filter((t) => t.type === 'income' && t.status === 'pending')
        .reduce((s, t) => s + (Number(t.amount) || 0), 0) * 100
    ) / 100;
    const openBalance = Math.round(Math.max(0, totalBilled - approvedPaid) * 100) / 100;
    const unpaidOrders = activeOrders.filter((o) => {
      const badge = getOrderPaymentBadge(o);
      return badge.state !== 'paid';
    });
    return { totalBilled, approvedPaid, pendingSum, openBalance, unpaidOrders };
  }, [orders, transactions, txByOrderId]);

  const paymentPhoneDisplay = bizSettings?.order_phone || bizSettings?.admin_whatsapp_phone || '054-336-2775';
  const activeModalGroup =
    activeModalGroupIdx !== null && visibleGroups[activeModalGroupIdx] ? visibleGroups[activeModalGroupIdx] : null;

  return (
    <div dir="rtl" className="min-h-screen bg-[#FAF6F0] pb-28">
      {/* סרגל ניווט עליון קבוע לאזור האישי של הלקוח */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-[#E8D5BE] shadow-sm">
        <div className="max-w-3xl mx-auto px-3 pt-2.5 pb-2 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-8 h-8 rounded-xl bg-[#C85A17] text-white flex items-center justify-center font-black text-sm shrink-0 shadow-sm">
                🫓
              </span>
              <div className="min-w-0">
                <div className="font-extrabold text-sm text-slate-900 truncate">
                  היי {user?.name || 'לקוח יקר'}
                </div>
                <div className="text-[11px] text-slate-500 truncate">דוכן תימני לשישי · פורטל לקוח</div>
              </div>
            </div>
            {cartTotalUnits > 0 && activeTab !== 'new_order' && (
              <button
                type="button"
                onClick={() => setCartDrawerOpen(true)}
                className="px-3 py-1.5 rounded-xl bg-[#C85A17] text-white text-xs font-extrabold inline-flex items-center gap-1.5 shrink-0 shadow-sm"
              >
                <ShoppingBag className="w-3.5 h-3.5" />
                <span>{cartTotalUnits}</span>
                <span>·</span>
                <span className="tabular-nums">{formatILS(cartTotalAmount)}</span>
              </button>
            )}
          </div>

          <nav className="grid grid-cols-4 gap-1 bg-[#FAF6F0] p-1 rounded-2xl border border-[#E8D5BE]">
            {(
              [
                { key: 'new_order', label: 'הזמנה חדשה', Icon: ShoppingBag },
                { key: 'my_orders', label: 'ההזמנות שלי', Icon: Package },
                { key: 'payments', label: 'תשלומים', Icon: CreditCard },
                { key: 'profile', label: 'הפרטים שלי', Icon: UserIcon },
              ] as const
            ).map(({ key, label, Icon }) => {
              const active = activeTab === key;
              return (
                <button
                  key={key}
                  type="button"
                  onClick={() => setActiveTab(key)}
                  className={`py-2 px-1 rounded-xl text-[11px] font-extrabold flex flex-col sm:flex-row items-center justify-center gap-1 transition-all ${
                    active
                      ? 'bg-[#1E242B] text-white shadow-sm'
                      : 'text-slate-600 hover:text-slate-900 hover:bg-white/70'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{label}</span>
                </button>
              );
            })}
          </nav>
        </div>
      </header>

      {/* טוסט קצר */}
      {toastMsg && (
        <div className="fixed top-28 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full bg-slate-900 text-white text-xs font-extrabold shadow-xl border border-white/15 whitespace-nowrap">
          {toastMsg}
        </div>
      )}

      {/* תגית מעופפת לסל בעת הוספה */}
      {flyingBadge && (
        <div
          key={flyingBadge.id}
          className="fixed bottom-24 left-1/2 -translate-x-1/2 z-50 px-3.5 py-1.5 rounded-full bg-emerald-600 text-white text-xs font-black shadow-lg animate-bounce pointer-events-none"
        >
          {flyingBadge.label} ✓
        </div>
      )}

      <main className="max-w-3xl mx-auto px-3 py-4 space-y-4">
        {/* ================= טאב 1: הזמנה חדשה ================= */}
        {activeTab === 'new_order' && (
          <>
            {/* כותרת שישי הקרוב כברירת מחדל + כפתור עדין לשישי אחר + שחזור הזמנה אחרונה */}
            <section className="rounded-3xl bg-white border border-[#E8D5BE] p-3.5 shadow-sm space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <div className="inline-flex items-center gap-1.5 text-sm sm:text-base font-black text-slate-900">
                    <Calendar className="w-4 h-4 text-[#C85A17]" />
                    <span>
                      {fridayDate === upcomingFriday
                        ? `הזמנה לשישי הקרוב · ${formatDDMM(fridayDate)}`
                        : `הזמנה ליום שישי · ${formatDDMM(fridayDate)}`}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">{formatFridayLabel(fridayDate)}</div>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {fridayDate !== upcomingFriday && (
                    <button
                      type="button"
                      onClick={() => {
                        setFridayDate(upcomingFriday);
                        setShowOtherFridayPicker(false);
                      }}
                      className="px-2.5 py-1.5 rounded-xl bg-amber-100 border border-amber-300 text-amber-950 text-[11px] font-extrabold"
                    >
                      חזור לשישי הקרוב
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowOtherFridayPicker((v) => !v)}
                    className="px-2.5 py-1.5 rounded-xl bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] text-slate-700 text-[11px] font-extrabold inline-flex items-center gap-1"
                  >
                    <span>📅</span>
                    <span>הזמנה לשישי אחר</span>
                  </button>
                </div>
              </div>

              {showOtherFridayPicker && (
                <div className="flex items-center gap-1.5 overflow-x-auto pb-1 pt-1 border-t border-[#F3EAE0]">
                  {fridayOptions.map((fIso, idx) => (
                    <button
                      key={fIso}
                      type="button"
                      onClick={() => {
                        setFridayDate(fIso);
                        setShowOtherFridayPicker(false);
                      }}
                      className={`px-3 py-1.5 rounded-xl text-xs font-extrabold whitespace-nowrap border transition-colors ${
                        fridayDate === fIso
                          ? 'bg-[#C85A17] text-white border-[#C85A17]'
                          : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
                      }`}
                    >
                      {idx === 0 ? `הקרוב (${formatDDMM(fIso)})` : formatDDMM(fIso)}
                    </button>
                  ))}
                </div>
              )}

              {lastReorderableOrder && (
                <div className="pt-2 border-t border-[#F3EAE0] flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-500 truncate">
                    הזמנה אחרונה: {lastReorderableOrder.items.length} פריטים ({formatILS(lastReorderableOrder.total_amount)})
                  </span>
                  <button
                    type="button"
                    onClick={handleQuickReorder}
                    className="px-2.5 py-1 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 text-[11px] font-extrabold inline-flex items-center gap-1 shrink-0"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>⚡ שחזר הזמנה אחרונה</span>
                  </button>
                </div>
              )}
            </section>

            {/* סינון קטגוריות + מתג תצוגת קרוסלה / רשימה */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
                {CATEGORY_CHIPS.map((c) => (
                  <button
                    key={c.key}
                    type="button"
                    onClick={() => setCategory(c.key)}
                    className={`px-3 py-1.5 rounded-full text-xs font-extrabold whitespace-nowrap border transition-all ${
                      category === c.key
                        ? 'bg-[#1E242B] text-white border-[#1E242B] shadow-sm'
                        : 'bg-white text-slate-700 border-[#E8D5BE] hover:bg-[#FFF7ED]'
                    }`}
                  >
                    {c.label}
                  </button>
                ))}
              </div>
              <div className="flex items-center bg-white rounded-xl border border-[#E8D5BE] p-0.5 shrink-0">
                <button
                  type="button"
                  onClick={() => setViewMode('carousel')}
                  title="תצוגת קרוסלה"
                  className={`p-1.5 rounded-lg transition-colors ${
                    viewMode === 'carousel' ? 'bg-[#C85A17] text-white' : 'text-slate-500'
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  title="תצוגת רשימה קומפקטית"
                  className={`p-1.5 rounded-lg transition-colors ${
                    viewMode === 'list' ? 'bg-[#C85A17] text-white' : 'text-slate-500'
                  }`}
                >
                  <List className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            {loading ? (
              <div className="py-12 text-center text-sm font-bold text-slate-400">טוען תפריט טרי...</div>
            ) : visibleGroups.length === 0 ? (
              <div className="py-12 text-center text-sm font-bold text-slate-500">אין מוצרים בקטגוריה זו.</div>
            ) : viewMode === 'carousel' ? (
              /* תצוגת קרוסלה היברידית: גלילה אופקית + החלקה למעלה לסל + לחיצה למודאל מלא */
              <div className="space-y-2">
                <div className="text-[11px] font-bold text-slate-500 flex items-center justify-between px-1">
                  <span>↔ החלק לצדדים לדפדוף · ↑ החלק כרטיס למעלה להוספה מהירה לסל</span>
                  <span className="tabular-nums">{visibleGroups.length} פריטים</span>
                </div>
                <div className="flex gap-3 overflow-x-auto snap-x snap-mandatory pb-3 -mx-3 px-3">
                  {visibleGroups.map((g, idx) => {
                    const activeVar = getActiveVariant(g);
                    const qty = getStepperQty(g.key);
                    const inCartQty = g.variants.reduce((s, v) => s + (cart[v.product.id] || 0), 0);
                    const liftY = swipeUpOffsetByGroup[g.key] || 0;
                    return (
                      <div
                        key={g.key}
                        style={{
                          transform: liftY ? `translateY(-${liftY}px)` : undefined,
                          transition: liftY ? 'none' : 'transform 200ms ease',
                        }}
                        onTouchStart={(e) => {
                          const t = e.touches[0];
                          swipeStartRef.current = { x: t.clientX, y: t.clientY, groupKey: g.key };
                        }}
                        onTouchMove={(e) => {
                          const st = swipeStartRef.current;
                          if (!st || st.groupKey !== g.key) return;
                          const dy = st.y - e.touches[0].clientY;
                          const dx = Math.abs(st.x - e.touches[0].clientX);
                          if (dy > 14 && dy > dx * 1.4) {
                            setSwipeUpOffsetByGroup((prev) => ({ ...prev, [g.key]: Math.min(54, dy * 0.55) }));
                          }
                        }}
                        onTouchEnd={() => {
                          const lift = swipeUpOffsetByGroup[g.key] || 0;
                          if (lift >= 28) {
                            addToCart(activeVar.product.id, qty, `${g.title} (${activeVar.label})`);
                          }
                          setSwipeUpOffsetByGroup((prev) => ({ ...prev, [g.key]: 0 }));
                          swipeStartRef.current = null;
                        }}
                        className="snap-center shrink-0 w-[82vw] max-w-[300px] rounded-3xl bg-white border-2 border-[#E8D5BE] shadow-sm overflow-hidden flex flex-col justify-between"
                      >
                        {/* תמונה לחיצה לפתיחת מודאל מלא */}
                        <button
                          type="button"
                          onClick={() => setActiveModalGroupIdx(idx)}
                          className="relative w-full h-44 bg-[#FFF7ED] overflow-hidden text-right group"
                        >
                          <img
                            src={g.imageUrl}
                            alt={g.title}
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                          />
                          {inCartQty > 0 && (
                            <span className="absolute top-2.5 right-2.5 px-2.5 py-1 rounded-full bg-emerald-600 text-white text-[11px] font-black shadow">
                              בסל: {inCartQty}
                            </span>
                          )}
                          <span className="absolute bottom-2 left-2 px-2 py-0.5 rounded-full bg-black/55 text-white text-[10px] font-bold backdrop-blur-sm">
                            ↑ החלק למעלה לסל
                          </span>
                        </button>

                        <div className="p-3.5 space-y-3 flex-1 flex flex-col justify-between">
                          <div>
                            <div className="flex items-start justify-between gap-2">
                              <button
                                type="button"
                                onClick={() => setActiveModalGroupIdx(idx)}
                                className="font-black text-base text-slate-900 text-right hover:text-[#C85A17] transition-colors"
                              >
                                {g.title}
                              </button>
                              <span className="font-black text-base text-[#C85A17] tabular-nums shrink-0">
                                {formatILS(activeVar.unitPrice)}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5">{g.subtitle}</div>
                          </div>

                          {/* בורר וריאנטים: בודד / מארז / 250 ג' / 500 ג' */}
                          {g.variants.length > 1 && (
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {g.variants.map((v, vIdx) => {
                                const isSel = (selectedVariantByGroup[g.key] ?? 0) === vIdx;
                                return (
                                  <button
                                    key={v.product.id}
                                    type="button"
                                    onClick={() =>
                                      setSelectedVariantByGroup((prev) => ({ ...prev, [g.key]: vIdx }))
                                    }
                                    className={`px-2.5 py-1 rounded-xl text-[11px] font-extrabold border transition-all tabular-nums ${
                                      isSel
                                        ? 'bg-[#FFF7ED] border-[#C85A17] text-[#9A3412] shadow-sm'
                                        : 'bg-[#FAF6F0] border-[#E8D5BE] text-slate-600'
                                    }`}
                                  >
                                    {v.label} · {formatILS(v.unitPrice)}
                                  </button>
                                );
                              })}
                            </div>
                          )}

                          {/* כמות + הוספה לסל */}
                          <div className="flex items-center gap-2 pt-1">
                            <div className="flex items-center rounded-xl border border-[#E8D5BE] bg-[#FAF6F0]">
                              <button
                                type="button"
                                onClick={() =>
                                  setStepperQtyByGroup((prev) => ({
                                    ...prev,
                                    [g.key]: Math.max(1, (prev[g.key] ?? 1) - 1),
                                  }))
                                }
                                className="p-2 text-slate-700 hover:bg-white rounded-r-xl"
                                aria-label="הפחת כמות"
                              >
                                <Minus className="w-3.5 h-3.5" />
                              </button>
                              <span className="w-7 text-center text-xs font-black tabular-nums">{qty}</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setStepperQtyByGroup((prev) => ({
                                    ...prev,
                                    [g.key]: (prev[g.key] ?? 1) + 1,
                                  }))
                                }
                                className="p-2 text-slate-700 hover:bg-white rounded-l-xl"
                                aria-label="הוסף כמות"
                              >
                                <Plus className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                addToCart(activeVar.product.id, qty, `${g.title} (${activeVar.label})`)
                              }
                              className="flex-1 py-2.5 px-3 rounded-xl bg-[#C85A17] hover:bg-[#A64810] active:scale-95 text-white text-xs font-black shadow-sm transition-all"
                            >
                              + הוסף לסל ({formatILS(activeVar.unitPrice * qty)})
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              /* תצוגת רשימה קומפקטית (ללקוח שמעדיף תפריט מהיר) */
              <div className="space-y-2.5">
                {visibleGroups.map((g, idx) => {
                  const activeVar = getActiveVariant(g);
                  const currentInCart = cart[activeVar.product.id] || 0;
                  return (
                    <div
                      key={g.key}
                      className="rounded-2xl bg-white border border-[#E8D5BE] p-3 flex items-center gap-3 shadow-sm"
                    >
                      <button
                        type="button"
                        onClick={() => setActiveModalGroupIdx(idx)}
                        className="w-16 h-16 rounded-2xl overflow-hidden shrink-0 border border-[#F1E6D8]"
                      >
                        <img src={g.imageUrl} alt={g.title} className="w-full h-full object-cover" />
                      </button>
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => setActiveModalGroupIdx(idx)}
                            className="font-extrabold text-sm text-slate-900 truncate"
                          >
                            {g.title}
                          </button>
                          <span className="font-black text-sm text-[#C85A17] tabular-nums shrink-0">
                            {formatILS(activeVar.unitPrice)}
                          </span>
                        </div>
                        {g.variants.length > 1 && (
                          <div className="flex items-center gap-1 flex-wrap">
                            {g.variants.map((v, vIdx) => {
                              const isSel = (selectedVariantByGroup[g.key] ?? 0) === vIdx;
                              return (
                                <button
                                  key={v.product.id}
                                  type="button"
                                  onClick={() =>
                                    setSelectedVariantByGroup((prev) => ({ ...prev, [g.key]: vIdx }))
                                  }
                                  className={`px-2 py-0.5 rounded-lg text-[10px] font-extrabold border ${
                                    isSel
                                      ? 'bg-[#FFF7ED] border-[#C85A17] text-[#9A3412]'
                                      : 'bg-[#FAF6F0] border-[#E8D5BE] text-slate-600'
                                  }`}
                                >
                                  {v.label}
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        {currentInCart > 0 ? (
                          <div className="flex items-center rounded-xl border border-[#C85A17] bg-[#FFF7ED]">
                            <button
                              type="button"
                              onClick={() => updateCartQty(activeVar.product.id, -1)}
                              className="p-2 text-[#9A3412]"
                            >
                              <Minus className="w-3.5 h-3.5" />
                            </button>
                            <span className="w-6 text-center text-xs font-black tabular-nums">
                              {currentInCart}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                addToCart(activeVar.product.id, 1, `${g.title} (${activeVar.label})`)
                              }
                              className="p-2 text-[#9A3412]"
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              addToCart(activeVar.product.id, 1, `${g.title} (${activeVar.label})`)
                            }
                            className="px-3 py-2 rounded-xl bg-[#C85A17] hover:bg-[#A64810] text-white text-xs font-extrabold"
                          >
                            + הוסף
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}

        {/* ================= טאב 2: ההזמנות שלי ================= */}
        {activeTab === 'my_orders' && (
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-black text-base text-slate-900">ההזמנות שלי ({orders.length})</h2>
              <button
                type="button"
                onClick={() => setActiveTab('new_order')}
                className="px-3 py-1.5 rounded-xl bg-[#C85A17] text-white text-xs font-extrabold"
              >
                + הזמנה חדשה
              </button>
            </div>

            {orders.length === 0 ? (
              <div className="rounded-3xl bg-white border border-[#E8D5BE] p-8 text-center space-y-3">
                <div className="text-3xl">🧺</div>
                <div className="font-bold text-sm text-slate-600">עדיין לא ביצעת הזמנות מוקדמות.</div>
                <button
                  type="button"
                  onClick={() => setActiveTab('new_order')}
                  className="px-4 py-2 rounded-xl bg-[#C85A17] text-white text-xs font-extrabold"
                >
                  לתפריט שישי הקרוב
                </button>
              </div>
            ) : (
              orders.map((o) => {
                const payBadge = getOrderPaymentBadge(o);
                const isInactive = o.status === 'cancelled' || o.status === 'deleted_by_vendor';
                const waUrl = buildSellerWhatsAppLink({
                  orderId: o.id,
                  friday: o.friday_date,
                  total: o.total_amount,
                  items: (o.items || []).map((it) => ({ name: it.product_name, quantity: it.quantity })),
                  orderNotes: o.notes,
                });
                return (
                  <div
                    key={o.id}
                    className={`rounded-3xl bg-white border p-4 shadow-sm space-y-3 ${
                      isInactive ? 'border-slate-200 opacity-65' : 'border-[#E8D5BE]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-black text-sm text-slate-900">
                            הזמנה {formatOrderCode(o.id)}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-[#FAF6F0] border border-[#E8D5BE] text-[11px] font-bold text-slate-700">
                            שישי {formatDDMM(o.friday_date)}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-800 text-[11px] font-extrabold">
                            {ORDER_STATUS_LABELS[o.status] || o.status}
                          </span>
                        </div>
                        {!isInactive && (
                          <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                            <span
                              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] font-extrabold ${payBadge.pillCls}`}
                            >
                              <span className={`w-2 h-2 rounded-full ${payBadge.dotCls}`} />
                              <span>{payBadge.label}</span>
                            </span>
                            <PaymentProofViewerButton
                              proofImage={payBadge.pendingTx?.payment_proof_image || o.payment_proof_image}
                              reference={o.payment_reference}
                            />
                          </div>
                        )}
                      </div>
                      <div className="font-black text-base text-[#C85A17] tabular-nums shrink-0">
                        {formatILS(o.total_amount)}
                      </div>
                    </div>

                    <div className="rounded-2xl bg-[#FAF6F0] border border-[#F1E6D8] p-2.5 text-xs space-y-1">
                      {(o.items || []).map((it) => (
                        <div key={it.id} className="flex items-center justify-between gap-2 tabular-nums">
                          <span className="font-bold text-slate-800">
                            {it.quantity}× {it.product_name}
                          </span>
                          <span className="text-slate-600">{formatILS(it.unit_price_snapshot * it.quantity)}</span>
                        </div>
                      ))}
                      {o.notes && (
                        <div className="pt-1 border-t border-[#E8D5BE] text-[11px] text-slate-500">
                          הערה: {o.notes}
                        </div>
                      )}
                    </div>

                    {!isInactive && (
                      <div className="flex items-center gap-2 flex-wrap pt-1">
                        {payBadge.state !== 'paid' && (
                          <button
                            type="button"
                            onClick={() => {
                              setProofTargetOrder({
                                id: o.id,
                                amount: Math.max(0, o.total_amount - payBadge.paid),
                                friday_date: o.friday_date,
                                existingImage: payBadge.pendingTx?.payment_proof_image || o.payment_proof_image,
                              });
                              setProofImage(payBadge.pendingTx?.payment_proof_image || o.payment_proof_image || null);
                              setProofError('');
                            }}
                            className="flex-1 min-w-[160px] py-2 px-3 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
                          >
                            <Upload className="w-3.5 h-3.5" />
                            <span>
                              {payBadge.state === 'pending'
                                ? 'עדכן תצלום ביט (אסמכתא)'
                                : 'העלה תצלום ביט (אסמכתא)'}
                            </span>
                          </button>
                        )}
                        <a
                          href={waUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="py-2 px-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-xs font-extrabold inline-flex items-center gap-1.5"
                        >
                          <MessageCircle className="w-3.5 h-3.5" />
                          <span>שלח למוכר בוואטסאפ</span>
                        </a>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </section>
        )}

        {/* ================= טאב 3: תשלומים ================= */}
        {activeTab === 'payments' && (
          <section className="space-y-4">
            <div className="grid grid-cols-3 gap-2 tabular-nums">
              <div className="rounded-2xl bg-white border border-emerald-200 p-3 text-center">
                <div className="text-[11px] font-bold text-slate-500">שולם ואושר</div>
                <div className="font-black text-base text-emerald-700 mt-0.5">
                  {formatILS(paymentsSummary.approvedPaid)}
                </div>
              </div>
              <div className="rounded-2xl bg-white border border-sky-200 p-3 text-center">
                <div className="text-[11px] font-bold text-slate-500">ממתין לאישור</div>
                <div className="font-black text-base text-sky-700 mt-0.5">
                  {formatILS(paymentsSummary.pendingSum)}
                </div>
              </div>
              <div className="rounded-2xl bg-white border border-[#E8D5BE] p-3 text-center">
                <div className="text-[11px] font-bold text-slate-500">יתרה פתוחה</div>
                <div className="font-black text-base text-[#C85A17] mt-0.5">
                  {formatILS(paymentsSummary.openBalance)}
                </div>
              </div>
            </div>

            <div className="rounded-2xl bg-sky-50 border border-sky-200 p-3 text-xs text-sky-950 flex items-center justify-between gap-2">
              <div>
                <div className="font-extrabold">להעברה בביט / פייבוקס:</div>
                <div className="font-black text-sm tabular-nums mt-0.5" dir="ltr">
                  {paymentPhoneDisplay}
                </div>
              </div>
              <span className="text-[11px] text-sky-800 font-bold">העלה צילום מסך לאחר ההעברה</span>
            </div>

            {paymentsSummary.unpaidOrders.length > 0 && (
              <div className="rounded-3xl bg-white border border-[#E8D5BE] p-4 space-y-2.5">
                <h3 className="font-black text-sm text-slate-900">הזמנות פתוחות / ממתינות לאישור</h3>
                <div className="divide-y divide-[#F3EAE0]">
                  {paymentsSummary.unpaidOrders.map((o) => {
                    const badge = getOrderPaymentBadge(o);
                    const openAmt = Math.max(0, o.total_amount - badge.paid);
                    return (
                      <div key={o.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                        <div>
                          <div className="font-extrabold text-slate-900">
                            {formatOrderCode(o.id)} · שישי {formatDDMM(o.friday_date)}
                          </div>
                          <div className="flex items-center gap-1.5 mt-0.5">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-extrabold ${badge.pillCls}`}
                            >
                              <span className={`w-1.5 h-1.5 rounded-full ${badge.dotCls}`} />
                              {badge.label}
                            </span>
                            <span className="text-slate-500 tabular-nums">יתרה: {formatILS(openAmt)}</span>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            setProofTargetOrder({
                              id: o.id,
                              amount: openAmt || o.total_amount,
                              friday_date: o.friday_date,
                              existingImage: badge.pendingTx?.payment_proof_image || o.payment_proof_image,
                            });
                            setProofImage(badge.pendingTx?.payment_proof_image || o.payment_proof_image || null);
                            setProofError('');
                          }}
                          className="px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-extrabold shrink-0"
                        >
                          {badge.state === 'pending' ? 'עדכן אסמכתא' : 'העלה אסמכתא'}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="rounded-3xl bg-white border border-[#E8D5BE] p-4 space-y-2.5">
              <h3 className="font-black text-sm text-slate-900">היסטוריית תשלומים ({transactions.length})</h3>
              {transactions.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-400 font-bold">
                  עדיין לא נרשמו תשלומים בכרטסת שלך.
                </div>
              ) : (
                <div className="divide-y divide-[#F3EAE0]">
                  {transactions.map((t) => {
                    const isPending = t.status === 'pending';
                    return (
                      <div key={t.id} className="py-2.5 flex items-center justify-between gap-2 text-xs tabular-nums">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-extrabold text-slate-900">
                              {PAYMENT_METHOD_LABELS[t.payment_method] || t.payment_method}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-full border text-[10px] font-extrabold ${
                                isPending
                                  ? 'bg-sky-50 text-sky-900 border-sky-300'
                                  : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              }`}
                            >
                              {isPending ? '⏳ ממתין לאישור' : '✓ אושר'}
                            </span>
                            <PaymentProofViewerButton proofImage={t.payment_proof_image} reference={t.reference} />
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                            {formatHebrewDate(t.date)} {t.notes ? `· ${t.notes}` : ''}
                          </div>
                        </div>
                        <span className="font-black text-sm text-emerald-700 shrink-0">
                          {formatILS(t.amount)}
                        </span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </section>
        )}

        {/* ================= טאב 4: הפרטים שלי ================= */}
        {activeTab === 'profile' && (
          <section className="rounded-3xl bg-white border border-[#E8D5BE] p-4 shadow-sm">
            <h2 className="font-black text-base text-slate-900 mb-3">הפרטים שלי</h2>
            <form onSubmit={handleSaveProfile} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">שם מלא</label>
                <input
                  type="text"
                  required
                  value={profileName}
                  onChange={(e) => setProfileName(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-sm font-bold"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">טלפון</label>
                <input
                  type="tel"
                  dir="ltr"
                  value={profilePhone}
                  onChange={(e) => setProfilePhone(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-left text-sm font-bold tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">
                  הערת איסוף קבועה (תתמלא אוטומטית בכל הזמנה)
                </label>
                <input
                  type="text"
                  value={profileNotes}
                  onChange={(e) => setProfileNotes(e.target.value)}
                  placeholder="למשל: אאסוף בסביבות 11:30 / ללא שומשום..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-sm"
                />
              </div>
              {profileSavedMsg && (
                <div className="px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-extrabold">
                  {profileSavedMsg}
                </div>
              )}
              <button
                type="submit"
                disabled={savingProfile}
                className="w-full py-3 rounded-2xl bg-[#1E242B] hover:bg-slate-800 disabled:opacity-50 text-white text-sm font-extrabold"
              >
                {savingProfile ? 'שומר...' : 'שמור פרטים'}
              </button>
            </form>
          </section>
        )}
      </main>

      {/* ================= סרגל סל צף בתחתית המסך ================= */}
      {activeTab === 'new_order' && cartTotalUnits > 0 && (
        <div className="fixed bottom-4 inset-x-0 z-30 px-3 pointer-events-none">
          <div className="max-w-3xl mx-auto">
            <button
              type="button"
              onClick={() => {
                setSubmitError('');
                setCartDrawerOpen(true);
              }}
              className={`pointer-events-auto w-full py-3.5 px-4 rounded-2xl bg-[#1E242B] hover:bg-slate-800 text-white shadow-2xl border border-white/10 flex items-center justify-between gap-3 transition-transform ${
                cartBounce ? 'scale-[1.03]' : 'scale-100'
              }`}
            >
              <div className="flex items-center gap-2.5">
                <span className="w-7 h-7 rounded-xl bg-[#C85A17] text-white font-black text-xs flex items-center justify-center tabular-nums">
                  {cartTotalUnits}
                </span>
                <span className="font-extrabold text-sm">לסל ההזמנה · שישי {formatDDMM(fridayDate)}</span>
              </div>
              <span className="font-black text-base tabular-nums">{formatILS(cartTotalAmount)}</span>
            </button>
          </div>
        </div>
      )}

      {/* ================= מודאל מוצר מלא עם דפדוף ימינה/שמאלה ================= */}
      {activeModalGroup && activeModalGroupIdx !== null && (
        <div
          className="fixed inset-0 z-50 bg-black/65 backdrop-blur-sm flex items-center justify-center p-3"
          onClick={() => setActiveModalGroupIdx(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            onTouchStart={(e) => {
              modalSwipeXRef.current = e.touches[0].clientX;
            }}
            onTouchEnd={(e) => {
              if (modalSwipeXRef.current === null) return;
              const dx = e.changedTouches[0].clientX - modalSwipeXRef.current;
              modalSwipeXRef.current = null;
              if (Math.abs(dx) > 45 && visibleGroups.length > 1) {
                const nextIdx =
                  dx > 0
                    ? (activeModalGroupIdx - 1 + visibleGroups.length) % visibleGroups.length
                    : (activeModalGroupIdx + 1) % visibleGroups.length;
                setActiveModalGroupIdx(nextIdx);
              }
            }}
            className="w-full max-w-md rounded-3xl bg-white border border-[#E8D5BE] overflow-hidden shadow-2xl"
          >
            <div className="relative h-56 bg-[#FFF7ED]">
              <img
                src={activeModalGroup.imageUrl}
                alt={activeModalGroup.title}
                className="w-full h-full object-cover"
              />
              <button
                type="button"
                onClick={() => setActiveModalGroupIdx(null)}
                className="absolute top-3 left-3 p-2 rounded-full bg-black/55 text-white hover:bg-black/75"
                aria-label="סגור"
              >
                <X className="w-4 h-4" />
              </button>
              {visibleGroups.length > 1 && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      setActiveModalGroupIdx(
                        (activeModalGroupIdx - 1 + visibleGroups.length) % visibleGroups.length
                      )
                    }
                    className="absolute right-2 top-1/2 -translate-y-1/2 p-2 rounded-full bg-white/90 text-slate-900 shadow"
                    aria-label="מוצר קודם"
                  >
                    <ChevronRight className="w-5 h-5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveModalGroupIdx((activeModalGroupIdx + 1) % visibleGroups.length)}
                    className="absolute left-2 top-1/2 -translate-y-1/2 p-2 rounded-full bg-white/90 text-slate-900 shadow"
                    aria-label="מוצר הבא"
                  >
                    <ChevronLeft className="w-5 h-5" />
                  </button>
                </>
              )}
              <span className="absolute bottom-2.5 right-3 px-2.5 py-0.5 rounded-full bg-black/55 text-white text-[11px] font-bold tabular-nums">
                {activeModalGroupIdx + 1} / {visibleGroups.length}
              </span>
            </div>

            {(() => {
              const activeVar = getActiveVariant(activeModalGroup);
              const qty = getStepperQty(activeModalGroup.key);
              return (
                <div className="p-4 space-y-3.5">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="font-black text-lg text-slate-900">{activeModalGroup.title}</h3>
                      <p className="text-xs text-slate-500">{activeModalGroup.subtitle}</p>
                    </div>
                    <span className="font-black text-lg text-[#C85A17] tabular-nums">
                      {formatILS(activeVar.unitPrice)}
                    </span>
                  </div>

                  {activeModalGroup.variants.length > 1 && (
                    <div className="space-y-1.5">
                      <div className="text-xs font-bold text-slate-600">בחר אפשרות:</div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {activeModalGroup.variants.map((v, vIdx) => {
                          const isSel = (selectedVariantByGroup[activeModalGroup.key] ?? 0) === vIdx;
                          return (
                            <button
                              key={v.product.id}
                              type="button"
                              onClick={() =>
                                setSelectedVariantByGroup((prev) => ({
                                  ...prev,
                                  [activeModalGroup.key]: vIdx,
                                }))
                              }
                              className={`px-3 py-1.5 rounded-xl text-xs font-extrabold border tabular-nums ${
                                isSel
                                  ? 'bg-[#FFF7ED] border-[#C85A17] text-[#9A3412]'
                                  : 'bg-[#FAF6F0] border-[#E8D5BE] text-slate-600'
                              }`}
                            >
                              {v.label} · {formatILS(v.unitPrice)}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <div className="flex items-center gap-2.5 pt-1">
                    <div className="flex items-center rounded-xl border border-[#E8D5BE] bg-[#FAF6F0]">
                      <button
                        type="button"
                        onClick={() =>
                          setStepperQtyByGroup((prev) => ({
                            ...prev,
                            [activeModalGroup.key]: Math.max(1, (prev[activeModalGroup.key] ?? 1) - 1),
                          }))
                        }
                        className="p-2.5 text-slate-700"
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <span className="w-8 text-center text-sm font-black tabular-nums">{qty}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setStepperQtyByGroup((prev) => ({
                            ...prev,
                            [activeModalGroup.key]: (prev[activeModalGroup.key] ?? 1) + 1,
                          }))
                        }
                        className="p-2.5 text-slate-700"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        addToCart(
                          activeVar.product.id,
                          qty,
                          `${activeModalGroup.title} (${activeVar.label})`
                        );
                        setActiveModalGroupIdx(null);
                      }}
                      className="flex-1 py-3 rounded-2xl bg-[#C85A17] hover:bg-[#A64810] text-white text-sm font-black shadow-sm"
                    >
                      + הוסף לסל ({formatILS(activeVar.unitPrice * qty)})
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* ================= מגירת סל ההזמנה ================= */}
      <BottomSheet
        open={cartDrawerOpen}
        onClose={() => setCartDrawerOpen(false)}
        title={`סל ההזמנה — שישי ${formatDDMM(fridayDate)}`}
        subtitle={`${cartTotalUnits} פריטים · סה״כ ${formatILS(cartTotalAmount)}`}
        maxWidthClass="md:max-w-md"
      >
        <div className="space-y-4">
          {cartItems.length === 0 ? (
            <div className="py-8 text-center text-sm text-slate-400 font-bold">הסל ריק</div>
          ) : (
            <>
              <div className="divide-y divide-[#F1E6D8] rounded-2xl border border-[#E8D5BE] overflow-hidden">
                {cartItems.map((it) => (
                  <div key={it.product_id} className="p-3 bg-white flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <div className="font-extrabold text-slate-900 truncate">{it.name}</div>
                      <div className="text-[11px] text-slate-500 tabular-nums">
                        {formatILS(it.unitPrice)} ליח׳ · סה״כ {formatILS(it.lineTotal)}
                      </div>
                    </div>
                    <div className="flex items-center rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] shrink-0">
                      <button
                        type="button"
                        onClick={() => updateCartQty(it.product_id, -1)}
                        className="p-1.5 text-slate-700"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="w-6 text-center font-black tabular-nums">{it.quantity}</span>
                      <button
                        type="button"
                        onClick={() => updateCartQty(it.product_id, 1)}
                        className="p-1.5 text-slate-700"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">הערה להזמנה / שעת איסוף</label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="למשל: אאסוף ב-11:30..."
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-sm"
                />
              </div>

              {/* הודעת שגיאה גלויה תמיד ליד כפתור השליחה */}
              {submitError && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs font-extrabold">
                  {submitError}
                </div>
              )}

              <button
                type="button"
                disabled={submitting || cartItems.length === 0}
                onClick={() => void handleSubmitOrder()}
                className="w-full py-3.5 rounded-2xl bg-[#C85A17] hover:bg-[#A64810] disabled:opacity-50 text-white font-black text-base shadow-md flex items-center justify-center gap-2"
              >
                <Sparkles className="w-4 h-4" />
                <span>{submitting ? 'שולח הזמנה...' : `שלח הזמנה (${formatILS(cartTotalAmount)})`}</span>
              </button>
            </>
          )}
        </div>
      </BottomSheet>

      {/* ================= מסך אישור אחרי שליחת הזמנה ================= */}
      <BottomSheet
        open={Boolean(justSubmittedOrder)}
        onClose={() => setJustSubmittedOrder(null)}
        title="ההזמנה נקלטה בהצלחה! 🎉"
        subtitle={
          justSubmittedOrder
            ? `הזמנה ${formatOrderCode(justSubmittedOrder.id)} · שישי ${formatDDMM(justSubmittedOrder.friday_date)}`
            : undefined
        }
        maxWidthClass="md:max-w-md"
      >
        {justSubmittedOrder && (
          <div className="space-y-4">
            <div className="rounded-2xl bg-emerald-50 border border-emerald-200 p-3.5 flex items-center justify-between">
              <div className="flex items-center gap-2 text-emerald-900 font-extrabold text-sm">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
                <span>סה״כ לתשלום</span>
              </div>
              <span className="font-black text-lg text-emerald-900 tabular-nums">
                {formatILS(justSubmittedOrder.total_amount)}
              </span>
            </div>

            <div className="rounded-2xl bg-sky-50 border border-sky-200 p-3.5 space-y-2.5">
              <div className="text-xs font-extrabold text-sky-950">
                רוצה לשלם מראש בביט / פייבוקס?
              </div>
              <div className="text-xs text-sky-900">
                מספר להעברה:{' '}
                <strong dir="ltr" className="tabular-nums">
                  {paymentPhoneDisplay}
                </strong>
              </div>
              <button
                type="button"
                onClick={() => {
                  const ord = justSubmittedOrder;
                  setJustSubmittedOrder(null);
                  setProofTargetOrder({
                    id: ord.id,
                    amount: ord.total_amount,
                    friday_date: ord.friday_date,
                  });
                  setProofImage(null);
                  setProofError('');
                }}
                className="w-full py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-black flex items-center justify-center gap-1.5"
              >
                <Upload className="w-4 h-4" />
                <span>שילמתי בביט / העלה צילום אסמכתא</span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <a
                href={buildSellerWhatsAppLink({
                  orderId: justSubmittedOrder.id,
                  friday: justSubmittedOrder.friday_date,
                  total: justSubmittedOrder.total_amount,
                  items: justSubmittedOrder.items,
                  orderNotes: justSubmittedOrder.notes,
                })}
                target="_blank"
                rel="noopener noreferrer"
                className="py-2.5 px-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-xs font-extrabold flex items-center justify-center gap-1.5"
              >
                <MessageCircle className="w-4 h-4" />
                <span>שלח למוכר בוואטסאפ</span>
              </a>
              <button
                type="button"
                onClick={() => {
                  setJustSubmittedOrder(null);
                  setActiveTab('my_orders');
                }}
                className="py-2.5 px-3 rounded-xl bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] text-slate-800 text-xs font-extrabold"
              >
                תשלום בדוכן · להזמנות שלי
              </button>
            </div>
          </div>
        )}
      </BottomSheet>

      {/* ================= מודאל העלאת תצלום ביט / אסמכתא ================= */}
      <BottomSheet
        open={Boolean(proofTargetOrder)}
        onClose={() => setProofTargetOrder(null)}
        title={proofTargetOrder ? `העלאת אסמכתא — ${formatOrderCode(proofTargetOrder.id)}` : ''}
        subtitle={
          proofTargetOrder
            ? `סכום: ${formatILS(proofTargetOrder.amount)} · העברה ל-${paymentPhoneDisplay}`
            : undefined
        }
        maxWidthClass="md:max-w-md"
      >
        {proofTargetOrder && (
          <div className="space-y-3.5">
            <div className="grid grid-cols-3 gap-1.5">
              {(
                [
                  ['bit', 'ביט'],
                  ['paybox', 'פייבוקס'],
                  ['transfer', 'העברה'],
                ] as const
              ).map(([pm, lbl]) => (
                <button
                  key={pm}
                  type="button"
                  onClick={() => setProofMethod(pm)}
                  className={`py-2 rounded-xl text-xs font-extrabold border ${
                    proofMethod === pm
                      ? 'bg-[#1E242B] text-white border-[#1E242B]'
                      : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            <PaymentProofUpload
              proofImage={proofImage}
              onChangeProofImage={(img) => {
                setProofImage(img);
                setProofError('');
              }}
            />

            {proofError && (
              <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs font-extrabold">
                {proofError}
              </div>
            )}

            <button
              type="button"
              disabled={proofUploading || !proofImage}
              onClick={() => void handleUploadProof()}
              className="w-full py-3 rounded-2xl bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white text-sm font-black flex items-center justify-center gap-2"
            >
              <Clock className="w-4 h-4" />
              <span>{proofUploading ? 'שולח אסמכתא...' : 'שלח אסמכתא לאישור מנהל'}</span>
            </button>
          </div>
        )}
      </BottomSheet>
    </div>
  );
}
