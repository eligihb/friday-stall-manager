import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Banknote,
  Building2,
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  MessageCircle,
  MessageSquareText,
  Minus,
  Phone,
  Plus,
  Search,
  ShoppingBag,
  Smartphone,
  Sparkles,
  Trash2,
  UserPlus,
  Wallet,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { ORDERS_WHATSAPP_PHONE } from '../lib/constants';
import {
  formatFridayLabel,
  formatILS,
  formatOrderCode,
  getActiveWeekRange,
  getNextFridayISO,
  getUpcomingFridays,
} from '../lib/format';
import { resolveAccountingFriday } from '../lib/accountingEngine';
import {
  CORE_PAYMENT_METHOD_OPTIONS,
  getPaymentMethodLabel,
  loadPaymentChannelConfig,
  normalizePaymentMethod,
  type CorePaymentMethod,
} from '../lib/paymentMethods';
import { getCurrentHHMM, saveOrderPaymentMeta, type PaymentMethodLabel } from '../lib/paymentMeta';
import { PRICING_MODE_LABELS } from '../lib/payerRecurring';
import { resolveListPrice, resolveUnitPrice, tierForOrder } from '../lib/pricing';
import {
  groupCustomerCatalogProducts,
  type CustomerMenuCategory,
  type CustomerProductGroup,
} from '../lib/productArtwork';
import { isProductActiveForPricingMode } from '../lib/storefrontConfig';
import { pushLocalStateToCloud } from '../lib/supabaseSync';
import { appendActivityLog } from '../lib/activityLog';
import { buildWhatsAppShareUrl } from '../lib/whatsappFormat';
import { filterUsersByNameOrPhone, getPhoneLast4 } from '../lib/whatsappParser';
import { useAuth } from '../context/AuthContext';
import { useFriday } from '../context/FridayContext';
import { BottomSheet } from './BottomSheet';
import { FridaySelector } from './FridaySelector';
import { notifyOrderSaved } from './OrderSavedToast';
import { PaymentProofUpload } from './PaymentProofUpload';
import { SensitiveEditConfirmModal } from './SensitiveEditConfirmModal';
import { WhatsAppOrderParser } from './WhatsAppOrderParser';
import type {
  AdminProduct,
  BusinessSettings,
  DefaultPricingMode,
  Order,
  OrderType,
  PaymentMethod,
  Product,
  User,
} from '../types';

export type UnifiedOrderRole = 'customer' | 'supplier' | 'manager';
export type UnifiedOrderMode = 'create' | 'edit';
export type UnifiedOrderStep = 1 | 2 | 3 | 4 | 5 | 6;

export interface UnifiedOrderFlowProps {
  open: boolean;
  onClose: () => void;
  mode: UnifiedOrderMode;
  role: UnifiedOrderRole;
  initialOrder?: Order | null;
  initialOrderType?: OrderType;
  initialCustomer?: User | null;
  initialFridayDate?: string;
  duplicateFromOrder?: Order | null;
  targetSupplierId?: number;
  onOrderSaved?: (savedOrderId?: number) => void;
  onViewOrder?: (orderId: number) => void;
}

interface RoleConfig {
  skipOrderTypeStep: boolean;
  canEditManagerDiscountsAndVat: boolean;
  canSearchExistingUsers: boolean;
  canUseWhatsAppParser: boolean;
  canEditLinePrices: boolean;
  canSelectUnpaidToggle: boolean;
  defaultOrderType: OrderType;
  notesPlaceholder: string;
}

const ROLE_CONFIG: Record<UnifiedOrderRole, RoleConfig> = {
  customer: {
    skipOrderTypeStep: true,
    canEditManagerDiscountsAndVat: false,
    canSearchExistingUsers: false,
    canUseWhatsAppParser: false,
    canEditLinePrices: false,
    canSelectUnpaidToggle: false,
    defaultOrderType: 'customer',
    notesPlaceholder: 'הערה להזמנה (למשל: שעת איסוף או בקשה מיוחדת)',
  },
  supplier: {
    skipOrderTypeStep: true,
    canEditManagerDiscountsAndVat: false,
    canSearchExistingUsers: false,
    canUseWhatsAppParser: false,
    canEditLinePrices: false,
    canSelectUnpaidToggle: false,
    defaultOrderType: 'supplier',
    notesPlaceholder: 'הערות למשלוח / אריזה (אופציונלי)',
  },
  manager: {
    skipOrderTypeStep: false,
    canEditManagerDiscountsAndVat: true,
    canSearchExistingUsers: true,
    canUseWhatsAppParser: true,
    canEditLinePrices: true,
    canSelectUnpaidToggle: true,
    defaultOrderType: 'customer',
    notesPlaceholder: 'הערה להזמנה (אופציונלי)',
  },
};

const SPECIAL_PRESETS = ['בית כנסת', 'שבת חתן', 'קידוש / אזכרה', 'אירוע משפחתי'];

const STEP_TITLES: Record<UnifiedOrderStep, string> = {
  1: 'פרטים',
  2: 'סוג הזמנה',
  3: 'מוצרים',
  4: 'סיכום סל',
  5: 'תשלום',
  6: 'אישור הזמנה',
};

const CATEGORY_SECTIONS: Array<{ key: Exclude<CustomerMenuCategory, 'all'>; label: string }> = [
  { key: 'pastries', label: 'מאפים מהטאבון' },
  { key: 'condiments', label: 'חילבה וסחוג' },
  { key: 'packs', label: 'מארזים' },
];

