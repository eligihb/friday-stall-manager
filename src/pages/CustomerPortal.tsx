import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowUp,
  Banknote,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  LayoutGrid,
  List,
  MessageCircle,
  Minus,
  MoreHorizontal,
  Package,
  Plus,
  RotateCcw,
  ShoppingBag,
  Smartphone,
  Upload,
  User as UserIcon,
  Wallet,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { ORDERS_WHATSAPP_LOCAL_PHONE, ORDERS_WHATSAPP_PHONE } from '../lib/constants';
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
import { loadStorefrontConfig } from '../lib/storefrontConfig';
import { buildWhatsAppShareUrl } from '../lib/whatsappFormat';
import {
  groupCustomerCatalogProducts,
  type CustomerMenuCategory,
  type CustomerProductGroup,
} from '../lib/productArtwork';
import { BottomSheet } from '../components/BottomSheet';
import { PaymentProofUpload, PaymentProofViewerButton } from '../components/PaymentProofUpload';
import type { BusinessSettings, Order, PaymentMethod, Product, Transaction } from '../types';

type PortalTab = 'new_order' | 'my_orders' | 'payments' | 'profile';
type PrepayChoice = 'bit' | 'paybox' | 'transfer' | 'other';
type CartDrawerStep = 'cart' | 'prepay';

const CATEGORY_CHIPS: Array<{ key: CustomerMenuCategory; label: string }> = [
  { key: 'all', label: 'הכל' },
  { key: 'pastries', label: '🫓 מאפים' },
  { key: 'condiments', label: '🍯 חילבה וסחוג' },
  { key: 'packs', label: '📦 מארזים' },
];

const PREPAY_LABELS: Record<PrepayChoice, string> = {
  bit: 'ביט (Bit)',
  paybox: 'פייבוקס (PayBox)',
  transfer: 'העברה בנקאית',
  other: 'אחר',
};

function formatDDMM(iso: string): string {
  if (!iso || iso.length < 10) return iso;
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

function formatLocalPhoneDisplay(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10 && digits.startsWith('05')) {
    return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  }
  return raw;
}

async function copyTextSafe(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    } catch {
      // ignore
    }
  }
}

