import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Banknote,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  CreditCard,
  ExternalLink,
  LogOut,
  MessageCircle,
  Minus,
  MoreHorizontal,
  Package,
  Pencil,
  Plus,
  RotateCcw,
  ShoppingBag,
  Smartphone,
  Trash2,
  Upload,
  User as UserIcon,
  UserCheck,
  Wallet,
  X,
} from 'lucide-react';
import { computeUserLedger, getReversedTransactionRefs, isTransactionReversed } from '../lib/accountingEngine';
import { resolveOrderPaymentDisplay } from '../lib/orderPaymentDisplay';
import { resolveCustomerOrderStatusDisplay } from '../lib/orderProgress';
import { apiFetch } from '../lib/api';
import {
  checkCustomerNameCollisionEdge,
  fetchCustomerPortalData,
  fetchPublicCatalog,
  getOrderReceiptToken,
  getStoredPortalSessionToken,
  markOrderWhatsAppSentEdge,
  requestOrderCancelEdge,
  updateCustomerProfileEdge,
  uploadPaymentProofToEdge,
} from '../lib/publicEdgeApi';
import { useAuth } from '../context/AuthContext';
import { ORDERS_WHATSAPP_LOCAL_PHONE } from '../lib/constants';
import {
  buildSellerOrderWhatsAppUrl,
  formatCustomerCancellationLabel,
  isOrderHiddenFromCustomer,
  SELLER_WHATSAPP_MISSING_ERROR,
} from '../lib/businessConfig';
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
import {
  clearOrderDraft,
  loadOrderDraft,
  saveGuestSession,
  type GuestSession,
  type OrderDraft,
} from '../lib/guestSession';
import { canCustomerSelfCancel } from '../lib/orderCutoff';
import { isAtOrAfterThursdayMidnightIsrael } from '../lib/israelDate';
import { buildWhatsAppShareUrl } from '../lib/whatsappFormat';
import { BottomSheet } from '../components/BottomSheet';
import { PaymentProofUpload, PaymentProofViewerButton } from '../components/PaymentProofUpload';
import { UnifiedOrderFlow } from '../components/UnifiedOrderFlow';
import { UnifiedProductPicker } from '../components/UnifiedProductPicker';
import { APP_BRAND_NAME, APP_VERSION } from '../lib/version';
import type { BusinessSettings, Order, PaymentMethod, Product, Transaction, User } from '../types';

type PortalTab = 'new_order' | 'my_orders' | 'profile';
type PrepayChoice = 'bit' | 'paybox' | 'transfer' | 'other';
type CartDrawerStep = 'cart' | 'prepay';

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

export interface CustomerPortalProps {
  guestSession?: GuestSession | null;
  onUpdateGuestSession?: (next: GuestSession) => void;
  onClearGuestSession?: () => void;
  initialTab?: PortalTab;
}