const PAYMENT_META_LABEL_MAP: Record<CorePaymentMethod, PaymentMethodLabel> = {
  cash: 'מזומן',
  bit: 'ביט',
  paybox: 'פייבוקס',
  transfer: 'העברה בנקאית',
};

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function formatCompactILS(amount: number): string {
  const num = Number(amount) || 0;
  if (Math.abs(num - Math.round(num)) < 0.005) {
    return `₪${Math.round(num).toLocaleString('he-IL')}`;
  }
  return formatILS(num);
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

export function UnifiedOrderFlow({
  open,
  onClose,
  mode,
  role,
  initialOrder = null,
  initialOrderType,
  initialCustomer = null,
  initialFridayDate,
  duplicateFromOrder = null,
  targetSupplierId,
  onOrderSaved,
  onViewOrder,
}: UnifiedOrderFlowProps) {
  const { fridayDate: contextFriday, triggerRefresh } = useFriday();
  const { user: currentUser } = useAuth();
  const cfg = ROLE_CONFIG[role];

  const visibleSteps = useMemo<UnifiedOrderStep[]>(
    () => (cfg.skipOrderTypeStep ? [1, 3, 4, 5, 6] : [1, 2, 3, 4, 5, 6]),
    [cfg.skipOrderTypeStep]
  );

  // מצב ניווט
  const [step, setStep] = useState<UnifiedOrderStep>(mode === 'edit' ? 4 : 1);
  const [showWhatsAppParser, setShowWhatsAppParser] = useState(false);

  // נתוני מערכת
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [bizSettings, setBizSettings] = useState<BusinessSettings | null>(null);
  const [loading, setLoading] = useState(false);

  // שלב 1: פרטים ותאריך
  const [orderFridayDate, setOrderFridayDate] = useState<string>(
    initialFridayDate || contextFriday || getNextFridayISO()
  );
  const [customerName, setCustomerName] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [selectedUser, setSelectedUser] = useState<User | null>(null);
  const [isPhoneFromSelectedUser, setIsPhoneFromSelectedUser] = useState(false);
  const [explicitNewCustomer, setExplicitNewCustomer] = useState(false);
  const [showUserSuggestions, setShowUserSuggestions] = useState(false);
  const [phoneExistsNotice, setPhoneExistsNotice] = useState(false);
  const [pullingPrev, setPullingPrev] = useState(false);

  // שלב 2: סוג הזמנה ומחירון (מנהל בלבד)
  const [orderType, setOrderType] = useState<OrderType>(initialOrderType || cfg.defaultOrderType);
  const [customerPriceTier, setCustomerPriceTier] = useState<'preorder_price' | 'customer_price'>('preorder_price');
  const [pricingMode, setPricingMode] = useState<DefaultPricingMode>('regular');
  const [specialEventLabel, setSpecialEventLabel] = useState('בית כנסת');
  const [midweekDeliveryEnabled, setMidweekDeliveryEnabled] = useState(false);
  const [deliveryDate, setDeliveryDate] = useState('');
  const [recipientOverride, setRecipientOverride] = useState('');

  // שלב 3: מוצרים (קרוסלות + Quick-Add Sheet — החלטה 1ב)
  const [quantities, setQuantities] = useState<Record<number, number>>({});
  const [frozenPrices, setFrozenPrices] = useState<Record<number, number>>({});
  const [itemPriceOverrides, setItemPriceOverrides] = useState<Record<number, string>>({});
  const [selectedVariantByGroup, setSelectedVariantByGroup] = useState<Record<string, number>>({});
  const [quickAddGroupKey, setQuickAddGroupKey] = useState<string | null>(null);
  const [activeCategoryFilter, setActiveCategoryFilter] = useState<'all' | Exclude<CustomerMenuCategory, 'all'>>('all');

  // שלב 4: סיכום, הנחת מנהל + מע"מ (החלטה 3א — מנהל בלבד) והערות
  const [discountPercent, setDiscountPercent] = useState('0');
  const [fixedDiscount, setFixedDiscount] = useState('0');
  const [deliveryFee, setDeliveryFee] = useState('0');
  const [managerDiscountNote, setManagerDiscountNote] = useState('');
  const [includeVat, setIncludeVat] = useState(false);
  const [notes, setNotes] = useState('');

  // שלב 5: תשלום (4 אמצעים ממקור אמת יחיד)
  const [paymentMethod, setPaymentMethod] = useState<CorePaymentMethod>('cash');
  const [managerPaidMode, setManagerPaidMode] = useState<'unpaid' | 'paid'>('unpaid');
  const [managerPaidAmount, setManagerPaidAmount] = useState('');
  const [paymentReference, setPaymentReference] = useState('');
  const [paymentNote, setPaymentNote] = useState('');
  const [paymentProofImage, setPaymentProofImage] = useState<string | null>(null);
  const [copiedPhone, setCopiedPhone] = useState(false);

  // שלב 6: הצלחה
  const [completedReceipt, setCompletedReceipt] = useState<{
    orderId: number;
    customerName: string;
    fridayDate: string;
    totalUnits: number;
    totalAmount: number;
    paymentMethodLabel: string;
    items: Array<{ name: string; quantity: number; lineTotal: number }>;
    isEdit: boolean;
  } | null>(null);

  // סטטוסים
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [confirmPastEditOpen, setConfirmPastEditOpen] = useState(false);
  const [copiedSummary, setCopiedSummary] = useState(false);

  const wasOpenRef = useRef(false);
  const fridayOptions = useMemo(() => getUpcomingFridays(6), []);
  const paymentChannels = useMemo(() => loadPaymentChannelConfig(bizSettings), [bizSettings]);

  const hydrateStateForOpen = useCallback(() => {
    const srcOrder = mode === 'edit' ? initialOrder : duplicateFromOrder;
    const defaultFri =
      (mode === 'edit' && initialOrder?.friday_date) ||
      initialFridayDate ||
      contextFriday ||
      getNextFridayISO();

    // החלטה 2א: פתיחת עריכה נפתחת ישירות בשלב 4
    setStep(mode === 'edit' ? 4 : 1);
    setShowWhatsAppParser(false);
    setCompletedReceipt(null);
    setError('');
    setConfirmPastEditOpen(false);
    setQuickAddGroupKey(null);
    setActiveCategoryFilter('all');
    setOrderFridayDate(defaultFri);

    if (mode === 'edit' && initialOrder) {
      setOrderType(initialOrder.order_type || cfg.defaultOrderType);
      setCustomerPriceTier(
        initialOrder.price_tier === 'customer_price' ? 'customer_price' : 'preorder_price'
      );
      setPricingMode('regular');
      setSpecialEventLabel(initialOrder.special_event_label || 'בית כנסת');
      setMidweekDeliveryEnabled(
        Boolean(initialOrder.delivery_date && initialOrder.delivery_date !== initialOrder.friday_date)
      );
      setDeliveryDate(initialOrder.delivery_date || '');
      setRecipientOverride('');
      setCustomerName(initialOrder.recipient_name || currentUser?.name || '');
      setPhoneInput(initialOrder.user_phone || (role !== 'manager' ? currentUser?.phone || '' : ''));
      setIsPhoneFromSelectedUser(Boolean(initialOrder.user_phone));
      setExplicitNewCustomer(false);

      const qMap: Record<number, number> = {};
      const fMap: Record<number, number> = {};
      const ovMap: Record<number, string> = {};
      for (const it of initialOrder.items || []) {
        qMap[it.product_id] = it.quantity;
        fMap[it.product_id] = Number(it.unit_price_snapshot);
        if (
          it.list_price_snapshot !== undefined &&
          Math.abs(it.unit_price_snapshot - it.list_price_snapshot) > 0.005
        ) {
          ovMap[it.product_id] = String(it.unit_price_snapshot);
        }
      }
      setQuantities(qMap);
      setFrozenPrices(fMap);
      setItemPriceOverrides(ovMap);

      setDiscountPercent(String(initialOrder.discount_percent ?? 0));
      const derivedFixed =
        initialOrder.fixed_discount !== undefined
          ? initialOrder.fixed_discount
          : (initialOrder.discount_percent ?? 0) > 0
          ? 0
          : initialOrder.credit_discount || 0;
      setFixedDiscount(String(derivedFixed));
      setDeliveryFee(String(initialOrder.delivery_fee ?? 0));
      setManagerDiscountNote(initialOrder.manager_discount_note || '');
      setIncludeVat(Boolean(initialOrder.include_vat));
      setNotes(initialOrder.notes || '');
      setPaymentMethod('cash');
      setManagerPaidMode((initialOrder.paid_amount || 0) > 0 ? 'paid' : 'unpaid');
      setManagerPaidAmount((initialOrder.paid_amount || 0) > 0 ? String(initialOrder.paid_amount) : '');
      setPaymentReference(initialOrder.payment_reference || '');
      setPaymentNote('');
      setPaymentProofImage(initialOrder.payment_proof_image || null);
    } else {
      setOrderType(initialOrderType || cfg.defaultOrderType);
      setCustomerPriceTier('preorder_price');
      setPricingMode(initialCustomer?.default_pricing_mode || 'regular');
      setSpecialEventLabel('בית כנסת');
      setMidweekDeliveryEnabled(false);
      setDeliveryDate('');
      setRecipientOverride('');
      setFrozenPrices({});
      setItemPriceOverrides({});

      if (role === 'customer' || role === 'supplier') {
        setCustomerName(initialCustomer?.name || currentUser?.name || '');
        setPhoneInput(initialCustomer?.phone || currentUser?.phone || '');
        setSelectedUser(initialCustomer || currentUser || null);
        setIsPhoneFromSelectedUser(true);
      } else if (initialCustomer) {
        setCustomerName(initialCustomer.name || '');
        setPhoneInput(initialCustomer.phone || '');
        setSelectedUser(initialCustomer);
        setIsPhoneFromSelectedUser(Boolean(initialCustomer.phone));
        setOrderType(initialOrderType || (initialCustomer.role === 'supplier' ? 'supplier' : 'customer'));
      } else {
        setCustomerName('');
        setPhoneInput('');
        setSelectedUser(null);
        setIsPhoneFromSelectedUser(false);
      }
      setExplicitNewCustomer(false);

      if (srcOrder && mode === 'create') {
        const qMap: Record<number, number> = {};
        for (const it of srcOrder.items || []) {
          if (it.quantity > 0) qMap[it.product_id] = (qMap[it.product_id] || 0) + it.quantity;
        }
        setQuantities(qMap);
        setNotes(srcOrder.notes || '');
      } else {
        setQuantities({});
        setNotes('');
      }

      setDiscountPercent(String(initialCustomer?.discount_percent ?? 0));
      setFixedDiscount(String(initialCustomer?.fixed_discount ?? 0));
      setDeliveryFee('0');
      setManagerDiscountNote('');
      setIncludeVat(false);
      setPaymentMethod('cash');
      setManagerPaidMode('unpaid');
      setManagerPaidAmount('');
      setPaymentReference('');
      setPaymentNote('');
      setPaymentProofImage(null);
    }
  }, [
    mode,
    initialOrder,
    duplicateFromOrder,
    initialFridayDate,
    contextFriday,
    cfg.defaultOrderType,
    currentUser,
    role,
    initialOrderType,
    initialCustomer,
  ]);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    const justOpened = !wasOpenRef.current;
    wasOpenRef.current = true;
    if (!justOpened) return;

    hydrateStateForOpen();

    let active = true;
    setLoading(true);
    const loaders: Promise<unknown>[] = [
      apiFetch<{ products: AdminProduct[] }>('/api/products'),
      apiFetch<{ settings: BusinessSettings }>('/api/settings').catch(() => ({ settings: null })),
    ];
    if (cfg.canSearchExistingUsers) {
      loaders.push(apiFetch<{ users: User[] }>('/api/users').catch(() => ({ users: [] as User[] })));
    }

    Promise.all(loaders)
      .then((results) => {
        if (!active) return;
        const prodRes = results[0] as { products: AdminProduct[] };
        const settingsRes = results[1] as { settings: BusinessSettings | null };
        const activeProds = (prodRes.products || []).filter((p) => isProductActiveForPricingMode(p));
        setProducts(activeProds);
        if (settingsRes?.settings) setBizSettings(settingsRes.settings);
        if (cfg.canSearchExistingUsers && results[2]) {
          const usrRes = results[2] as { users: User[] };
          const nonAdmins = (usrRes.users || []).filter((u) => u.role !== 'admin');
          setUsers(nonAdmins);
          if (mode === 'edit' && initialOrder?.user_id) {
            const matched = nonAdmins.find((u) => u.id === initialOrder.user_id) || null;
            setSelectedUser(matched);
            if (matched?.phone && !initialOrder.user_phone) {
              setPhoneInput(matched.phone);
              setIsPhoneFromSelectedUser(true);
            }
          }
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'שגיאה בטעינת הנתונים');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [open, hydrateStateForOpen, cfg.canSearchExistingUsers, mode, initialOrder]);

  // סגירה יחידה ונקייה במקש Escape (ללא מאזינים כפולים)
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !quickAddGroupKey && !confirmPastEditOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, quickAddGroupKey, confirmPastEditOpen]);

  // בדיקת טלפון קיים במערכת (פרטיות מלאה: ב-customer לא נחשפים פרטים אישיים!)
  useEffect(() => {
    if (!open || step !== 1) {
      setPhoneExistsNotice(false);
      return;
    }
    const digits = phoneInput.replace(/\D/g, '');
    if (digits.length < 9) {
      setPhoneExistsNotice(false);
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      apiFetch<{ exists: boolean }>(`/api/users/phone-exists?phone=${encodeURIComponent(digits)}`)
        .then((res) => {
          if (!cancelled) setPhoneExistsNotice(Boolean(res.exists));
        })
        .catch(() => {
          if (!cancelled) setPhoneExistsNotice(false);
        });
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, step, phoneInput]);

  const activeTier = useMemo(() => {
    if (role === 'supplier') return 'supplier_price' as const;
    if (role === 'customer') return 'preorder_price' as const;
    return tierForOrder(orderType, customerPriceTier);
  }, [role, orderType, customerPriceTier]);

  const getProductUnitPrice = useCallback(
    (p: Product): number => {
      const adminP = p as AdminProduct;
      if (role === 'manager') {
        const rawOv = itemPriceOverrides[p.id];
        const ov = rawOv !== undefined && rawOv.trim() !== '' ? Number(rawOv) : undefined;
        if (ov !== undefined && !Number.isNaN(ov) && ov >= 0) return round2(ov);
      }
      // שימור הקפאת מחיר בעריכת הזמנה קיימת (תאימות מלאה להזמנות היסטוריות כגון #92)
      if (mode === 'edit' && frozenPrices[p.id] !== undefined) {
        return frozenPrices[p.id];
      }
      if (role === 'manager' && pricingMode === 'cost') {
        return round2(Number(adminP.cost_price) || 0);
      }
      if (role === 'supplier') {
        const sp = Number(p.supplier_price);
        return !Number.isNaN(sp) && sp > 0 ? round2(sp) : round2(Number(p.customer_price) || 0);
      }
      if (role === 'customer') {
        return round2(Number(p.preorder_price || p.customer_price || 0));
      }
      return resolveUnitPrice(adminP, activeTier, selectedUser?.custom_prices, p.id);
    },
    [role, itemPriceOverrides, mode, frozenPrices, pricingMode, activeTier, selectedUser?.custom_prices]
  );

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const allGroups = useMemo(() => groupCustomerCatalogProducts(products), [products]);
  const activeQuickAddGroup = useMemo(
    () => (quickAddGroupKey ? allGroups.find((g) => g.key === quickAddGroupKey) || null : null),
    [allGroups, quickAddGroupKey]
  );

  const getActiveVariant = useCallback(
    (g: CustomerProductGroup) => {
      const idx = selectedVariantByGroup[g.key] ?? 0;
      return g.variants[idx] || g.variants[0];
    },
    [selectedVariantByGroup]
  );

  const selectedItems = useMemo(() => {
    return Object.entries(quantities)
      .filter(([, qty]) => qty > 0)
      .map(([pidStr, qty]) => {
        const pid = Number(pidStr);
        const prod = productById.get(pid);
        const unitPrice = prod ? getProductUnitPrice(prod) : frozenPrices[pid] || 0;
        const isPack = prod?.sale_format === 'pack' || /מארז/.test(prod?.name || '');
        return {
          product_id: pid,
          name: prod?.name || initialOrder?.items.find((i) => i.product_id === pid)?.product_name || `מוצר #${pid}`,
          qty,
          unitPrice,
          lineTotal: round2(unitPrice * qty),
          formatLabel: isPack ? 'מארז' : 'יחידה',
          costPrice: Number(prod?.cost_price || 0),
        };
      });
  }, [quantities, productById, getProductUnitPrice, frozenPrices, initialOrder]);

  const totals = useMemo(() => {
    const units = selectedItems.reduce((s, it) => s + it.qty, 0);
    const subtotal = round2(selectedItems.reduce((s, it) => s + it.lineTotal, 0));

    if (!cfg.canEditManagerDiscountsAndVat || orderType === 'charity') {
      const amount = orderType === 'charity' ? 0 : subtotal;
      return { units, subtotal, totalDiscount: 0, delivery: 0, vat: 0, amount };
    }

    const pct = Math.max(0, Math.min(100, Number(discountPercent) || 0));
    const fixed = Math.max(0, Number(fixedDiscount) || 0);
    const deliv = Math.max(0, Number(deliveryFee) || 0);
    const pctILS = pct > 0 ? round2((subtotal * pct) / 100) : 0;
    const totalDiscount = round2(pctILS + fixed);
    const preVat = Math.max(0, round2(subtotal + deliv - totalDiscount));
    const vat = includeVat ? round2(preVat * 0.18) : 0;
    const amount = round2(preVat + vat);
    return { units, subtotal, totalDiscount, delivery: deliv, vat, amount };
  }, [
    selectedItems,
    cfg.canEditManagerDiscountsAndVat,
    orderType,
    discountPercent,
    fixedDiscount,
    deliveryFee,
    includeVat,
  ]);

  const managerUserSuggestions = useMemo(() => {
    if (!cfg.canSearchExistingUsers) return [];
    const q = customerName.trim();
    if (!q || selectedUser) return [];
    const pool = orderType === 'supplier' ? users.filter((u) => u.role === 'supplier') : users;
    return filterUsersByNameOrPhone(q, pool).slice(0, 6);
  }, [cfg.canSearchExistingUsers, customerName, selectedUser, orderType, users]);

  const handlePullPreviousOrder = async () => {
    if (!selectedUser) return;
    setPullingPrev(true);
    setError('');
    try {
      const res = await apiFetch<{ orders: Order[] }>(`/api/orders?user_id=${selectedUser.id}`);
      const prev = (res.orders || []).find(
        (o) =>
          o.status !== 'cancelled' &&
          o.status !== 'deleted_by_vendor' &&
          (o.items || []).length > 0
      );
      if (!prev) {
        setError('לא נמצאה הזמנה קודמת ללקוח זה');
        return;
      }
      const qMap: Record<number, number> = {};
      for (const it of prev.items || []) {
        if (products.some((p) => p.id === it.product_id)) {
          qMap[it.product_id] = (qMap[it.product_id] || 0) + it.quantity;
        }
      }
      setQuantities(qMap);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה במשיכת ההזמנה הקודמת');
    } finally {
      setPullingPrev(false);
    }
  };

  const setProductQty = (productId: number, nextQty: number) => {
    setQuantities((prev) => {
      const clamped = Math.max(0, Math.floor(nextQty));
      if (clamped <= 0) {
        const copy = { ...prev };
        delete copy[productId];
        return copy;
      }
      return { ...prev, [productId]: clamped };
    });
  };

  const goBackStep = () => {
    setError('');
    const idx = visibleSteps.indexOf(step);
    if (idx > 0) {
      setStep(visibleSteps[idx - 1]);
    }
  };

  const validateStep1AndAdvance = () => {
    const cleanName = (selectedUser?.name || customerName).trim();
    if (!cleanName) {
      setError('יש להזין שם מלא כדי להמשיך');
      return;
    }
    const phoneDigits = phoneInput.replace(/\D/g, '');
    if (role === 'customer' && phoneDigits.length < 9) {
      setError('יש להזין מספר טלפון תקין (לפחות 9 ספרות)');
      return;
    }
    if (phoneInput.trim() && phoneDigits.length < 7) {
      setError('מספר הטלפון קצר מדי — בדקו את הספרות');
      return;
    }
    setError('');
    setShowUserSuggestions(false);
    setStep(cfg.skipOrderTypeStep ? 3 : 2);
  };

  const executeSubmit = async (editReason?: string) => {
    const cleanName = (selectedUser?.name || customerName).trim();
    if (!cleanName) {
      setError('יש להזין שם לקוח');
      setStep(1);
      return;
    }
    if (selectedItems.length === 0) {
      setError('יש לבחור לפחות מוצר אחד');
      setStep(3);
      return;
    }

    setSaving(true);
    setError('');
    try {
      let resolvedUserId: number | null =
        role === 'manager'
          ? selectedUser?.id ?? initialOrder?.user_id ?? null
          : targetSupplierId ?? currentUser?.id ?? null;

      // יצירת כרטיס לקוח חדש אוטומטית למנהל אם הוזן טלפון שאינו משויך
      if (
        role === 'manager' &&
        mode === 'create' &&
        !resolvedUserId &&
        phoneInput.trim() &&
        orderType !== 'charity'
      ) {
        try {
          const created = await apiFetch<{ user: User }>('/api/users', {
            method: 'POST',
            body: JSON.stringify({
              name: cleanName,
              phone: phoneInput.trim(),
              role: orderType === 'supplier' ? 'supplier' : 'customer',
            }),
          });
          if (created.user?.id) {
            resolvedUserId = created.user.id;
            setUsers((prev) => [created.user, ...prev]);
          }
        } catch {
          // ממשיכים כהזמנה עם שם בלבד
        }
      }

      const itemsPayload = selectedItems.map((it) => {
        const rawOv = role === 'manager' ? itemPriceOverrides[it.product_id] : undefined;
        const hasOv =
          rawOv !== undefined && rawOv.trim() !== '' && !Number.isNaN(Number(rawOv)) && Number(rawOv) >= 0;
        const prod = productById.get(it.product_id);
        const resolvedOverridePrice =
          role === 'manager'
            ? hasOv
              ? Number(rawOv)
              : pricingMode === 'cost' && prod
              ? round2(Number(prod.cost_price) || 0)
              : undefined
            : undefined;
        return {
          product_id: it.product_id,
          quantity: it.qty,
          ...(resolvedOverridePrice !== undefined ? { unit_price: resolvedOverridePrice } : {}),
        };
      });

      const resolvedDeliveryDate = midweekDeliveryEnabled && deliveryDate ? deliveryDate : null;
      const resolvedAccountingFriday = resolvedDeliveryDate
        ? resolveAccountingFriday(resolvedDeliveryDate)
        : orderFridayDate || initialOrder?.friday_date || getNextFridayISO();

      const normPm: PaymentMethod = normalizePaymentMethod(paymentMethod, 'cash');
      const combinedNotes = [
        role === 'manager' && phoneInput.trim() && !resolvedUserId && mode === 'create'
          ? `טלפון: ${phoneInput.trim()}`
          : '',
        notes.trim(),
        paymentNote.trim() ? `הערת תשלום: ${paymentNote.trim()}` : '',
      ]
        .filter(Boolean)
        .join(' | ');

      const effectivePriceTier =
        role === 'supplier' || orderType === 'supplier'
          ? 'supplier_price'
          : role === 'manager' && orderType === 'customer'
          ? customerPriceTier
          : 'preorder_price';

      const managerPaidValue =
        role === 'manager' && orderType !== 'charity' && managerPaidMode === 'paid'
          ? managerPaidAmount.trim() !== ''
            ? Math.max(0, Number(managerPaidAmount) || 0)
            : totals.amount
          : 0;

      const managerDiscountPayload = cfg.canEditManagerDiscountsAndVat
        ? {
            delivery_fee: orderType === 'charity' ? 0 : Math.max(0, Number(deliveryFee) || 0),
            discount_percent:
              orderType === 'charity' ? 0 : Math.max(0, Math.min(100, Number(discountPercent) || 0)),
            fixed_discount: orderType === 'charity' ? 0 : Math.max(0, Number(fixedDiscount) || 0),
            credit_discount: orderType === 'charity' ? 0 : Math.max(0, Number(fixedDiscount) || 0),
            manager_discount_note: managerDiscountNote.trim(),
            include_vat: orderType === 'charity' ? false : includeVat,
          }
        : {};

      let savedOrderId = initialOrder?.id || 0;

      if (mode === 'edit' && initialOrder) {
        await apiFetch(`/api/orders/${initialOrder.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            friday_date: resolvedAccountingFriday,
            ...(role === 'manager' ? { delivery_date: resolvedDeliveryDate } : {}),
            ...(role === 'manager' ? { order_type: orderType } : {}),
            ...(role === 'manager' && orderType === 'special'
              ? { special_event_label: specialEventLabel.trim() }
              : {}),
            price_tier: effectivePriceTier,
            recipient_name: recipientOverride.trim() || cleanName,
            ...managerDiscountPayload,
            ...(role === 'manager' ? { paid_amount: managerPaidValue, payment_method: normPm } : {}),
            ...(paymentReference.trim() ? { payment_reference: paymentReference.trim() } : {}),
            ...(paymentProofImage ? { payment_proof_image: paymentProofImage } : {}),
            notes: combinedNotes,
            items: itemsPayload,
          }),
        });
        if (editReason && role === 'manager') {
          appendActivityLog({
            actorId: currentUser?.id || 1,
            actorName: currentUser?.name || 'מנהל',
            actorRole: currentUser?.role || 'admin',
            action: 'עריכת הזמנה קודמת',
            targetLabel: `הזמנה #${initialOrder.id} — ${cleanName}`,
            previousValue: formatILS(initialOrder.total_amount),
            newValue: formatILS(totals.amount),
            reason: editReason,
          });
        }
      } else if (role === 'supplier') {
        const res = await apiFetch<{ ok: boolean; id?: number; total_amount?: number }>('/api/supplier/orders', {
          method: 'POST',
          body: JSON.stringify({
            ...(targetSupplierId ? { supplier_id: targetSupplierId } : {}),
            friday_date: resolvedAccountingFriday,
            items: itemsPayload,
            notes: combinedNotes,
          }),
        });
        savedOrderId = Number(res.id) || 0;
      } else {
        const finalRecipientName = recipientOverride.trim() || cleanName;
        const res = await apiFetch<{ id: number; total_amount: number }>('/api/orders', {
          method: 'POST',
          body: JSON.stringify({
            friday_date: resolvedAccountingFriday,
            ...(resolvedDeliveryDate ? { delivery_date: resolvedDeliveryDate } : {}),
            order_type: role === 'customer' ? 'customer' : orderType,
            ...(role === 'manager' && orderType === 'special'
              ? { special_event_label: specialEventLabel.trim() }
              : {}),
            price_tier: effectivePriceTier,
            user_id: resolvedUserId,
            ...(resolvedUserId && role === 'manager' ? { payer_id: resolvedUserId, payer_name: cleanName } : {}),
            recipient_name: finalRecipientName,
            ...managerDiscountPayload,
            ...(role === 'manager' && managerPaidValue > 0
              ? { paid_amount: managerPaidValue, payment_method: normPm }
              : {}),
            ...(paymentReference.trim() ? { payment_reference: paymentReference.trim() } : {}),
            ...(paymentProofImage ? { payment_proof_image: paymentProofImage } : {}),
            notes: combinedNotes,
            items: itemsPayload,
          }),
        });
        savedOrderId = res.id;
      }

      // בלקוח: אם בחר תשלום מראש דיגיטלי (ביט/פייבוקס/העברה) — יצירת דיווח תשלום ממתין לאישור
      if (role === 'customer' && paymentMethod !== 'cash' && savedOrderId) {
        await apiFetch(`/api/orders/${savedOrderId}/payment-proof`, {
          method: 'POST',
          body: JSON.stringify({
            payment_method: normPm,
            payment_proof_image: paymentProofImage || undefined,
            payment_reference: paymentReference.trim() || undefined,
            notes: paymentNote.trim() || undefined,
            amount: totals.amount,
          }),
        }).catch(() => {});
      }

      if (
        savedOrderId &&
        ((role === 'manager' && managerPaidValue > 0) || (role === 'customer' && paymentMethod !== 'cash'))
      ) {
        saveOrderPaymentMeta(savedOrderId, {
          methodLabel: PAYMENT_META_LABEL_MAP[paymentMethod],
          paidTime: getCurrentHHMM(),
        });
      }

      void pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true });
      triggerRefresh();
      onOrderSaved?.(savedOrderId);

      notifyOrderSaved({
        orderId: savedOrderId,
        customerName: recipientOverride.trim() || cleanName,
        fridayDate: resolvedAccountingFriday,
        totalUnits: totals.units,
        totalAmount: totals.amount,
        items: selectedItems.map((i) => ({ name: i.name, quantity: i.qty })),
        isEdit: mode === 'edit',
      });

      const resolvedPmLabel =
        role === 'manager' && managerPaidMode === 'unpaid'
          ? 'לתשלום באיסוף / כרטסת'
          : getPaymentMethodLabel(paymentMethod);

      setCompletedReceipt({
        orderId: savedOrderId,
        customerName: recipientOverride.trim() || cleanName,
        fridayDate: resolvedAccountingFriday,
        totalUnits: totals.units,
        totalAmount: totals.amount,
        paymentMethodLabel: resolvedPmLabel,
        items: selectedItems.map((i) => ({ name: i.name, quantity: i.qty, lineTotal: i.lineTotal })),
        isEdit: mode === 'edit',
      });
      setStep(6);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת ההזמנה');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmSubmit = () => {
    const activeFriday = getActiveWeekRange().fridayDate;
    if (
      role === 'manager' &&
      mode === 'edit' &&
      initialOrder?.friday_date &&
      initialOrder.friday_date < activeFriday
    ) {
      setConfirmPastEditOpen(true);
      return;
    }
    void executeSubmit();
  };

  const handleCopyPaymentPhone = async () => {
    if (!paymentChannels.paymentPhoneDisplay) return;
    await copyTextSafe(paymentChannels.paymentPhoneClean || paymentChannels.paymentPhoneDisplay);
    setCopiedPhone(true);
    window.setTimeout(() => setCopiedPhone(false), 2500);
  };

  const handleOpenPayApp = async (method: 'bit' | 'paybox') => {
    if (paymentChannels.paymentPhoneDisplay) {
      await copyTextSafe(paymentChannels.paymentPhoneClean || paymentChannels.paymentPhoneDisplay);
      setCopiedPhone(true);
      window.setTimeout(() => setCopiedPhone(false), 2500);
    }
    const href = method === 'bit' ? paymentChannels.bitLink : paymentChannels.payboxLink;
    window.open(href, '_blank', 'noopener,noreferrer');
  };

  const buildReceiptShareText = () => {
    if (!completedReceipt) return '';
    return [
      `*הזמנה ${formatOrderCode(completedReceipt.orderId)} — ${completedReceipt.customerName}*`,
      `📅 ${formatFridayLabel(completedReceipt.fridayDate)}`,
      '━━━━━━━━━━━━',
      ...completedReceipt.items.map(
        (it) => `• ${it.quantity} × ${it.name} — ${formatILS(it.lineTotal)}`
      ),
      '━━━━━━━━━━━━',
      `💳 סה״כ: *${formatILS(completedReceipt.totalAmount)}*`,
      `אמצעי תשלום: ${completedReceipt.paymentMethodLabel}`,
    ].join('\n');
  };

  if (!open) return null;

  const currentStepIdx = Math.max(0, visibleSteps.indexOf(step));
  const canGoBack = currentStepIdx > 0 && step !== 6;
  const orderCodeBadge = mode === 'edit' && initialOrder ? formatOrderCode(initialOrder.id) : null;

  const filteredCategorySections = CATEGORY_SECTIONS.filter((sec) => {
    if (activeCategoryFilter !== 'all' && sec.key !== activeCategoryFilter) return false;
    return allGroups.some((g) =>
      sec.key === 'packs' ? g.category === 'packs' || g.hasPackVariant : g.category === sec.key
    );
  });

  return (
    <div
      dir="rtl"
      className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-0 sm:p-4 overflow-hidden animate-fade-in"
    >
      <div className="w-full max-w-2xl bg-[#FAF6F0] rounded-none sm:rounded-3xl border-0 sm:border sm:border-[#E8D5BE] shadow-2xl overflow-hidden flex flex-col h-[100dvh] sm:h-[90dvh]">
        {/* סרגל עליון קבוע (RTL): ימין = חזור / סגירה + כותרת + #מספר | שמאל = אייקון סל חי */}
        <header className="shrink-0 bg-[#231A14] text-white">
          <div className="h-12 px-2.5 flex items-center justify-between gap-2">
            {/* ימין (תחילת שורה ב-RTL): חזור + סגירה + כותרת שלב + תגית #מספר */}
            <div className="flex items-center gap-1.5 min-w-0">
              {canGoBack && (
                <button
                  type="button"
                  onClick={goBackStep}
                  aria-label="חזרה לשלב הקודם"
                  className="w-8 h-8 rounded-xl bg-white/15 hover:bg-white/25 text-white flex items-center justify-center shrink-0 transition-colors"
                >
                  <ArrowRight className="w-4 h-4" />
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                aria-label="סגור"
                className="w-8 h-8 rounded-xl bg-white/10 hover:bg-white/20 text-white flex items-center justify-center shrink-0 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
              <div className="flex items-center gap-1.5 min-w-0 pr-0.5">
                <h2 className="text-sm font-extrabold truncate leading-tight">
                  {STEP_TITLES[step]}
                </h2>
                {orderCodeBadge && (
                  <span className="px-1.5 py-0.5 rounded-md bg-amber-400/20 border border-amber-300/30 text-amber-200 text-[11px] font-black tabular-nums shrink-0">
                    {orderCodeBadge}
                  </span>
                )}
              </div>
            </div>

            {/* שמאל (סוף שורה ב-RTL): אייקון סל קניות נקי עם תגית כמות חיה -> מעבר ישיר לשלב 4 */}
            <div className="flex items-center gap-1.5 shrink-0">
              {step !== 6 && (
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setShowWhatsAppParser(false);
                    setStep(4);
                  }}
                  aria-label={`מעבר לסל הקניות (${totals.units} פריטים)`}
                  title="מעבר לסיכום סל"
                  className={`relative w-9 h-9 rounded-xl flex items-center justify-center transition-colors ${
                    step === 4
                      ? 'bg-[#C85A17] text-white'
                      : 'bg-white/15 hover:bg-white/25 text-white'
                  }`}
                >
                  <ShoppingBag className="w-4 h-4" />
                  {totals.units > 0 && (
                    <span className="absolute -top-1 -left-1 min-w-[18px] h-[18px] px-1 rounded-full bg-emerald-500 text-white text-[10px] font-black flex items-center justify-center tabular-nums shadow">
                      {totals.units}
                    </span>
                  )}
                </button>
              )}
            </div>
          </div>

          {/* אינדיקטור שלב דק (לחיץ לניווט חופשי במצב עריכה או לשלבים שכבר הושלמו) */}
          <div className="px-2.5 pb-2 flex items-center gap-1">
            {visibleSteps.map((st, idx) => {
              const isCurrent = st === step;
              const isPassed = idx < currentStepIdx;
              const canJump =
                step !== 6 &&
                st !== 6 &&
                (mode === 'edit' || isPassed || st === 3 || st === 4);
              return (
                <button
                  key={st}
                  type="button"
                  disabled={!canJump}
                  onClick={() => {
                    if (!canJump) return;
                    setError('');
                    setShowWhatsAppParser(false);
                    setStep(st);
                  }}
                  title={STEP_TITLES[st]}
                  aria-label={`שלב ${idx + 1}: ${STEP_TITLES[st]}`}
                  className={`h-1.5 flex-1 rounded-full transition-all ${
                    isCurrent
                      ? 'bg-[#C85A17]'
                      : isPassed
                      ? 'bg-emerald-400'
                      : 'bg-white/20'
                  } ${canJump ? 'cursor-pointer hover:opacity-90' : 'cursor-default'}`}
                />
              );
            })}
          </div>
        </header>

        {/* גוף השלב — גלילה פנימית נקייה רק כשצריך */}
        <main className="flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-3">
          {error && (
            <div className="px-3 py-2 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
              {error}
            </div>
          )}

          {/* ============== שלב 1: פרטים (שם וטלפון) ============== */}
          {step === 1 && (
            <div className="space-y-3">
              {/* בורר שישי */}
              <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3">
                {role === 'manager' || role === 'supplier' ? (
                  <FridaySelector
                    value={orderFridayDate}
                    onChange={setOrderFridayDate}
                    label="ליום שישי:"
                  />
                ) : (
                  <div className="space-y-1.5">
                    <label className="block text-xs font-extrabold text-slate-700">
                      תאריך איסוף (יום שישי)
                    </label>
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5" style={{ scrollbarWidth: 'none' }}>
                      {fridayOptions.slice(0, 4).map((iso) => {
                        const isSel = orderFridayDate === iso;
                        const ddmm = iso.length >= 10 ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : iso;
                        return (
                          <button
                            key={iso}
                            type="button"
                            onClick={() => setOrderFridayDate(iso)}
                            className={`px-3 py-2 rounded-xl text-xs font-extrabold whitespace-nowrap border transition-colors ${
                              isSel
                                ? 'bg-[#231A14] text-white border-[#231A14]'
                                : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
                            }`}
                          >
                            שישי {ddmm}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {/* שדות שם וטלפון */}
              <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5 space-y-3">
                <div className="relative">
                  <div className="flex items-center justify-between gap-2 mb-1">
                    <label htmlFor="uof-customer-name" className="text-xs font-extrabold text-slate-700">
                      שם מלא *
                    </label>
                    {role === 'manager' && selectedUser && (
                      <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 text-[10px] font-extrabold">
                        לקוח קיים
                      </span>
                    )}
                    {role === 'manager' && !selectedUser && explicitNewCustomer && customerName.trim() && (
                      <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-950 text-[10px] font-extrabold">
                        לקוח חדש
                      </span>
                    )}
                  </div>
                  <div className="relative">
                    {cfg.canSearchExistingUsers && (
                      <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    )}
                    <input
                      id="uof-customer-name"
                      type="text"
                      autoComplete="name"
                      value={customerName}
                      onChange={(e) => {
                        setCustomerName(e.target.value);
                        if (cfg.canSearchExistingUsers) {
                          if (selectedUser) setSelectedUser(null);
                          if (isPhoneFromSelectedUser) {
                            setPhoneInput('');
                            setIsPhoneFromSelectedUser(false);
                          }
                          setExplicitNewCustomer(false);
                          setShowUserSuggestions(true);
                        }
                      }}
                      onFocus={() => cfg.canSearchExistingUsers && setShowUserSuggestions(true)}
                      placeholder={
                        cfg.canSearchExistingUsers
                          ? 'הקלד שם או 4 ספרות טלפון...'
                          : 'הזן שם מלא'
                      }
                      className={`w-full ${cfg.canSearchExistingUsers ? 'pr-9 pl-9' : 'px-3.5'} py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] focus:bg-white text-sm font-bold focus:border-[#C85A17] focus:outline-none`}
                    />
                    {cfg.canSearchExistingUsers && customerName && (
                      <button
                        type="button"
                        aria-label="נקה שם"
                        onClick={() => {
                          setCustomerName('');
                          setSelectedUser(null);
                          setExplicitNewCustomer(false);
                          if (isPhoneFromSelectedUser) {
                            setPhoneInput('');
                            setIsPhoneFromSelectedUser(false);
                          }
                          setShowUserSuggestions(false);
                        }}
                        className="w-6 h-6 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-600 flex items-center justify-center absolute left-2.5 top-1/2 -translate-y-1/2"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {/* הצעות חיפוש לקוחות — למנהל בלבד (לעולם לא נחשף ב-customer!) */}
                  {cfg.canSearchExistingUsers &&
                    showUserSuggestions &&
                    (customerName.trim().length > 0 || managerUserSuggestions.length > 0) && (
                      <div className="absolute z-20 mt-1 w-full bg-white rounded-xl border border-[#E8D5BE] shadow-lg divide-y divide-[#F3E9DC] max-h-52 overflow-y-auto">
                        {customerName.trim().length > 0 && !selectedUser && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedUser(null);
                              setExplicitNewCustomer(true);
                              setShowUserSuggestions(false);
                            }}
                            className="w-full px-3 py-2.5 text-right bg-amber-50 hover:bg-amber-100 flex items-center gap-2 text-xs font-black text-amber-950"
                          >
                            <UserPlus className="w-4 h-4 text-[#C85A17] shrink-0" />
                            <span className="truncate">+ לקוח חדש: &quot;{customerName.trim()}&quot;</span>
                          </button>
                        )}
                        {managerUserSuggestions.map((u) => (
                          <button
                            key={u.id}
                            type="button"
                            onClick={() => {
                              setSelectedUser(u);
                              setExplicitNewCustomer(false);
                              setCustomerName(u.name);
                              setPhoneInput(u.phone || '');
                              setIsPhoneFromSelectedUser(Boolean(u.phone));
                              setPricingMode(u.default_pricing_mode || 'regular');
                              setDiscountPercent(String(u.discount_percent ?? 0));
                              setFixedDiscount(String(u.fixed_discount ?? 0));
                              if (u.role === 'supplier') setOrderType('supplier');
                              setShowUserSuggestions(false);
                            }}
                            className="w-full px-3 py-2 text-right hover:bg-[#FFF7ED] flex items-center justify-between gap-2 text-xs"
                          >
                            <span className="font-bold text-slate-900">{u.name}</span>
                            <span className="text-slate-500 tabular-nums">
                              {u.phone || (getPhoneLast4(u.phone) ? `#${getPhoneLast4(u.phone)}` : '')}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}

                  {cfg.canSearchExistingUsers && selectedUser && mode === 'create' && (
                    <button
                      type="button"
                      disabled={pullingPrev}
                      onClick={() => void handlePullPreviousOrder()}
                      className="mt-2 w-full px-3 py-1.5 rounded-xl bg-sky-50 border border-sky-200 text-xs font-extrabold text-sky-900 hover:bg-sky-100 disabled:opacity-60"
                    >
                      {pullingPrev ? 'מושך הזמנה קודמת...' : 'משוך פריטים מההזמנה הקודמת'}
                    </button>
                  )}
                </div>

                <div>
                  <label htmlFor="uof-customer-phone" className="block text-xs font-extrabold text-slate-700 mb-1">
                    טלפון {role === 'customer' ? '*' : '(אופציונלי)'}
                  </label>
                  <div className="relative">
                    <Phone className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="uof-customer-phone"
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      dir="ltr"
                      value={phoneInput}
                      onChange={(e) => {
                        setPhoneInput(e.target.value);
                        setIsPhoneFromSelectedUser(false);
                      }}
                      placeholder="050-0000000"
                      className="w-full pr-9 pl-3.5 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] focus:bg-white text-sm font-bold text-left tabular-nums focus:border-[#C85A17] focus:outline-none"
                    />
                  </div>
                  {phoneExistsNotice && (
                    <div className="mt-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold">
                      ✓ המספר שמור במערכת — אפשר להמשיך
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* ============== שלב 2: הגדרת סוג הזמנה (manager בלבד) ============== */}
          {step === 2 && !cfg.skipOrderTypeStep && (
            <div className="space-y-3">
              {cfg.canUseWhatsAppParser && mode === 'create' && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => setShowWhatsAppParser((v) => !v)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-extrabold inline-flex items-center gap-1.5 transition-colors ${
                      showWhatsAppParser
                        ? 'bg-amber-400 text-slate-950'
                        : 'bg-[#25D366] hover:bg-[#1ebe5d] text-white'
                    }`}
                  >
                    <MessageSquareText className="w-4 h-4" />
                    <span>{showWhatsAppParser ? 'חזרה להגדרות הזמנה' : 'פענוח מהיר מהודעת וואטסאפ'}</span>
                  </button>
                </div>
              )}

              {showWhatsAppParser ? (
                <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3">
                  <WhatsAppOrderParser
                    fridayDate={orderFridayDate}
                    products={products}
                    users={users}
                    compact
                    onUserCreated={(newUser) => setUsers((prev) => [...prev, newUser])}
                    onOrderCreated={async () => {
                      triggerRefresh();
                      onOrderSaved?.();
                      onClose();
                    }}
                  />
                </div>
              ) : (
                <>
                  <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5 space-y-2.5">
                    <div className="text-xs font-extrabold text-slate-700">סוג ההזמנה</div>
                    <div className="grid grid-cols-2 gap-2">
                      {(
                        [
                          ['customer', 'לקוח פרטי'],
                          ['supplier', 'לקוח גדול / ספק'],
                          ['special', 'מכירה מיוחדת'],
                          ['charity', 'הזמנה מסובסדת'],
                        ] as Array<[OrderType, string]>
                      ).map(([tKey, label]) => (
                        <button
                          key={tKey}
                          type="button"
                          onClick={() => setOrderType(tKey)}
                          className={`py-2.5 px-3 rounded-xl text-xs font-extrabold border transition-all inline-flex items-center justify-center gap-1.5 ${
                            orderType === tKey
                              ? tKey === 'special'
                                ? 'bg-indigo-700 text-white border-indigo-700'
                                : 'bg-[#231A14] text-white border-[#231A14]'
                              : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE] hover:bg-[#FFF7ED]'
                          }`}
                        >
                          {tKey === 'special' && <Sparkles className="w-3.5 h-3.5" />}
                          <span>{label}</span>
                        </button>
                      ))}
                    </div>
                  </div>

                  {orderType !== 'charity' && (
                    <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5 space-y-3">
                      <div className="space-y-1.5">
                        <div className="text-xs font-extrabold text-slate-700">סוג תמחור</div>
                        <div className="grid grid-cols-3 gap-1.5">
                          {(['regular', 'cost', 'custom'] as const).map((pm) => (
                            <button
                              key={pm}
                              type="button"
                              onClick={() => setPricingMode(pm)}
                              className={`py-2 px-2 rounded-xl text-xs font-extrabold border transition-colors ${
                                pricingMode === pm
                                  ? 'bg-[#C85A17] text-white border-[#C85A17]'
                                  : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
                              }`}
                            >
                              {PRICING_MODE_LABELS[pm]}
                            </button>
                          ))}
                        </div>
                      </div>

                      {orderType === 'customer' && pricingMode === 'regular' && (
                        <div className="space-y-1.5">
                          <div className="text-xs font-extrabold text-slate-700">מחירון</div>
                          <div className="grid grid-cols-2 gap-1.5">
                            <button
                              type="button"
                              onClick={() => setCustomerPriceTier('preorder_price')}
                              className={`py-2 rounded-xl text-xs font-extrabold border ${
                                customerPriceTier === 'preorder_price'
                                  ? 'bg-teal-700 text-white border-teal-700'
                                  : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
                              }`}
                            >
                              הזמנה מוקדמת
                            </button>
                            <button
                              type="button"
                              onClick={() => setCustomerPriceTier('customer_price')}
                              className={`py-2 rounded-xl text-xs font-extrabold border ${
                                customerPriceTier === 'customer_price'
                                  ? 'bg-emerald-700 text-white border-emerald-700'
                                  : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
                              }`}
                            >
                              מחיר דוכן
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}

                  {orderType === 'special' && (
                    <div className="bg-indigo-50 rounded-2xl border border-indigo-200 p-3 space-y-2">
                      <div className="flex flex-wrap gap-1.5">
                        {SPECIAL_PRESETS.map((preset) => (
                          <button
                            key={preset}
                            type="button"
                            onClick={() => setSpecialEventLabel(preset)}
                            className={`px-2.5 py-1 rounded-lg text-xs font-bold border ${
                              specialEventLabel === preset
                                ? 'bg-indigo-700 text-white border-indigo-700'
                                : 'bg-white text-indigo-900 border-indigo-200'
                            }`}
                          >
                            {preset}
                          </button>
                        ))}
                      </div>
                      <input
                        type="text"
                        value={specialEventLabel}
                        onChange={(e) => setSpecialEventLabel(e.target.value)}
                        placeholder="שם / סוג האירוע..."
                        className="w-full px-3 py-2 rounded-xl border border-indigo-200 bg-white text-xs font-bold"
                      />
                    </div>
                  )}

                  <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5 space-y-2">
                    <label className="flex items-center gap-2 cursor-pointer text-xs font-bold text-slate-700">
                      <input
                        type="checkbox"
                        checked={midweekDeliveryEnabled}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setMidweekDeliveryEnabled(checked);
                          if (checked && !deliveryDate) {
                            const now = new Date();
                            const todayIso = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
                            setDeliveryDate(todayIso);
                            setOrderFridayDate(resolveAccountingFriday(todayIso));
                          }
                        }}
                        className="w-4 h-4 accent-[#C85A17]"
                      />
                      <span>אספקה באמצע שבוע (משויך אוטומטית לשישי הקרוב)</span>
                    </label>
                    {midweekDeliveryEnabled && (
                      <input
                        type="date"
                        dir="ltr"
                        value={deliveryDate}
                        onChange={(e) => {
                          setDeliveryDate(e.target.value);
                          if (e.target.value) setOrderFridayDate(resolveAccountingFriday(e.target.value));
                        }}
                        className="px-3 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold tabular-nums"
                      />
                    )}
                    {selectedUser && mode === 'create' && (
                      <input
                        type="text"
                        value={recipientOverride}
                        onChange={(e) => setRecipientOverride(e.target.value)}
                        placeholder={`שם מקבל / תווית מארז (אופציונלי — ברירת מחדל: ${selectedUser.name})`}
                        className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold"
                      />
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* ============== שלב 3: מוצרים ומחירון (קרוסלות לפי קטגוריה + Quick-Add Sheet — החלטה 1ב) ============== */}
          {step === 3 && (
            <div className="space-y-3">
              {/* מסנן קטגוריות מהיר */}
              <div className="grid grid-cols-4 gap-1.5">
                {(
                  [
                    ['all', 'הכל'],
                    ['pastries', 'מאפים'],
                    ['condiments', 'חילבה'],
                    ['packs', 'מארזים'],
                  ] as const
                ).map(([cKey, cLabel]) => (
                  <button
                    key={cKey}
                    type="button"
                    onClick={() => setActiveCategoryFilter(cKey)}
                    className={`h-8 rounded-xl text-xs font-extrabold border transition-colors whitespace-nowrap truncate ${
                      activeCategoryFilter === cKey
                        ? 'bg-[#231A14] text-white border-[#231A14]'
                        : 'bg-white text-slate-700 border-[#E8D5BE] hover:bg-[#FFF7ED]'
                    }`}
                  >
                    {cLabel}
                  </button>
                ))}
              </div>

              {loading ? (
                <div className="py-10 text-center text-xs font-bold text-slate-500">טוען מוצרים...</div>
              ) : filteredCategorySections.length === 0 ? (
                <div className="py-10 text-center text-xs font-bold text-slate-500">אין מוצרים להצגה.</div>
              ) : (
                <div className="space-y-4">
                  {filteredCategorySections.map((sec) => {
                    const secGroups = allGroups.filter((g) =>
                      sec.key === 'packs'
                        ? g.category === 'packs' || g.hasPackVariant
                        : g.category === sec.key
                    );
                    if (secGroups.length === 0) return null;
                    return (
                      <section key={sec.key} className="space-y-1.5">
                        <div className="flex items-center justify-between px-0.5">
                          <h3 className="text-xs font-black text-slate-800">{sec.label}</h3>
                          <span className="text-[11px] font-bold text-slate-400">
                            לחצו על מוצר לבחירת כמות
                          </span>
                        </div>
                        <div
                          className="flex gap-2.5 overflow-x-auto pb-1.5 snap-x snap-mandatory"
                          style={{ scrollbarWidth: 'none' }}
                        >
                          {secGroups.map((g) => {
                            const activeVar = getActiveVariant(g);
                            const unitPrice = getProductUnitPrice(activeVar.product);
                            const inCartQty = g.variants.reduce(
                              (sum, v) => sum + (quantities[v.product.id] || 0),
                              0
                            );
                            const hasPackToggle = g.variants.length > 1;
                            return (
                              <div
                                key={g.key}
                                role="button"
                                tabIndex={0}
                                onClick={() => setQuickAddGroupKey(g.key)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault();
                                    setQuickAddGroupKey(g.key);
                                  }
                                }}
                                className={`snap-start shrink-0 w-[144px] sm:w-[158px] rounded-2xl bg-white border-2 shadow-sm overflow-hidden flex flex-col justify-between text-right cursor-pointer transition-all active:scale-[0.98] ${
                                  inCartQty > 0 ? 'border-emerald-500' : 'border-[#E8D5BE] hover:border-[#C85A17]'
                                }`}
                              >
                                {/* תמונת מוצר נקייה (לחיצה פותחת Quick-Add Sheet, ללא הוספה בטעות בגלילה) */}
                                <div className="relative w-full h-24 bg-[#FFF7ED] overflow-hidden">
                                  <img
                                    src={g.imageUrl}
                                    alt={g.title}
                                    className="w-full h-full object-cover pointer-events-none"
                                  />
                                  {inCartQty > 0 && (
                                    <span className="absolute top-1.5 right-1.5 px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[11px] font-black shadow tabular-nums">
                                      ×{inCartQty}
                                    </span>
                                  )}
                                </div>

                                <div className="p-2 space-y-1.5 flex-1 flex flex-col justify-between">
                                  <div className="flex items-start justify-between gap-1">
                                    <span className="text-xs font-extrabold text-slate-900 leading-tight line-clamp-2">
                                      {g.title}
                                    </span>
                                    <span className="text-xs font-black text-[#C85A17] tabular-nums shrink-0">
                                      {formatCompactILS(unitPrice)}
                                    </span>
                                  </div>

                                  {/* בורר קומפקטי בין יחידה למארז (כאשר קיים מארז) */}
                                  {hasPackToggle ? (
                                    <div
                                      className="grid grid-cols-2 gap-1 pt-0.5"
                                      onClick={(e) => e.stopPropagation()}
                                    >
                                      {g.variants.slice(0, 2).map((v, vIdx) => {
                                        const isSel = (selectedVariantByGroup[g.key] ?? 0) === vIdx;
                                        const shortLbl = v.isPack
                                          ? 'מארז'
                                          : v.label.includes('ג')
                                          ? v.label
                                          : 'יחידה';
                                        return (
                                          <button
                                            key={v.product.id}
                                            type="button"
                                            onClick={() =>
                                              setSelectedVariantByGroup((prev) => ({
                                                ...prev,
                                                [g.key]: vIdx,
                                              }))
                                            }
                                            className={`h-7 px-1 rounded-lg text-[10px] font-extrabold border truncate transition-colors ${
                                              isSel
                                                ? 'bg-[#FFF7ED] border-[#C85A17] text-[#9A3412]'
                                                : 'bg-[#FAF6F0] border-[#E8D5BE] text-slate-600'
                                            }`}
                                          >
                                            {shortLbl}
                                          </button>
                                        );
                                      })}
                                    </div>
                                  ) : (
                                    <div className="h-7 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] text-[10px] font-extrabold text-slate-600 flex items-center justify-center">
                                      בחר כמות
                                    </div>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ============== שלב 4: סל, סיכום פריטים וסך הכל (החלטות 2א, 3א) ============== */}
          {step === 4 && (
            <div className="space-y-3">
              {/* שורת סיכום לקוח ותאריך עם גישה מהירה לעריכת שלב 1/3 */}
              <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3 flex items-center justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <div className="font-black text-slate-900 truncate">
                    {customerName.trim() || selectedUser?.name || 'לקוח'} · {formatFridayLabel(orderFridayDate)}
                  </div>
                  {phoneInput.trim() && (
                    <div className="text-[11px] font-bold text-slate-500 tabular-nums" dir="ltr">
                      {phoneInput}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setStep(1)}
                    className="px-2.5 py-1 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] text-slate-700 text-[11px] font-extrabold"
                  >
                    פרטים
                  </button>
                  <button
                    type="button"
                    onClick={() => setStep(3)}
                    className="px-2.5 py-1 rounded-lg bg-[#FFF7ED] border border-[#C85A17]/40 text-[#9A3412] text-[11px] font-extrabold"
                  >
                    + מוצרים
                  </button>
                </div>
              </div>

              {/* רשימת פריטים שנבחרו */}
              {selectedItems.length === 0 ? (
                <div className="bg-white rounded-2xl border border-[#E8D5BE] p-6 text-center space-y-2.5">
                  <div className="text-sm font-extrabold text-slate-700">הסל ריק כרגע</div>
                  <button
                    type="button"
                    onClick={() => setStep(3)}
                    className="px-4 py-2 rounded-xl bg-[#C85A17] text-white text-xs font-extrabold"
                  >
                    עבור לבחירת מוצרים
                  </button>
                </div>
              ) : (
                <div className="bg-white rounded-2xl border border-[#E8D5BE] divide-y divide-[#F3E9DC]">
                  {selectedItems.map((it) => (
                    <div key={it.product_id} className="p-3 space-y-2">
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-extrabold text-slate-900 truncate">{it.name}</div>
                          <div className="text-[11px] font-bold text-slate-500 tabular-nums">
                            {it.formatLabel} · {formatILS(it.unitPrice)} ליח׳
                          </div>
                        </div>
                        <div className="text-sm font-black text-[#C85A17] tabular-nums shrink-0">
                          {formatILS(it.lineTotal)}
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setProductQty(it.product_id, it.qty - 1)}
                            aria-label="הפחת 1"
                            className="w-8 h-8 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center text-slate-700"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <span className="min-w-[28px] text-center text-sm font-black tabular-nums">
                            {it.qty}
                          </span>
                          <button
                            type="button"
                            onClick={() => setProductQty(it.product_id, it.qty + 1)}
                            aria-label="הוסף 1"
                            className="w-8 h-8 rounded-xl bg-[#C85A17] text-white flex items-center justify-center"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>

                        {cfg.canEditLinePrices && orderType !== 'charity' && (
                          <div className="flex items-center gap-1 text-[11px]">
                            <span className="text-slate-500 font-bold">מחיר:</span>
                            <input
                              type="number"
                              inputMode="decimal"
                              min="0"
                              step="0.5"
                              dir="ltr"
                              value={itemPriceOverrides[it.product_id] ?? String(it.unitPrice)}
                              onChange={(e) =>
                                setItemPriceOverrides((prev) => ({
                                  ...prev,
                                  [it.product_id]: e.target.value,
                                }))
                              }
                              className="w-16 px-1.5 py-1 rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] text-left font-bold tabular-nums"
                            />
                          </div>
                        )}

                        <button
                          type="button"
                          onClick={() => setProductQty(it.product_id, 0)}
                          aria-label={`הסר ${it.name}`}
                          className="w-8 h-8 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 flex items-center justify-center"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {/* החלטה 3א: מקטע הנחת מנהל + משלוח + תיבת מע"מ 18% — מוצג אך ורק ל-role === 'manager' */}
              {cfg.canEditManagerDiscountsAndVat && orderType !== 'charity' && (
                <div className="bg-amber-50/70 rounded-2xl border border-amber-200 p-3 space-y-2.5">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-extrabold text-amber-950">הנחת מנהל, משלוח ומע״מ</span>
                    {totals.totalDiscount > 0 && (
                      <span className="font-extrabold text-emerald-800 tabular-nums">
                        -{formatILS(totals.totalDiscount)}
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[11px] font-bold text-amber-950 mb-1">הנחה (%)</label>
                      <input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        max="100"
                        step="0.5"
                        dir="ltr"
                        value={discountPercent}
                        onChange={(e) => setDiscountPercent(e.target.value)}
                        className="w-full px-2 py-1.5 rounded-xl border border-amber-300 bg-white text-left text-xs font-bold tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-amber-950 mb-1">הנחה (₪)</label>
                      <input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="0.5"
                        dir="ltr"
                        value={fixedDiscount}
                        onChange={(e) => setFixedDiscount(e.target.value)}
                        className="w-full px-2 py-1.5 rounded-xl border border-amber-300 bg-white text-left text-xs font-bold tabular-nums"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-bold text-slate-700 mb-1">משלוח (₪)</label>
                      <input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="0.5"
                        dir="ltr"
                        value={deliveryFee}
                        onChange={(e) => setDeliveryFee(e.target.value)}
                        className="w-full px-2 py-1.5 rounded-xl border border-[#E8D5BE] bg-white text-left text-xs font-bold tabular-nums"
                      />
                    </div>
                  </div>
                  <input
                    type="text"
                    value={managerDiscountNote}
                    onChange={(e) => setManagerDiscountNote(e.target.value)}
                    placeholder="סיבת הנחה (אופציונלי)"
                    className="w-full px-2.5 py-1.5 rounded-xl border border-amber-200 bg-white text-xs font-semibold"
                  />
                  <label className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white border border-amber-200 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={includeVat}
                      onChange={(e) => setIncludeVat(e.target.checked)}
                      className="w-4 h-4 accent-[#C85A17]"
                    />
                    <span className="text-xs font-extrabold text-slate-800">+ מע״מ 18%</span>
                    {includeVat && (
                      <span className="text-xs font-black text-[#C85A17] tabular-nums">
                        ({formatILS(totals.vat)})
                      </span>
                    )}
                  </label>
                </div>
              )}

              {/* שדה הערות */}
              <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3">
                <label htmlFor="uof-notes" className="block text-xs font-extrabold text-slate-700 mb-1">
                  הערות
                </label>
                <input
                  id="uof-notes"
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder={cfg.notesPlaceholder}
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] focus:bg-white text-xs font-semibold focus:border-[#C85A17] focus:outline-none"
                />
              </div>

              {/* שורת סה"כ להזמנה */}
              <div className="bg-[#231A14] text-white rounded-2xl p-3.5 flex items-center justify-between tabular-nums">
                <div>
                  <div className="text-xs text-stone-300 font-bold">סה״כ להזמנה</div>
                  <div className="text-[11px] text-stone-400">{totals.units} פריטים</div>
                </div>
                <div className="text-2xl font-black text-amber-300">{formatILS(totals.amount)}</div>
              </div>
            </div>
          )}

          {/* ============== שלב 5: תשלום (4 אמצעים ממקור אמת אחד + מסך משנה נפרד לכל אמצעי) ============== */}
          {step === 5 && (
            <div className="space-y-3">
              <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3 flex items-center justify-between tabular-nums">
                <span className="text-xs font-extrabold text-slate-600">סכום לתשלום:</span>
                <span className="text-xl font-black text-[#C85A17]">{formatILS(totals.amount)}</span>
              </div>

              {cfg.canSelectUnpaidToggle && orderType !== 'charity' && (
                <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3 space-y-2">
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => setManagerPaidMode('unpaid')}
                      className={`h-10 rounded-xl text-xs font-extrabold border transition-colors ${
                        managerPaidMode === 'unpaid'
                          ? 'bg-[#231A14] text-white border-[#231A14]'
                          : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
                      }`}
                    >
                      לא שולם (באיסוף / כרטסת)
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setManagerPaidMode('paid');
                        if (!managerPaidAmount && totals.amount > 0) {
                          setManagerPaidAmount(String(totals.amount));
                        }
                      }}
                      className={`h-10 rounded-xl text-xs font-extrabold border transition-colors ${
                        managerPaidMode === 'paid'
                          ? 'bg-emerald-700 text-white border-emerald-700'
                          : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
                      }`}
                    >
                      שולם / תשלום חלקי
                    </button>
                  </div>
                  {managerPaidMode === 'paid' && (
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">סכום ששולם (₪)</label>
                      <input
                        type="number"
                        inputMode="decimal"
                        min="0"
                        step="0.5"
                        dir="ltr"
                        value={managerPaidAmount}
                        onChange={(e) => setManagerPaidAmount(e.target.value)}
                        className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left font-black text-sm tabular-nums"
                      />
                    </div>
                  )}
                </div>
              )}

              {/* כפתורי בחירה גדולים ונקיים — 4 אמצעי תשלום ממקור אמת מרכזי (ללא <select>) */}
              {(!cfg.canSelectUnpaidToggle || managerPaidMode === 'paid') && (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    {CORE_PAYMENT_METHOD_OPTIONS.map((opt) => {
                      const isSel = paymentMethod === opt.key;
                      const Icon =
                        opt.key === 'cash'
                          ? Banknote
                          : opt.key === 'bit'
                          ? Wallet
                          : opt.key === 'paybox'
                          ? Smartphone
                          : Building2;
                      return (
                        <button
                          key={opt.key}
                          type="button"
                          onClick={() => setPaymentMethod(opt.key)}
                          className={`p-3 rounded-2xl border-2 text-right transition-all flex items-center gap-2.5 ${
                            isSel
                              ? 'bg-[#FFF7ED] border-[#C85A17] text-[#9A3412] shadow-sm'
                              : 'bg-white border-[#E8D5BE] text-slate-800 hover:bg-[#FAF6F0]'
                          }`}
                        >
                          <div
                            className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                              isSel ? 'bg-[#C85A17] text-white' : 'bg-[#FAF6F0] text-slate-700'
                            }`}
                          >
                            <Icon className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="text-sm font-black truncate">{opt.label}</div>
                            <div className="text-[10px] font-bold text-slate-500 truncate">
                              {opt.shortLabel}
                            </div>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  {/* מסך משנה ייעודי לפי אמצעי התשלום שנבחר */}
                  <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5 space-y-3">
                    {paymentMethod === 'cash' && (
                      <div className="space-y-2">
                        <div className="flex items-center gap-2 text-emerald-900 font-extrabold text-xs">
                          <Banknote className="w-4 h-4 text-emerald-700 shrink-0" />
                          <span>תשלום במזומן בעת האיסוף בדוכן או במסירה</span>
                        </div>
                        <input
                          type="text"
                          value={paymentNote}
                          onChange={(e) => setPaymentNote(e.target.value)}
                          placeholder="הערת תשלום (אופציונלי)"
                          className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-semibold"
                        />
                      </div>
                    )}

                    {(paymentMethod === 'bit' || paymentMethod === 'paybox') && (
                      <div className="space-y-3">
                        <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#F3E9DC]">
                          <span className="text-xs font-extrabold text-slate-700">
                            מספר להעברה ({paymentMethod === 'bit' ? 'ביט' : 'פייבוקס'}):
                          </span>
                          <div className="flex items-center gap-1.5">
                            <span className="text-xs font-black text-slate-900 tabular-nums" dir="ltr">
                              {paymentChannels.paymentPhoneDisplay || 'לא הוגדר'}
                            </span>
                            {paymentChannels.paymentPhoneDisplay && (
                              <button
                                type="button"
                                onClick={() => void handleCopyPaymentPhone()}
                                className="px-2 py-1 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] text-[11px] font-extrabold text-slate-700 inline-flex items-center gap-1"
                              >
                                {copiedPhone ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                                <span>{copiedPhone ? 'הועתק' : 'העתק'}</span>
                              </button>
                            )}
                          </div>
                        </div>

                        <button
                          type="button"
                          onClick={() => void handleOpenPayApp(paymentMethod)}
                          className={`w-full py-2.5 px-3 rounded-xl text-white text-xs font-extrabold flex items-center justify-center gap-2 ${
                            paymentMethod === 'bit'
                              ? 'bg-[#0099A8] hover:bg-[#00828F]'
                              : 'bg-[#4338CA] hover:bg-[#3730A3]'
                          }`}
                        >
                          <ExternalLink className="w-4 h-4" />
                          <span>
                            {paymentMethod === 'bit'
                              ? 'פתח אפליקציית Bit (ומעתיק מספר)'
                              : 'פתח אפליקציית PayBox (ומעתיק מספר)'}
                          </span>
                        </button>

                        <input
                          type="text"
                          value={paymentReference}
                          onChange={(e) => setPaymentReference(e.target.value)}
                          placeholder="מספר אסמכתא / שם המשלם (אופציונלי)"
                          className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-semibold"
                        />

                        <PaymentProofUpload
                          proofImage={paymentProofImage}
                          onChangeProofImage={setPaymentProofImage}
                          reference={paymentReference}
                          onChangeReference={setPaymentReference}
                        />
                      </div>
                    )}

                    {paymentMethod === 'transfer' && (
                      <div className="space-y-3">
                        <div className="p-3 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-xs text-slate-700 space-y-1">
                          <div className="font-extrabold text-slate-900">פרטי העברה בנקאית</div>
                          {paymentChannels.bankTransferDetails ? (
                            <div className="whitespace-pre-line font-semibold">
                              {paymentChannels.bankTransferDetails}
                            </div>
                          ) : (
                            <div className="text-slate-600">
                              פרטי חשבון להעברה בנקאית יימסרו בוואטסאפ לאחר אישור ההזמנה או לפי תיאום מול הדוכן.
                            </div>
                          )}
                        </div>

                        <input
                          type="text"
                          value={paymentReference}
                          onChange={(e) => setPaymentReference(e.target.value)}
                          placeholder="מספר אסמכתא / הערת העברה (אופציונלי)"
                          className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-semibold"
                        />

                        <PaymentProofUpload
                          proofImage={paymentProofImage}
                          onChangeProofImage={setPaymentProofImage}
                          reference={paymentReference}
                          onChangeReference={setPaymentReference}
                        />
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          )}

          {/* ============== שלב 6: אישור והצלחה ============== */}
          {step === 6 && completedReceipt && (
            <div className="py-4 space-y-4 text-center">
              <div className="w-16 h-16 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center mx-auto shadow-sm">
                <CheckCircle2 className="w-9 h-9" />
              </div>
              <div className="space-y-1">
                <h3 className="text-xl font-black text-slate-900">
                  {completedReceipt.isEdit ? 'ההזמנה עודכנה בהצלחה' : 'ההזמנה בוצעה בהצלחה'}
                </h3>
                {completedReceipt.orderId > 0 && (
                  <div className="inline-block px-3 py-1 rounded-full bg-[#231A14] text-amber-300 text-sm font-black tabular-nums">
                    הזמנה {formatOrderCode(completedReceipt.orderId)}
                  </div>
                )}
              </div>

              <div className="bg-white rounded-2xl border border-[#E8D5BE] p-4 text-right space-y-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-slate-500 font-bold">שם:</span>
                  <span className="font-extrabold text-slate-900">{completedReceipt.customerName}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 font-bold">מועד:</span>
                  <span className="font-extrabold text-slate-900">
                    {formatFridayLabel(completedReceipt.fridayDate)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 font-bold">פריטים:</span>
                  <span className="font-extrabold text-slate-900 tabular-nums">
                    {completedReceipt.totalUnits} יח׳
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500 font-bold">אמצעי תשלום:</span>
                  <span className="font-extrabold text-slate-900">
                    {completedReceipt.paymentMethodLabel}
                  </span>
                </div>
                <div className="pt-2 border-t border-[#F3E9DC] flex justify-between text-sm">
                  <span className="font-extrabold text-slate-700">סה״כ:</span>
                  <span className="font-black text-[#C85A17] tabular-nums">
                    {formatILS(completedReceipt.totalAmount)}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    const text = buildReceiptShareText();
                    const targetPhone =
                      role === 'customer' ? ORDERS_WHATSAPP_PHONE : phoneInput.replace(/\D/g, '') || undefined;
                    window.open(buildWhatsAppShareUrl(text, targetPhone), '_blank', 'noopener,noreferrer');
                  }}
                  className="h-11 rounded-xl bg-[#25D366] hover:bg-[#1ebe5d] text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
                >
                  <MessageCircle className="w-4 h-4" />
                  <span>שלח בוואטסאפ</span>
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await copyTextSafe(buildReceiptShareText());
                    setCopiedSummary(true);
                    window.setTimeout(() => setCopiedSummary(false), 2000);
                  }}
                  className="h-11 rounded-xl bg-white border border-[#E8D5BE] text-slate-800 text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
                >
                  {copiedSummary ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                  <span>{copiedSummary ? 'הועתק ✓' : 'העתק אישור'}</span>
                </button>
              </div>
            </div>
          )}
        </main>

        {/* כפתור פעולה ראשי קבוע בתחתית עם safe-area — לעולם לא נחתך מאחורי סרגל הדפדפן */}
        <footer
          className="shrink-0 bg-white border-t border-[#E8D5BE] px-3 pt-2.5"
          style={{ paddingBottom: 'max(0.85rem, env(safe-area-inset-bottom))' }}
        >
          {step === 1 && (
            <button
              type="button"
              onClick={validateStep1AndAdvance}
              className="w-full h-12 rounded-2xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-sm font-black shadow-sm transition-colors"
            >
              הכנס
            </button>
          )}

          {step === 2 && (
            <button
              type="button"
              onClick={() => {
                setShowWhatsAppParser(false);
                setStep(3);
              }}
              className="w-full h-12 rounded-2xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-sm font-black shadow-sm transition-colors"
            >
              המשך למוצרים
            </button>
          )}

          {step === 3 && (
            <button
              type="button"
              onClick={() => {
                setError('');
                setStep(4);
              }}
              className="w-full h-12 rounded-2xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-sm font-black shadow-sm transition-colors flex items-center justify-center gap-2 tabular-nums"
            >
              <span>המשך לסל</span>
              {totals.units > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-white/20 text-xs font-black">
                  {totals.units} יח׳ · {formatCompactILS(totals.amount)}
                </span>
              )}
            </button>
          )}

          {step === 4 && (
            <button
              type="button"
              disabled={selectedItems.length === 0}
              onClick={() => {
                setError('');
                setStep(5);
              }}
              className="w-full h-12 rounded-2xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-45 text-white text-sm font-black shadow-sm transition-colors"
            >
              המשך לתשלום
            </button>
          )}

          {step === 5 && (
            <button
              type="button"
              disabled={saving || selectedItems.length === 0}
              onClick={handleConfirmSubmit}
              className="w-full h-12 rounded-2xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-45 text-white text-sm font-black shadow-sm transition-colors"
            >
              {saving ? 'שומר...' : mode === 'edit' ? 'שמירת שינויים' : 'אישור הזמנה'}
            </button>
          )}

          {step === 6 && completedReceipt && (
            <div className="grid grid-cols-2 gap-2">
              {onViewOrder && completedReceipt.orderId > 0 ? (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onViewOrder(completedReceipt.orderId);
                  }}
                  className="h-11 rounded-2xl bg-[#231A14] text-white text-xs font-black"
                >
                  צפייה בהזמנה
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setCompletedReceipt(null);
                    setQuantities({});
                    setNotes('');
                    setPaymentReference('');
                    setPaymentNote('');
                    setPaymentProofImage(null);
                    setStep(1);
                  }}
                  className="h-11 rounded-2xl bg-[#FFF7ED] border border-[#C85A17] text-[#9A3412] text-xs font-black"
                >
                  הזמנה חדשה
                </button>
              )}
              <button
                type="button"
                onClick={onClose}
                className="h-11 rounded-2xl bg-[#C85A17] text-white text-xs font-black"
              >
                סגור
              </button>
            </div>
          )}
        </footer>
      </div>

      {/* ============== Quick-Add Sheet (החלטה 1ב): שורה גדולה ל-"יחידה" ושורה גדולה ל-"מארז", +1 בכל נגיעה + "-" ============== */}
      <BottomSheet
        open={Boolean(activeQuickAddGroup)}
        onClose={() => setQuickAddGroupKey(null)}
        title={activeQuickAddGroup ? activeQuickAddGroup.title : ''}
        subtitle="נגיעה בשורה מוסיפה +1 מיד לסל"
        maxWidthClass="md:max-w-md"
      >
        {activeQuickAddGroup && (
          <div className="space-y-2.5">
            {activeQuickAddGroup.variants.map((v, vIdx) => {
              const pid = v.product.id;
              const qty = quantities[pid] || 0;
              const unitPrice = getProductUnitPrice(v.product);
              const isHighlighted = (selectedVariantByGroup[activeQuickAddGroup.key] ?? 0) === vIdx;
              const rowLabel = v.isPack
                ? `מארז (${v.label})`
                : activeQuickAddGroup.variants.length > 1
                ? v.label === 'בודד'
                  ? 'יחידה'
                  : v.label
                : 'יחידה';

              return (
                <div
                  key={pid}
                  className={`rounded-2xl border-2 overflow-hidden flex items-stretch transition-all ${
                    isHighlighted
                      ? 'border-[#C85A17] bg-[#FFF7ED]'
                      : 'border-[#E8D5BE] bg-white'
                  }`}
                >
                  {/* אזור נגיעה ראשי גדול: מוסיף +1 מיד בכל נגיעה */}
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedVariantByGroup((prev) => ({
                        ...prev,
                        [activeQuickAddGroup.key]: vIdx,
                      }));
                      setProductQty(pid, qty + 1);
                    }}
                    className="flex-1 p-3.5 text-right flex items-center justify-between gap-3 active:bg-amber-100/70 transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-black text-slate-900 flex items-center gap-1.5">
                        <span>{rowLabel}</span>
                        {isHighlighted && (
                          <span className="px-1.5 py-0.5 rounded bg-[#C85A17] text-white text-[10px] font-black">
                            נבחר
                          </span>
                        )}
                      </div>
                      <div className="text-xs font-bold text-[#C85A17] tabular-nums">
                        {formatILS(unitPrice)} · לחץ להוספת +1
                      </div>
                    </div>
                    <div
                      className={`min-w-[40px] h-10 px-2.5 rounded-xl flex items-center justify-center text-base font-black tabular-nums ${
                        qty > 0
                          ? 'bg-emerald-600 text-white shadow-sm'
                          : 'bg-[#FAF6F0] border border-[#E8D5BE] text-slate-600'
                      }`}
                    >
                      {qty}
                    </div>
                  </button>

                  {/* כפתור "-" ייעודי להפחתה */}
                  <button
                    type="button"
                    disabled={qty <= 0}
                    onClick={() => setProductQty(pid, qty - 1)}
                    aria-label={`הפחת 1 מ-${rowLabel}`}
                    className="w-14 border-r border-[#E8D5BE] bg-white hover:bg-red-50 disabled:opacity-35 text-red-700 flex items-center justify-center shrink-0 transition-colors"
                  >
                    <Minus className="w-5 h-5" />
                  </button>
                </div>
              );
            })}

            <button
              type="button"
              onClick={() => setQuickAddGroupKey(null)}
              className="w-full h-11 rounded-2xl bg-[#231A14] hover:bg-slate-800 text-white text-sm font-black"
            >
              סיום בחירה
            </button>
          </div>
        )}
      </BottomSheet>

      <SensitiveEditConfirmModal
        open={confirmPastEditOpen}
        title="אזהרה: עריכת הזמנה משישי קודם"
        description={`הזמנה #${initialOrder?.id ?? ''} שייכת לתאריך קודם (${initialOrder?.friday_date || ''}). שינוי בהזמנה היסטורית משפיע על הדוחות והיתרות ויישמר בהיסטוריית השינויים.`}
        previousValueLabel={initialOrder ? formatILS(initialOrder.total_amount) : undefined}
        newValueLabel={formatILS(totals.amount)}
        confirmLabel="אשר ועדכן הזמנה"
        onCancel={() => setConfirmPastEditOpen(false)}
        onConfirm={async (reason) => {
          setConfirmPastEditOpen(false);
          await executeSubmit(reason);
        }}
      />
    </div>
  );
}