export function CustomerPortal() {
  const { user, impersonatedUser, refreshUser } = useAuth();
  const upcomingFriday = useMemo(() => getNextFridayISO(), []);
  const fridayOptions = useMemo(() => getUpcomingFridays(5), []);
  const storefrontCfg = useMemo(() => loadStorefrontConfig(), []);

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
  const [toastMsg, setToastMsg] = useState('');

  // אנימציות קרוסלה, הדגשה ירוקה ל-2 שניות, וסרגל התקדמות דינמי
  const [cartBounce, setCartBounce] = useState(false);
  const [flyingBadge, setFlyingBadge] = useState<{ id: number; label: string } | null>(null);
  const [recentlyAddedGroups, setRecentlyAddedGroups] = useState<Record<string, boolean>>({});
  const recentTimersRef = useRef<Record<string, number>>({});
  const swipeStartRef = useRef<{ x: number; y: number; groupKey: string } | null>(null);
  const swipedUpRef = useRef(false);
  const [swipeUpOffsetByGroup, setSwipeUpOffsetByGroup] = useState<Record<string, number>>({});
  const carouselRef = useRef<HTMLDivElement | null>(null);
  const [carouselProgress, setCarouselProgress] = useState(0);

  // מגירת סל + שלב תשלום מראש (לפני שליחה)
  const [cartDrawerOpen, setCartDrawerOpen] = useState(false);
  const [cartStep, setCartStep] = useState<CartDrawerStep>('cart');
  const [prepayMethod, setPrepayMethod] = useState<PrepayChoice>('bit');
  const [prepayRef, setPrepayRef] = useState('');
  const [prepayNote, setPrepayNote] = useState('');
  const [prepayProofImg, setPrepayProofImg] = useState<string | null>(null);
  const [copiedPhone, setCopiedPhone] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');

  // שלב 3: חובת שליחה בוואטסאפ -> אישור רק אחרי הלחיצה
  const [handoffOrder, setHandoffOrder] = useState<{
    id: number;
    friday_date: string;
    total_amount: number;
    items: Array<{ name: string; quantity: number }>;
    notes: string;
    paymentTiming: 'prepay' | 'pickup';
    paymentMethodLabel: string;
    paymentReference: string;
    hasProofImage: boolean;
    hasPendingPayment: boolean;
    whatsappSent: boolean;
  } | null>(null);

  // מודאל עדכון אסמכתא / אמצעי תשלום להזמנה קיימת (מטאבים "ההזמנות שלי" ו-"תשלומים")
  const [proofTargetOrder, setProofTargetOrder] = useState<{
    id: number;
    amount: number;
    friday_date: string;
    existingImage?: string | null;
    existingRef?: string | null;
  } | null>(null);
  const [proofImage, setProofImage] = useState<string | null>(null);
  const [proofRefInput, setProofRefInput] = useState('');
  const [proofMethod, setProofMethod] = useState<PrepayChoice>('bit');
  const [proofNoteInput, setProofNoteInput] = useState('');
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
    window.setTimeout(() => setToastMsg((prev) => (prev === msg ? '' : prev)), 3000);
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

  useEffect(() => {
    setCarouselProgress(0);
    if (carouselRef.current) {
      carouselRef.current.scrollLeft = 0;
    }
  }, [category, viewMode]);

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

  const addToCart = useCallback((productId: number, qty: number, label: string, groupKey?: string) => {
    if (qty <= 0) return;
    setCart((prev) => ({ ...prev, [productId]: (prev[productId] || 0) + qty }));
    setCartBounce(true);
    setFlyingBadge({ id: Date.now(), label: `+${qty} ${label}` });
    if (groupKey) {
      setRecentlyAddedGroups((prev) => ({ ...prev, [groupKey]: true }));
      if (recentTimersRef.current[groupKey]) {
        window.clearTimeout(recentTimersRef.current[groupKey]);
      }
      recentTimersRef.current[groupKey] = window.setTimeout(() => {
        setRecentlyAddedGroups((prev) => ({ ...prev, [groupKey]: false }));
      }, 2000);
    }
    try {
      navigator.vibrate?.(15);
    } catch {
      // ignore
    }
    window.setTimeout(() => setCartBounce(false), 380);
    window.setTimeout(() => setFlyingBadge(null), 700);
  }, []);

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

  // חישוב סרגל התקדמות דינמי של הקרוסלה ב-RTL
  const handleCarouselScroll = () => {
    const el = carouselRef.current;
    if (!el) return;
    const maxScroll = Math.max(1, el.scrollWidth - el.clientWidth);
    const ratio = Math.min(1, Math.max(0, Math.abs(el.scrollLeft) / maxScroll));
    setCarouselProgress(ratio);
  };

  const remainingProductsInCarousel = useMemo(() => {
    const total = visibleGroups.length;
    if (total <= 2) return 0;
    const viewed = Math.min(total, Math.max(2, Math.round(2 + carouselProgress * (total - 2))));
    return Math.max(0, total - viewed);
  }, [visibleGroups.length, carouselProgress]);

  // קישורי תשלום אוטומטיים ממוחזרים מ-storefrontConfig + constants.ts
  const rawPaymentPhone =
    storefrontCfg.paymentPhone ||
    bizSettings?.order_phone ||
    bizSettings?.admin_whatsapp_phone ||
    ORDERS_WHATSAPP_LOCAL_PHONE;
  const paymentPhoneDisplay = formatLocalPhoneDisplay(rawPaymentPhone);
  const paymentPhoneClean = rawPaymentPhone.replace(/\D/g, '');
  const bitHref = storefrontCfg.bitLink.trim() || 'https://www.bitpay.co.il/app';
  const payboxHref = storefrontCfg.payboxLink.trim() || 'https://payboxapp.page.link';

  const handleCopyPaymentPhone = async () => {
    await copyTextSafe(paymentPhoneClean || paymentPhoneDisplay);
    setCopiedPhone(true);
    showToast(`המספר ${paymentPhoneDisplay} הועתק ✓`);
    window.setTimeout(() => setCopiedPhone(false), 2500);
  };

  const handleOpenPayApp = async (method: 'bit' | 'paybox') => {
    await copyTextSafe(paymentPhoneClean || paymentPhoneDisplay);
    setCopiedPhone(true);
    showToast(`המספר ${paymentPhoneDisplay} הועתק! בחרו "העברה לפי נייד" והדביקו`);
    window.setTimeout(() => setCopiedPhone(false), 2500);
    window.open(method === 'bit' ? bitHref : payboxHref, '_blank', 'noopener,noreferrer');
  };

  // שחזור הזמנה אחרונה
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
      setCartStep('cart');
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

  // בניית קישור וואטסאפ למוכר (אליה כהן בלבד)
  const buildSellerWhatsAppLink = (params: {
    orderId: number;
    friday: string;
    total: number;
    items: Array<{ name: string; quantity: number }>;
    orderNotes?: string;
    paymentLine?: string;
    reference?: string;
    hasProof?: boolean;
  }) => {
    const lines = [
      `שלום אליה! הזמנה מוקדמת ${formatOrderCode(params.orderId)}`,
      `לקוח: ${user?.name || ''}${user?.phone ? ` (${user.phone})` : ''}`,
      `תאריך: יום שישי ${formatDDMM(params.friday)}`,
      '',
      ...params.items.map((it) => `• ${it.name} × ${it.quantity}`),
      '',
      `סה״כ: ${formatILS(params.total)}`,
      params.paymentLine ? `תשלום: ${params.paymentLine}` : '',
      params.reference ? `מס׳ אסמכתא: ${params.reference}` : '',
      params.hasProof ? `📎 צורף צילום אסמכתא בפורטל` : '',
      params.orderNotes ? `הערה: ${params.orderNotes}` : '',
    ]
      .filter(Boolean)
      .join('\n');
    return buildWhatsAppShareUrl(lines, ORDERS_WHATSAPP_PHONE);
  };

  // יצירת הזמנה -> מעבר לשלב 3 (חובת שליחה בוואטסאפ לפני "נשלחה!")
  const createOrderAndProceedToWhatsApp = async (timing: 'prepay' | 'pickup') => {
    if (!user || cartItems.length === 0) return;
    setSubmitting(true);
    setSubmitError('');
    try {
      const combinedNotes = [
        notes.trim(),
        timing === 'prepay' && prepayNote.trim() ? `הערת תשלום: ${prepayNote.trim()}` : '',
      ]
        .filter(Boolean)
        .join(' | ');

      const res = await apiFetch<{ id: number; total_amount: number }>('/api/orders', {
        method: 'POST',
        body: JSON.stringify({
          friday_date: fridayDate,
          user_id: user.id,
          recipient_name: user.name,
          items: cartItems.map((it) => ({ product_id: it.product_id, quantity: it.quantity })),
          notes: combinedNotes,
        }),
      });

      const finalTotal = res.total_amount ?? cartTotalAmount;
      let hasPendingPayment = false;
      const cleanRef = prepayRef.trim();

      if (timing === 'prepay' && (prepayProofImg || cleanRef)) {
        const apiPm: PaymentMethod = prepayMethod;
        await apiFetch(`/api/orders/${res.id}/payment-proof`, {
          method: 'POST',
          body: JSON.stringify({
            payment_proof_image: prepayProofImg || undefined,
            payment_reference: cleanRef || undefined,
            payment_method: apiPm,
            amount: finalTotal,
            notes: prepayNote.trim() || undefined,
          }),
        });
        hasPendingPayment = true;
      }

      setHandoffOrder({
        id: res.id,
        friday_date: fridayDate,
        total_amount: finalTotal,
        items: cartItems.map((it) => ({ name: it.name, quantity: it.quantity })),
        notes: combinedNotes,
        paymentTiming: timing,
        paymentMethodLabel: timing === 'prepay' ? `תשלום מראש — ${PREPAY_LABELS[prepayMethod]}` : 'תשלום באיסוף (בדוכן)',
        paymentReference: cleanRef,
        hasProofImage: Boolean(prepayProofImg),
        hasPendingPayment,
        whatsappSent: false,
      });

      setCart({});
      setPrepayRef('');
      setPrepayNote('');
      setPrepayProofImg(null);
      setCartStep('cart');
      setCartDrawerOpen(false);
      await loadData();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'שגיאה ביצירת ההזמנה. נסה שוב.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmWhatsAppSend = async (orderId: number, waUrl: string, fromHandoff = false) => {
    window.open(waUrl, '_blank', 'noopener,noreferrer');
    try {
      await apiFetch(`/api/orders/${orderId}/whatsapp-sent`, { method: 'POST' });
    } catch {
      // non-fatal; UI still proceeds after WhatsApp handoff
    }
    if (fromHandoff) {
      setHandoffOrder((prev) => (prev && prev.id === orderId ? { ...prev, whatsappSent: true } : prev));
    }
    await loadData();
  };

  // עדכון אסמכתא/צילום להזמנה קיימת
  const handleUploadProofForExisting = async () => {
    if (!proofTargetOrder) return;
    if (!proofImage && !proofRefInput.trim()) {
      setProofError('יש להעלות צילום אסמכתא או להזין מספר אסמכתא');
      return;
    }
    setProofUploading(true);
    setProofError('');
    try {
      await apiFetch(`/api/orders/${proofTargetOrder.id}/payment-proof`, {
        method: 'POST',
        body: JSON.stringify({
          payment_proof_image: proofImage || undefined,
          payment_reference: proofRefInput.trim() || undefined,
          payment_method: proofMethod,
          amount: proofTargetOrder.amount,
          notes: proofNoteInput.trim() || undefined,
        }),
      });
      setProofTargetOrder(null);
      setProofImage(null);
      setProofRefInput('');
      setProofNoteInput('');
      await loadData();
      showToast('פרטי התשלום נשלחו! הסטטוס עודכן ל"ממתין לאישור תשלום" ✓');
    } catch (err) {
      setProofError(err instanceof Error ? err.message : 'שגיאה בשמירת האסמכתא');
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

  // סיכום לשונית תשלומים
  const paymentsSummary = useMemo(() => {
    const activeOrders = orders.filter(
      (o) => !o.is_test_order && o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
    );
    const totalBilled = Math.round(activeOrders.reduce((s, o) => s + (Number(o.total_amount) || 0), 0) * 100) / 100;
    const approvedPaid =
      Math.round(
        transactions
          .filter((t) => t.type === 'income' && t.status !== 'pending')
          .reduce((s, t) => s + (Number(t.amount) || 0), 0) * 100
      ) / 100;
    const pendingSum =
      Math.round(
        transactions
          .filter((t) => t.type === 'income' && t.status === 'pending')
          .reduce((s, t) => s + (Number(t.amount) || 0), 0) * 100
      ) / 100;
    const openBalance = Math.round(Math.max(0, totalBilled - approvedPaid) * 100) / 100;
    const unpaidOrders = activeOrders.filter((o) => getOrderPaymentBadge(o).state !== 'paid');
    return { totalBilled, approvedPaid, pendingSum, openBalance, unpaidOrders };
  }, [orders, transactions, txByOrderId]);

  // רכיב עזר משותף להצגת 4 אריחי תשלום מראש (במגירת הסל ובמודאל הזמנה קיימת)
  const renderPrepayPanel = (opts: {
    method: PrepayChoice;
    onMethodChange: (m: PrepayChoice) => void;
    refValue: string;
    onRefChange: (v: string) => void;
    noteValue: string;
    onNoteChange: (v: string) => void;
    proofVal: string | null;
    onProofChange: (v: string | null) => void;
  }) => (
    <div className="space-y-3">
      {/* 4 אריחים עם אייקונים */}
      <div className="grid grid-cols-4 gap-1.5">
        {(
          [
            { key: 'bit', label: 'ביט', Icon: Wallet },
            { key: 'paybox', label: 'פייבוקס', Icon: Smartphone },
            { key: 'transfer', label: 'העברה', Icon: Building2 },
            { key: 'other', label: 'אחר', Icon: MoreHorizontal },
          ] as const
        ).map(({ key, label, Icon }) => {
          const active = opts.method === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => opts.onMethodChange(key)}
              className={`py-2.5 px-1 rounded-2xl border-2 flex flex-col items-center justify-center gap-1 text-[11px] font-extrabold transition-all ${
                active
                  ? 'border-[#C85A17] bg-[#FFF7ED] text-[#8A330B] shadow-sm'
                  : 'border-[#E8D5BE] bg-[#FAF6F0] text-slate-600'
              }`}
            >
              <Icon className="w-4 h-4" />
              <span>{label}</span>
            </button>
          );
        })}
      </div>

      {/* פרטי אפליקציה / העתקה לביט ופייבוקס */}
      {(opts.method === 'bit' || opts.method === 'paybox') && (
        <div className="rounded-2xl bg-sky-50 border border-sky-200 p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div>
              <div className="text-[11px] font-bold text-sky-900">מספר להעברה:</div>
              <div className="font-black text-sm text-slate-900 tabular-nums" dir="ltr">
                {paymentPhoneDisplay}
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleCopyPaymentPhone()}
              className={`px-3 py-1.5 rounded-xl text-xs font-extrabold inline-flex items-center gap-1 border transition-colors ${
                copiedPhone
                  ? 'bg-emerald-600 text-white border-emerald-600'
                  : 'bg-white text-slate-800 border-sky-300 hover:bg-sky-100'
              }`}
            >
              {copiedPhone ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedPhone ? 'הועתק ✓' : 'העתק מספר'}</span>
            </button>
          </div>
          <button
            type="button"
            onClick={() => void handleOpenPayApp(opts.method as 'bit' | 'paybox')}
            className={`w-full py-2.5 px-3 rounded-xl text-white text-xs font-black flex items-center justify-center gap-1.5 shadow-sm ${
              opts.method === 'bit' ? 'bg-[#0099A8] hover:bg-[#00828F]' : 'bg-[#4338CA] hover:bg-[#3730A3]'
            }`}
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>
              {opts.method === 'bit' ? 'פתח אפליקציית Bit (ומעתיק מספר)' : 'פתח אפליקציית PayBox (ומעתיק מספר)'}
            </span>
          </button>
        </div>
      )}

      {/* העברה בנקאית / אחר — ללא המצאת פרטי בנק */}
      {(opts.method === 'transfer' || opts.method === 'other') && (
        <div className="rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] p-3 space-y-2 text-xs">
          <div className="font-bold text-slate-700 leading-snug">
            {opts.method === 'transfer'
              ? 'לפרטי חשבון להעברה בנקאית ניתן לפנות לאליה בוואטסאפ, ולאחר ההעברה לצרף כאן מספר וצילום אסמכתא.'
              : 'ציין בקצרה כיצד בוצע התשלום וצרף אסמכתא במידת הצורך.'}
          </div>
          <input
            type="text"
            value={opts.noteValue}
            onChange={(e) => opts.onNoteChange(e.target.value)}
            placeholder="הערת תשלום קצרה (אופציונלי)..."
            className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs"
          />
        </div>
      )}

      {/* מספר אסמכתא + צילום אסמכתא באותו מסך */}
      <div className="space-y-2">
        <input
          type="text"
          value={opts.refValue}
          onChange={(e) => opts.onRefChange(e.target.value)}
          placeholder="מספר אסמכתא (אופציונלי)"
          className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-xs font-bold"
        />
        <PaymentProofUpload compact proofImage={opts.proofVal} onChangeProofImage={opts.onProofChange} />
      </div>
    </div>
  );

  return (
    <div dir="rtl" className="min-h-screen bg-[#FAF6F0] pb-32">
      {/* סרגל ניווט עליון דביק (מתחת לבאנר "צופה כ:" כשקיים) */}
      <header
        className={`sticky ${
          impersonatedUser ? 'top-[41px]' : 'top-0'
        } z-30 bg-white/95 backdrop-blur border-b border-[#E8D5BE] shadow-sm`}
      >
        <div className="max-w-3xl mx-auto px-3 pt-2 pb-2 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="w-7 h-7 rounded-xl bg-[#C85A17] text-white flex items-center justify-center font-black text-sm shrink-0">
                🫓
              </span>
              <div className="min-w-0 flex items-center gap-1.5">
                <span className="font-extrabold text-sm text-slate-900 truncate">
                  היי {user?.name || 'לקוח יקר'}
                </span>
                <span className="text-[11px] text-slate-400 hidden sm:inline">· דוכן תימני לשישי</span>
              </div>
            </div>
            {cartTotalUnits > 0 && activeTab !== 'new_order' && (
              <button
                type="button"
                onClick={() => {
                  setCartStep('cart');
                  setCartDrawerOpen(true);
                }}
                className="px-2.5 py-1 rounded-xl bg-[#C85A17] text-white text-xs font-extrabold inline-flex items-center gap-1 shrink-0 shadow-sm"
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
                  className={`py-1.5 px-1 rounded-xl text-[11px] font-extrabold flex flex-col sm:flex-row items-center justify-center gap-0.5 sm:gap-1 transition-all ${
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

      <main className="max-w-3xl mx-auto px-3 py-3 space-y-3">
        {/* ================= טאב 1: הזמנה חדשה ================= */}
        {activeTab === 'new_order' && (
          <>
            {/* כותרת שישי הקרוב כברירת מחדל + שישי אחר + שחזור הזמנה אחרונה */}
            <section className="rounded-2xl bg-white border border-[#E8D5BE] p-3 shadow-sm space-y-2">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <div className="inline-flex items-center gap-1.5 text-sm font-black text-slate-900">
                    <Calendar className="w-4 h-4 text-[#C85A17]" />
                    <span>
                      {fridayDate === upcomingFriday
                        ? `הזמנה לשישי הקרוב · ${formatDDMM(fridayDate)}`
                        : `הזמנה ליום שישי · ${formatDDMM(fridayDate)}`}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500">{formatFridayLabel(fridayDate)}</div>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {fridayDate !== upcomingFriday && (
                    <button
                      type="button"
                      onClick={() => {
                        setFridayDate(upcomingFriday);
                        setShowOtherFridayPicker(false);
                      }}
                      className="px-2.5 py-1 rounded-xl bg-amber-100 border border-amber-300 text-amber-950 text-[11px] font-extrabold"
                    >
                      חזור לשישי הקרוב
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowOtherFridayPicker((v) => !v)}
                    className="px-2.5 py-1 rounded-xl bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] text-slate-700 text-[11px] font-extrabold inline-flex items-center gap-1"
                  >
                    <span>📅</span>
                    <span>שישי אחר</span>
                  </button>
                </div>
              </div>

              {showOtherFridayPicker && (
                <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 pt-1.5 border-t border-[#F3EAE0]">
                  {fridayOptions.map((fIso, idx) => (
                    <button
                      key={fIso}
                      type="button"
                      onClick={() => {
                        setFridayDate(fIso);
                        setShowOtherFridayPicker(false);
                      }}
                      className={`px-3 py-1 rounded-xl text-xs font-extrabold whitespace-nowrap border transition-colors ${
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
                <div className="pt-1.5 border-t border-[#F3EAE0] flex items-center justify-between gap-2">
                  <span className="text-[11px] text-slate-500 truncate">
                    הזמנה אחרונה: {lastReorderableOrder.items.length} פריטים ({formatILS(lastReorderableOrder.total_amount)})
                  </span>
                  <button
                    type="button"
                    onClick={handleQuickReorder}
                    className="px-2.5 py-1 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 text-[11px] font-extrabold inline-flex items-center gap-1 shrink-0"
                  >
                    <RotateCcw className="w-3 h-3" />
                    <span>⚡ שחזר הזמנה</span>
                  </button>
                </div>
              )}
            </section>

            {/* סינון קטגוריות + מתג תצוגה */}
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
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
                  title="רשימה קומפקטית"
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
              /* קרוסלה קומפקטית (~2.5-3 כרטיסים) — לחיצה או החלקה למעלה מוסיפות מיד לסל */
              <div className="space-y-2">
                {/* באנר הנחיה ברור בשורה מאוזנת ללא שבירה מוזרה */}
                <div className="px-3 py-2 rounded-2xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-extrabold flex items-center justify-between gap-2">
                  <span className="leading-snug">👆 לחיצה על התמונה או החלקה למעלה מכניסה מיד לסל!</span>
                  <span className="text-[11px] text-amber-800 whitespace-nowrap tabular-nums shrink-0">
                    {visibleGroups.length} מוצרים
                  </span>
                </div>

                <div
                  ref={carouselRef}
                  onScroll={handleCarouselScroll}
                  className="flex gap-2.5 overflow-x-auto snap-x snap-mandatory pb-2 -mx-3 px-3"
                  style={{ scrollbarWidth: 'none' }}
                >
                  {visibleGroups.map((g) => {
                    const activeVar = getActiveVariant(g);
                    const qty = getStepperQty(g.key);
                    const inCartQty = g.variants.reduce((s, v) => s + (cart[v.product.id] || 0), 0);
                    const isRecentlyAdded = Boolean(recentlyAddedGroups[g.key]);
                    const liftY = swipeUpOffsetByGroup[g.key] || 0;

                    const triggerDirectAdd = () => {
                      addToCart(activeVar.product.id, qty, `${g.title} (${activeVar.label})`, g.key);
                    };

                    return (
                      <div
                        key={g.key}
                        style={{
                          transform: liftY ? `translateY(-${liftY}px)` : undefined,
                          transition: liftY ? 'none' : 'transform 200ms ease, border-color 200ms ease',
                        }}
                        onTouchStart={(e) => {
                          const t = e.touches[0];
                          swipedUpRef.current = false;
                          swipeStartRef.current = { x: t.clientX, y: t.clientY, groupKey: g.key };
                        }}
                        onTouchMove={(e) => {
                          const st = swipeStartRef.current;
                          if (!st || st.groupKey !== g.key) return;
                          const dy = st.y - e.touches[0].clientY;
                          const dx = Math.abs(st.x - e.touches[0].clientX);
                          if (dy > 12 && dy > dx * 1.3) {
                            setSwipeUpOffsetByGroup((prev) => ({ ...prev, [g.key]: Math.min(48, dy * 0.55) }));
                          }
                        }}
                        onTouchEnd={() => {
                          const lift = swipeUpOffsetByGroup[g.key] || 0;
                          if (lift >= 24) {
                            swipedUpRef.current = true;
                            triggerDirectAdd();
                          }
                          setSwipeUpOffsetByGroup((prev) => ({ ...prev, [g.key]: 0 }));
                          swipeStartRef.current = null;
                        }}
                        onClick={() => {
                          if (swipedUpRef.current) {
                            swipedUpRef.current = false;
                            return;
                          }
                          triggerDirectAdd();
                        }}
                        className={`snap-start shrink-0 w-[39vw] min-w-[138px] max-w-[164px] rounded-2xl bg-white border-2 shadow-sm overflow-hidden flex flex-col justify-between cursor-pointer select-none active:scale-[0.97] ${
                          isRecentlyAdded
                            ? 'border-emerald-500 ring-2 ring-emerald-200 bg-emerald-50/20'
                            : inCartQty > 0
                            ? 'border-emerald-300'
                            : 'border-[#E8D5BE]'
                        }`}
                      >
                        {/* תמונה נקייה ללא חפיפות — תגית אחת קטנה בפינה */}
                        <div className="relative w-full h-24 bg-[#FFF7ED] overflow-hidden">
                          <img src={g.imageUrl} alt={g.title} className="w-full h-full object-cover" />
                          {isRecentlyAdded ? (
                            <span className="absolute top-1.5 right-1.5 px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-black shadow">
                              נוסף ✓ · בסל: {inCartQty}
                            </span>
                          ) : inCartQty > 0 ? (
                            <span className="absolute top-1.5 right-1.5 px-2 py-0.5 rounded-full bg-emerald-600/95 text-white text-[10px] font-black shadow">
                              בסל: {inCartQty}
                            </span>
                          ) : (
                            <span
                              className="absolute top-1.5 left-1.5 w-6 h-6 rounded-full bg-black/45 text-white flex items-center justify-center backdrop-blur-sm"
                              title="לחץ או החלק למעלה לסל"
                            >
                              <ArrowUp className="w-3.5 h-3.5" />
                            </span>
                          )}
                        </div>

                        <div className="p-2 space-y-1.5 flex-1 flex flex-col justify-between">
                          <div className="flex items-start justify-between gap-1">
                            <span className="font-black text-xs text-slate-900 leading-tight line-clamp-2">
                              {g.title}
                            </span>
                            <span className="font-black text-xs text-[#C85A17] tabular-nums shrink-0">
                              {formatILS(activeVar.unitPrice)}
                            </span>
                          </div>

                          {/* בורר וריאנטים קומפקטי (אם יש יותר מ-1) */}
                          {g.variants.length > 1 && (
                            <div
                              className="flex items-center gap-1 flex-wrap"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {g.variants.map((v, vIdx) => {
                                const isSel = (selectedVariantByGroup[g.key] ?? 0) === vIdx;
                                return (
                                  <button
                                    key={v.product.id}
                                    type="button"
                                    onClick={() =>
                                      setSelectedVariantByGroup((prev) => ({ ...prev, [g.key]: vIdx }))
                                    }
                                    className={`px-1.5 py-0.5 rounded-lg text-[10px] font-extrabold border transition-all ${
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

                          {/* כמות קומפקטית בלבד — בלי כפתור כתום ענק */}
                          <div
                            className="flex items-center justify-between gap-1 pt-0.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="flex items-center rounded-lg border border-[#E8D5BE] bg-[#FAF6F0]">
                              <button
                                type="button"
                                onClick={() =>
                                  setStepperQtyByGroup((prev) => ({
                                    ...prev,
                                    [g.key]: Math.max(1, (prev[g.key] ?? 1) - 1),
                                  }))
                                }
                                className="p-1 text-slate-700 hover:bg-white rounded-r-lg"
                                aria-label="הפחת כמות"
                              >
                                <Minus className="w-3 h-3" />
                              </button>
                              <span className="w-5 text-center text-[11px] font-black tabular-nums">{qty}</span>
                              <button
                                type="button"
                                onClick={() =>
                                  setStepperQtyByGroup((prev) => ({
                                    ...prev,
                                    [g.key]: (prev[g.key] ?? 1) + 1,
                                  }))
                                }
                                className="p-1 text-slate-700 hover:bg-white rounded-l-lg"
                                aria-label="הוסף כמות"
                              >
                                <Plus className="w-3 h-3" />
                              </button>
                            </div>
                            <button
                              type="button"
                              onClick={triggerDirectAdd}
                              className="px-2 py-1 rounded-lg bg-[#FFF7ED] hover:bg-[#C85A17] hover:text-white border border-[#F3C59B] text-[#9A3412] text-[10px] font-black transition-colors"
                            >
                              + לסל
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* סרגל התקדמות תחתון צבעוני וגמיש */}
                {visibleGroups.length > 2 && (
                  <div className="px-1 space-y-1">
                    <div className="h-2 w-full rounded-full bg-[#EFE3D2] overflow-hidden">
                      <div
                        className="h-full rounded-full bg-gradient-to-l from-[#C85A17] via-amber-500 to-emerald-500 transition-all duration-150"
                        style={{ width: `${Math.max(18, Math.round(18 + carouselProgress * 82))}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 tabular-nums">
                      <span>
                        {remainingProductsInCarousel > 0
                          ? `עוד ${remainingProductsInCarousel} מוצרים בהמשך הקרוסלה ←`
                          : 'הגעת לסוף הקטגוריה ✓'}
                      </span>
                      <span>{Math.round(carouselProgress * 100)}%</span>
                    </div>
                  </div>
                )}
              </div>
            ) : (
              /* תצוגת רשימה קומפקטית — לחיצה על התמונה מוסיפה מיד לסל */
              <div className="space-y-2">
                {visibleGroups.map((g) => {
                  const activeVar = getActiveVariant(g);
                  const currentInCart = cart[activeVar.product.id] || 0;
                  const isRecentlyAdded = Boolean(recentlyAddedGroups[g.key]);
                  return (
                    <div
                      key={g.key}
                      className={`rounded-2xl bg-white border p-2.5 flex items-center gap-2.5 shadow-sm transition-colors ${
                        isRecentlyAdded ? 'border-emerald-500 bg-emerald-50/30' : 'border-[#E8D5BE]'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() =>
                          addToCart(activeVar.product.id, 1, `${g.title} (${activeVar.label})`, g.key)
                        }
                        className="w-14 h-14 rounded-xl overflow-hidden shrink-0 border border-[#F1E6D8]"
                        title="לחץ להוספה לסל"
                      >
                        <img src={g.imageUrl} alt={g.title} className="w-full h-full object-cover" />
                      </button>
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-extrabold text-sm text-slate-900 truncate">{g.title}</span>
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
                          <div className="flex items-center rounded-xl border border-emerald-500 bg-emerald-50">
                            <button
                              type="button"
                              onClick={() => updateCartQty(activeVar.product.id, -1)}
                              className="p-1.5 text-emerald-900"
                            >
                              <Minus className="w-3.5 h-3.5" />
                            </button>
                            <span className="w-6 text-center text-xs font-black tabular-nums">{currentInCart}</span>
                            <button
                              type="button"
                              onClick={() =>
                                addToCart(activeVar.product.id, 1, `${g.title} (${activeVar.label})`, g.key)
                              }
                              className="p-1.5 text-emerald-900"
                            >
                              <Plus className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() =>
                              addToCart(activeVar.product.id, 1, `${g.title} (${activeVar.label})`, g.key)
                            }
                            className="px-3 py-1.5 rounded-xl bg-[#C85A17] hover:bg-[#A64810] text-white text-xs font-extrabold"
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

            {/* סיכום פריטים חי (צ'יפים קומפקטיים) מתחת לקרוסלה ומעל בר הסל התחתון */}
            {cartItems.length > 0 && (
              <section className="rounded-2xl bg-white border border-emerald-200 p-3 shadow-sm space-y-2">
                <div className="flex items-center justify-between text-xs font-extrabold text-slate-800 tabular-nums">
                  <span>🛒 בסל כרגע ({cartTotalUnits} יח׳)</span>
                  <span className="text-emerald-700 font-black">סכום ביניים: {formatILS(cartTotalAmount)}</span>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {cartItems.map((it) => (
                    <div
                      key={it.product_id}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-[11px] font-extrabold text-emerald-950 tabular-nums"
                    >
                      <span>
                        {it.quantity}× {it.name} · {formatILS(it.lineTotal)}
                      </span>
                      <button
                        type="button"
                        onClick={() => updateCartQty(it.product_id, -1)}
                        className="w-4 h-4 rounded-full bg-white border border-emerald-300 text-emerald-800 hover:bg-red-50 hover:text-red-600 flex items-center justify-center"
                        title="הפחת יחידה"
                      >
                        <Minus className="w-2.5 h-2.5" />
                      </button>
                    </div>
                  ))}
                </div>
              </section>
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
                const missingWhatsApp = !isInactive && !o.whatsapp_sent_at;
                const refDisplay = payBadge.pendingTx?.payment_reference || payBadge.pendingTx?.reference || o.payment_reference || '';
                const waUrl = buildSellerWhatsAppLink({
                  orderId: o.id,
                  friday: o.friday_date,
                  total: o.total_amount,
                  items: (o.items || []).map((it) => ({ name: it.product_name, quantity: it.quantity })),
                  orderNotes: o.notes,
                  paymentLine: payBadge.label,
                  reference: refDisplay || undefined,
                  hasProof: Boolean(payBadge.pendingTx?.payment_proof_image || o.payment_proof_image),
                });
                return (
                  <div
                    key={o.id}
                    className={`rounded-3xl bg-white border p-4 shadow-sm space-y-3 ${
                      isInactive
                        ? 'border-slate-200 opacity-65'
                        : missingWhatsApp
                        ? 'border-amber-400 ring-1 ring-amber-200'
                        : 'border-[#E8D5BE]'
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
                          {missingWhatsApp ? (
                            <span className="px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-950 text-[11px] font-extrabold inline-flex items-center gap-1">
                              <AlertCircle className="w-3 h-3" />
                              <span>ממתינה לשליחה בוואטסאפ</span>
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-800 text-[11px] font-extrabold">
                              {o.status === 'pending' || o.status === 'awaiting_approval'
                                ? 'ממתינה לאישור מוכר'
                                : ORDER_STATUS_LABELS[o.status] || o.status}
                            </span>
                          )}
                        </div>
                        {!isInactive && (
                          <div className="mt-1.5 flex items-center gap-1.5 flex-wrap">
                            <span
                              className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full border text-[11px] font-extrabold ${payBadge.pillCls}`}
                            >
                              <span className={`w-2 h-2 rounded-full ${payBadge.dotCls}`} />
                              <span>{payBadge.label}</span>
                            </span>
                            {refDisplay && (
                              <span className="text-[11px] font-bold text-slate-600">אסמכתא: {refDisplay}</span>
                            )}
                            <PaymentProofViewerButton
                              proofImage={payBadge.pendingTx?.payment_proof_image || o.payment_proof_image}
                              reference={refDisplay || undefined}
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
                        {missingWhatsApp && (
                          <button
                            type="button"
                            onClick={() => void handleConfirmWhatsAppSend(o.id, waUrl, false)}
                            className="w-full py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black inline-flex items-center justify-center gap-1.5 shadow-sm"
                          >
                            <MessageCircle className="w-4 h-4" />
                            <span>שלח למוכר בוואטסאפ להשלמת ההזמנה</span>
                          </button>
                        )}
                        {payBadge.state !== 'paid' && (
                          <button
                            type="button"
                            onClick={() => {
                              setProofTargetOrder({
                                id: o.id,
                                amount: Math.max(0, o.total_amount - payBadge.paid),
                                friday_date: o.friday_date,
                                existingImage: payBadge.pendingTx?.payment_proof_image || o.payment_proof_image,
                                existingRef: refDisplay,
                              });
                              setProofImage(payBadge.pendingTx?.payment_proof_image || o.payment_proof_image || null);
                              setProofRefInput(refDisplay);
                              setProofNoteInput('');
                              setProofError('');
                            }}
                            className="flex-1 min-w-[160px] py-2 px-3 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
                          >
                            <Upload className="w-3.5 h-3.5" />
                            <span>
                              {payBadge.state === 'pending'
                                ? 'עדכן אסמכתא / אמצעי תשלום'
                                : 'תשלום מראש / העלאת אסמכתא'}
                            </span>
                          </button>
                        )}
                        {!missingWhatsApp && (
                          <button
                            type="button"
                            onClick={() => void handleConfirmWhatsAppSend(o.id, waUrl, false)}
                            className="py-2 px-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-xs font-extrabold inline-flex items-center gap-1.5"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            <span>שלח למוכר בוואטסאפ</span>
                          </button>
                        )}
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
              <button
                type="button"
                onClick={() => void handleCopyPaymentPhone()}
                className="px-3 py-1.5 rounded-xl bg-white border border-sky-300 text-sky-900 font-extrabold text-xs inline-flex items-center gap-1"
              >
                {copiedPhone ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedPhone ? 'הועתק ✓' : 'העתק מספר'}</span>
              </button>
            </div>

            {paymentsSummary.unpaidOrders.length > 0 && (
              <div className="rounded-3xl bg-white border border-[#E8D5BE] p-4 space-y-2.5">
                <h3 className="font-black text-sm text-slate-900">הזמנות פתוחות / ממתינות לאישור</h3>
                <div className="divide-y divide-[#F3EAE0]">
                  {paymentsSummary.unpaidOrders.map((o) => {
                    const badge = getOrderPaymentBadge(o);
                    const openAmt = Math.max(0, o.total_amount - badge.paid);
                    const refVal = badge.pendingTx?.payment_reference || badge.pendingTx?.reference || o.payment_reference || '';
                    return (
                      <div key={o.id} className="py-2.5 flex items-center justify-between gap-2 text-xs">
                        <div>
                          <div className="font-extrabold text-slate-900">
                            {formatOrderCode(o.id)} · שישי {formatDDMM(o.friday_date)}
                          </div>
                          <div className="flex items-center gap-1.5 mt-0.5 flex-wrap">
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
                              existingRef: refVal,
                            });
                            setProofImage(badge.pendingTx?.payment_proof_image || o.payment_proof_image || null);
                            setProofRefInput(refVal);
                            setProofNoteInput('');
                            setProofError('');
                          }}
                          className="px-3 py-1.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-extrabold shrink-0"
                        >
                          {badge.state === 'pending' ? 'עדכן אסמכתא' : 'שלם / העלה אסמכתא'}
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
                            <PaymentProofViewerButton
                              proofImage={t.payment_proof_image}
                              reference={t.payment_reference || t.reference}
                            />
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
                setCartStep('cart');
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

      {/* ================= שלב 1 + שלב 2: מגירת סל -> תשלום מראש ================= */}
      <BottomSheet
        open={cartDrawerOpen}
        onClose={() => {
          setCartDrawerOpen(false);
          setCartStep('cart');
        }}
        title={
          cartStep === 'prepay'
            ? `תשלום מראש — ${formatILS(cartTotalAmount)}`
            : `סל ההזמנה — שישי ${formatDDMM(fridayDate)}`
        }
        subtitle={`${cartTotalUnits} פריטים · סה״כ ${formatILS(cartTotalAmount)}`}
        maxWidthClass="md:max-w-md"
      >
        <div className="space-y-4">
          {cartItems.length === 0 ? (
            <div className="py-8 text-center text-sm text-slate-400 font-bold">הסל ריק</div>
          ) : cartStep === 'cart' ? (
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

              {submitError && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs font-extrabold">
                  {submitError}
                </div>
              )}

              <div className="space-y-2">
                <div className="text-xs font-extrabold text-slate-700">איך תרצה לשלם?</div>
                <div className="grid grid-cols-1 gap-2">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => {
                      setSubmitError('');
                      setCartStep('prepay');
                    }}
                    className="w-full py-3.5 px-4 rounded-2xl bg-[#C85A17] hover:bg-[#A64810] text-white font-black text-sm shadow-sm flex items-center justify-center gap-2"
                  >
                    <CreditCard className="w-4 h-4" />
                    <span>תשלום כעת (תשלום מראש)</span>
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void createOrderAndProceedToWhatsApp('pickup')}
                    className="w-full py-3 px-4 rounded-2xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-extrabold text-sm flex items-center justify-center gap-2"
                  >
                    <Banknote className="w-4 h-4" />
                    <span>{submitting ? 'מכין הזמנה...' : 'תשלום באיסוף (בדוכן)'}</span>
                  </button>
                </div>
              </div>
            </>
          ) : (
            /* שלב 2: מסך תשלום מראש (אחד, מסודר) */
            <>
              <button
                type="button"
                onClick={() => setCartStep('cart')}
                className="text-xs font-extrabold text-slate-600 hover:text-slate-900 inline-flex items-center gap-1"
              >
                <span>→ חזרה לסל</span>
              </button>

              {renderPrepayPanel({
                method: prepayMethod,
                onMethodChange: setPrepayMethod,
                refValue: prepayRef,
                onRefChange: setPrepayRef,
                noteValue: prepayNote,
                onNoteChange: setPrepayNote,
                proofVal: prepayProofImg,
                onProofChange: setPrepayProofImg,
              })}

              {submitError && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs font-extrabold">
                  {submitError}
                </div>
              )}

              <button
                type="button"
                disabled={submitting}
                onClick={() => void createOrderAndProceedToWhatsApp('prepay')}
                className="w-full py-3.5 rounded-2xl bg-[#1E242B] hover:bg-slate-800 disabled:opacity-50 text-white font-black text-sm shadow-md"
              >
                {submitting ? 'מכין הזמנה...' : 'המשך לשליחת ההזמנה'}
              </button>
            </>
          )}
        </div>
      </BottomSheet>

      {/* ================= שלב 3: חובת שליחה בוואטסאפ -> אישור רק לאחר לחיצה ================= */}
      <BottomSheet
        open={Boolean(handoffOrder)}
        onClose={() => setHandoffOrder(null)}
        title={
          handoffOrder?.whatsappSent
            ? `הזמנה ${formatOrderCode(handoffOrder.id)} נשלחה!`
            : 'כמעט סיימנו — שלח למוכר בוואטסאפ כדי להשלים את ההזמנה'
        }
        subtitle={
          handoffOrder
            ? `הזמנה ${formatOrderCode(handoffOrder.id)} · שישי ${formatDDMM(handoffOrder.friday_date)} · ${formatILS(
                handoffOrder.total_amount
              )}`
            : undefined
        }
        maxWidthClass="md:max-w-md"
      >
        {handoffOrder && (
          <div className="space-y-4">
            {!handoffOrder.whatsappSent ? (
              <>
                <div className="rounded-2xl bg-amber-50 border border-amber-300 p-3.5 space-y-1.5 text-xs text-amber-950">
                  <div className="font-black text-sm flex items-center gap-1.5">
                    <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                    <span>ההזמנה נקלטת אצל המוכר רק לאחר השליחה בוואטסאפ</span>
                  </div>
                  <div>
                    שיטת תשלום: <strong>{handoffOrder.paymentMethodLabel}</strong>
                  </div>
                  {handoffOrder.paymentReference && (
                    <div>
                      מספר אסמכתא: <strong>{handoffOrder.paymentReference}</strong>
                    </div>
                  )}
                  {handoffOrder.hasProofImage && <div className="text-sky-800 font-bold">📎 צילום אסמכתא צורף</div>}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    const waUrl = buildSellerWhatsAppLink({
                      orderId: handoffOrder.id,
                      friday: handoffOrder.friday_date,
                      total: handoffOrder.total_amount,
                      items: handoffOrder.items,
                      orderNotes: handoffOrder.notes,
                      paymentLine: handoffOrder.paymentMethodLabel,
                      reference: handoffOrder.paymentReference || undefined,
                      hasProof: handoffOrder.hasProofImage,
                    });
                    void handleConfirmWhatsAppSend(handoffOrder.id, waUrl, true);
                  }}
                  className="w-full py-4 px-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-black text-base shadow-lg flex items-center justify-center gap-2"
                >
                  <MessageCircle className="w-5 h-5" />
                  <span>שלח למוכר בוואטסאפ</span>
                </button>
              </>
            ) : (
              <>
                <div className="rounded-2xl bg-emerald-50 border border-emerald-200 p-4 space-y-2 text-center">
                  <CheckCircle2 className="w-10 h-10 text-emerald-600 mx-auto" />
                  <div className="font-black text-base text-emerald-950">
                    הזמנה {formatOrderCode(handoffOrder.id)} נשלחה!
                  </div>
                  <div className="flex items-center justify-center gap-1.5 flex-wrap">
                    <span className="px-2.5 py-1 rounded-full bg-white border border-emerald-300 text-emerald-900 text-xs font-extrabold">
                      ⏳ ההזמנה ממתינה לאישור מוכר
                    </span>
                    {handoffOrder.hasPendingPayment && (
                      <span className="px-2.5 py-1 rounded-full bg-sky-100 border border-sky-300 text-sky-900 text-xs font-extrabold">
                        ממתין לאישור תשלום
                      </span>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setHandoffOrder(null);
                      setActiveTab('my_orders');
                    }}
                    className="py-3 px-3 rounded-2xl bg-[#1E242B] text-white text-xs font-black"
                  >
                    ההזמנות שלי
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setHandoffOrder(null);
                      setActiveTab('new_order');
                    }}
                    className="py-3 px-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] text-slate-800 text-xs font-black"
                  >
                    הזמנה חדשה
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </BottomSheet>

      {/* ================= מודאל תשלום מראש / עדכון אסמכתא להזמנה קיימת ================= */}
      <BottomSheet
        open={Boolean(proofTargetOrder)}
        onClose={() => setProofTargetOrder(null)}
        title={proofTargetOrder ? `תשלום ואסמכתא — ${formatOrderCode(proofTargetOrder.id)}` : ''}
        subtitle={proofTargetOrder ? `סכום לתשלום: ${formatILS(proofTargetOrder.amount)}` : undefined}
        maxWidthClass="md:max-w-md"
      >
        {proofTargetOrder && (
          <div className="space-y-3.5">
            {renderPrepayPanel({
              method: proofMethod,
              onMethodChange: setProofMethod,
              refValue: proofRefInput,
              onRefChange: setProofRefInput,
              noteValue: proofNoteInput,
              onNoteChange: setProofNoteInput,
              proofVal: proofImage,
              onProofChange: (img) => {
                setProofImage(img);
                setProofError('');
              },
            })}

            {proofError && (
              <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-800 text-xs font-extrabold">
                {proofError}
              </div>
            )}

            <button
              type="button"
              disabled={proofUploading || (!proofImage && !proofRefInput.trim())}
              onClick={() => void handleUploadProofForExisting()}
              className="w-full py-3 rounded-2xl bg-sky-600 hover:bg-sky-700 disabled:opacity-50 text-white text-sm font-black flex items-center justify-center gap-2"
            >
              <Clock className="w-4 h-4" />
              <span>{proofUploading ? 'שומר...' : 'שמור אסמכתא לאישור מנהל'}</span>
            </button>
          </div>
        )}
      </BottomSheet>
    </div>
  );
}