export function CustomerPortal({
  guestSession = null,
  onUpdateGuestSession,
  onClearGuestSession,
  initialTab,
}: CustomerPortalProps = {}) {
  const { user, impersonatedUser, refreshUser, logout } = useAuth();
  // כשמועבר guestSession (קישור הלקוחות #/menu), הפורטל פועל תמיד כאורח לפי guestSession.customerId — גם אם המנהל מחובר באותו דפדפן!
  const isGuestMode = Boolean(guestSession && guestSession.customerId > 0);
  const guestCustomerId = isGuestMode && guestSession ? guestSession.customerId : 0;
  const authUserId = !isGuestMode && user ? user.id : 0;
  const [directoryCustomer, setDirectoryCustomer] = useState<{
    id: number;
    customerNumber?: number;
    name: string;
    phone: string;
    notes?: string;
  } | null>(null);
  const effectiveUser = useMemo<User | null>(() => {
    if (isGuestMode && guestCustomerId > 0) {
      return {
        id: guestCustomerId,
        customerNumber: directoryCustomer?.customerNumber,
        name: directoryCustomer?.name || '',
        phone: directoryCustomer?.phone || '',
        email: '',
        role: 'customer',
        balance: 0,
        notes: directoryCustomer?.notes || '',
      };
    }
    if (user) return user;
    return null;
  }, [isGuestMode, guestCustomerId, user, directoryCustomer]);
  const upcomingFriday = useMemo(() => getNextFridayISO(), []);
  const fridayOptions = useMemo(() => getUpcomingFridays(5), []);
  const storefrontCfg = useMemo(() => loadStorefrontConfig(), []);

  const [activeTab, setActiveTab] = useState<PortalTab>(
    initialTab || 'my_orders'
  );
  useEffect(() => {
    if ((activeTab as string) === 'payments') {
      setActiveTab('my_orders');
    }
  }, [activeTab]);
  const [products, setProducts] = useState<Product[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [bizSettings, setBizSettings] = useState<BusinessSettings | null>(null);
  const [loading, setLoading] = useState(true);

  // חלון ההזמנה והעריכה המאוחד (UnifiedOrderFlow)
  const [unifiedOrderOpen, setUnifiedOrderOpen] = useState(false);
  const [unifiedOrderMode, setUnifiedOrderMode] = useState<'create' | 'edit'>('create');
  const [unifiedEditOrder, setUnifiedEditOrder] = useState<Order | null>(null);
  const [unifiedDuplicateOrder, setUnifiedDuplicateOrder] = useState<Order | null>(null);
  const [duplicateFridayWarningOrder, setDuplicateFridayWarningOrder] = useState<Order | null>(null);
  const [unifiedResumeDraft, setUnifiedResumeDraft] = useState<OrderDraft | null>(null);
  const [savedDraft, setSavedDraft] = useState<OrderDraft | null>(null);
  const [cancellingOrderId, setCancellingOrderId] = useState<number | null>(null);

  useEffect(() => {
    if (effectiveUser?.id) {
      setSavedDraft(loadOrderDraft(effectiveUser.id));
    } else {
      setSavedDraft(null);
    }
  }, [effectiveUser?.id, unifiedOrderOpen]);

  // תפריט והזמנה חדשה
  const [fridayDate, setFridayDate] = useState<string>(upcomingFriday);
  const [showOtherFridayPicker, setShowOtherFridayPicker] = useState(false);
  const [cart, setCart] = useState<Record<number, number>>({});
  const [notes, setNotes] = useState('');
  const [toastMsg, setToastMsg] = useState('');

  // אנימציית הוספה וקפיצת סל
  const [cartBounce, setCartBounce] = useState(false);
  const [flyingBadge, setFlyingBadge] = useState<{ id: number; label: string } | null>(null);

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
    appendAdditional?: boolean;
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
  const [profileConflictError, setProfileConflictError] = useState('');

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    window.setTimeout(() => setToastMsg((prev) => (prev === msg ? '' : prev)), 3000);
  }, []);

  const loadDataInFlightRef = useRef(false);

  const loadData = useCallback(async () => {
    if (!isGuestMode && authUserId <= 0) return;
    if (isGuestMode && guestCustomerId <= 0) return;
    if (loadDataInFlightRef.current) return;
    loadDataInFlightRef.current = true;
    setLoading(true);
    try {
      if (isGuestMode && guestCustomerId > 0) {
        // שלב 4.1: קריאה ישירה ל-public-catalog + customer-portal Edge Functions בלבד (ללא fallback מקומי וללא stall_sync)
        let loadedProducts: Product[] = [];
        let loadedSettings: BusinessSettings | null = null;
        let loadedOrders: Order[] = [];
        let loadedTransactions: Transaction[] = [];
        let loadedCustomer: {
          id: number;
          customerNumber?: number;
          name: string;
          phone: string;
          notes?: string;
        } | null = null;

        const edgeCat = await fetchPublicCatalog();
        if (edgeCat && Array.isArray(edgeCat.products)) {
          loadedProducts = edgeCat.products.map((p) => ({
            id: p.id,
            name: p.name,
            customer_price: p.customer_price,
            preorder_price: p.preorder_price,
            supplier_price: p.customer_price,
            is_active: p.is_active,
            sort_order: p.sort_order ?? 0,
            image_url: p.image_url ?? undefined,
            sale_format: p.sale_format,
            base_product_id: p.base_product_id ?? undefined,
            units_per_pack: p.units_per_pack ?? undefined,
          }));
          loadedSettings = {
            business_name: edgeCat.businessPublic?.businessName || '',
            business_address: '',
            pickup_hours: edgeCat.businessPublic?.pickupHours || '08:00–13:00',
            admin_whatsapp_phone: '',
            seller_whatsapp_phone: '',
            default_delivery_fee: 0,
            whatsapp_footer: '',
          };
        }

        if (getStoredPortalSessionToken()) {
          const edgePortal = await fetchCustomerPortalData();
          if (edgePortal?.customer) {
            loadedCustomer = {
              id: edgePortal.customer.id,
              customerNumber: edgePortal.customer.customerNumber,
              name: edgePortal.customer.name,
              phone: edgePortal.customer.phone,
              notes: edgePortal.customer.notes || '',
            };
            loadedOrders = (edgePortal.orders || []) as Order[];
            loadedTransactions = (edgePortal.transactions || []) as Transaction[];
          }
        }

        setProducts(loadedProducts);
        setOrders(loadedOrders);
        setTransactions(loadedTransactions);
        if (loadedSettings) setBizSettings(loadedSettings);
        if (loadedCustomer) {
          const nextCust = loadedCustomer;
          setDirectoryCustomer((prev) =>
            prev &&
            prev.id === nextCust.id &&
            prev.customerNumber === nextCust.customerNumber &&
            prev.name === nextCust.name &&
            prev.phone === nextCust.phone &&
            (prev.notes || '') === (nextCust.notes || '')
              ? prev
              : nextCust
          );
          setProfileName(nextCust.name || '');
          setProfilePhone(nextCust.phone || '');
          setProfileNotes(nextCust.notes || '');
        }
      } else if (authUserId > 0) {
        const uidQuery = `?user_id=${encodeURIComponent(String(authUserId))}`;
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
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'שגיאה בטעינת הנתונים');
    } finally {
      loadDataInFlightRef.current = false;
      setLoading(false);
    }
  }, [isGuestMode, guestCustomerId, authUserId, showToast]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (effectiveUser) {
      setProfileName(effectiveUser.name || '');
      setProfilePhone(effectiveUser.phone || '');
      setProfileNotes(effectiveUser.notes || '');
      if (!notes && effectiveUser.notes) {
        setNotes(effectiveUser.notes);
      }
    }
  }, [effectiveUser]);

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  const setCartQtyDirect = useCallback((productId: number, nextQty: number) => {
    setCart((prev) => {
      if (nextQty <= 0) {
        const copy = { ...prev };
        delete copy[productId];
        return copy;
      }
      return { ...prev, [productId]: nextQty };
    });
  }, []);

  const addToCart = useCallback((productId: number, qty: number, label: string) => {
    if (qty <= 0) return;
    setCart((prev) => ({ ...prev, [productId]: (prev[productId] || 0) + qty }));
    setCartBounce(true);
    setFlyingBadge({ id: Date.now(), label: `+${qty} ${label}` });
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

  // שלב פעיל בפס השלבים של הזמנה חדשה
  const activeOrderStage: 1 | 2 | 3 | 4 = handoffOrder
    ? 4
    : cartDrawerOpen && cartStep === 'prepay'
    ? 3
    : cartDrawerOpen
    ? 2
    : 1;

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

  useEffect(() => {
    const onVisRecover = () => {
      if (document.visibilityState === 'visible') {
        setSubmitting(false);
        setProofUploading(false);
        setCancellingOrderId(null);
      }
    };
    document.addEventListener('visibilitychange', onVisRecover);
    return () => document.removeEventListener('visibilitychange', onVisRecover);
  }, []);

  const handleOpenPayApp = (method: 'bit' | 'paybox') => {
    void copyTextSafe(paymentPhoneClean || paymentPhoneDisplay);
    setCopiedPhone(true);
    showToast(`המספר ${paymentPhoneDisplay} הועתק! בחרו "העברה לפי נייד" והדביקו`);
    window.setTimeout(() => setCopiedPhone(false), 2500);
    try {
      window.sessionStorage.setItem(
        'fsm_portal_checkpoint_v1',
        JSON.stringify({
          customerId: effectiveUser?.id || 0,
          method,
          savedAt: Date.now(),
        })
      );
    } catch {
      // ignore
    }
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
    const reversedRefs = getReversedTransactionRefs(transactions);
    const map = new Map<number, { approved: number; pendingTx: Transaction | null; list: Transaction[] }>();
    for (const t of transactions) {
      if (t.type !== 'income') continue;
      const oid = t.order_id ? Number(t.order_id) : null;
      if (!oid) continue;
      const entry = map.get(oid) || { approved: 0, pendingTx: null, list: [] };
      entry.list.push(t);
      if (t.status === 'pending') {
        entry.pendingTx = t;
      } else if (
        t.status !== 'refunded' &&
        !isTransactionReversed(t, reversedRefs) &&
        (Number(t.amount) || 0) > 0
      ) {
        entry.approved = Math.round((entry.approved + (Number(t.amount) || 0)) * 100) / 100;
      }
      map.set(oid, entry);
    }
    return map;
  }, [transactions]);

  const getOrderPaymentBadge = (o: Order) => {
    const txInfo = txByOrderId.get(o.id);
    const disp = resolveOrderPaymentDisplay({
      order: o,
      transactions,
      pendingTx: txInfo?.pendingTx || null,
    });
    if (disp.statusKind === 'paid') {
      return {
        state: 'paid' as const,
        label: disp.fullLabel,
        dotCls: disp.dotCls,
        pillCls: disp.badgeCls,
        paid: disp.paidAmount,
        pendingTx: disp.pendingTx,
      };
    }
    if (disp.statusKind === 'pending_approval') {
      return {
        state: 'pending' as const,
        label: disp.methodLabel ? `ממתין לאישור תשלום · ${disp.methodLabel}` : 'ממתין לאישור תשלום',
        dotCls: disp.dotCls,
        pillCls: disp.badgeCls,
        paid: disp.paidAmount,
        pendingTx: disp.pendingTx,
      };
    }
    if (disp.statusKind === 'partial') {
      return {
        state: 'partial' as const,
        label: disp.fullLabel,
        dotCls: disp.dotCls,
        pillCls: disp.badgeCls,
        paid: disp.paidAmount,
        pendingTx: null,
      };
    }
    return {
      state: 'unpaid' as const,
      label: disp.fullLabel,
      dotCls: disp.dotCls,
      pillCls: disp.badgeCls,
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
    return buildSellerOrderWhatsAppUrl(bizSettings, lines) || '';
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

  const handleSendOrderToSellerWhatsApp = async (
    orderId: number,
    waUrl: string,
    fromHandoff = false
  ) => {
    if (!waUrl) {
      showToast(SELLER_WHATSAPP_MISSING_ERROR);
      return;
    }
    const nowIso = new Date().toISOString();
    // 1. עדכון state מיידי + שמירה מקומית סינכרונית לפני מעבר לאפליקציית וואטסאפ (מונע איבוד עדכון במובייל)
    setOrders((prev) =>
      prev.map((ord) =>
        ord.id === orderId
          ? {
              ...ord,
              whatsapp_sent_at: ord.whatsapp_sent_at || nowIso,
              status: ord.status === 'awaiting_approval' ? 'pending' : ord.status,
            }
          : ord
      )
    );
    if (fromHandoff) {
      setHandoffOrder((prev) => (prev && prev.id === orderId ? { ...prev, whatsappSent: true } : prev));
    }
    try {
      if (isGuestMode && guestSession) {
        const receiptTok = getOrderReceiptToken(orderId);
        await markOrderWhatsAppSentEdge(orderId, receiptTok || undefined);
      } else {
        await apiFetch(`/api/orders/${orderId}/whatsapp-sent`, { method: 'POST' });
      }
    } catch {
      // non-fatal
    }
    // 2. פתיחת וואטסאפ רק לאחר שהסטטוס כבר נשמר ב-localStorage ונשלח לסנכרון
    window.open(waUrl, '_blank', 'noopener,noreferrer');
    void loadData();
  };

  const handleConfirmWhatsAppSend = async (orderId: number, waUrl: string, fromHandoff = false) => {
    await handleSendOrderToSellerWhatsApp(orderId, waUrl, fromHandoff);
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
      if (isGuestMode && guestSession) {
        // שלב 4.1: העלאת אסמכתא אך ורק דרך customer-upload-proof Edge Function (ללא fallback מקומי)
        const receiptTok = getOrderReceiptToken(proofTargetOrder.id);
        const portalTok = getStoredPortalSessionToken();
        if (!receiptTok && !portalTok) {
          throw new Error('נדרש סשן פורטל מאומת (#/p/:token) או קישור הזמנה תקף להעלאת אסמכתא');
        }
        if (!proofImage || !proofImage.startsWith('data:')) {
          throw new Error('יש לצרף קובץ תמונת אסמכתא (JPEG/PNG/WebP) להעלאה מאובטחת');
        }
        const resBlob = await fetch(proofImage);
        const blob = await resBlob.blob();
        const mime = blob.type || 'image/jpeg';
        const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
        const proofFile = new File([blob], `proof_${proofTargetOrder.id}.${ext}`, { type: mime });
        await uploadPaymentProofToEdge(proofTargetOrder.id, proofFile, receiptTok || undefined);
      } else {
        await apiFetch(`/api/orders/${proofTargetOrder.id}/payment-proof`, {
          method: 'POST',
          body: JSON.stringify({
            payment_proof_image: proofImage || undefined,
            payment_reference: proofRefInput.trim() || undefined,
            payment_method: proofMethod,
            amount: proofTargetOrder.amount,
            notes: proofNoteInput.trim() || undefined,
            append_additional: Boolean(proofTargetOrder.appendAdditional),
          }),
        });
      }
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
    if (!effectiveUser) return;
    setSavingProfile(true);
    setProfileSavedMsg('');
    setProfileConflictError('');
    try {
      if (isGuestMode && guestSession) {
        const checkRes = await checkCustomerNameCollisionEdge(
          profileName.trim(),
          profilePhone.trim()
        );
        if (checkRes.conflict) {
          setProfileConflictError('השם הזה כבר קיים במערכת — הוסיפו שם משפחה או מספר טלפון לזיהוי');
          return;
        }
        const updRes = await updateCustomerProfileEdge({
          name: profileName.trim(),
          phone: profilePhone.trim(),
          notes: profileNotes.trim(),
        });
        const updated = saveGuestSession({
          customerId: updRes.customer.id || guestSession.customerId,
        });
        setDirectoryCustomer((prev) => ({
          id: updRes.customer.id || guestSession.customerId,
          customerNumber: updRes.customer.customerNumber ?? prev?.customerNumber,
          name: updRes.customer.name,
          phone: updRes.customer.phone,
          notes: updRes.customer.notes,
        }));
        if (updated) onUpdateGuestSession?.(updated);
      } else if (user) {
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
      }
      setProfileSavedMsg('הפרטים נשמרו בהצלחה ✓');
      showToast('הפרטים עודכנו ✓');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'שגיאה בשמירת הפרטים';
      if (msg.includes('השם הזה כבר קיים')) {
        setProfileConflictError(msg);
      } else {
        showToast(msg);
      }
    } finally {
      setSavingProfile(false);
    }
  };

  const handlePortalLogout = () => {
    clearOrderDraft();
    setSavedDraft(null);
    setUnifiedResumeDraft(null);
    if (isGuestMode) {
      setDirectoryCustomer(null);
      setOrders([]);
      setTransactions([]);
      setCart({});
      setProfileName('');
      setProfilePhone('');
      setProfileNotes('');
      onClearGuestSession?.();
      return;
    }
    void logout();
  };

  // סיכום יתרת חובה וזכות בלבד (מתוך accountingEngine.ts, ללא כרטסת תנועות!)
  const balanceSummary = useMemo(() => {
    if (!effectiveUser?.id) return { debit: 0, credit: 0, isBalanced: true };
    const ownOrders = orders.filter(
      (o) => Number(o.user_id) === Number(effectiveUser.id) && !isOrderHiddenFromCustomer(o)
    );
    const ledger = computeUserLedger({
      userId: effectiveUser.id,
      users: [effectiveUser],
      orders: ownOrders,
      products: products.map((p) => ({
        id: p.id,
        cost_price: 0,
        supplier_price: Number(p.supplier_price) || 0,
        preorder_price: Number(p.preorder_price) || 0,
        customer_price: Number(p.customer_price) || 0,
      })),
      transactions,
    });
    const bal = Math.round((Number(ledger.balance) || 0) * 100) / 100;
    const debit = bal < -0.005 ? Math.round(Math.abs(bal) * 100) / 100 : 0;
    const credit = bal > 0.005 ? Math.round(bal * 100) / 100 : 0;
    return { debit, credit, isBalanced: debit === 0 && credit === 0 };
  }, [effectiveUser, orders, products, transactions]);

  const { activeCustomerOrders, pastCustomerOrders } = useMemo(() => {
    const uid = Number(effectiveUser?.id || 0);
    const ownVisible = orders.filter(
      (o) => (!uid || Number(o.user_id) === uid) && !isOrderHiddenFromCustomer(o)
    );
    const active: Order[] = [];
    const past: Order[] = [];
    for (const o of ownVisible) {
      const isClosedStatus =
        o.status === 'delivered' || o.status === 'cancelled' || o.status === 'deleted_by_vendor';
      const isPastDate = Boolean(o.friday_date && o.friday_date < upcomingFriday);
      if (isClosedStatus || isPastDate) {
        past.push(o);
      } else {
        active.push(o);
      }
    }
    return { activeCustomerOrders: active, pastCustomerOrders: past };
  }, [orders, effectiveUser?.id, upcomingFriday]);

  // סיכום לשונית תשלומים (פנימי לתאימות קיימת בלבד — לא מוצג ככרטסת)
  const paymentsSummary = useMemo(() => {
    const reversedRefs = getReversedTransactionRefs(transactions);
    const activeOrders = orders.filter(
      (o) => !o.is_test_order && o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
    );
    const totalBilled = Math.round(activeOrders.reduce((s, o) => s + (Number(o.total_amount) || 0), 0) * 100) / 100;
    const approvedPaid =
      Math.round(
        transactions
          .filter(
            (t) =>
              t.type === 'income' &&
              t.status !== 'pending' &&
              t.status !== 'refunded' &&
              !isTransactionReversed(t, reversedRefs) &&
              (Number(t.amount) || 0) > 0
          )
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
          <a
            href={opts.method === 'bit' ? bitHref : payboxHref}
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => handleOpenPayApp(opts.method as 'bit' | 'paybox')}
            className={`w-full py-2.5 px-3 rounded-xl text-white text-xs font-black flex items-center justify-center gap-1.5 shadow-sm ${
              opts.method === 'bit' ? 'bg-[#0099A8] hover:bg-[#00828F]' : 'bg-[#4338CA] hover:bg-[#3730A3]'
            }`}
          >
            <ExternalLink className="w-3.5 h-3.5" />
            <span>
              {opts.method === 'bit' ? 'פתח אפליקציית Bit (ומעתיק מספר)' : 'פתח אפליקציית PayBox (ומעתיק מספר)'}
            </span>
          </a>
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
      {/* סרגל עליון נקי: שלום למשתמש בשורה מלאה (ללא חיתוך ב-360px) + עריכת פרטים והחלפת משתמש */}
      <header
        className={`sticky ${
          !isGuestMode && impersonatedUser ? 'top-[41px]' : 'top-0'
        } z-30 bg-[#172554] text-white shadow-sm`}
        style={{ paddingTop: 'max(0.45rem, env(safe-area-inset-top))' }}
      >
        <div className="max-w-3xl mx-auto px-3 pt-1.5 pb-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="relative inline-flex items-center justify-center w-8 h-8 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 shrink-0">
              <UserCheck className="w-4 h-4" />
              <span className="absolute -bottom-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-emerald-400 ring-2 ring-[#172554]" />
            </span>
            <div className="min-w-0 flex items-baseline gap-2 flex-wrap">
              <span className="font-black text-sm text-white">
                שלום, {effectiveUser?.name || 'אורח'}
              </span>
              {effectiveUser?.customerNumber && (
                <span className="text-[11px] font-bold text-blue-200/85 tabular-nums">
                  #{effectiveUser.customerNumber}
                </span>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setActiveTab((prev) => (prev === 'profile' ? 'my_orders' : 'profile'))}
              className={`h-8 px-2.5 rounded-xl text-[11px] font-extrabold inline-flex items-center justify-center gap-1 whitespace-nowrap border transition-colors ${
                activeTab === 'profile'
                  ? 'bg-white text-[#172554] border-white'
                  : 'bg-white/15 hover:bg-white/25 text-white border-white/20'
              }`}
            >
              <UserIcon className="w-3.5 h-3.5 shrink-0" />
              <span>עריכת פרטים</span>
            </button>
            <button
              type="button"
              onClick={handlePortalLogout}
              className="h-8 px-2.5 rounded-xl bg-white/10 hover:bg-red-500/25 border border-white/20 text-white text-[11px] font-extrabold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors"
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" />
              <span>התנתקות</span>
            </button>
          </div>
        </div>
      </header>
      <div className="bg-[#FAF6F0] border-b border-[#EFE4D6] px-3 py-1 text-center text-[11px] font-bold text-stone-500 select-none pointer-events-none">
        {APP_BRAND_NAME} · {APP_VERSION}
      </div>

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

            {loading ? (
              <div className="py-12 text-center text-sm font-bold text-slate-400">טוען תפריט טרי...</div>
            ) : (
              <div className="rounded-3xl bg-white border border-[#E8D5BE] p-6 text-center space-y-3 shadow-sm">
                <div className="w-12 h-12 rounded-2xl bg-[#FFF7ED] text-[#C85A17] flex items-center justify-center mx-auto">
                  <ShoppingBag className="w-6 h-6" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-base font-black text-slate-900">הזמנה מוקדמת ליום שישי</h3>
                  <p className="text-xs text-slate-500">
                    בחרו מוצרים מהקרוסלה, עדכנו כמויות בקלות ובחרו אמצעי תשלום (מזומן, ביט, פייבוקס או העברה).
                  </p>
                </div>
                <div className="flex flex-col sm:flex-row gap-2 justify-center pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setUnifiedOrderMode('create');
                      setUnifiedEditOrder(null);
                      setUnifiedDuplicateOrder(null);
                      setUnifiedOrderOpen(true);
                    }}
                    className="h-12 px-6 rounded-2xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-sm font-black shadow-sm"
                  >
                    התחל הזמנה חדשה
                  </button>
                  {lastReorderableOrder && (
                    <button
                      type="button"
                      onClick={() => {
                        setUnifiedOrderMode('create');
                        setUnifiedEditOrder(null);
                        setUnifiedDuplicateOrder(lastReorderableOrder);
                        setUnifiedOrderOpen(true);
                      }}
                      className="h-12 px-5 rounded-2xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      <span>שחזר הזמנה אחרונה</span>
                    </button>
                  )}
                </div>
              </div>
            )}
          </>
        )}

        {/* ================= טאב ראשי: טיוטה שמורה + יתרת חובה וזכות + הזמנה חדשה + הזמנות פעילות + הזמנות ישנות ================= */}
        {activeTab !== 'profile' && (
          <section className="space-y-4">
            {/* פס טיוטה שמורה מקומית (עבור ה-customerId הפעיל בלבד) */}
            {savedDraft && (
              <div className="rounded-2xl bg-amber-50 border border-amber-300 px-3 py-2.5 flex items-center justify-between gap-2 shadow-xs">
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-black text-amber-950 truncate">
                    יש לך הזמנה שלא נשלחה (טיוטה שמורה)
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setUnifiedOrderMode('create');
                      setUnifiedEditOrder(null);
                      setUnifiedDuplicateOrder(null);
                      setUnifiedResumeDraft(savedDraft);
                      setUnifiedOrderOpen(true);
                    }}
                    className="px-2.5 py-1.5 rounded-xl bg-[#172554] hover:bg-[#1E3A8A] text-white text-[11px] font-extrabold whitespace-nowrap"
                  >
                    המשך הזמנה
                  </button>
                  <button
                    type="button"
                    aria-label="מחק טיוטה"
                    title="מחק טיוטה"
                    onClick={() => {
                      clearOrderDraft(effectiveUser?.id);
                      setSavedDraft(null);
                      setUnifiedResumeDraft(null);
                    }}
                    className="w-7 h-7 rounded-lg bg-white hover:bg-red-50 border border-amber-200 text-slate-500 hover:text-red-600 inline-flex items-center justify-center shrink-0"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            )}

            {/* כרטיס יתרת חובה וזכות (סיכום בלבד — ללא כרטסת תנועות) */}
            <div className="rounded-3xl bg-white border border-[#E8D5BE] p-3.5 shadow-sm space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-black text-slate-800">יתרת חובה וזכות</span>
                {balanceSummary.isBalanced && (
                  <span className="px-2.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px] font-extrabold">
                    מאוזן
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div
                  className={`rounded-2xl border p-3 text-center ${
                    balanceSummary.debit > 0
                      ? 'bg-red-50/70 border-red-200'
                      : 'bg-[#FAF6F0] border-[#E8D5BE]/70'
                  }`}
                >
                  <div className="text-[11px] font-bold text-slate-600">יתרת חובה</div>
                  <div
                    dir="ltr"
                    className={`text-base font-black tabular-nums mt-0.5 ${
                      balanceSummary.debit > 0 ? 'text-red-700' : 'text-slate-800'
                    }`}
                  >
                    {formatILS(balanceSummary.debit)}
                  </div>
                </div>
                <div
                  className={`rounded-2xl border p-3 text-center ${
                    balanceSummary.credit > 0
                      ? 'bg-emerald-50/70 border-emerald-200'
                      : 'bg-[#FAF6F0] border-[#E8D5BE]/70'
                  }`}
                >
                  <div className="text-[11px] font-bold text-slate-600">יתרת זכות</div>
                  <div
                    dir="ltr"
                    className={`text-base font-black tabular-nums mt-0.5 ${
                      balanceSummary.credit > 0 ? 'text-emerald-700' : 'text-slate-800'
                    }`}
                  >
                    {formatILS(balanceSummary.credit)}
                  </div>
                </div>
              </div>
            </div>

            {/* כפתור ראשי ברור — הזמנה חדשה (עם התראת הזמנה כפולה לשישי הקרוב) */}
            <button
              type="button"
              onClick={() => {
                const existingUpcoming = activeCustomerOrders.find(
                  (o) =>
                    o.friday_date === upcomingFriday &&
                    o.status !== 'cancelled' &&
                    o.status !== 'deleted_by_vendor'
                );
                if (existingUpcoming) {
                  setDuplicateFridayWarningOrder(existingUpcoming);
                  return;
                }
                setUnifiedOrderMode('create');
                setUnifiedEditOrder(null);
                setUnifiedDuplicateOrder(null);
                setUnifiedOrderOpen(true);
              }}
              className="w-full h-12 rounded-2xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-sm font-black inline-flex items-center justify-center gap-2 shadow-sm transition-colors"
            >
              <Plus className="w-4 h-4 shrink-0" />
              <span>הזמנה חדשה</span>
            </button>

            {/* חלון 1: הזמנות פעילות */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between px-1">
                <h2 className="font-black text-sm text-slate-900 flex items-center gap-1.5">
                  <Package className="w-4 h-4 text-[#C85A17]" />
                  <span>הזמנות פעילות</span>
                </h2>
                <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-950 text-[11px] font-black tabular-nums">
                  {activeCustomerOrders.length}
                </span>
              </div>

              {activeCustomerOrders.length === 0 ? (
                <div className="rounded-2xl bg-white border border-[#E8D5BE] p-5 text-center text-xs font-bold text-slate-500">
                  אין הזמנות פעילות כרגע
                </div>
              ) : (
                activeCustomerOrders.map((o) => {
                const payBadge = getOrderPaymentBadge(o);
                const statusDisplay = resolveCustomerOrderStatusDisplay(
                  o as unknown as Order & Record<string, unknown>
                );
                const isCancelPending = statusDisplay.isCancelPending;
                const isInactive = o.status === 'cancelled' || o.status === 'deleted_by_vendor';
                const cancelLabel = formatCustomerCancellationLabel(o);
                const missingWhatsApp = statusDisplay.isMissingWhatsApp;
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
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-black text-sm text-slate-900">
                            הזמנה {formatOrderCode(o.id)}
                          </span>
                          {!isInactive && o.status !== 'delivered' && !isCancelPending && (() => {
                            const canSelfCancelNow =
                              canCustomerSelfCancel(o.friday_date) &&
                              !isAtOrAfterThursdayMidnightIsrael(o.friday_date);
                            return (
                              <div className="inline-flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  aria-label="עריכת הזמנה"
                                  title="עריכת הזמנה"
                                  onClick={() => {
                                    setUnifiedOrderMode('edit');
                                    setUnifiedEditOrder(o);
                                    setUnifiedDuplicateOrder(null);
                                    setUnifiedOrderOpen(true);
                                  }}
                                  className="w-7 h-7 rounded-lg bg-transparent hover:bg-stone-100 border border-stone-200/80 text-slate-400 hover:text-slate-600 inline-flex items-center justify-center transition-colors"
                                >
                                  <Pencil className="w-3 h-3" />
                                </button>
                                {canSelfCancelNow && (
                                <button
                                  type="button"
                                  aria-label="ביטול / מחיקת הזמנה"
                                  disabled={cancellingOrderId === o.id}
                                  title="ביטול / מחיקת הזמנה"
                                  onClick={async () => {
                                    if (!window.confirm(`לבקש ביטול עבור הזמנה ${formatOrderCode(o.id)}?`)) return;
                                    setCancellingOrderId(o.id);
                                    try {
                                      const res = isGuestMode
                                        ? await requestOrderCancelEdge(o.id, 'בוטלה על ידי הלקוח')
                                        : await apiFetch<{ ok: boolean; customer_message?: string }>(
                                            `/api/orders/${o.id}/cancel`,
                                            {
                                              method: 'POST',
                                              body: JSON.stringify({
                                                reason: 'בוטלה על ידי הלקוח',
                                              }),
                                            }
                                          );
                                      showToast(res.customer_message || 'בקשת הביטול נשלחה וממתינה לאישור המוכר.');
                                      await loadData();
                                    } catch (err) {
                                      showToast(err instanceof Error ? err.message : 'לא ניתן לבטל הזמנה זו');
                                    } finally {
                                      setCancellingOrderId(null);
                                    }
                                  }}
                                  className="w-7 h-7 rounded-lg bg-transparent hover:bg-red-50 border border-stone-200/80 text-slate-400 hover:text-red-600 inline-flex items-center justify-center transition-colors"
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                                )}
                              </div>
                            );
                          })()}
                          <span className="px-2 py-0.5 rounded-full bg-[#FAF6F0] border border-[#E8D5BE] text-[11px] font-bold text-slate-700">
                            שישי {formatDDMM(o.friday_date)}
                          </span>
                          {(() => {
                            const stDisp = resolveCustomerOrderStatusDisplay(o as unknown as Order & Record<string, unknown>);
                            if (stDisp.isCancelPending) {
                              return (
                                <span className="px-2 py-0.5 rounded-full bg-orange-100 border border-orange-300 text-orange-950 text-[11px] font-extrabold">
                                  {stDisp.label}
                                </span>
                              );
                            }
                            if (stDisp.isMissingWhatsApp) {
                              return (
                                <span className="px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-950 text-[11px] font-extrabold inline-flex items-center gap-1">
                                  <AlertCircle className="w-3 h-3" />
                                  <span>{stDisp.label}</span>
                                </span>
                              );
                            }
                            if (o.status === 'ready') {
                              return (
                                <span className="px-2.5 py-0.5 rounded-full bg-purple-600 text-white text-[11px] font-extrabold inline-flex items-center gap-1 shadow-xs">
                                  <CheckCircle2 className="w-3 h-3 shrink-0" />
                                  <span>{stDisp.label}</span>
                                </span>
                              );
                            }
                            return (
                              <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-800 text-[11px] font-extrabold">
                                {stDisp.label}
                              </span>
                            );
                          })()}
                        </div>
                        {o.status === 'cancelled' && (
                          <div className="mt-1.5 space-y-1">
                            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-red-50 border border-red-200 text-red-800 text-[11px] font-extrabold">
                              <span>{cancelLabel.headline}</span>
                              {cancelLabel.detail && <span>· {cancelLabel.detail}</span>}
                            </div>
                            <div className="text-[11px] font-bold text-slate-600">
                              מצב תשלום:{' '}
                              {o.cancellation_payment_resolution === 'credit_kept'
                                ? 'הסכום ששולם נשמר לזכותך להזמנה הבאה'
                                : o.cancellation_payment_resolution === 'refund_manual'
                                ? 'החזר בטיפול'
                                : o.cancellation_payment_resolution === 'pending_rejected'
                                ? 'דיווח תשלום ממתין בוטל'
                                : 'לא חויב'}
                            </div>
                          </div>
                        )}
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
                            onClick={() => void handleSendOrderToSellerWhatsApp(o.id, waUrl, false)}
                            className="w-full py-2.5 px-3 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-black inline-flex items-center justify-center gap-1.5 shadow-sm"
                          >
                            <MessageCircle className="w-4 h-4" />
                            <span>שלח הזמנה למוכר</span>
                          </button>
                        )}
                        {(() => {
                          const pendingDeclaredSum = Number(payBadge.pendingTx?.amount || 0);
                          const coveredOrReported = payBadge.paid + pendingDeclaredSum;
                          const deltaToPay = Math.max(0, Math.round((o.total_amount - coveredOrReported) * 100) / 100);
                          const hasUnpaidDeltaAfterEdit =
                            (payBadge.state === 'pending' || payBadge.state === 'paid') && deltaToPay > 0.01;
                          // מסתיר "שלם עכשיו" בזמן המתנה לאישור מוכר (אלא אם נוצר הפרש חדש בעקבות עריכת הזמנה)
                          if (payBadge.state === 'paid' && !hasUnpaidDeltaAfterEdit) return null;
                          if (payBadge.state === 'pending' && !hasUnpaidDeltaAfterEdit) return null;
                          return (
                            <button
                              type="button"
                              onClick={() => {
                                setProofTargetOrder({
                                  id: o.id,
                                  amount: hasUnpaidDeltaAfterEdit
                                    ? deltaToPay
                                    : Math.max(0, o.total_amount - payBadge.paid),
                                  friday_date: o.friday_date,
                                  existingImage: hasUnpaidDeltaAfterEdit
                                    ? null
                                    : payBadge.pendingTx?.payment_proof_image || o.payment_proof_image,
                                  existingRef: hasUnpaidDeltaAfterEdit ? '' : refDisplay,
                                  appendAdditional: hasUnpaidDeltaAfterEdit,
                                });
                                setProofImage(
                                  hasUnpaidDeltaAfterEdit
                                    ? null
                                    : payBadge.pendingTx?.payment_proof_image || o.payment_proof_image || null
                                );
                                setProofRefInput(hasUnpaidDeltaAfterEdit ? '' : refDisplay);
                                setProofNoteInput(hasUnpaidDeltaAfterEdit ? `הפרש לאחר עריכת הזמנה (${formatILS(deltaToPay)})` : '');
                                setProofError('');
                              }}
                              className="min-w-[118px] whitespace-nowrap mx-auto py-2 px-3 rounded-xl bg-sky-600 hover:bg-sky-700 text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5 shadow-xs"
                            >
                              <Upload className="w-3.5 h-3.5" />
                              <span>
                                {hasUnpaidDeltaAfterEdit
                                  ? `שלם הפרש (${formatILS(deltaToPay)}) · אסמכתא נוספת`
                                  : 'שלם עכשיו'}
                              </span>
                            </button>
                          );
                        })()}
                        {!missingWhatsApp && (
                          <button
                            type="button"
                            onClick={() => void handleConfirmWhatsAppSend(o.id, waUrl, false)}
                            className="py-2 px-3 rounded-xl bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-800 text-xs font-extrabold inline-flex items-center gap-1.5"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                            <span>שלח הזמנה למוכר</span>
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })
              )}
            </div>

            {/* חלון 2: הזמנות ישנות (היסטוריה לקריאה בלבד — ללא כפתורי עריכה/מחיקה פגי תוקף) */}
            <div className="space-y-2.5 pt-2">
              <div className="flex items-center justify-between px-1">
                <h2 className="font-black text-sm text-slate-700 flex items-center gap-1.5">
                  <Clock className="w-4 h-4 text-slate-500" />
                  <span>הזמנות ישנות</span>
                </h2>
                <span className="px-2 py-0.5 rounded-full bg-slate-200/80 text-slate-700 text-[11px] font-black tabular-nums">
                  {pastCustomerOrders.length}
                </span>
              </div>

              {pastCustomerOrders.length === 0 ? (
                <div className="rounded-2xl bg-white/80 border border-[#E8D5BE]/80 p-4 text-center text-xs font-bold text-slate-400">
                  אין הזמנות ישנות
                </div>
              ) : (
                pastCustomerOrders.map((o) => {
                  const statusDisplay = resolveCustomerOrderStatusDisplay(
                    o as unknown as Order & Record<string, unknown>
                  );
                  const isCancelled = o.status === 'cancelled' || o.status === 'deleted_by_vendor';
                  return (
                    <div
                      key={`past_${o.id}`}
                      className={`rounded-2xl bg-white/90 border p-3.5 space-y-2 ${
                        isCancelled ? 'border-slate-200 opacity-75' : 'border-[#E8D5BE]/80'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 flex-wrap min-w-0">
                          <span className="font-black text-xs text-slate-800">
                            הזמנה {formatOrderCode(o.id)}
                          </span>
                          <span className="px-2 py-0.5 rounded-full bg-[#FAF6F0] border border-[#E8D5BE] text-[10.5px] font-bold text-slate-600">
                            שישי {formatDDMM(o.friday_date)}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10.5px] font-extrabold ${
                              o.status === 'ready'
                                ? 'bg-purple-600 text-white shadow-xs'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {statusDisplay.label}
                          </span>
                        </div>
                        <span className="font-black text-sm text-slate-800 tabular-nums shrink-0">
                          {formatILS(o.total_amount)}
                        </span>
                      </div>
                      {(o.items || []).length > 0 && (
                        <div className="rounded-xl bg-[#FAF6F0] border border-[#F1E6D8] px-2.5 py-2 text-[11px] space-y-1">
                          {(o.items || []).map((it) => (
                            <div key={it.id} className="flex items-center justify-between gap-2 tabular-nums">
                              <span className="font-semibold text-slate-700">
                                {it.quantity}× {it.product_name}
                              </span>
                              <span className="text-slate-500">
                                {formatILS(it.unit_price_snapshot * it.quantity)}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </section>
        )}

        {/* ================= טאב עריכת פרטים ================= */}
        {activeTab === 'profile' && (
          <section className="rounded-3xl bg-white border border-[#E8D5BE] p-4 shadow-sm">
            <div className="flex items-center justify-between gap-2 mb-3">
              <h2 className="font-black text-base text-slate-900">עריכת פרטים</h2>
              <button
                type="button"
                onClick={() => setActiveTab('my_orders')}
                className="px-2.5 py-1 rounded-xl bg-[#FAF6F0] hover:bg-stone-200/70 border border-[#E8D5BE] text-slate-700 text-xs font-extrabold"
              >
                חזור להזמנות
              </button>
            </div>
            <form onSubmit={handleSaveProfile} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">שם מלא</label>
                <input
                  type="text"
                  required
                  value={profileName}
                  onChange={(e) => {
                    setProfileName(e.target.value);
                    setProfileConflictError('');
                  }}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-sm font-bold"
                />
                {profileConflictError && (
                  <div className="mt-1.5 px-2.5 py-1.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-extrabold">
                    {profileConflictError}
                  </div>
                )}
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">
                  טלפון <span className="text-slate-400 font-semibold">(לא חובה)</span>
                </label>
                <input
                  type="tel"
                  autoComplete="off"
                  dir="ltr"
                  value={profilePhone}
                  onChange={(e) => {
                    setProfilePhone(e.target.value);
                    setProfileConflictError('');
                  }}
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
      {/* התראת הזמנה כפולה לשישי הקרוב */}
      <BottomSheet
        open={Boolean(duplicateFridayWarningOrder)}
        onClose={() => setDuplicateFridayWarningOrder(null)}
        title="יש לך כבר הזמנה פעילה לשישי הקרוב"
        subtitle={
          duplicateFridayWarningOrder
            ? `הזמנה ${formatOrderCode(duplicateFridayWarningOrder.id)} · שישי ${formatDDMM(duplicateFridayWarningOrder.friday_date)} · ${formatILS(duplicateFridayWarningOrder.total_amount)}`
            : undefined
        }
        maxWidthClass="md:max-w-sm"
      >
        {duplicateFridayWarningOrder && (
          <div dir="rtl" className="space-y-3 text-xs">
            <p className="text-slate-700 font-semibold leading-relaxed">
              כבר קיימת עבורך הזמנה פעילה ליום שישי הקרוב. אפשר לערוך את ההזמנה הקיימת ולהוסיף/לשנות פריטים, או להמשיך וליצור הזמנה נוספת נפרדת.
            </p>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => {
                  const target = duplicateFridayWarningOrder;
                  setDuplicateFridayWarningOrder(null);
                  setUnifiedOrderMode('edit');
                  setUnifiedEditOrder(target);
                  setUnifiedDuplicateOrder(null);
                  setUnifiedOrderOpen(true);
                }}
                className="w-full py-3 rounded-2xl bg-[#172554] hover:bg-[#1E3A8A] text-white text-sm font-black"
              >
                ערוך הזמנה קיימת ({formatOrderCode(duplicateFridayWarningOrder.id)})
              </button>
              <button
                type="button"
                onClick={() => {
                  setDuplicateFridayWarningOrder(null);
                  setUnifiedOrderMode('create');
                  setUnifiedEditOrder(null);
                  setUnifiedDuplicateOrder(null);
                  setUnifiedOrderOpen(true);
                }}
                className="w-full py-2.5 rounded-2xl bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] text-slate-800 text-xs font-extrabold"
              >
                המשך ליצירת הזמנה חדשה בכל זאת
              </button>
            </div>
          </div>
        )}
      </BottomSheet>

      {/* חלון ההזמנה והעריכה המאוחד ללקוח */}
      <UnifiedOrderFlow
        open={unifiedOrderOpen}
        onClose={() => {
          setUnifiedOrderOpen(false);
          setUnifiedEditOrder(null);
          setUnifiedDuplicateOrder(null);
          setUnifiedResumeDraft(null);
          if (effectiveUser?.id) {
            setSavedDraft(loadOrderDraft(effectiveUser.id));
          }
        }}
        mode={unifiedOrderMode}
        role="customer"
        initialCustomer={effectiveUser}
        hasExistingCustomerSession
        initialOrder={unifiedEditOrder}
        duplicateFromOrder={unifiedDuplicateOrder}
        resumeDraft={unifiedResumeDraft}
        initialFridayDate={fridayDate}
        onDraftSaved={() => {
          if (effectiveUser?.id) {
            setSavedDraft(loadOrderDraft(effectiveUser.id));
          }
          showToast('הטיוטה נשמרה');
        }}
        onGuestOrderCreated={(info) => {
          const updated = saveGuestSession(info);
          if (updated) onUpdateGuestSession?.(updated);
        }}
        onGoToMyOrders={() => {
          setUnifiedOrderOpen(false);
          setUnifiedEditOrder(null);
          setUnifiedDuplicateOrder(null);
          setUnifiedResumeDraft(null);
          setActiveTab('my_orders');
          void loadData();
        }}
        onOrderSaved={() => {
          setSavedDraft(null);
          setUnifiedResumeDraft(null);
          void loadData();
          setActiveTab('my_orders');
        }}
      />
    </div>
  );
}
