import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Banknote,
  Building2,
  Calendar,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Edit3,
  ExternalLink,
  Files,
  FileText,
  Home,
  ListChecks,
  Lock,
  MapPin,
  MessageCircle,
  MessageSquareText,
  Minus,
  MoreHorizontal,
  PackagePlus,
  Pencil,
  Phone,
  Plus,
  Pointer,
  Search,
  Send,
  Settings,
  ShoppingBag,
  Smartphone,
  Sparkles,
  Store,
  Trash2,
  Undo2,
  User as UserIcon,
  UserCheck,
  UserPlus,
  UtensilsCrossed,
  Wallet,
  X,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  fetchPublicCatalog,
  getOrderReceiptToken,
  getStoredPortalSessionToken,
  saveOrderReceiptToken,
  submitPublicOrder,
  uploadPaymentProofToEdge,
} from '../lib/publicEdgeApi';
import { APP_BRAND_NAME, APP_VERSION } from '../lib/version';
import {
  buildSellerOrderWhatsAppUrl,
  getBusinessConfig,
  SELLER_WHATSAPP_MISSING_ERROR,
} from '../lib/businessConfig';
import {
  formatFridayLabel,
  formatILS,
  formatOrderCode,
  getActiveWeekRange,
  getNextFridayISO,
  getUpcomingFridays,
  ORDER_STATUS_LABELS,
} from '../lib/format';
import { getOrderPaymentSummary, resolveAccountingFriday } from '../lib/accountingEngine';
import { isAtOrAfterThursdayMidnightIsrael } from '../lib/israelDate';
import { formatOrderFridayContext, getIsraelTodayISO } from '../lib/ledgerFormat';
import {
  canCustomerSelfCancel,
  isBeforePreorderCutoff,
  resolveCustomerDisplayPrice,
} from '../lib/orderCutoff';
import {
  getPaymentMethodLabel,
  loadPaymentChannelConfig,
  normalizePaymentMethod,
} from '../lib/paymentMethods';
import { getCurrentHHMM, saveOrderPaymentMeta, type PaymentMethodLabel } from '../lib/paymentMeta';
import { PRICING_MODE_LABELS } from '../lib/payerRecurring';
import { resolveUnitPrice, tierForOrder } from '../lib/pricing';
import {
  groupCustomerCatalogProducts,
  type CustomerMenuCategory,
  type CustomerProductGroup,
  type CustomerProductVariant,
} from '../lib/productArtwork';
import { pushLocalStateToCloud } from '../lib/supabaseSync';
import {
  clearOrderDraft,
  loadGuestSession,
  saveGuestSession,
  saveOrderDraft,
  type OrderDraft,
} from '../lib/guestSession';
import { appendActivityLog } from '../lib/activityLog';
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
  Transaction,
  User,
} from '../types';

export type UnifiedOrderRole = 'customer' | 'supplier' | 'manager' | 'admin';
export type UnifiedOrderMode = 'create' | 'edit';
export type UnifiedOrderStep = 1 | 2 | 3 | 4 | 5;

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
  /** מצב מוטמע במסך הבית לאורחים (מחליף את PublicStorefront / DigitalMenuPage הישנים) */
  embedded?: boolean;
  /** כפתור "כניסת ספקים / ניהול" בבר העליון במצב אורח */
  onOpenStaffLogin?: () => void;
  /** האם קיים סשן לקוח/הזמנות קודמות לחזור אליו (למשל פתיחה מ-CustomerPortal) */
  hasExistingCustomerSession?: boolean;
  /** מעבר ישיר למסך ההזמנות שלי (CustomerPortal) לאחר הזמנה או יציאה */
  onGoToMyOrders?: (customerId?: number) => void;
  /** callback מיד עם שמירת הזמנת אורח (לשמירת סשן אורח במכשיר) */
  onGuestOrderCreated?: (info: {
    customerId: number;
    orderId: number;
    name: string;
    phone: string;
  }) => void;
  /** טיוטה שמורה מקומית להמשך הזמנה בדיוק מאותו שלב */
  resumeDraft?: OrderDraft | null;
  /** callback לאחר "שמור וצא" של טיוטה מקומית */
  onDraftSaved?: () => void;
}

type CategoryTabKey = Exclude<CustomerMenuCategory, 'all'>;

const CATEGORY_TABS: Array<{ key: CategoryTabKey; label: string }> = [
  { key: 'pastries', label: 'מאפים' },
  { key: 'condiments', label: 'חילבה וסחוג' },
  { key: 'packs', label: 'מארזים' },
];

const CUSTOMER_PREPAY_OPTIONS: Array<{
  key: 'bit' | 'paybox' | 'transfer' | 'other';
  label: string;
}> = [
  { key: 'bit', label: 'ביט' },
  { key: 'paybox', label: 'פייבוקס' },
  { key: 'transfer', label: 'העברה' },
  { key: 'other', label: 'אחר' },
];

const SPECIAL_PRESETS = ['בית כנסת', 'שבת חתן', 'קידוש / אזכרה', 'אירוע משפחתי'];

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

function formatDDMM(iso: string): string {
  if (!iso || iso.length < 10) return iso;
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

function formatIsraelDateTime(date: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'Asia/Jerusalem',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const get = (t: string) => parts.find((p) => p.type === t)?.value || '';
    return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`;
  } catch {
    return date.toLocaleString('he-IL');
  }
}

function isVariantPackOrTray(v: CustomerProductVariant): boolean {
  const nm = String(v.product.name || '');
  return Boolean(
    v.isPack ||
      v.isTray ||
      v.product.sale_format === 'pack' ||
      v.product.sale_format === 'tray' ||
      (Number(v.product.units_per_pack) || 1) > 1 ||
      /מארז|מגש|שלישיה|יח['׳]/.test(nm)
  );
}

function getConfirmationStatusLabel(status?: string): string {
  if (!status || status === 'pending' || status === 'awaiting_approval') {
    return 'ממתין לאישור מוכר';
  }
  if (status === 'cancel_pending' || status === 'cancel_requested') {
    return 'ממתין לביטול';
  }
  if (status === 'received' || status === 'confirmed') {
    return 'אושר';
  }
  return ORDER_STATUS_LABELS[status as keyof typeof ORDER_STATUS_LABELS] || 'ממתין לאישור מוכר';
}

function computeDynamicSavingsPct(params: {
  displayedPrice: number;
  regularPrice?: number;
  packQty?: number;
  baseUnitPrice?: number;
}): number {
  const { displayedPrice, regularPrice = 0, packQty = 1, baseUnitPrice = 0 } = params;
  let best = 0;
  if (packQty > 1 && baseUnitPrice > 0 && displayedPrice > 0) {
    const refTotal = baseUnitPrice * packQty;
    if (refTotal > displayedPrice) {
      best = Math.max(best, Math.round(((refTotal - displayedPrice) / refTotal) * 100));
    }
  }
  if (regularPrice > displayedPrice && displayedPrice > 0) {
    best = Math.max(best, Math.round(((regularPrice - displayedPrice) / regularPrice) * 100));
  }
  return best > 0 ? best : 0;
}

type CartUnitKind = 'tray' | 'pack' | 'unit';

function getProductUnitKind(p?: Pick<Product, 'name' | 'sale_format' | 'units_per_pack'> | null): CartUnitKind {
  if (!p) return 'unit';
  const nm = String(p.name || '');
  if (p.sale_format === 'tray' || /מגש/.test(nm)) return 'tray';
  if (p.sale_format === 'pack' || (Number(p.units_per_pack) || 1) > 1 || /מארז|שלישיה/.test(nm)) {
    return 'pack';
  }
  return 'unit';
}

function formatUnitQtyLabel(kind: CartUnitKind, qty: number): string {
  if (kind === 'pack') return qty === 1 ? '1 מארז' : `${qty} מארזים`;
  if (kind === 'tray') return qty === 1 ? '1 מגש' : `${qty} מגשים`;
  return `${qty} יח'`;
}

function formatCartUnitCounts(
  counts: { packs: number; trays: number; units: number },
  withInCartSuffix = true
): string {
  const parts: string[] = [];
  if (counts.packs > 0) parts.push(formatUnitQtyLabel('pack', counts.packs));
  if (counts.trays > 0) parts.push(formatUnitQtyLabel('tray', counts.trays));
  if (counts.units > 0) parts.push(formatUnitQtyLabel('unit', counts.units));
  if (parts.length === 0) return '';
  if (!withInCartSuffix) return parts.join(' · ');
  return parts.length === 1 ? `${parts[0]} בסל` : parts.join(' · ');
}

function launchFlyToCart(
  sourceElOrRect: HTMLElement | DOMRect | null,
  targetEl: HTMLElement | null,
  badgeText: string,
  onArrive?: () => void,
  fallbackRect?: DOMRect | null
): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    onArrive?.();
    return;
  }
  const reducedMotion =
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reducedMotion || !targetEl) {
    onArrive?.();
    return;
  }
  const rawRect =
    sourceElOrRect instanceof HTMLElement
      ? sourceElOrRect.getBoundingClientRect()
      : sourceElOrRect;
  const srcRect = rawRect && rawRect.width > 0 ? rawRect : fallbackRect || null;
  const dstRect = targetEl.getBoundingClientRect();
  if (!srcRect || !srcRect.width || !dstRect.width) {
    onArrive?.();
    return;
  }

  const startX = srcRect.left + srcRect.width / 2;
  const startY = srcRect.top + srcRect.height / 2;
  const endX = dstRect.left + dstRect.width / 2;
  const endY = dstRect.top + dstRect.height / 2;
  const midX = (startX + endX) / 2;
  const midY = Math.min(startY, endY) - 48;

  const dot = document.createElement('div');
  dot.textContent = badgeText;
  dot.setAttribute('aria-hidden', 'true');
  dot.style.cssText = [
    'position:fixed',
    'left:0',
    'top:0',
    'z-index:9999',
    'pointer-events:none',
    'width:30px',
    'height:30px',
    'border-radius:9999px',
    'background:#C85A17',
    'color:#ffffff',
    'font-size:11px',
    'font-weight:900',
    'display:flex',
    'align-items:center',
    'justify-content:center',
    'box-shadow:0 6px 16px rgba(200,90,23,0.45)',
    'will-change:transform,opacity',
  ].join(';');
  document.body.appendChild(dot);

  let cleaned = false;
  const finish = () => {
    if (cleaned) return;
    cleaned = true;
    dot.remove();
    onArrive?.();
  };

  if (typeof dot.animate === 'function') {
    const anim = dot.animate(
      [
        { transform: `translate(${startX - 15}px, ${startY - 15}px) scale(1)`, opacity: 1 },
        { transform: `translate(${midX - 15}px, ${midY - 15}px) scale(1.18)`, opacity: 0.96, offset: 0.5 },
        { transform: `translate(${endX - 15}px, ${endY - 15}px) scale(0.45)`, opacity: 0.25 },
      ],
      { duration: 480, easing: 'cubic-bezier(0.22, 0.85, 0.32, 1)', fill: 'forwards' }
    );
    anim.onfinish = finish;
    anim.oncancel = finish;
    window.setTimeout(finish, 600);
  } else {
    finish();
  }
}

function deriveFlavorOptions(p: AdminProduct | Product): string[] {
  const explicit = (p as AdminProduct).flavors;
  if (Array.isArray(explicit) && explicit.length > 0) return explicit;
  const nm = String(p.name || '');
  if (/סחוג/.test(nm)) return ['סחוג ירוק', 'סחוג אדום'];
  if (/פרנה גדולה/.test(nm)) return ['שום', 'זעתר', 'שומשום'];
  if (/לחם/.test(nm) && !/שום|זעתר/.test(nm)) return ['לחם זעתר', 'לחם שום'];
  return [];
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
  embedded = false,
  onOpenStaffLogin,
  hasExistingCustomerSession = false,
  onGoToMyOrders,
  onGuestOrderCreated,
  resumeDraft = null,
  onDraftSaved,
}: UnifiedOrderFlowProps) {
  const { fridayDate: contextFriday, triggerRefresh } = useFriday();
  const { user: currentUser, realUser } = useAuth();

  const normalizedRole: 'customer' | 'supplier' | 'admin' =
    role === 'manager' || role === 'admin' ? 'admin' : role;

  // כלל הרשאה מחייב: אך ורק admin (מנהל ראשי לפי src/types.ts — לא staff/supplier/customer)
  const isStrictAdmin =
    normalizedRole === 'admin' && (currentUser?.role === 'admin' || realUser?.role === 'admin' && normalizedRole === 'admin');
  const effectiveIsAdmin = normalizedRole === 'admin' && currentUser?.role === 'admin';
  // במצב אורח (קישור לקוחות embedded או ללא משתמש לקוח מחובר) מתעלמים מ-currentUser אם הוא admin/staff באותו דפדפן
  const isGuestCustomerFlow =
    normalizedRole === 'customer' && (embedded || !currentUser || currentUser.role !== 'customer');
  const isRegisteredCustomer =
    normalizedRole === 'customer' &&
    Boolean(
      (!isGuestCustomerFlow && currentUser && (currentUser.id > 0 || currentUser.name?.trim())) ||
        (initialCustomer && initialCustomer.id > 0 && initialCustomer.name?.trim())
    );

  // שלבים גלויים בסרגל העליון: ללקוחה רשומה שלב 1 (פרטים) מדולג אוטומטית; שלב 5 הוא סטטוס "הושלם" לא-לחיץ
  const visibleSteps = useMemo<
    Array<{ id: UnifiedOrderStep; label: string; Icon: React.ComponentType<{ className?: string }> }>
  >(() => {
    const all: Array<{
      id: UnifiedOrderStep;
      label: string;
      Icon: React.ComponentType<{ className?: string }>;
    }> = [
      { id: 1, label: 'פרטים', Icon: UserIcon },
      { id: 2, label: normalizedRole === 'supplier' ? 'מחירון' : 'תפריט', Icon: UtensilsCrossed },
      { id: 3, label: 'תשלום', Icon: ListChecks },
      { id: 4, label: 'שליחה', Icon: Send },
      { id: 5, label: 'הושלם', Icon: CheckCircle2 },
    ];
    if (isRegisteredCustomer) {
      return all.filter((s) => s.id !== 1);
    }
    if (normalizedRole === 'admin') {
      // במצב מנהל אין שלב שליחה לוואטסאפ — שמירה ישירה ל-DB
      return all.filter((s) => s.id !== 4);
    }
    return all;
  }, [isRegisteredCustomer, normalizedRole]);

  // ניווט
  const [step, setStep] = useState<UnifiedOrderStep>(2);
  const [adminDrawerOpen, setAdminDrawerOpen] = useState(false);
  const [showWhatsAppParser, setShowWhatsAppParser] = useState(false);
  const [cartSummaryExpanded, setCartSummaryExpanded] = useState(false);

  // נתוני מערכת
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [allTransactions, setAllTransactions] = useState<Transaction[]>([]);
  const [bizSettings, setBizSettings] = useState<BusinessSettings | null>(null);
  const [loading, setLoading] = useState(false);

  // שלב 1: פרטים ותאריך
  const [orderFridayDate, setOrderFridayDate] = useState<string>(
    initialFridayDate || contextFriday || getNextFridayISO()
  );
  const [customerName, setCustomerName] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [selectedUser, setSelectedUser] = useState<User | null>(null);
  const [showUserSuggestions, setShowUserSuggestions] = useState(false);
  const [phoneExistsNotice, setPhoneExistsNotice] = useState(false);
  const [nameConflictError, setNameConflictError] = useState('');
  const [checkingNameConflict, setCheckingNameConflict] = useState(false);
  const [directoryMatches, setDirectoryMatches] = useState<
    Array<{ id: number; name: string; customerNumber: number; maskedPhone: string | null }>
  >([]);
  const [directoryLookupDone, setDirectoryLookupDone] = useState(false);
  const [creatingDirectoryUser, setCreatingDirectoryUser] = useState(false);

  // הגדרות מנהל (אך ורק admin במגירת ⚙)
  const [orderType, setOrderType] = useState<OrderType>(
    initialOrderType || (normalizedRole === 'supplier' ? 'supplier' : 'customer')
  );
  const [customerPriceTier, setCustomerPriceTier] = useState<'preorder_price' | 'customer_price'>('preorder_price');
  const [pricingMode, setPricingMode] = useState<DefaultPricingMode>('regular');
  const [specialEventLabel, setSpecialEventLabel] = useState('בית כנסת');
  const [midweekDeliveryEnabled, setMidweekDeliveryEnabled] = useState(false);
  const [deliveryDate, setDeliveryDate] = useState('');
  const [discountPercent, setDiscountPercent] = useState('0');
  const [fixedDiscount, setFixedDiscount] = useState('0');
  const [deliveryFee, setDeliveryFee] = useState('0');
  const [includeVat, setIncludeVat] = useState(false);
  const [managerPaidMode, setManagerPaidMode] = useState<'unpaid' | 'paid'>('unpaid');
  const [managerPaidAmount, setManagerPaidAmount] = useState('');
  const [internalNotes, setInternalNotes] = useState('');

  // שלב 2: תפריט / מחירון (טאב קטגוריה 1 בכל פעם 2א + חיפוש 🔍)
  const [activeCategory, setActiveCategory] = useState<CategoryTabKey>('pastries');
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [quantities, setQuantities] = useState<Record<number, number>>({});
  const [selectedFlavors, setSelectedFlavors] = useState<Record<number, string>>({});
  const [frozenPrices, setFrozenPrices] = useState<Record<number, number>>({});
  const [itemPriceOverrides, setItemPriceOverrides] = useState<Record<number, string>>({});

  // חלונית מוצר/כמות עם שחזור ב-"× בטל" והגנה מפני גלילה מקרית (>10px)
  const [modalGroupKey, setModalGroupKey] = useState<string | null>(null);
  const [modalActiveVariantIdx, setModalActiveVariantIdx] = useState(0);
  const [modalSnapshotQty, setModalSnapshotQty] = useState<Record<number, number>>({});
  const [modalSnapshotFlavors, setModalSnapshotFlavors] = useState<Record<number, string>>({});
  const [modalSnapshotOverrides, setModalSnapshotOverrides] = useState<Record<number, string>>({});
  const pointerDownPosRef = useRef<{ x: number; y: number } | null>(null);

  // טוסט Undo קצר (~3.5 שניות) להוספה ישירה מהירה בכפתור +
  const [undoToast, setUndoToast] = useState<{
    label: string;
    price: number;
    prevQty: Record<number, number>;
  } | null>(null);
  const undoTimerRef = useRef<number | null>(null);
  const [dateChangeToast, setDateChangeToast] = useState<string | null>(null);
  const dateToastTimerRef = useRef<number | null>(null);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; title: string } | null>(null);
  const [exitConfirmOpen, setExitConfirmOpen] = useState(false);
  const [exitToast, setExitToast] = useState<string | null>(null);
  const exitToastTimerRef = useRef<number | null>(null);
  const [noWhatsappOpen, setNoWhatsappOpen] = useState(false);

  // שלב 3: תשלום (ברירת מחדל "שלם עכשיו" מודגש בצבע המותג הראשי; החלפה חופשית מול "תשלום בדוכן")
  const [payAtStall, setPayAtStall] = useState(false);
  const [prepayMethod, setPrepayMethod] = useState<'bit' | 'paybox' | 'transfer' | 'other'>('bit');
  const [paymentReference, setPaymentReference] = useState('');
  const [paymentProofImage, setPaymentProofImage] = useState<string | null>(null);
  const [isEditingExistingPayment, setIsEditingExistingPayment] = useState(false);
  const [adminPaymentAmountInput, setAdminPaymentAmountInput] = useState('');
  const [adminPaymentDate, setAdminPaymentDate] = useState(() => getIsraelTodayISO());
  const [paymentMethodSelected, setPaymentMethodSelected] = useState(false);
  const [bitAmountEditing, setBitAmountEditing] = useState(false);
  const [customerBitAmountInput, setCustomerBitAmountInput] = useState('');
  const adminAmountInputRef = useRef<HTMLInputElement | null>(null);
  const modalTriggerRectRef = useRef<DOMRect | null>(null);
  const cartIconRef = useRef<HTMLDivElement | null>(null);
  const [cartPulse, setCartPulse] = useState(false);
  const cartPulseTimerRef = useRef<number | null>(null);
  const [notes, setNotes] = useState('');
  const [copiedPhone, setCopiedPhone] = useState(false);

  // שלב 4 & 5: שליחה ואישור + ביטול עצמי עד חמישי 23:59:59 IST
  const [completedReceipt, setCompletedReceipt] = useState<{
    orderId: number;
    customerId?: number;
    customerName: string;
    fridayDate: string;
    totalUnits: number;
    totalAmount: number;
    paymentMethodLabel: string;
    whatsappUrl: string;
    items: Array<{ name: string; quantity: number; lineTotal: number; flavor?: string }>;
    isEdit: boolean;
    status?: string;
    cancelled?: boolean;
    cancelMessage?: string;
    sentChannel?: 'whatsapp' | 'direct';
    contactPhone?: string;
    whatsappPopupBlocked?: boolean;
  } | null>(null);
  const [cancellingOrder, setCancellingOrder] = useState(false);
  const stepRef = useRef<UnifiedOrderStep>(step);
  stepRef.current = step;
  const catalogLoadInFlightRef = useRef(false);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [catalogError, setCatalogError] = useState('');
  const [confirmPastEditOpen, setConfirmPastEditOpen] = useState(false);
  const [showWelcomeIntro, setShowWelcomeIntro] = useState<boolean>(() =>
    Boolean(embedded && normalizedRole === 'customer' && !hasExistingCustomerSession && !initialCustomer && !initialOrder)
  );
  const [bitClickedAt, setBitClickedAt] = useState<string | null>(initialOrder?.bitClickedAt || null);
  const [bitReceiptScreenOpen, setBitReceiptScreenOpen] = useState(false);
  const [pendingPaymentSwitch, setPendingPaymentSwitch] = useState<{
    apply: () => void;
  } | null>(null);
  const [frenaFlavorCounts, setFrenaFlavorCounts] = useState<Record<number, Record<string, number>>>({});

  const wasOpenRef = useRef(false);
  const catalogReqIdRef = useRef(0);
  const productsCountRef = useRef(0);
  productsCountRef.current = products.length;
  const [postOrderPaymentDetails, setPostOrderPaymentDetails] = useState<{
    paymentPhone?: string;
    bitLink?: string;
    payboxLink?: string;
  } | null>(null);
  const fridayOptions = useMemo(() => getUpcomingFridays(5), []);
  const bizConfig = useMemo(() => getBusinessConfig(bizSettings), [bizSettings]);
  const paymentChannels = useMemo(() => {
    const base = loadPaymentChannelConfig(bizSettings);
    if (!postOrderPaymentDetails) return base;
    const phone = String(postOrderPaymentDetails.paymentPhone || '').trim();
    return {
      ...base,
      ...(phone
        ? {
            paymentPhoneDisplay: phone,
            paymentPhoneClean: phone.replace(/[^\d]/g, ''),
          }
        : {}),
      ...(postOrderPaymentDetails.bitLink ? { bitLink: postOrderPaymentDetails.bitLink } : {}),
      ...(postOrderPaymentDetails.payboxLink ? { payboxLink: postOrderPaymentDetails.payboxLink } : {}),
    };
  }, [bizSettings, postOrderPaymentDetails]);
  const isPreorderWindow = useMemo(
    () => isBeforePreorderCutoff(orderFridayDate, mode === 'edit' ? initialOrder?.created_at : undefined),
    [orderFridayDate, mode, initialOrder?.created_at]
  );

  const hydrateOnOpen = useCallback(() => {
    const srcOrder = mode === 'edit' ? initialOrder : duplicateFromOrder;
    const defaultFri =
      (mode === 'edit' && initialOrder?.friday_date) ||
      initialFridayDate ||
      contextFriday ||
      getNextFridayISO();

    // פתיחה: edit -> שלב 3 (סיכום); לקוחה רשומה -> שלב 2 (תפריט ישירות!); אחרת שלב 1
    if (mode === 'edit') {
      setStep(3);
    } else if (isRegisteredCustomer) {
      setStep(2);
    } else {
      setStep(1);
    }

    setAdminDrawerOpen(false);
    setShowWhatsAppParser(false);
    setCartSummaryExpanded(false);
    setModalGroupKey(null);
    setSearchOpen(false);
    setSearchQuery('');
    setActiveCategory('pastries');
    setCompletedReceipt(null);
    setError('');
    setConfirmPastEditOpen(false);
    setOrderFridayDate(defaultFri);

    if (mode === 'edit' && initialOrder) {
      setOrderType(initialOrder.order_type || (normalizedRole === 'supplier' ? 'supplier' : 'customer'));
      setCustomerPriceTier(
        initialOrder.price_tier === 'customer_price' ? 'customer_price' : 'preorder_price'
      );
      setPricingMode('regular');
      setSpecialEventLabel(initialOrder.special_event_label || 'בית כנסת');
      setMidweekDeliveryEnabled(
        Boolean(initialOrder.delivery_date && initialOrder.delivery_date !== initialOrder.friday_date)
      );
      setDeliveryDate(initialOrder.delivery_date || '');
      setCustomerName(initialOrder.recipient_name || currentUser?.name || '');
      setPhoneInput(initialOrder.user_phone || (normalizedRole !== 'admin' ? currentUser?.phone || '' : ''));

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
      setSelectedFlavors({});
      setDiscountPercent(String(initialOrder.discount_percent ?? 0));
      setFixedDiscount(
        String(
          initialOrder.fixed_discount !== undefined
            ? initialOrder.fixed_discount
            : (initialOrder.discount_percent ?? 0) > 0
            ? 0
            : initialOrder.credit_discount || 0
        )
      );
      setDeliveryFee(String(initialOrder.delivery_fee ?? 0));
      setIncludeVat(Boolean(initialOrder.include_vat));
      setManagerPaidMode((initialOrder.paid_amount || 0) > 0 ? 'paid' : 'unpaid');
      setManagerPaidAmount((initialOrder.paid_amount || 0) > 0 ? String(initialOrder.paid_amount) : '');
      setAdminPaymentAmountInput((initialOrder.paid_amount || 0) > 0 ? String(initialOrder.paid_amount) : '');
      setIsEditingExistingPayment(false);
      setPayAtStall((initialOrder.paid_amount || 0) <= 0 && !initialOrder.payment_proof_image);
      setPrepayMethod('bit');
      setPaymentReference(initialOrder.payment_reference || '');
      setPaymentProofImage(initialOrder.payment_proof_image || null);
      setNotes(initialOrder.notes || '');
      setInternalNotes('');
    } else {
      setOrderType(
        initialOrderType || (normalizedRole === 'supplier' ? 'supplier' : 'customer')
      );
      setCustomerPriceTier('preorder_price');
      setPricingMode(initialCustomer?.default_pricing_mode || 'regular');
      setSpecialEventLabel('בית כנסת');
      setMidweekDeliveryEnabled(false);
      setDeliveryDate('');
      setFrozenPrices({});
      setItemPriceOverrides({});
      setSelectedFlavors({});

      if (normalizedRole === 'customer' || normalizedRole === 'supplier') {
        if (isGuestCustomerFlow) {
          setCustomerName(initialCustomer?.name || '');
          setPhoneInput(initialCustomer?.phone || '');
          setSelectedUser(initialCustomer || null);
        } else {
          setCustomerName(initialCustomer?.name || currentUser?.name || '');
          setPhoneInput(initialCustomer?.phone || currentUser?.phone || '');
          setSelectedUser(initialCustomer || currentUser || null);
        }
      } else if (initialCustomer) {
        setCustomerName(initialCustomer.name || '');
        setPhoneInput(initialCustomer.phone || '');
        setSelectedUser(initialCustomer);
        setOrderType(initialOrderType || (initialCustomer.role === 'supplier' ? 'supplier' : 'customer'));
      } else {
        setCustomerName('');
        setPhoneInput('');
        setSelectedUser(null);
      }

      if (resumeDraft && mode === 'create') {
        if (resumeDraft.fridayDate) setOrderFridayDate(resumeDraft.fridayDate);
        setQuantities(resumeDraft.quantities || {});
        setSelectedFlavors(resumeDraft.selectedFlavors || {});
        setNotes(resumeDraft.notes || '');
        setPayAtStall(Boolean(resumeDraft.payAtStall));
        setPrepayMethod(resumeDraft.prepayMethod || 'bit');
        setPaymentReference(resumeDraft.paymentReference || '');
        setStep(resumeDraft.step || 2);
      } else if (srcOrder && mode === 'create') {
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
      setIncludeVat(false);
      setManagerPaidMode('unpaid');
      setManagerPaidAmount('');
      setAdminPaymentAmountInput('');
      setIsEditingExistingPayment(false);
      if (!resumeDraft) {
        setPayAtStall(false);
        setPrepayMethod('bit');
        setPaymentReference('');
      }
      setPaymentProofImage(null);
      setInternalNotes('');
    }
  }, [
    mode,
    initialOrder,
    duplicateFromOrder,
    resumeDraft,
    initialFridayDate,
    contextFriday,
    isRegisteredCustomer,
    normalizedRole,
    currentUser,
    initialOrderType,
    initialCustomer,
  ]);

  const loadCatalog = useCallback(
    async (silent = false) => {
      if (silent && catalogLoadInFlightRef.current) return;
      catalogLoadInFlightRef.current = true;
      const reqId = ++catalogReqIdRef.current;
      if (!silent && productsCountRef.current === 0) {
        setLoading(true);
      }
      setCatalogError('');

      const withTimeout = <T,>(p: Promise<T>, ms = 5000): Promise<T> =>
        Promise.race([
          p,
          new Promise<never>((_, reject) =>
            window.setTimeout(() => reject(new Error('פג זמן טעינת התפריט')), ms)
          ),
        ]);

      const loadCatalogAndSettings = async (): Promise<{
        products: AdminProduct[];
        settings: BusinessSettings | null;
      }> => {
        if (!currentUser) {
          // שלב 3: שליפת קטלוג ציבורי מאובטח דרך public-catalog Edge Function (ללא עלויות/נתוני לקוחות/פרטי תשלום)
          try {
            const edgeCatalog = await withTimeout(fetchPublicCatalog());
            if (edgeCatalog && Array.isArray(edgeCatalog.products) && edgeCatalog.products.length > 0) {
              const mappedProducts: AdminProduct[] = edgeCatalog.products.map((p) => ({
                id: p.id,
                name: p.name,
                customer_price: p.customer_price,
                preorder_price: p.preorder_price,
                supplier_price: p.customer_price,
                cost_price: 0,
                is_active: p.is_active,
                sort_order: p.sort_order ?? 0,
                image_url: p.image_url ?? undefined,
                sale_format: p.sale_format,
                base_product_id: p.base_product_id ?? undefined,
                units_per_pack: p.units_per_pack ?? undefined,
              }));
              const edgeSettings: BusinessSettings = {
                business_name: edgeCatalog.businessPublic?.businessName || APP_BRAND_NAME,
                business_address: '',
                pickup_hours: edgeCatalog.businessPublic?.pickupHours || '08:00–13:00',
                admin_whatsapp_phone: '',
                seller_whatsapp_phone: '',
                default_delivery_fee: 0,
                whatsapp_footer: '',
              };
              return { products: mappedProducts, settings: edgeSettings };
            }
          } catch {
            // Fallback מבוקר למסלול קיים כל עוד Edge Functions טרם נפרסו בשלב 4
          }

          const pub = await withTimeout(
            apiFetch<{
              products?: AdminProduct[];
              settings?: BusinessSettings | null;
              business_name?: string;
              business_address?: string;
              pickup_hours?: string;
              admin_whatsapp_phone?: string;
              seller_whatsapp_phone?: string;
              whatsapp_footer?: string;
            }>('/api/public/storefront')
          );
          const fallbackSettings: BusinessSettings | null =
            pub.settings ||
            (pub.business_name
              ? {
                  business_name: pub.business_name,
                  business_address: pub.business_address || '',
                  pickup_hours: pub.pickup_hours || '08:00–13:00',
                  admin_whatsapp_phone: pub.seller_whatsapp_phone || pub.admin_whatsapp_phone || '',
                  seller_whatsapp_phone: pub.seller_whatsapp_phone || pub.admin_whatsapp_phone || '',
                  default_delivery_fee: 0,
                  whatsapp_footer: pub.whatsapp_footer || '',
                }
              : null);
          return { products: pub.products || [], settings: fallbackSettings };
        }
        try {
          const [prodRes, settingsRes] = await withTimeout(
            Promise.all([
              apiFetch<{ products: AdminProduct[] }>('/api/products'),
              apiFetch<{ settings: BusinessSettings }>('/api/settings').catch(() => ({
                settings: null,
              })),
            ])
          );
          return {
            products: prodRes.products || [],
            settings: settingsRes?.settings || null,
          };
        } catch {
          const pub = await withTimeout(
            apiFetch<{
              products?: AdminProduct[];
              settings?: BusinessSettings | null;
            }>('/api/public/storefront')
          );
          return {
            products: pub.products || [],
            settings: pub.settings || null,
          };
        }
      };

      const loaders: Promise<unknown>[] = [loadCatalogAndSettings()];
      if (normalizedRole === 'admin') {
        loaders.push(
          apiFetch<{ users: User[] }>('/api/users').catch(() => ({ users: [] as User[] }))
        );
        loaders.push(
          apiFetch<{ transactions: Transaction[] }>('/api/finance/transactions').catch(() => ({
            transactions: [] as Transaction[],
          }))
        );
      }

      try {
        const results = await Promise.all(loaders);
        if (reqId !== catalogReqIdRef.current) return;
        const catalogRes = results[0] as {
          products: AdminProduct[];
          settings: BusinessSettings | null;
        };
        const sortedProds = [...(catalogRes.products || [])]
          .filter((p) => p.is_active !== false)
          .sort((a, b) => (a.sort_order ?? 999) - (b.sort_order ?? 999) || a.id - b.id);
        if (sortedProds.length > 0 || productsCountRef.current === 0) {
          setProducts(sortedProds);
        }
        if (catalogRes.settings) setBizSettings(catalogRes.settings);
        if (normalizedRole === 'admin' && results[1]) {
          const usrRes = results[1] as { users: User[] };
          const nonAdmins = (usrRes.users || []).filter((u) => u.role !== 'admin');
          setUsers(nonAdmins);
          if (mode === 'edit' && initialOrder?.user_id) {
            const matched = nonAdmins.find((u) => u.id === initialOrder.user_id) || null;
            setSelectedUser(matched);
          }
        }
        if (normalizedRole === 'admin' && results[2]) {
          const txRes = results[2] as { transactions: Transaction[] };
          const loadedTxs = txRes.transactions || [];
          setAllTransactions(loadedTxs);
          if (mode === 'edit' && initialOrder) {
            const sum = getOrderPaymentSummary(initialOrder, loadedTxs);
            setAdminPaymentAmountInput(sum.paidAmount > 0 ? String(sum.paidAmount) : '');
            setAdminPaymentDate(
              sum.latestPayment?.paidAt && /^\d{4}-\d{2}-\d{2}/.test(sum.latestPayment.paidAt)
                ? sum.latestPayment.paidAt.slice(0, 10)
                : getIsraelTodayISO()
            );
            setPayAtStall(!sum.hasRecordedPayment);
            const m = sum.latestPayment?.method;
            if (m === 'bit' || m === 'paybox' || m === 'transfer' || m === 'other') {
              setPrepayMethod(m);
            }
            if (sum.latestPayment?.ref) {
              setPaymentReference(sum.latestPayment.ref);
            }
          }
        }
      } catch (err) {
        if (reqId !== catalogReqIdRef.current) return;
        const msg = err instanceof Error ? err.message : 'שגיאה בטעינת התפריט';
        setCatalogError(msg);
        if (productsCountRef.current === 0) {
          setError(msg);
        }
      } finally {
        catalogLoadInFlightRef.current = false;
        if (reqId === catalogReqIdRef.current) {
          setLoading(false);
        }
      }
    },
    [currentUser, normalizedRole, mode, initialOrder]
  );

  const hydrateOnOpenRef = useRef(hydrateOnOpen);
  hydrateOnOpenRef.current = hydrateOnOpen;
  const loadCatalogRef = useRef(loadCatalog);
  loadCatalogRef.current = loadCatalog;

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      setLoading(false);
      return;
    }
    const justOpened = !wasOpenRef.current;
    wasOpenRef.current = true;
    if (justOpened) {
      hydrateOnOpenRef.current();
      setActiveCategory('pastries');
      setSearchOpen(false);
      setSearchQuery('');
    }
    void loadCatalogRef.current(!justOpened && productsCountRef.current > 0);
  }, [open, mode, initialOrder?.id]);

  useEffect(() => {
    if (!open) return;
    const onCloudUpdated = () => {
      // מונע הרצת loadCatalog(true) כפולה או מיותרת בזמן שהאשף בשלב 5 (הושלם)
      if (stepRef.current === 5 || catalogLoadInFlightRef.current) return;
      void loadCatalog(true);
    };
    const onVisRecover = () => {
      if (document.visibilityState === 'visible') {
        // שחרור מיידי של דגלי טעינה/שמירה ונעילות DOM בחזרה מביט / וואטסאפ
        setSaving(false);
        setCancellingOrder(false);
        if (typeof document !== 'undefined' && document.body) {
          document.body.style.overflow = '';
          document.body.style.pointerEvents = '';
        }
      }
    };
    window.addEventListener('fsm-cloud-data-updated', onCloudUpdated);
    document.addEventListener('visibilitychange', onVisRecover);
    return () => {
      window.removeEventListener('fsm-cloud-data-updated', onCloudUpdated);
      document.removeEventListener('visibilitychange', onVisRecover);
    };
  }, [open, loadCatalog]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (lightboxImage) {
          setLightboxImage(null);
          return;
        }
        if (exitConfirmOpen) {
          setExitConfirmOpen(false);
          return;
        }
        if (!modalGroupKey && !confirmPastEditOpen && !adminDrawerOpen) {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, lightboxImage, exitConfirmOpen, modalGroupKey, confirmPastEditOpen, adminDrawerOpen]);

  // בדיקת טלפון קיים מאובטחת פרטיות (לשלב 1 בלבד)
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
    const t = window.setTimeout(() => {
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
      window.clearTimeout(t);
    };
  }, [open, step, phoneInput]);

  // זיהוי שם בזמן אמת אך ורק מול האלפון (db.users) בשלב 1 לאורחים
  useEffect(() => {
    if (!open || step !== 1 || normalizedRole !== 'customer' || isRegisteredCustomer) {
      setDirectoryMatches([]);
      setDirectoryLookupDone(false);
      return;
    }
    const clean = customerName.trim();
    if (clean.length < 2) {
      setDirectoryMatches([]);
      setDirectoryLookupDone(false);
      return;
    }
    let cancelled = false;
    const t = window.setTimeout(() => {
      apiFetch<{
        matches?: Array<{
          id: number;
          name: string;
          customerNumber: number;
          maskedPhone: string | null;
        }>;
      }>(`/api/public/directory-lookup?name=${encodeURIComponent(clean)}`)
        .then((res) => {
          if (!cancelled) {
            setDirectoryMatches(res.matches || []);
            setDirectoryLookupDone(true);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setDirectoryMatches([]);
            setDirectoryLookupDone(false);
          }
        });
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [open, step, normalizedRole, isRegisteredCustomer, customerName]);

  const activeTier = useMemo(() => {
    if (normalizedRole === 'supplier') return 'supplier_price' as const;
    if (normalizedRole === 'customer') {
      return isPreorderWindow ? ('preorder_price' as const) : ('customer_price' as const);
    }
    return tierForOrder(orderType, isPreorderWindow ? customerPriceTier : 'customer_price');
  }, [normalizedRole, isPreorderWindow, orderType, customerPriceTier]);

  const getProductUnitPrice = useCallback(
    (p: Product): number => {
      const adminP = p as AdminProduct;
      if (effectiveIsAdmin) {
        const rawOv = itemPriceOverrides[p.id];
        const ov = rawOv !== undefined && rawOv.trim() !== '' ? Number(rawOv) : undefined;
        if (ov !== undefined && !Number.isNaN(ov) && ov >= 0) return round2(ov);
      }
      if (mode === 'edit' && frozenPrices[p.id] !== undefined) {
        return frozenPrices[p.id];
      }
      if (effectiveIsAdmin && pricingMode === 'cost') {
        return round2(Number(adminP.cost_price) || 0);
      }
      if (normalizedRole === 'supplier') {
        const sp = Number(p.supplier_price);
        return !Number.isNaN(sp) && sp > 0 ? round2(sp) : round2(Number(p.customer_price) || 0);
      }
      if (normalizedRole === 'customer') {
        return resolveCustomerDisplayPrice({
          product: p,
          user: currentUser,
          fridayDate: orderFridayDate,
          submittedAt: mode === 'edit' ? initialOrder?.created_at : undefined,
        });
      }
      return resolveUnitPrice(adminP, activeTier, selectedUser?.custom_prices, p.id);
    },
    [
      effectiveIsAdmin,
      itemPriceOverrides,
      mode,
      frozenPrices,
      pricingMode,
      normalizedRole,
      currentUser,
      orderFridayDate,
      initialOrder?.created_at,
      activeTier,
      selectedUser?.custom_prices,
    ]
  );

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const allGroups = useMemo(() => groupCustomerCatalogProducts(products), [products]);

  // סינון קטגוריות: כל מוצר פעיל מופיע בקטגוריה שלו, וטאב "מארזים" מציג כל מוצר שהוא מארז או כולל וריאנט מארז/מגש
  const visibleGroups = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (searchOpen && q) {
      return allGroups.filter(
        (g) =>
          g.title.toLowerCase().includes(q) ||
          g.variants.some((v) => v.product.name.toLowerCase().includes(q))
      );
    }
    if (activeCategory === 'packs') {
      return allGroups.filter(
        (g) =>
          g.category === 'packs' ||
          g.hasPackVariant ||
          g.variants.some(
            (v) =>
              isVariantPackOrTray(v) ||
              (v.unitsPerPack || 1) > 1 ||
              v.product.sale_format === 'pack' ||
              v.product.sale_format === 'tray'
          )
      );
    }
    return allGroups.filter((g) => g.category === activeCategory);
  }, [allGroups, activeCategory, searchOpen, searchQuery]);

  const activeModalGroup = useMemo(
    () => (modalGroupKey ? allGroups.find((g) => g.key === modalGroupKey) || null : null),
    [allGroups, modalGroupKey]
  );

  const selectedItems = useMemo(() => {
    return Object.entries(quantities)
      .filter(([, qty]) => qty > 0)
      .map(([pidStr, qty]) => {
        const pid = Number(pidStr);
        const prod = productById.get(pid);
        const unitPrice = prod ? getProductUnitPrice(prod) : frozenPrices[pid] || 0;
        const flavor = selectedFlavors[pid] || '';
        const unitKind = getProductUnitKind(prod);
        const baseProd = prod?.base_product_id ? productById.get(prod.base_product_id) : undefined;
        const packQty = Math.max(1, Number(prod?.units_per_pack) || 1);
        const regularUnitRef = (() => {
          if (!prod || !isPreorderWindow || normalizedRole === 'supplier') return unitPrice;
          const regDirect = Number(prod.customer_price) || 0;
          const regFromBase =
            packQty > 1 && baseProd ? (Number(baseProd.customer_price) || 0) * packQty : 0;
          return Math.max(unitPrice, regDirect, regFromBase);
        })();
        const lineTotal = round2(unitPrice * qty);
        const regularLineTotal = round2(regularUnitRef * qty);
        const savingsILS = Math.max(0, round2(regularLineTotal - lineTotal));
        const discountPct =
          regularLineTotal > 0 && savingsILS > 0.005
            ? Math.round((savingsILS / regularLineTotal) * 100)
            : 0;
        return {
          product_id: pid,
          name: prod?.name || initialOrder?.items.find((i) => i.product_id === pid)?.product_name || `מוצר #${pid}`,
          qty,
          unitKind,
          unitPrice,
          lineTotal,
          regularLineTotal,
          savingsILS,
          discountPct,
          flavor,
        };
      });
  }, [quantities, productById, getProductUnitPrice, frozenPrices, selectedFlavors, initialOrder, isPreorderWindow, normalizedRole]);

  const cartBreakdownCounts = useMemo(() => {
    const counts = { packs: 0, trays: 0, units: 0 };
    for (const it of selectedItems) {
      if (it.unitKind === 'pack') counts.packs += it.qty;
      else if (it.unitKind === 'tray') counts.trays += it.qty;
      else counts.units += it.qty;
    }
    return counts;
  }, [selectedItems]);

  const earlyBirdOrderSavings = useMemo(() => {
    if (!isPreorderWindow || normalizedRole === 'supplier') {
      return { regularTotal: 0, savingsILS: 0, discountPct: 0 };
    }
    const regularTotal = round2(selectedItems.reduce((s, it) => s + it.regularLineTotal, 0));
    const currentTotal = round2(selectedItems.reduce((s, it) => s + it.lineTotal, 0));
    const savingsILS = Math.max(0, round2(regularTotal - currentTotal));
    const discountPct =
      regularTotal > 0 && savingsILS > 0.005 ? Math.round((savingsILS / regularTotal) * 100) : 0;
    return { regularTotal, savingsILS, discountPct };
  }, [selectedItems, isPreorderWindow, normalizedRole]);

  const totals = useMemo(() => {
    const units = selectedItems.reduce((s, it) => s + it.qty, 0);
    const subtotal = round2(selectedItems.reduce((s, it) => s + it.lineTotal, 0));
    if (!effectiveIsAdmin || orderType === 'charity') {
      return { units, subtotal, totalDiscount: 0, delivery: 0, vat: 0, amount: orderType === 'charity' ? 0 : subtotal };
    }
    const pct = Math.max(0, Math.min(100, Number(discountPercent) || 0));
    const fixed = Math.max(0, Number(fixedDiscount) || 0);
    const deliv = Math.max(0, Number(deliveryFee) || 0);
    const pctILS = pct > 0 ? round2((subtotal * pct) / 100) : 0;
    const totalDiscount = round2(pctILS + fixed);
    const preVat = Math.max(0, round2(subtotal + deliv - totalDiscount));
    const vat = includeVat ? round2(preVat * 0.18) : 0;
    return { units, subtotal, totalDiscount, delivery: deliv, vat, amount: round2(preVat + vat) };
  }, [selectedItems, effectiveIsAdmin, orderType, discountPercent, fixedDiscount, deliveryFee, includeVat]);

  // מקור אמת יחיד למצב התשלום בעריכת מנהל (מתוך הכרטסת)
  const editPaymentSummary = useMemo(() => {
    if (!effectiveIsAdmin || mode !== 'edit' || !initialOrder) return null;
    return getOrderPaymentSummary(initialOrder, allTransactions, {
      effectiveTotalOverride: totals.amount,
    });
  }, [effectiveIsAdmin, mode, initialOrder, allTransactions, totals.amount]);

  const isAdminPaymentLocked = Boolean(
    effectiveIsAdmin &&
      mode === 'edit' &&
      editPaymentSummary?.hasRecordedPayment &&
      !isEditingExistingPayment
  );

  const adminPaymentRawNum =
    adminPaymentAmountInput.trim() === '' ? 0 : Number(adminPaymentAmountInput);
  const adminPaymentInvalidNumber =
    Number.isNaN(adminPaymentRawNum) || adminPaymentRawNum < 0;
  const adminPaymentExceedsTotal =
    !adminPaymentInvalidNumber &&
    totals.amount > 0 &&
    adminPaymentRawNum > totals.amount + 0.005;
  const adminPaymentNum = adminPaymentInvalidNumber ? 0 : round2(adminPaymentRawNum);
  const adminPaymentError =
    effectiveIsAdmin && orderType !== 'charity' && !isAdminPaymentLocked && !payAtStall
      ? adminPaymentInvalidNumber
        ? 'יש להזין סכום תשלום תקין (0 ומעלה)'
        : adminPaymentExceedsTotal
        ? `לא ניתן להזין סכום גבוה מסך הכל ההזמנה (${formatILS(totals.amount)})`
        : ''
      : '';

  // סכום ביט אחיד בשלב 3 (נעול כברירת מחדל על totals.amount ונפתח בלחיצה על עיפרון; בלקוח — הצהרה בלבד לממתין לאישור)
  const isBitActive = paymentMethodSelected && !payAtStall && prepayMethod === 'bit';
  const isMethodLockedByChoice = paymentMethodSelected && !isAdminPaymentLocked;
  const activeBitAmountStr = effectiveIsAdmin
    ? adminPaymentAmountInput !== ''
      ? adminPaymentAmountInput
      : String(totals.amount)
    : customerBitAmountInput !== ''
    ? customerBitAmountInput
    : String(totals.amount);
  const activeBitRawNum = activeBitAmountStr.trim() === '' ? 0 : Number(activeBitAmountStr);
  const bitAmountInvalid = Number.isNaN(activeBitRawNum) || activeBitRawNum < 0;
  const bitAmountExceeds = !bitAmountInvalid && totals.amount > 0 && activeBitRawNum > totals.amount + 0.005;
  const bitPayNow = bitAmountInvalid ? 0 : round2(Math.min(totals.amount, activeBitRawNum));
  const bitRemaining = Math.max(0, round2(totals.amount - bitPayNow));
  const bitAmountError =
    isBitActive && !isAdminPaymentLocked
      ? bitAmountInvalid
        ? 'יש להזין סכום תקין (0 ומעלה)'
        : bitAmountExceeds
        ? `לא ניתן להזין סכום גבוה מסך הכל ההזמנה (${formatILS(totals.amount)})`
        : ''
      : '';
  const isBitPartialWarning =
    isBitActive &&
    !bitAmountInvalid &&
    !bitAmountExceeds &&
    totals.amount > 0 &&
    bitPayNow < totals.amount - 0.005;

  const resetAdminPaymentToLedger = useCallback(() => {
    if (!editPaymentSummary) {
      setIsEditingExistingPayment(false);
      return;
    }
    setAdminPaymentAmountInput(
      editPaymentSummary.paidAmount > 0 ? String(editPaymentSummary.paidAmount) : ''
    );
    setPayAtStall(!editPaymentSummary.hasRecordedPayment);
    const m = editPaymentSummary.latestPayment?.method;
    if (m === 'bit' || m === 'paybox' || m === 'transfer' || m === 'other') {
      setPrepayMethod(m);
    }
    if (editPaymentSummary.latestPayment?.ref) {
      setPaymentReference(editPaymentSummary.latestPayment.ref);
    }
    setIsEditingExistingPayment(false);
    setError('');
  }, [editPaymentSummary]);

  const managerUserSuggestions = useMemo(() => {
    if (normalizedRole !== 'admin') return [];
    const q = customerName.trim();
    if (!q || selectedUser) return [];
    const pool = orderType === 'supplier' ? users.filter((u) => u.role === 'supplier') : users;
    return filterUsersByNameOrPhone(q, pool).slice(0, 6);
  }, [normalizedRole, customerName, selectedUser, orderType, users]);

  const isCustomerAddOnlyAfterMidnight = useMemo(
    () =>
      Boolean(
        mode === 'edit' &&
          normalizedRole === 'customer' &&
          !effectiveIsAdmin &&
          initialOrder &&
          isAtOrAfterThursdayMidnightIsrael(initialOrder.friday_date)
      ),
    [mode, normalizedRole, effectiveIsAdmin, initialOrder]
  );

  const initialQtyByProductId = useMemo(() => {
    const map: Record<number, number> = {};
    if (mode === 'edit' && initialOrder?.items) {
      for (const it of initialOrder.items) {
        map[it.product_id] = (map[it.product_id] || 0) + (Number(it.quantity) || 0);
      }
    }
    return map;
  }, [mode, initialOrder]);

  const setProductQty = (productId: number, nextQty: number) => {
    const desired = Math.max(0, Math.floor(nextQty));
    if (isCustomerAddOnlyAfterMidnight) {
      const minAllowed = initialQtyByProductId[productId] || 0;
      if (desired < minAllowed) {
        setError('לאחר חמישי 00:00 (שעון ישראל) ניתן להוסיף או להגדיל כמויות בלבד — להפחתה יש לפנות למוכר');
        return;
      }
    }
    setQuantities((prev) => {
      if (desired <= 0) {
        const copy = { ...prev };
        delete copy[productId];
        return copy;
      }
      return { ...prev, [productId]: desired };
    });
  };

  const triggerCartPulse = useCallback(() => {
    if (cartPulseTimerRef.current !== null) window.clearTimeout(cartPulseTimerRef.current);
    setCartPulse(true);
    cartPulseTimerRef.current = window.setTimeout(() => {
      setCartPulse(false);
      cartPulseTimerRef.current = null;
    }, 280);
  }, []);

  const triggerQuickAddVariant = (
    g: CustomerProductGroup,
    targetVariant?: CustomerProductVariant,
    sourceEl?: HTMLElement | null
  ) => {
    const chosenVar = targetVariant || g.variants[0];
    if (!chosenVar) return;
    const srcRect = sourceEl ? sourceEl.getBoundingClientRect() : null;
    const prevSnapshot = { ...quantities };
    const pid = chosenVar.product.id;
    setProductQty(pid, (quantities[pid] || 0) + 1);
    const kind = getProductUnitKind(chosenVar.product);
    launchFlyToCart(
      srcRect,
      cartIconRef.current,
      kind === 'pack' || kind === 'tray' ? '📦' : '+1',
      triggerCartPulse,
      modalTriggerRectRef.current
    );
    const price = getProductUnitPrice(chosenVar.product);
    const toastLabel =
      chosenVar.product.name && chosenVar.product.name !== g.title
        ? chosenVar.product.name
        : g.title;
    if (undoTimerRef.current !== null) window.clearTimeout(undoTimerRef.current);
    setUndoToast({ label: toastLabel, price, prevQty: prevSnapshot });
    undoTimerRef.current = window.setTimeout(() => {
      setUndoToast(null);
      undoTimerRef.current = null;
    }, 3500);
  };

  const openProductModal = (
    g: CustomerProductGroup,
    initialVariantIdx = 0,
    triggerEl?: HTMLElement | null
  ) => {
    modalTriggerRectRef.current = triggerEl ? triggerEl.getBoundingClientRect() : null;
    setModalSnapshotQty({ ...quantities });
    setModalSnapshotFlavors({ ...selectedFlavors });
    setModalSnapshotOverrides({ ...itemPriceOverrides });
    setModalActiveVariantIdx(
      Math.max(0, Math.min(initialVariantIdx, Math.max(0, g.variants.length - 1)))
    );
    setModalGroupKey(g.key);
  };

  const cancelProductModal = () => {
    setQuantities(modalSnapshotQty);
    setSelectedFlavors(modalSnapshotFlavors);
    setItemPriceOverrides(modalSnapshotOverrides);
    setModalGroupKey(null);
  };

  const buildOrderWhatsAppMessage = (
    orderId: number,
    finalName: string,
    finalPhone: string,
    friDate: string,
    pmLabel: string,
    submittedAtStr: string
  ) => {
    const lines = [
      `*הזמנה ${formatOrderCode(orderId)}*`,
      `שם לקוח: *${finalName}*`,
      ...(finalPhone ? [`טלפון: ${finalPhone}`] : []),
      `הזמנה לתאריך: ${formatFridayLabel(friDate)}`,
      `תאריך ושעת ביצוע: ${submittedAtStr}`,
      '━━━━━━━━━━━━',
      ...selectedItems.map(
        (it) =>
          `• ${it.name}${it.flavor ? ` (${it.flavor})` : ''} · ${formatUnitQtyLabel(it.unitKind, it.qty)} × ${formatILS(it.unitPrice)} = ${formatILS(it.lineTotal)}${
            it.discountPct > 0 ? ` (הנחה מכירה מוקדמת: ${it.discountPct}%)` : ''
          }`
      ),
      '━━━━━━━━━━━━',
      ...(earlyBirdOrderSavings.discountPct > 0
        ? [
            `הנחה מכירה מוקדמת: ${earlyBirdOrderSavings.discountPct}% (חיסכון ${formatILS(earlyBirdOrderSavings.savingsILS)})`,
          ]
        : []),
      `הגדרת תשלום: ${pmLabel}`,
      `סך הכל להזמנה: *${formatILS(totals.amount)}*`,
      ...(notes.trim() ? [`הערות: ${notes.trim()}`] : []),
      ...(normalizedRole === 'customer' ? ['סטטוס הזמנה: ממתין לאישור מוכר'] : []),
    ];
    return lines.join('\n');
  };

  const executeSubmit = async (
    openWhatsAppNow: boolean,
    editReason?: string,
    channelOverride?: 'whatsapp' | 'direct'
  ) => {
    const cleanName = (selectedUser?.name || customerName).trim();
    const effectiveChannel: 'whatsapp' | 'direct' =
      channelOverride === 'direct' ? 'direct' : 'whatsapp';
    if (!cleanName) {
      setError('יש להזין שם');
      setStep(1);
      return;
    }
    if (selectedItems.length === 0) {
      setError('יש לבחור לפחות מוצר אחד');
      setStep(2);
      return;
    }

    // פתיחה סינכרונית של חלון ריק בתוך ה-user gesture (לפני ה-await) כדי לצמצם חסימת popup ב-Brave
    const shouldOpenWa =
      openWhatsAppNow && normalizedRole === 'customer' && effectiveChannel !== 'direct';
    let waWin: Window | null = null;
    if (shouldOpenWa) {
      try {
        waWin = window.open('', '_blank');
      } catch {
        waWin = null;
      }
    }

    setSaving(true);
    setError('');
    try {
      let resolvedUserId: number | null =
        normalizedRole === 'admin'
          ? selectedUser?.id ?? initialOrder?.user_id ?? null
          : targetSupplierId ?? currentUser?.id ?? null;

      if (
        normalizedRole === 'admin' &&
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
          // ממשיכים עם שם בלבד
        }
      }

      const itemsPayload = selectedItems.map((it) => {
        const rawOv = effectiveIsAdmin ? itemPriceOverrides[it.product_id] : undefined;
        const hasOv =
          rawOv !== undefined && rawOv.trim() !== '' && !Number.isNaN(Number(rawOv)) && Number(rawOv) >= 0;
        const prod = productById.get(it.product_id);
        const resolvedOverridePrice =
          effectiveIsAdmin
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

      const resolvedDeliveryDate =
        effectiveIsAdmin && midweekDeliveryEnabled && deliveryDate ? deliveryDate : null;
      const resolvedAccountingFriday = resolvedDeliveryDate
        ? resolveAccountingFriday(resolvedDeliveryDate)
        : orderFridayDate || initialOrder?.friday_date || getNextFridayISO();

      const chosenPm: PaymentMethod = payAtStall
        ? 'cash'
        : normalizePaymentMethod(prepayMethod, 'other');

      const flavorNoteParts = selectedItems
        .filter((it) => it.flavor)
        .map((it) => `${it.name}: ${it.flavor}`);
      const frenaBreakdownParts = Object.entries(frenaFlavorCounts)
        .map(([pidStr, flMap]) => {
          const prod = productById.get(Number(pidStr));
          const entries = Object.entries(flMap).filter(([, c]) => c > 0);
          if (!prod || entries.length === 0) return '';
          return `${prod.name}: ${entries.map(([fl, c]) => `${fl} ×${c}`).join(', ')}`;
        })
        .filter(Boolean);
      const combinedNotes = [
        ...frenaBreakdownParts,
        flavorNoteParts.length > 0 ? `סוגים/טעמים: ${flavorNoteParts.join(', ')}` : '',
        effectiveChannel === 'direct' ? 'נשלח מהאתר ללא וואטסאפ' : '',
        notes.trim(),
        effectiveIsAdmin && internalNotes.trim() ? `פנימי: ${internalNotes.trim()}` : '',
        normalizedRole === 'admin' && phoneInput.trim() && !resolvedUserId && mode === 'create'
          ? `טלפון: ${phoneInput.trim()}`
          : '',
      ]
        .filter(Boolean)
        .join(' | ');

      const effectivePriceTier =
        normalizedRole === 'supplier' || orderType === 'supplier'
          ? 'supplier_price'
          : isPreorderWindow
          ? customerPriceTier
          : 'customer_price';

      if (effectiveIsAdmin && adminPaymentError) {
        setError(adminPaymentError);
        setStep(3);
        setSaving(false);
        return;
      }

      const step3AdminPaidValue =
        effectiveIsAdmin && orderType !== 'charity'
          ? payAtStall
            ? 0
            : adminPaymentAmountInput.trim() !== ''
            ? adminPaymentNum
            : managerPaidMode === 'paid'
            ? managerPaidAmount.trim() !== ''
              ? Math.max(0, Number(managerPaidAmount) || 0)
              : totals.amount
            : 0
          : 0;

      const adminOverridePayload = effectiveIsAdmin
        ? {
            delivery_fee: orderType === 'charity' ? 0 : Math.max(0, Number(deliveryFee) || 0),
            discount_percent:
              orderType === 'charity' ? 0 : Math.max(0, Math.min(100, Number(discountPercent) || 0)),
            fixed_discount: orderType === 'charity' ? 0 : Math.max(0, Number(fixedDiscount) || 0),
            credit_discount: orderType === 'charity' ? 0 : Math.max(0, Number(fixedDiscount) || 0),
            include_vat: orderType === 'charity' ? false : includeVat,
          }
        : {};

      let savedOrderId = initialOrder?.id || 0;
      let savedGuestCustomerId =
        selectedUser?.id ||
        initialCustomer?.id ||
        initialOrder?.user_id ||
        (isGuestCustomerFlow ? loadGuestSession()?.customerId || 0 : 0);

      if (mode === 'edit' && initialOrder && isGuestCustomerFlow) {
        const payPrefVal = payAtStall
          ? 'cash_pickup'
          : prepayMethod === 'bit'
          ? 'bit'
          : prepayMethod === 'paybox'
          ? 'paybox'
          : prepayMethod === 'transfer'
          ? 'bank_transfer'
          : 'cash_pickup';
        const res = await apiFetch<{ id?: number; customer_id?: number; user_id?: number }>(
          '/api/public/orders',
          {
            method: 'POST',
            body: JSON.stringify({
              replace_order_id: initialOrder.id,
              customer_id: savedGuestCustomerId || undefined,
              friday_date: resolvedAccountingFriday,
              recipient_name: cleanName,
              phone: phoneInput.trim(),
              payment_preference: payPrefVal,
              bitClickedAt: bitClickedAt || undefined,
              selectedPaymentMethod: payAtStall
                ? 'pay_at_stall'
                : prepayMethod === 'bit'
                ? 'bit'
                : prepayMethod === 'transfer'
                ? 'bank_transfer'
                : 'cash',
              sent_channel: effectiveChannel,
              notes: combinedNotes,
              items: itemsPayload,
            }),
          }
        );
        savedOrderId = Number(res.id || initialOrder.id);
        savedGuestCustomerId = Number(res.customer_id || res.user_id || savedGuestCustomerId || 0);
      } else if (mode === 'edit' && initialOrder) {
        // אם תשלום קיים נשאר נעול (המנהל ערך רק מוצרים ולא לחץ "ערוך תשלום") — לא שולחים paid_amount כדי לשמר את הכרטסת ללא שינוי
        const shouldSendPaymentUpdate = effectiveIsAdmin && !isAdminPaymentLocked;
        await apiFetch(`/api/orders/${initialOrder.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            friday_date: resolvedAccountingFriday,
            ...(effectiveIsAdmin ? { delivery_date: resolvedDeliveryDate, order_type: orderType } : {}),
            ...(effectiveIsAdmin && orderType === 'special'
              ? { special_event_label: specialEventLabel.trim() }
              : {}),
            price_tier: effectivePriceTier,
            recipient_name: cleanName,
            ...adminOverridePayload,
            ...(shouldSendPaymentUpdate
              ? {
                  paid_amount: step3AdminPaidValue,
                  payment_method: chosenPm,
                  paymentDate: adminPaymentDate || getIsraelTodayISO(),
                  edit_existing_payment: Boolean(editPaymentSummary?.hasRecordedPayment),
                }
              : {}),
            ...(paymentReference.trim() ? { payment_reference: paymentReference.trim() } : {}),
            ...(paymentProofImage ? { payment_proof_image: paymentProofImage } : {}),
            notes: combinedNotes,
            items: itemsPayload,
          }),
        });
        if (editReason && effectiveIsAdmin) {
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
      } else if (normalizedRole === 'supplier') {
        const res = await apiFetch<{ ok: boolean; id?: number }>('/api/supplier/orders', {
          method: 'POST',
          body: JSON.stringify({
            ...(targetSupplierId ? { supplier_id: targetSupplierId } : {}),
            friday_date: resolvedAccountingFriday,
            items: itemsPayload,
            notes: combinedNotes,
          }),
        });
        savedOrderId = Number(res.id) || 0;
      } else if (isGuestCustomerFlow) {
        const payPrefVal = payAtStall
          ? 'cash_pickup'
          : prepayMethod === 'bit'
          ? 'bit'
          : prepayMethod === 'paybox'
          ? 'paybox'
          : prepayMethod === 'transfer'
          ? 'bank_transfer'
          : 'cash_pickup';

        // שלב 3: שליחת הזמנת אורח דרך public-create-order Edge Function (טלפון אופציונלי, פרטי תשלום רק אחרי שמירה)
        let edgeSucceeded = false;
        try {
          const edgeRes = await submitPublicOrder({
            fridayDate: resolvedAccountingFriday,
            customer: {
              name: cleanName,
              phone: phoneInput.trim() || undefined,
            },
            items: itemsPayload.map((it) => ({
              productId: it.product_id,
              qty: it.quantity,
            })),
            paymentPreference: payAtStall ? 'pay_at_stall' : 'bit',
            notes: combinedNotes,
          });
          if (edgeRes?.orderId) {
            savedOrderId = Number(edgeRes.orderId) || 0;
            savedGuestCustomerId = Number(edgeRes.customerId || savedGuestCustomerId || 0);
            if (savedOrderId > 0 && edgeRes.orderReceiptToken) {
              saveOrderReceiptToken(savedOrderId, edgeRes.orderReceiptToken);
            }
            if (edgeRes.paymentDetails) {
              setPostOrderPaymentDetails(edgeRes.paymentDetails);
            }
            edgeSucceeded = true;
          }
        } catch {
          // Fallback מבוקר למסלול קיים כל עוד Edge Functions טרם נפרסו בשלב 4
        }

        if (!edgeSucceeded) {
          const res = await apiFetch<{
            id?: number;
            order_id?: number;
            customer_id?: number;
            user_id?: number;
            total_amount?: number;
          }>('/api/public/orders', {
            method: 'POST',
            body: JSON.stringify({
              ...(savedGuestCustomerId ? { customer_id: savedGuestCustomerId } : {}),
              friday_date: resolvedAccountingFriday,
              recipient_name: cleanName,
              phone: phoneInput.trim(),
              payment_preference: payPrefVal,
              sent_channel: effectiveChannel,
              notes: combinedNotes,
              items: itemsPayload,
            }),
          });
          savedOrderId = Number(res.id || res.order_id || 0);
          savedGuestCustomerId = Number(res.customer_id || res.user_id || savedGuestCustomerId || 0);
        }

        if (savedGuestCustomerId > 0) {
          saveGuestSession({
            customerId: savedGuestCustomerId,
            name: cleanName,
            phone: phoneInput.trim(),
            orderId: savedOrderId || undefined,
          });
          onGuestOrderCreated?.({
            customerId: savedGuestCustomerId,
            orderId: savedOrderId,
            name: cleanName,
            phone: phoneInput.trim(),
          });
        }
      } else {
        const res = await apiFetch<{ id: number; total_amount: number }>('/api/orders', {
          method: 'POST',
          body: JSON.stringify({
            friday_date: resolvedAccountingFriday,
            ...(resolvedDeliveryDate ? { delivery_date: resolvedDeliveryDate } : {}),
            order_type: normalizedRole === 'customer' ? 'customer' : orderType,
            ...(effectiveIsAdmin && orderType === 'special'
              ? { special_event_label: specialEventLabel.trim() }
              : {}),
            price_tier: effectivePriceTier,
            user_id: resolvedUserId,
            ...(resolvedUserId && normalizedRole === 'admin'
              ? { payer_id: resolvedUserId, payer_name: cleanName }
              : {}),
            recipient_name: cleanName,
            ...adminOverridePayload,
            ...(effectiveIsAdmin && step3AdminPaidValue > 0
              ? { paid_amount: step3AdminPaidValue, payment_method: chosenPm }
              : {}),
            ...(paymentReference.trim() ? { payment_reference: paymentReference.trim() } : {}),
            ...(paymentProofImage ? { payment_proof_image: paymentProofImage } : {}),
            ...(bitClickedAt ? { bitClickedAt } : {}),
            selectedPaymentMethod: payAtStall
              ? 'pay_at_stall'
              : prepayMethod === 'bit'
              ? 'bit'
              : prepayMethod === 'transfer'
              ? 'bank_transfer'
              : 'cash',
            sent_channel: effectiveChannel,
            notes: combinedNotes,
            items: itemsPayload,
          }),
        });
        savedOrderId = res.id;
      }

      if (normalizedRole === 'customer' && !payAtStall && savedOrderId) {
        const declaredAmount =
          prepayMethod === 'bit' && bitPayNow > 0 ? bitPayNow : totals.amount;
        if (!isGuestCustomerFlow && currentUser) {
          await apiFetch(`/api/orders/${savedOrderId}/payment-proof`, {
            method: 'POST',
            body: JSON.stringify({
              payment_method: chosenPm,
              payment_proof_image: paymentProofImage || undefined,
              payment_reference: paymentReference.trim() || undefined,
              amount: declaredAmount,
            }),
          }).catch(() => {});
        } else if (paymentProofImage || paymentReference.trim()) {
          let edgeProofUploaded = false;
          const receiptTok = getOrderReceiptToken(savedOrderId);
          const hasEdgeAuth = Boolean(receiptTok || getStoredPortalSessionToken());
          if (hasEdgeAuth && paymentProofImage && paymentProofImage.startsWith('data:')) {
            try {
              const resBlob = await fetch(paymentProofImage);
              const blob = await resBlob.blob();
              const mime = blob.type || 'image/jpeg';
              const ext = mime.includes('png') ? 'png' : mime.includes('webp') ? 'webp' : 'jpg';
              const proofFile = new File([blob], `proof_${savedOrderId}.${ext}`, { type: mime });
              await uploadPaymentProofToEdge(savedOrderId, proofFile, receiptTok || undefined);
              edgeProofUploaded = true;
            } catch {
              // Fallback מבוקר למסלול קיים כל עוד Edge Functions טרם נפרסו בשלב 4
            }
          }
          if (!edgeProofUploaded) {
            await apiFetch(`/api/public/orders/${savedOrderId}/payment-proof`, {
              method: 'POST',
              body: JSON.stringify({
                customer_id: savedGuestCustomerId || undefined,
                payment_method: chosenPm,
                payment_proof_image: paymentProofImage || undefined,
                payment_reference: paymentReference.trim() || undefined,
                amount: declaredAmount,
              }),
            }).catch(() => {});
          }
        }
      }

      if (savedOrderId && !payAtStall && (prepayMethod === 'bit' || prepayMethod === 'paybox' || prepayMethod === 'transfer')) {
        const lblMap: Record<'bit' | 'paybox' | 'transfer', PaymentMethodLabel> = {
          bit: 'ביט',
          paybox: 'פייבוקס',
          transfer: 'העברה בנקאית',
        };
        saveOrderPaymentMeta(savedOrderId, {
          methodLabel: lblMap[prepayMethod],
          paidTime: getCurrentHHMM(),
        });
      }

      void pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true });
      triggerRefresh();
      onOrderSaved?.(savedOrderId);

      notifyOrderSaved({
        orderId: savedOrderId,
        customerName: cleanName,
        fridayDate: resolvedAccountingFriday,
        totalUnits: totals.units,
        totalAmount: totals.amount,
        items: selectedItems.map((i) => ({ name: i.name, quantity: i.qty })),
        isEdit: mode === 'edit',
      });

      // בעריכת הזמנה קיימת ע"י מנהל: דלג לחלוטין על מסך "ההזמנה נשלחה בהצלחה" וחזור מיד למסך ההזמנות
      if (normalizedRole === 'admin' && mode === 'edit') {
        onClose();
        return;
      }

      const basePmLabel =
        normalizedRole === 'supplier'
          ? 'הזמנת ספק'
          : payAtStall
          ? 'תשלום בדוכן'
          : getPaymentMethodLabel(chosenPm);
      const pmLabel =
        !payAtStall && normalizedRole !== 'supplier'
          ? `${basePmLabel}${paymentProofImage ? ' (צורפה אסמכתא)' : paymentReference.trim() ? ` (אסמכתא: ${paymentReference.trim()})` : ''}`
          : basePmLabel;

      const resolvedPhoneForMsg = phoneInput.trim();
      const submittedAtStr = formatIsraelDateTime(new Date());
      const waText = buildOrderWhatsAppMessage(
        savedOrderId,
        cleanName,
        resolvedPhoneForMsg,
        resolvedAccountingFriday,
        pmLabel,
        submittedAtStr
      );
      const waUrl =
        normalizedRole === 'customer'
          ? buildSellerOrderWhatsAppUrl(bizSettings, waText)
          : null;

      let waPopupBlocked = false;
      if (shouldOpenWa) {
        if (!waUrl) {
          try {
            window.sessionStorage.setItem(
              'fsm_uof_checkpoint_v1',
              JSON.stringify({
                step: 5,
                customerId: savedGuestCustomerId || currentUser?.id || 0,
                orderId: savedOrderId,
                whatsappMarkedSentAt: new Date().toISOString(),
                savedAt: Date.now(),
              })
            );
          } catch {
            // ignore
          }
          if (waWin && !waWin.closed) {
            try {
              waWin.close();
            } catch {
              // ignore
            }
          }
          setError(SELLER_WHATSAPP_MISSING_ERROR);
        } else {
          // תיעוד whatsapp_sent_at ברקע (ללא await חוסם לפני ניווט החלון)
          if (savedOrderId) {
            if (!isGuestCustomerFlow && currentUser) {
              void apiFetch(`/api/orders/${savedOrderId}/whatsapp-sent`, {
                method: 'POST',
              }).catch(() => {});
            } else {
              void apiFetch(`/api/public/orders/${savedOrderId}/whatsapp-sent`, {
                method: 'POST',
                body: JSON.stringify({ customer_id: savedGuestCustomerId || undefined }),
              }).catch(() => {});
            }
          }
          try {
            window.sessionStorage.setItem(
              'fsm_uof_checkpoint_v1',
              JSON.stringify({
                step: 5,
                customerId: savedGuestCustomerId || currentUser?.id || 0,
                orderId: savedOrderId,
                whatsappMarkedSentAt: new Date().toISOString(),
                savedAt: Date.now(),
              })
            );
          } catch {
            // ignore
          }
          if (waWin && !waWin.closed) {
            try {
              waWin.opener = null;
              waWin.location.href = waUrl;
            } catch {
              waPopupBlocked = true;
            }
          } else {
            waPopupBlocked = true;
          }
        }
      } else if (waWin && !waWin.closed) {
        try {
          waWin.close();
        } catch {
          // ignore
        }
      }

      clearOrderDraft(savedGuestCustomerId || currentUser?.id || undefined);
      setCompletedReceipt({
        orderId: savedOrderId,
        customerId: savedGuestCustomerId || undefined,
        customerName: cleanName,
        fridayDate: resolvedAccountingFriday,
        totalUnits: totals.units,
        totalAmount: totals.amount,
        paymentMethodLabel: pmLabel,
        whatsappUrl: effectiveChannel === 'direct' ? '' : waUrl || '',
        items: selectedItems.map((i) => ({
          name: i.name,
          quantity: i.qty,
          lineTotal: i.lineTotal,
          flavor: i.flavor || undefined,
        })),
        isEdit: mode === 'edit',
        status: mode === 'edit' ? initialOrder?.status || 'pending' : 'pending',
        sentChannel: effectiveChannel,
        contactPhone: resolvedPhoneForMsg,
        whatsappPopupBlocked: waPopupBlocked,
      });
      setStep(5);
    } catch (err) {
      if (waWin && !waWin.closed) {
        try {
          waWin.close();
        } catch {
          // ignore
        }
      }
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת ההזמנה');
    } finally {
      setSaving(false);
    }
  };

  const handleTriggerSubmit = (
    openWhatsAppNow: boolean,
    channelOverride?: 'whatsapp' | 'direct'
  ) => {
    const activeFriday = getActiveWeekRange().fridayDate;
    if (
      effectiveIsAdmin &&
      mode === 'edit' &&
      initialOrder?.friday_date &&
      initialOrder.friday_date < activeFriday
    ) {
      setConfirmPastEditOpen(true);
      return;
    }
    void executeSubmit(openWhatsAppNow, undefined, channelOverride);
  };

  const startFreshNewOrder = useCallback(
    (keepGuestIdentity = false) => {
      setCompletedReceipt(null);
      setError('');
      setQuantities({});
      setSelectedFlavors({});
      setFrozenPrices({});
      setItemPriceOverrides({});
      setNotes('');
      setInternalNotes('');
      setPayAtStall(false);
      setPrepayMethod('bit');
      setPaymentReference('');
      setPaymentProofImage(null);
      setManagerPaidMode('unpaid');
      setManagerPaidAmount('');
      setAdminPaymentAmountInput('');
      setIsEditingExistingPayment(false);
      setPaymentMethodSelected(false);
      setBitAmountEditing(false);
      setCustomerBitAmountInput('');
      setDiscountPercent('0');
      setFixedDiscount('0');
      setDeliveryFee('0');
      setIncludeVat(false);
      setSearchOpen(false);
      setSearchQuery('');
      setActiveCategory('pastries');
      setCartSummaryExpanded(false);
      setNoWhatsappOpen(false);
      setPhoneExistsNotice(false);
      setNameConflictError('');
      setDirectoryMatches([]);
      setDirectoryLookupDone(false);
      setOrderFridayDate(getNextFridayISO());
      if (normalizedRole === 'admin') {
        setCustomerName('');
        setPhoneInput('');
        setSelectedUser(null);
        setStep(1);
      } else if (isRegisteredCustomer || keepGuestIdentity) {
        setStep(2);
      } else {
        setCustomerName('');
        setPhoneInput('');
        setSelectedUser(null);
        setStep(1);
      }
    },
    [normalizedRole, isRegisteredCustomer]
  );

  const handleSelfCancelReceiptOrder = async () => {
    if (!completedReceipt || completedReceipt.orderId <= 0) return;
    setCancellingOrder(true);
    setError('');
    try {
      const res = !currentUser
        ? await apiFetch<{ ok: boolean; customer_message?: string }>('/api/public/request-cancel', {
            method: 'POST',
            body: JSON.stringify({
              order_id: completedReceipt.orderId,
              phone: phoneInput.trim(),
              reason: 'בוטלה על ידי הלקוח',
            }),
          })
        : await apiFetch<{ ok: boolean; customer_message?: string }>(
            `/api/orders/${completedReceipt.orderId}/cancel`,
            { method: 'POST', body: JSON.stringify({ reason: 'בוטלה על ידי הלקוח' }) }
          );
      setCompletedReceipt((prev) =>
        prev
          ? {
              ...prev,
              status: 'cancel_pending',
              cancelled: true,
              cancelMessage: res.customer_message || 'בקשת הביטול נשלחה וממתינה לאישור המוכר.',
            }
          : null
      );
      triggerRefresh();
      onOrderSaved?.(completedReceipt.orderId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בביטול ההזמנה');
    } finally {
      setCancellingOrder(false);
    }
  };

  const canJumpToStep = (target: UnifiedOrderStep): boolean => {
    if (step === 5 || target === 5) return false;
    const hasName = Boolean((selectedUser?.name || customerName).trim());
    const hasItems = selectedItems.length > 0;
    if (target === 1) return !isRegisteredCustomer;
    if (target === 2) return isRegisteredCustomer || hasName;
    if (target === 3) return (isRegisteredCustomer || hasName) && hasItems;
    if (target === 4) return (isRegisteredCustomer || hasName) && hasItems;
    return false;
  };

  if (!open) return null;

  const hasUnsavedCart = step !== 5 && (selectedItems.length > 0 || mode === 'edit');
  const hasTypedEntryFields = Boolean(customerName.trim() || phoneInput.trim());
  const showHomeButton =
    step !== 1 ||
    !embedded ||
    Boolean(hasExistingCustomerSession) ||
    hasTypedEntryFields ||
    selectedItems.length > 0;

  const resolveActiveCustomerId = (): number =>
    Number(
      completedReceipt?.customerId ||
        selectedUser?.id ||
        initialCustomer?.id ||
        (!isGuestCustomerFlow ? currentUser?.id : 0) ||
        loadGuestSession()?.customerId ||
        0
    );

  const navigateHomeNow = (toastMsg?: string, preserveDraft = false) => {
    setExitConfirmOpen(false);
    setNoWhatsappOpen(false);
    setSaving(false);
    setError('');
    const targetCid = resolveActiveCustomerId();
    if (!preserveDraft) {
      clearOrderDraft(targetCid || undefined);
    }
    if (!embedded) {
      startFreshNewOrder(true);
      onClose();
      return;
    }
    if (onGoToMyOrders && (targetCid > 0 || hasExistingCustomerSession)) {
      startFreshNewOrder(true);
      onGoToMyOrders(targetCid > 0 ? targetCid : undefined);
      return;
    }
    startFreshNewOrder(false);
    if (exitToastTimerRef.current !== null) {
      window.clearTimeout(exitToastTimerRef.current);
    }
    setExitToast(toastMsg || 'הטופס אופס');
    exitToastTimerRef.current = window.setTimeout(() => {
      setExitToast(null);
      exitToastTimerRef.current = null;
    }, 2600);
    try {
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch {
      // ignore
    }
  };

  const handleSaveDraftAndGoHome = () => {
    const targetCid = resolveActiveCustomerId();
    if (selectedItems.length > 0 && step !== 5) {
      const safeStep: 1 | 2 | 3 | 4 =
        step === 1 || step === 2 || step === 3 || step === 4 ? step : 2;
      saveOrderDraft({
        customerId: targetCid,
        step: safeStep,
        fridayDate: orderFridayDate,
        quantities,
        selectedFlavors,
        payAtStall,
        prepayMethod,
        paymentReference,
        notes,
      });
      onDraftSaved?.();
    }
    navigateHomeNow('הטיוטה נשמרה', true);
  };

  const handleRequestExit = () => {
    if (!hasUnsavedCart) {
      navigateHomeNow(step === 5 ? undefined : 'הטופס אופס', false);
      return;
    }
    setExitConfirmOpen(true);
  };

  const currentIdx = Math.max(0, visibleSteps.findIndex((s) => s.id === step));
  const progressPct = Math.round(((currentIdx + 1) / Math.max(1, visibleSteps.length)) * 100);
  const isGuestStep1Compact =
    !embedded && normalizedRole === 'customer' && !isRegisteredCustomer && step === 1;

  return (
    <div
      dir="rtl"
      className={
        embedded
          ? 'min-h-[100dvh] w-full bg-[#FAF6F0] flex flex-col'
          : 'fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-0 sm:p-4 overflow-hidden animate-fade-in'
      }
    >
      <div
        className={`w-full bg-[#FAF6F0] flex flex-col ${
          embedded
            ? 'max-w-2xl mx-auto sm:border-x sm:border-[#E8D5BE] shadow-sm min-h-[100dvh]'
            : isGuestStep1Compact
            ? 'max-w-sm mx-3 rounded-3xl border border-[#E8D5BE] h-auto max-h-[85dvh] shadow-2xl overflow-hidden'
            : 'max-w-2xl rounded-none sm:rounded-3xl border-0 sm:border sm:border-[#E8D5BE] h-[100dvh] sm:h-[92dvh] shadow-2xl overflow-hidden'
        }`}
      >
        {/* ================= בר עליון נגיש: שורה 1 (ברכה/התקדמות + ⚙ + כניסה/יציאה), שורה 2 (סרגל שלבים עם חיצים) ================= */}
        <header
          className={`shrink-0 bg-[#172554] text-white ${embedded ? 'sticky top-0 z-30' : ''}`}
          style={{ paddingTop: 'max(0.4rem, env(safe-area-inset-top))' }}
        >
          {/* שורה 1: ברכת שלום עם אייקון מחובר (אחרי שלב פרטים) או פס התקדמות + כפתורי עזר */}
          {!(step === 1 && showWelcomeIntro) && (
          <div className="px-2.5 pt-1 pb-1.5 flex items-center justify-between gap-2">
            {step !== 1 ? (
              <div className="flex items-center gap-1.5 min-w-0 flex-1">
                <span className="relative inline-flex items-center justify-center w-6 h-6 rounded-full bg-emerald-500/20 border border-emerald-400/40 text-emerald-300 shrink-0">
                  <UserCheck className="w-3.5 h-3.5" />
                  <span className="absolute -bottom-0.5 -right-0.5 w-2 h-2 rounded-full bg-emerald-400 ring-1 ring-[#172554]" />
                </span>
                <span className="text-xs font-extrabold text-white truncate">
                  {(selectedUser?.name || customerName).trim()
                    ? `שלום, ${(selectedUser?.name || customerName).trim()}`
                    : 'שלום!'}
                </span>
                <span className="text-[10px] font-black text-blue-200/80 tabular-nums shrink-0 mr-auto">
                  {progressPct}%
                </span>
              </div>
            ) : (
              <div className="flex items-center gap-2 flex-1 min-w-0">
                <div className="h-1.5 flex-1 rounded-full bg-white/15 overflow-hidden">
                  <div
                    className="h-full rounded-full bg-blue-400 transition-all duration-200"
                    style={{ width: `${progressPct}%` }}
                  />
                </div>
                <span className="text-[11px] font-black text-blue-200 tabular-nums shrink-0">
                  {progressPct}%
                </span>
              </div>
            )}

            <div className="flex items-center gap-1 shrink-0">
              {effectiveIsAdmin && step !== 5 && (
                <button
                  type="button"
                  onClick={() => setAdminDrawerOpen(true)}
                  aria-label="הגדרות מנהל"
                  title="הגדרות מנהל"
                  className="h-8 w-8 rounded-lg bg-amber-400/20 hover:bg-amber-400/30 border border-amber-300/40 text-amber-200 flex items-center justify-center shrink-0"
                >
                  <Settings className="w-4 h-4" />
                </button>
              )}
              {embedded && onOpenStaffLogin && (
                <button
                  type="button"
                  onClick={onOpenStaffLogin}
                  className="h-8 px-1.5 rounded-lg bg-white/15 hover:bg-white/25 text-white text-[10.5px] font-extrabold inline-flex items-center gap-1 whitespace-nowrap shrink-0"
                >
                  <UserIcon className="w-3 h-3 shrink-0" />
                  <span>כניסת ספקים / ניהול</span>
                </button>
              )}
              {showHomeButton && (
                <button
                  type="button"
                  onClick={handleRequestExit}
                  className="min-h-[36px] px-2.5 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-extrabold inline-flex items-center gap-1 whitespace-nowrap shrink-0 relative z-20 pointer-events-auto transition-colors"
                >
                  <Home className="w-3.5 h-3.5 shrink-0" />
                  <span>בית</span>
                </button>
              )}
            </div>
          </div>
          )}

          {/* שורה 2: סרגל שלבים אחיד לכל הרוחב עם חיצים דקיקים (RTL) ללא חיתוך ב-360px — מוסתר במסך ברוך הבא */}
          {!(step === 1 && showWelcomeIntro) && (
          <nav className="w-full px-1.5 pb-2 flex items-center gap-0.5">
            {visibleSteps.map((s, idx) => {
              const isActive = s.id === step;
              const isCompleted = idx < currentIdx;
              const isFinalStatusStep = s.id === 5;
              const enabled = !isFinalStatusStep && canJumpToStep(s.id);
              const Icon = s.Icon;
              return (
                <React.Fragment key={s.id}>
                  {isFinalStatusStep ? (
                    <div
                      aria-current={isActive ? 'step' : undefined}
                      className={`flex-1 min-w-0 min-h-[46px] px-1 rounded-xl text-[11px] font-extrabold inline-flex items-center justify-center gap-0.5 whitespace-nowrap select-none cursor-default ${
                        isActive
                          ? 'bg-emerald-600 text-white shadow-sm ring-1 ring-emerald-300/60'
                          : 'bg-white/5 text-blue-300/50'
                      }`}
                    >
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">{s.label}</span>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={!enabled && !isActive}
                      onClick={() => {
                        if (enabled) {
                          setError('');
                          setStep(s.id);
                        }
                      }}
                      className={`flex-1 min-w-0 min-h-[46px] px-1 rounded-xl text-[11px] font-extrabold inline-flex items-center justify-center gap-0.5 whitespace-nowrap transition-colors ${
                        isActive
                          ? 'bg-[#C85A17] text-white shadow-sm ring-1 ring-amber-300/50'
                          : isCompleted && enabled
                          ? 'bg-blue-900/80 hover:bg-blue-800/80 text-emerald-200 border border-emerald-400/25'
                          : enabled
                          ? 'bg-white/10 hover:bg-white/20 text-blue-100'
                          : 'bg-white/5 text-blue-300/50 cursor-not-allowed'
                      }`}
                    >
                      {isCompleted ? (
                        <Check className="w-3 h-3 text-emerald-300 shrink-0" />
                      ) : (
                        <Icon className="w-3 h-3 shrink-0" />
                      )}
                      <span className="truncate">{s.label}</span>
                    </button>
                  )}
                  {idx < visibleSteps.length - 1 && (
                    <ChevronLeft
                      aria-hidden="true"
                      className={`w-3 h-3 shrink-0 ${
                        idx < currentIdx ? 'text-emerald-300/80' : 'text-blue-300/45'
                      }`}
                    />
                  )}
                </React.Fragment>
              );
            })}
          </nav>
          )}
        </header>
        <div className="shrink-0 bg-[#FAF6F0] border-b border-[#EFE4D6] px-3 py-1 text-center text-[11px] font-bold text-stone-500 select-none pointer-events-none">
          {APP_BRAND_NAME} · {APP_VERSION}
        </div>

        {/* ================= גוף המסך ================= */}
        <main
          className={
            embedded
              ? 'px-3 py-3 space-y-3'
              : 'flex-1 min-h-0 overflow-y-auto px-3 py-3 space-y-3'
          }
        >
          {error && (
            <div className="px-3 py-2 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
              {error}
            </div>
          )}
          {exitToast && (
            <div className="px-3 py-2 rounded-xl bg-[#172554] text-white text-xs font-extrabold text-center shadow-sm">
              {exitToast}
            </div>
          )}

          {/* ============== שלב 0: מסך ברוך הבא נקי (ללא סרגל התקדמות) ============== */}
          {step === 1 && showWelcomeIntro && (
            <div className="py-6 px-2 space-y-4 text-center">
              <div className="rounded-3xl bg-gradient-to-l from-[#1E3A8A] via-[#1D4ED8] to-[#2563EB] text-white p-6 shadow-lg space-y-3">
                <div className="w-12 h-12 mx-auto rounded-2xl bg-white/15 border border-white/25 flex items-center justify-center">
                  <Sparkles className="w-6 h-6 text-amber-300" />
                </div>
                <h2 className="text-2xl font-black tracking-tight">ברוך הבא</h2>
                <p className="text-sm font-semibold text-blue-100 leading-relaxed">
                  מאפים תימניים טריים, חילבה וסחוג ביתי לכבוד שבת.
                </p>
                <div className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-white/15 border border-white/20 text-xs font-extrabold text-amber-100">
                  <Clock className="w-3.5 h-3.5 shrink-0" />
                  <span>הזמנה מוקדמת מוזלת עד יום חמישי 23:59 (שעון ישראל)</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowWelcomeIntro(false)}
                className="w-full h-13 py-3.5 rounded-2xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-base font-black shadow-md active:scale-[0.99] transition-transform"
              >
                בוא נתחיל
              </button>
            </div>
          )}

          {/* ============== שלב 1: פרטים (קומפקטי לאורחת חדשה; מדולג ללקוחה רשומה) ============== */}
          {step === 1 && !showWelcomeIntro && (
            <div className="space-y-3">
              {normalizedRole === 'customer' && (
                <div className="rounded-2xl bg-gradient-to-l from-[#1E3A8A] via-[#1D4ED8] to-[#2563EB] text-white p-4 shadow-sm space-y-1">
                  <div className="flex items-center gap-1.5 text-base font-black leading-snug">
                    <Sparkles className="w-4 h-4 text-amber-300 shrink-0" />
                    <span>ברוכים הבאים! הזמינו כעת</span>
                  </div>
                  <p className="text-xs font-semibold text-blue-100 leading-relaxed">
                    טרי, חם ומוכן לכבוד שבת · בוחרים מהתפריט ומזמינים בקלות
                  </p>
                </div>
              )}

              {normalizedRole !== 'customer' && (
                <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3">
                  <FridaySelector
                    value={orderFridayDate}
                    onChange={setOrderFridayDate}
                    label="ליום שישי:"
                  />
                </div>
              )}

              <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5 space-y-3">
                <div className="relative">
                  <label htmlFor="uof-name" className="block text-xs font-extrabold text-slate-700 mb-1">
                    {normalizedRole === 'supplier' ? 'שם ספק' : 'הזן שם'}
                  </label>
                  <div className="relative">
                    {normalizedRole === 'admin' && (
                      <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    )}
                    <input
                      id="uof-name"
                      type="text"
                      autoComplete="off"
                      value={customerName}
                      onChange={(e) => {
                        setCustomerName(e.target.value);
                        setNameConflictError('');
                        if (normalizedRole === 'admin') {
                          if (selectedUser) setSelectedUser(null);
                          setShowUserSuggestions(true);
                        }
                      }}
                      onFocus={() => normalizedRole === 'admin' && setShowUserSuggestions(true)}
                      placeholder={normalizedRole === 'admin' ? 'חפש שם או 4 ספרות...' : 'הזן שם מלא'}
                      className={`w-full ${normalizedRole === 'admin' ? 'pr-9 pl-3' : 'px-3'} py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] focus:bg-white text-sm font-bold focus:border-[#C85A17] focus:outline-none`}
                    />
                  </div>
                  {nameConflictError && (
                    <div className="mt-1.5 px-2.5 py-1.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-extrabold">
                      {nameConflictError}
                    </div>
                  )}

                  {/* תוצאות זיהוי מול האלפון בלבד (אורחים בשלב פרטים) */}
                  {normalizedRole === 'customer' &&
                    !isRegisteredCustomer &&
                    directoryLookupDone &&
                    customerName.trim().length >= 2 && (
                      <div className="mt-2 space-y-1.5">
                        {directoryMatches.length > 0 ? (
                          <div className="rounded-xl bg-blue-50/90 border border-blue-200 p-2.5 space-y-2">
                            <div className="text-[11px] font-extrabold text-blue-950">
                              נמצא משתמש באלפון:
                            </div>
                            {directoryMatches.map((m) => (
                              <div
                                key={m.id}
                                className="flex items-center justify-between gap-2 bg-white rounded-xl border border-blue-100 px-2.5 py-2"
                              >
                                <div className="min-w-0">
                                  <div className="text-xs font-black text-slate-900 truncate">
                                    {m.name} ·{' '}
                                    <span className="text-blue-700 tabular-nums">
                                      #{m.customerNumber}
                                    </span>
                                  </div>
                                  {m.maskedPhone && (
                                    <div className="text-[11px] font-semibold text-slate-500 tabular-nums" dir="ltr">
                                      {m.maskedPhone}
                                    </div>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  onClick={() => {
                                    saveGuestSession({ customerId: m.id });
                                    setError('');
                                    setNameConflictError('');
                                    if (onGoToMyOrders) {
                                      onGoToMyOrders(m.id);
                                    } else {
                                      setSelectedUser({
                                        id: m.id,
                                        customerNumber: m.customerNumber,
                                        name: m.name,
                                        phone: '',
                                        email: '',
                                        role: 'customer',
                                        balance: 0,
                                        notes: '',
                                      });
                                      setCustomerName(m.name);
                                      setPhoneInput('');
                                      setStep(2);
                                    }
                                  }}
                                  className="px-2.5 py-1.5 rounded-lg bg-[#172554] hover:bg-[#1E3A8A] text-white text-[11px] font-extrabold whitespace-nowrap shrink-0"
                                >
                                  כניסה כמשתמש קיים
                                </button>
                              </div>
                            ))}
                            <div className="text-[10.5px] font-semibold text-blue-900/80">
                              אדם אחר באותו שם? הוסיפו שם משפחה או מספר טלפון שונה ולחצו &quot;צור משתמש&quot;.
                            </div>
                          </div>
                        ) : (
                          <div className="px-2.5 py-1.5 rounded-xl bg-stone-50 border border-[#E8D5BE] text-[11px] font-bold text-slate-600">
                            לא נמצא שם באלפון — לחצו &quot;צור משתמש&quot; להרשמה מהירה והמשך לתפריט.
                          </div>
                        )}
                      </div>
                    )}

                  {normalizedRole === 'admin' &&
                    showUserSuggestions &&
                    (customerName.trim().length > 0 || managerUserSuggestions.length > 0) && (
                      <div className="absolute z-20 mt-1 w-full bg-white rounded-xl border border-[#E8D5BE] shadow-lg divide-y divide-[#F3E9DC] max-h-48 overflow-y-auto">
                        {customerName.trim().length > 0 && !selectedUser && (
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedUser(null);
                              setShowUserSuggestions(false);
                            }}
                            className="w-full px-3 py-2 text-right bg-amber-50 hover:bg-amber-100 flex items-center gap-1.5 text-xs font-black text-amber-950"
                          >
                            <UserPlus className="w-3.5 h-3.5 text-[#C85A17]" />
                            <span className="truncate">+ לקוח חדש: &quot;{customerName.trim()}&quot;</span>
                          </button>
                        )}
                        {managerUserSuggestions.map((u) => (
                          <button
                            key={u.id}
                            type="button"
                            onClick={() => {
                              setSelectedUser(u);
                              setCustomerName(u.name);
                              setPhoneInput(u.phone || '');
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
                </div>

                <div>
                  <label htmlFor="uof-phone" className="block text-xs font-extrabold text-slate-700 mb-1">
                    טלפון <span className="text-slate-400 font-semibold">(לא חובה)</span>
                  </label>
                  <div className="relative">
                    <Phone className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      id="uof-phone"
                      type="tel"
                      inputMode="tel"
                      autoComplete="off"
                      dir="ltr"
                      value={phoneInput}
                      onChange={(e) => {
                        setPhoneInput(e.target.value);
                        setNameConflictError('');
                      }}
                      placeholder="050-0000000"
                      className="w-full pr-9 pl-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] focus:bg-white text-sm font-bold text-left tabular-nums focus:border-[#C85A17] focus:outline-none"
                    />
                  </div>
                  {phoneExistsNotice && (
                    <div className="mt-1.5 px-2.5 py-1 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-[11px] font-bold">
                      ✓ המספר שמור במערכת — אפשר להמשיך
                    </div>
                  )}
                </div>

                <button
                  type="button"
                  disabled={checkingNameConflict || creatingDirectoryUser}
                  onClick={async () => {
                    const cleanEntryName = (selectedUser?.name || customerName).trim();
                    if (!cleanEntryName) {
                      setError('יש להזין שם');
                      return;
                    }
                    setError('');
                    setNameConflictError('');
                    if (normalizedRole === 'customer' && !isRegisteredCustomer && !selectedUser?.id) {
                      setCreatingDirectoryUser(true);
                      try {
                        const created = await apiFetch<{
                          customer: {
                            id: number;
                            name: string;
                            phone: string;
                            customerNumber: number;
                          };
                        }>('/api/public/directory-create', {
                          method: 'POST',
                          body: JSON.stringify({
                            name: cleanEntryName,
                            phone: phoneInput.trim(),
                          }),
                        });
                        if (created.customer?.id) {
                          saveGuestSession({ customerId: created.customer.id });
                          setSelectedUser({
                            id: created.customer.id,
                            customerNumber: created.customer.customerNumber,
                            name: created.customer.name,
                            phone: created.customer.phone || '',
                            email: '',
                            role: 'customer',
                            balance: 0,
                            notes: '',
                          });
                          setCustomerName(created.customer.name);
                          setPhoneInput(created.customer.phone || '');
                        }
                        setStep(2);
                      } catch (err) {
                        const msg = err instanceof Error ? err.message : 'שגיאה ביצירת משתמש באלפון';
                        if (msg.includes('השם הזה כבר קיים')) {
                          setNameConflictError(msg);
                        } else {
                          setError(msg);
                        }
                      } finally {
                        setCreatingDirectoryUser(false);
                      }
                      return;
                    }
                    setStep(2);
                  }}
                  className="w-full h-11 rounded-2xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-60 text-white text-sm font-black inline-flex items-center justify-center gap-1.5 shadow-sm"
                >
                  {normalizedRole === 'customer' && !isRegisteredCustomer && !selectedUser?.id ? (
                    <>
                      <UserPlus className="w-4 h-4" />
                      <span>{creatingDirectoryUser ? 'יוצר משתמש...' : 'צור משתמש'}</span>
                    </>
                  ) : (
                    <>
                      <Check className="w-4 h-4" />
                      <span>{checkingNameConflict ? 'בודק...' : 'אישור'}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          )}

          {/* ============== שלב 2: תפריט / מחירון (טאביט — עמודה אחת + קטגוריה אחת 2א) ============== */}
          {step === 2 && (
            <div className="space-y-2.5">
              {/* פס מועד עם בורר חיצים קומפקטי + חיווי מכירה מוקדמת (במצב לקוח / מנהל ללקוח) */}
              {normalizedRole !== 'supplier' && (() => {
                const currentFriIdx = Math.max(0, fridayOptions.indexOf(orderFridayDate));
                const canPrevFri = currentFriIdx > 0;
                const canNextFri = currentFriIdx < fridayOptions.length - 1;
                const handleShiftFriday = (delta: -1 | 1) => {
                  const nextIdx = currentFriIdx + delta;
                  if (nextIdx < 0 || nextIdx >= fridayOptions.length) return;
                  const nextIso = fridayOptions[nextIdx];
                  setOrderFridayDate(nextIso);
                  if (dateToastTimerRef.current !== null) {
                    window.clearTimeout(dateToastTimerRef.current);
                  }
                  setDateChangeToast(`התאריך שונה ליום שישי, ${formatDDMM(nextIso)}`);
                  dateToastTimerRef.current = window.setTimeout(() => {
                    setDateChangeToast(null);
                    dateToastTimerRef.current = null;
                  }, 2800);
                };

                return (
                  <div className="bg-white rounded-2xl border border-[#E8D5BE] p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        disabled={!canPrevFri}
                        onClick={() => handleShiftFriday(-1)}
                        aria-label="שישי קודם"
                        className="w-9 h-9 rounded-xl bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] text-slate-800 inline-flex items-center justify-center shrink-0 disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
                      >
                        <ChevronRight className="w-4 h-4" />
                      </button>

                      <div className="inline-flex items-center justify-center gap-1.5 text-xs font-black text-slate-900 min-w-0">
                        <Calendar className="w-3.5 h-3.5 text-[#C85A17] shrink-0" />
                        <span className="truncate">שישי, {formatDDMM(orderFridayDate)}</span>
                      </div>

                      <button
                        type="button"
                        disabled={!canNextFri}
                        onClick={() => handleShiftFriday(1)}
                        aria-label="שישי הבא"
                        className="w-9 h-9 rounded-xl bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] text-slate-800 inline-flex items-center justify-center shrink-0 disabled:opacity-35 disabled:cursor-not-allowed transition-colors"
                      >
                        <ChevronLeft className="w-4 h-4" />
                      </button>
                    </div>

                    {dateChangeToast && (
                      <div className="px-2.5 py-1.5 rounded-xl bg-[#172554] text-white text-[11px] font-extrabold text-center shadow-sm">
                        {dateChangeToast}
                      </div>
                    )}

                    <div
                      className={`px-2.5 py-1.5 rounded-xl text-[11px] font-extrabold flex items-center gap-1.5 ${
                        isPreorderWindow
                          ? 'bg-emerald-50 border border-emerald-200 text-emerald-900'
                          : 'bg-amber-50 border border-amber-200 text-amber-950'
                      }`}
                    >
                      <Clock className="w-3.5 h-3.5 shrink-0" />
                      <span>
                        {isPreorderWindow
                          ? `מחיר מוקדם מוזל עד ${bizConfig.earlyBirdCutoffLabel}`
                          : 'מחירון רגיל (חלון מכירה מוקדמת נסגר)'}
                      </span>
                    </div>
                  </div>
                );
              })()}

              {/* פס סל חי למעלה (sticky מתחת לבר השלבים) + טאבי קטגוריות + חיפוש 🔍 */}
              <div
                className={`sticky z-20 bg-[#FAF6F0] pb-1.5 space-y-1.5 -mx-3 -mt-2 px-3 pt-2 border-b border-[#EFE3D2]/70 ${
                  embedded ? 'top-[94px]' : 'top-0'
                }`}
              >
                {/* בר סל חי עם אייקון סל כחול גדול (והסכום בתוכו) + חץ פתיחה בולט + המשך לתשלום בירוק */}
                <div className="bg-white rounded-2xl border border-[#E8D5BE] px-2 py-1.5 flex items-center justify-between gap-1.5 shadow-sm">
                  <div
                    role="button"
                    tabIndex={0}
                    aria-expanded={cartSummaryExpanded}
                    onClick={() => totals.units > 0 && setCartSummaryExpanded((v) => !v)}
                    onKeyDown={(e) => {
                      if ((e.key === 'Enter' || e.key === ' ') && totals.units > 0) {
                        e.preventDefault();
                        setCartSummaryExpanded((v) => !v);
                      }
                    }}
                    className="flex items-center gap-1.5 min-w-0 flex-1 cursor-pointer select-none"
                  >
                    {/* אייקון סל קניות כחול גדול ובולט עם הסכום הכספי בתוכו */}
                    <div
                      ref={cartIconRef}
                      className={`relative w-[54px] h-[42px] shrink-0 flex items-center justify-center transition-transform duration-200 ${
                        cartPulse ? 'scale-110' : 'scale-100'
                      }`}
                    >
                      <svg
                        viewBox="0 0 64 48"
                        className="w-full h-full drop-shadow-xs"
                        aria-hidden="true"
                      >
                        <path
                          d="M5 7h8l5.5 24.5a3 3 0 0 0 2.9 2.3H51a3 3 0 0 0 2.9-2.2L58.5 14H15"
                          fill="#2563EB"
                          stroke="#1D4ED8"
                          strokeWidth="3.2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                        />
                        <circle cx="24" cy="41.5" r="3.6" fill="#1E40AF" />
                        <circle cx="48" cy="41.5" r="3.6" fill="#1E40AF" />
                      </svg>
                      <span
                        dir="ltr"
                        className={`absolute inset-0 flex items-center justify-center pb-1.5 pl-2 font-black text-white tabular-nums leading-none drop-shadow-xs pointer-events-none ${
                          totals.amount >= 1000 ? 'text-[10px]' : 'text-[12px]'
                        }`}
                      >
                        {formatCompactILS(totals.amount)}
                      </span>
                    </div>

                    <div className="min-w-0 flex items-center gap-1 flex-1">
                      <span className="text-[11px] font-black text-slate-900 truncate tabular-nums">
                        {totals.units > 0
                          ? formatCartUnitCounts(cartBreakdownCounts, false)
                          : 'הסל ריק'}
                      </span>
                      {totals.units > 0 && (
                        <span
                          aria-label={cartSummaryExpanded ? 'סגור פירוט סל' : 'פתח פירוט סל'}
                          className="min-w-[30px] min-h-[30px] rounded-xl bg-blue-50 hover:bg-blue-100 border border-blue-200 text-blue-800 inline-flex items-center justify-center shrink-0 transition-colors"
                        >
                          <ChevronDown
                            className={`w-4 h-4 stroke-[2.5] transition-transform duration-200 ${
                              cartSummaryExpanded ? 'rotate-180' : ''
                            }`}
                          />
                        </span>
                      )}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={totals.units === 0}
                    onClick={() => {
                      setError('');
                      setCartSummaryExpanded(false);
                      setStep(3);
                    }}
                    className="h-9 px-2.5 sm:px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-40 text-white text-[12px] font-extrabold inline-flex items-center gap-1 whitespace-nowrap shrink-0 shadow-xs transition-colors"
                  >
                    <Check className="w-3.5 h-3.5 shrink-0" />
                    <span>המשך לתשלום</span>
                  </button>
                </div>

                {/* פירוט סל נפתח במהירות בלחיצה על הסל או על החץ */}
                {cartSummaryExpanded && selectedItems.length > 0 && (
                  <div className="bg-white rounded-xl border border-blue-200 p-2 space-y-1.5 shadow-sm max-h-44 overflow-y-auto">
                    {selectedItems.map((it) => (
                      <div key={it.product_id} className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-bold text-slate-800 truncate">
                          {formatUnitQtyLabel(it.unitKind, it.qty)} · {it.name}
                          {it.flavor ? ` (${it.flavor})` : ''}
                        </span>
                        <div className="flex items-center gap-1 shrink-0">
                          <span className="font-black text-[#C85A17] tabular-nums">
                            {formatCompactILS(it.lineTotal)}
                          </span>
                          <button
                            type="button"
                            onClick={() => setProductQty(it.product_id, 0)}
                            aria-label="הסר"
                            className="w-6 h-6 rounded-lg bg-red-50 text-red-700 flex items-center justify-center"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {/* טאבי קטגוריות בקו תחתון נקי (קטגוריה אחת בכל פעם 2א) + 🔍 */}
                <div className="flex items-center justify-between gap-1 border-b border-[#E8D5BE]">
                  <div className="flex items-center gap-1 flex-1 min-w-0">
                    {CATEGORY_TABS.map((t) => {
                      const isSel = !searchOpen && activeCategory === t.key;
                      return (
                        <button
                          key={t.key}
                          type="button"
                          onClick={() => {
                            setSearchOpen(false);
                            setSearchQuery('');
                            setActiveCategory(t.key);
                          }}
                          className={`flex-1 py-2 px-1 text-xs font-extrabold whitespace-nowrap truncate border-b-2 transition-colors ${
                            isSel
                              ? 'border-[#C85A17] text-[#C85A17]'
                              : 'border-transparent text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {t.label}
                        </button>
                      );
                    })}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setSearchOpen((v) => !v);
                      if (searchOpen) setSearchQuery('');
                    }}
                    aria-label="חיפוש מוצר"
                    className={`w-8 h-8 rounded-xl flex items-center justify-center shrink-0 mb-1 transition-colors ${
                      searchOpen
                        ? 'bg-[#231A14] text-white'
                        : 'bg-white border border-[#E8D5BE] text-slate-700'
                    }`}
                  >
                    <Search className="w-4 h-4" />
                  </button>
                </div>

                {searchOpen && (
                  <input
                    type="text"
                    autoFocus
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="חפש מוצר בכל הקטלוג..."
                    className="w-full px-3 py-2 rounded-xl border border-[#C85A17] bg-white text-xs font-bold focus:outline-none"
                  />
                )}
              </div>

              {/* טוסט Undo קומפקטי (~3.5 שניות) */}
              {undoToast && (
                <div className="px-3 py-1.5 rounded-xl bg-slate-900 text-white text-xs font-extrabold flex items-center justify-between gap-2 shadow">
                  <span className="truncate">
                    ✓ {undoToast.label} · {formatCompactILS(undoToast.price)}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setQuantities(undoToast.prevQty);
                      setUndoToast(null);
                    }}
                    className="px-2 py-0.5 rounded-lg bg-amber-400 text-slate-950 text-[11px] font-black inline-flex items-center gap-1 shrink-0"
                  >
                    <Undo2 className="w-3 h-3" />
                    <span>בטל</span>
                  </button>
                </div>
              )}

              {/* רשימת מוצרים בעמודה אחת נקייה — עם הבלטת מארזים וטאב מארזים ייעודי */}
              {loading && products.length === 0 ? (
                <div className="py-10 text-center text-xs font-bold text-slate-400">טוען תפריט...</div>
              ) : visibleGroups.length === 0 ? (
                <div className="py-10 text-center space-y-2.5">
                  <div className="text-xs font-bold text-slate-500">
                    {catalogError || 'לא נמצאו מוצרים להצגה'}
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadCatalog(false)}
                    className="px-4 py-2 rounded-xl bg-[#172554] hover:bg-[#1E3A8A] text-white text-xs font-extrabold inline-flex items-center gap-1.5 shadow-xs"
                  >
                    <span>נסה שוב</span>
                  </button>
                </div>
              ) : !searchOpen && activeCategory === 'packs' ? (
                <div className="space-y-2.5">
                  {visibleGroups.flatMap((g) => {
                    const packEntries = g.variants
                      .map((v, idx) => ({ v, idx }))
                      .filter(({ v }) => isVariantPackOrTray(v) || g.category === 'packs');
                    const entriesToShow =
                      packEntries.length > 0 ? packEntries : [{ v: g.variants[0], idx: 0 }];

                    return entriesToShow.map(({ v, idx }) => {
                      const packPrice = getProductUnitPrice(v.product);
                      const packQty = quantities[v.product.id] || 0;
                      const isTray = Boolean(v.isTray || v.product.sale_format === 'tray' || /מגש/.test(v.product.name));
                      const hasPreorderDiscount =
                        isPreorderWindow &&
                        normalizedRole !== 'supplier' &&
                        Number(v.product.customer_price) > Number(v.product.preorder_price) &&
                        Number(v.product.preorder_price) > 0;
                      const packTitle = v.product.name || `${g.title} — ${v.label}`;
                      const contentsLabel =
                        v.unitsPerPack > 1
                          ? `${isTray ? 'מגש' : 'מארז'} ${v.unitsPerPack} יח'`
                          : v.label;
                      const baseProdForPack = v.product.base_product_id
                        ? productById.get(v.product.base_product_id)
                        : g.variants.find((ov) => !isVariantPackOrTray(ov))?.product;
                      const packSavingsPct = computeDynamicSavingsPct({
                        displayedPrice: packPrice,
                        regularPrice: Number(v.product.customer_price) || 0,
                        packQty: v.unitsPerPack,
                        baseUnitPrice: baseProdForPack ? getProductUnitPrice(baseProdForPack) : 0,
                      });

                      return (
                        <div
                          key={`${g.key}_pack_${v.product.id}`}
                          onPointerDown={(e) => {
                            pointerDownPosRef.current = { x: e.clientX, y: e.clientY };
                          }}
                          onClick={(e) => {
                            const start = pointerDownPosRef.current;
                            if (
                              start &&
                              (Math.abs(e.clientX - start.x) > 10 || Math.abs(e.clientY - start.y) > 10)
                            ) {
                              return;
                            }
                            openProductModal(g, idx);
                          }}
                          className={`rounded-2xl border p-2.5 space-y-2 cursor-pointer transition-all active:scale-[0.99] ${
                            packQty > 0
                              ? 'border-[#C85A17] ring-1 ring-[#C85A17]/25 bg-gradient-to-l from-[#FFF7ED] to-white shadow-sm'
                              : 'border-[#C85A17]/40 bg-gradient-to-l from-[#FFF7ED]/75 to-white'
                          }`}
                        >
                          <div className="flex items-center gap-3">
                            <button
                              type="button"
                              aria-label={`הגדל תמונה של ${packTitle}`}
                              onClick={(e) => {
                                e.stopPropagation();
                                setLightboxImage({ src: g.imageUrl, title: packTitle });
                              }}
                              className="relative w-16 h-16 rounded-xl overflow-hidden bg-[#FFF7ED] shrink-0 border border-[#F1E6D8] focus:outline-none focus:ring-2 focus:ring-blue-500 active:scale-95 transition-transform"
                            >
                              <img
                                src={g.imageUrl}
                                alt={packTitle}
                                className="w-full h-full object-cover pointer-events-none"
                              />
                            </button>

                            <div className="flex-1 min-w-0 space-y-1">
                              <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                                <span className="text-sm font-black text-slate-900 truncate">{packTitle}</span>
                                {v.product.is_active && (
                                  <span className="px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-extrabold shrink-0">
                                    במלאי
                                  </span>
                                )}
                                {packQty > 0 && (
                                  <span className="px-1.5 py-0.5 rounded-full bg-[#C85A17] text-white text-[10px] font-black shrink-0 tabular-nums">
                                    {formatUnitQtyLabel(isTray ? 'tray' : 'pack', packQty)} בסל
                                  </span>
                                )}
                              </div>
                              <div className="flex flex-wrap items-center gap-1">
                                <span className="px-2 py-0.5 rounded-full bg-[#C85A17]/15 text-[#9A3412] text-[10px] font-extrabold">
                                  {contentsLabel}
                                </span>
                                {packSavingsPct > 0 && (
                                  <span className="px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-extrabold tabular-nums">
                                    חיסכון של {packSavingsPct}%
                                  </span>
                                )}
                                {hasPreorderDiscount && (
                                  <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900 text-[10px] font-extrabold">
                                    הנחה מכירה מוקדמת
                                  </span>
                                )}
                              </div>
                              <div className="flex items-baseline gap-1.5 tabular-nums">
                                <span className="text-base font-black text-[#C85A17]">
                                  {formatCompactILS(packPrice)}
                                </span>
                              </div>
                            </div>
                          </div>

                          <div className="grid grid-cols-2 gap-1.5 pt-0.5">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                triggerQuickAddVariant(g, v, e.currentTarget);
                              }}
                              className="min-h-[38px] px-2.5 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white font-black text-xs inline-flex items-center justify-center gap-1 shadow-sm active:scale-95"
                            >
                              <PackagePlus className="w-3.5 h-3.5 shrink-0" />
                              <span>{isTray ? '+ הוסף מגש' : '+ הוסף מארז'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openProductModal(g, idx);
                              }}
                              className="min-h-[38px] px-2.5 rounded-xl bg-white hover:bg-[#FAF6F0] border border-[#E8D5BE] text-slate-800 font-extrabold text-xs inline-flex items-center justify-center gap-1 active:scale-95"
                            >
                              <span>כמות / סוג</span>
                            </button>
                          </div>
                        </div>
                      );
                    });
                  })}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {/* רמז לחיצה חד-פעמי בראש התפריט */}
                  <div className="flex items-center gap-1.5 px-1 text-[11px] font-bold text-slate-500">
                    <Pointer className="w-3.5 h-3.5 text-[#C85A17] shrink-0" />
                    <span>לחצו להוספה מהירה לסל</span>
                  </div>

                  {visibleGroups.map((g) => {
                    const packVariantEntries = g.variants
                      .map((v, idx) => ({ v, idx }))
                      .filter(({ v }) => isVariantPackOrTray(v));
                    const unitVariantEntry =
                      g.variants
                        .map((v, idx) => ({ v, idx }))
                        .find(({ v }) => !isVariantPackOrTray(v)) || { v: g.variants[0], idx: 0 };
                    const hasPackOption = packVariantEntries.length > 0 && g.variants.length > 1;
                    const primaryPackEntry = packVariantEntries[0] || null;
                    const baseVar = unitVariantEntry.v;
                    const unitPrice = getProductUnitPrice(baseVar.product);
                    const grpCounts = { packs: 0, trays: 0, units: 0 };
                    for (const gv of g.variants) {
                      const qv = quantities[gv.product.id] || 0;
                      if (qv <= 0) continue;
                      const k = getProductUnitKind(gv.product);
                      if (k === 'pack') grpCounts.packs += qv;
                      else if (k === 'tray') grpCounts.trays += qv;
                      else grpCounts.units += qv;
                    }
                    const totalGroupQty = grpCounts.units + grpCounts.packs + grpCounts.trays;
                    const hasPreorderDiscount =
                      isPreorderWindow &&
                      normalizedRole !== 'supplier' &&
                      g.variants.some(
                        (v) =>
                          Number(v.product.customer_price) > Number(v.product.preorder_price) &&
                          Number(v.product.preorder_price) > 0
                      );
                    const cardSavingsPct = (() => {
                      let best = computeDynamicSavingsPct({
                        displayedPrice: unitPrice,
                        regularPrice: Number(baseVar.product.customer_price) || 0,
                      });
                      for (const { v: pv } of packVariantEntries) {
                        const pkPrice = getProductUnitPrice(pv.product);
                        best = Math.max(
                          best,
                          computeDynamicSavingsPct({
                            displayedPrice: pkPrice,
                            regularPrice: Number(pv.product.customer_price) || 0,
                            packQty: pv.unitsPerPack,
                            baseUnitPrice: unitPrice,
                          })
                        );
                      }
                      return best;
                    })();

                    return (
                      <div
                        key={g.key}
                        className={`rounded-2xl border p-2.5 space-y-2 transition-all ${
                          totalGroupQty > 0
                            ? 'border-[#C85A17] ring-1 ring-[#C85A17]/25 bg-gradient-to-l from-[#FFF7ED]/70 to-white shadow-sm'
                            : hasPackOption
                            ? 'border-[#C85A17]/45 bg-gradient-to-l from-[#FFF7ED]/70 to-white'
                            : 'border-[#E8D5BE] bg-white'
                        }`}
                      >
                        <div className="flex items-start gap-2.5">
                          <button
                            type="button"
                            aria-label={`הגדל תמונה של ${g.title}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              setLightboxImage({ src: g.imageUrl, title: g.title });
                            }}
                            className="relative w-16 h-16 rounded-xl overflow-hidden bg-[#FFF7ED] shrink-0 border border-[#F1E6D8] focus:outline-none focus:ring-2 focus:ring-blue-500 active:scale-95 transition-transform"
                          >
                            <img
                              src={g.imageUrl}
                              alt={g.title}
                              className="w-full h-full object-cover pointer-events-none"
                            />
                          </button>

                          <div className="flex-1 min-w-0 flex items-start justify-between gap-2">
                            <div className="min-w-0 space-y-1">
                              <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                                <span className="text-sm font-black text-slate-900 truncate">{g.title}</span>
                                {baseVar.product.is_active && (
                                  <span className="px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-extrabold shrink-0">
                                    במלאי
                                  </span>
                                )}
                              </div>
                              {!hasPackOption && (
                                <div className="text-[11px] font-semibold text-slate-500 truncate">
                                  {g.variants.length > 1
                                    ? g.variants.map((v) => v.label).join(' / ')
                                    : g.subtitle}
                                </div>
                              )}
                              <div className="text-sm font-black text-[#C85A17] tabular-nums">
                                {formatCompactILS(unitPrice)}
                                {hasPackOption && (
                                  <span className="text-[10px] font-bold text-slate-500 mr-1">ליחידה</span>
                                )}
                              </div>

                              {/* בלוק נבחרו קומפקטי עם וי ירוק — רק לסוגים שנבחרו בפועל */}
                              {totalGroupQty > 0 && (
                                <div className="mt-1 px-2 py-1 rounded-xl bg-emerald-50/90 border border-emerald-200/80 space-y-0.5">
                                  <div className="text-[10px] font-extrabold text-emerald-900">נבחרו</div>
                                  {grpCounts.units > 0 && (
                                    <div className="flex items-center gap-1 text-[11px] font-extrabold text-emerald-800 tabular-nums">
                                      <Check className="w-3 h-3 text-emerald-600 shrink-0" />
                                      <span>{formatUnitQtyLabel('unit', grpCounts.units)}</span>
                                    </div>
                                  )}
                                  {grpCounts.packs > 0 && (
                                    <div className="flex items-center gap-1 text-[11px] font-extrabold text-emerald-800 tabular-nums">
                                      <Check className="w-3 h-3 text-emerald-600 shrink-0" />
                                      <span>{formatUnitQtyLabel('pack', grpCounts.packs)}</span>
                                    </div>
                                  )}
                                  {grpCounts.trays > 0 && (
                                    <div className="flex items-center gap-1 text-[11px] font-extrabold text-emerald-800 tabular-nums">
                                      <Check className="w-3 h-3 text-emerald-600 shrink-0" />
                                      <span>{formatUnitQtyLabel('tray', grpCounts.trays)}</span>
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>

                            {(hasPreorderDiscount || cardSavingsPct > 0) && (
                              <div className="flex flex-col items-end gap-1 shrink-0">
                                {hasPreorderDiscount && (
                                  <span className="px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-900 text-[10px] font-extrabold whitespace-nowrap">
                                    הנחה מכירה מוקדמת
                                  </span>
                                )}
                                {cardSavingsPct > 0 && (
                                  <span className="px-1.5 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-extrabold tabular-nums whitespace-nowrap">
                                    חיסכון של {cardSavingsPct}%
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        </div>

                        {/* 4 טעמים נפרדים עם + / - לפרנה קטנה ולפרנה גדולה */}
                        {/פרנה\s*(קטנה|גדולה)/.test(g.title) && (
                          <div className="pt-1.5 border-t border-[#F3E9DC]/70 space-y-1.5">
                            <div className="text-[10.5px] font-extrabold text-slate-600">
                              בחירת טעמים (רגיל / זעתר / שומשום / שום):
                            </div>
                            <div className="grid grid-cols-2 gap-1.5">
                              {(['רגיל', 'זעתר', 'שומשום', 'שום'] as const).map((fl) => {
                                const flQty = frenaFlavorCounts[baseVar.product.id]?.[fl] || 0;
                                const updateFlavor = (delta: number) => {
                                  const currMap = frenaFlavorCounts[baseVar.product.id] || {};
                                  const nextVal = Math.max(0, (currMap[fl] || 0) + delta);
                                  const nextMap = { ...currMap, [fl]: nextVal };
                                  const totalFrenaQty = Object.values(nextMap).reduce(
                                    (s, v) => s + (Number(v) || 0),
                                    0
                                  );
                                  setFrenaFlavorCounts((prev) => ({
                                    ...prev,
                                    [baseVar.product.id]: nextMap,
                                  }));
                                  setQuantities((prev) => {
                                    const next = { ...prev };
                                    if (totalFrenaQty <= 0) delete next[baseVar.product.id];
                                    else next[baseVar.product.id] = totalFrenaQty;
                                    return next;
                                  });
                                };
                                return (
                                  <div
                                    key={fl}
                                    onClick={(e) => e.stopPropagation()}
                                    className={`px-2 py-1 rounded-xl border flex items-center justify-between gap-1 text-xs ${
                                      flQty > 0
                                        ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                                        : 'bg-[#FAF6F0] border-[#E8D5BE] text-slate-800'
                                    }`}
                                  >
                                    <span className="font-extrabold truncate">{fl}</span>
                                    <div className="inline-flex items-center gap-1 shrink-0">
                                      <button
                                        type="button"
                                        aria-label={`הפחת ${g.title} ${fl}`}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          updateFlavor(-1);
                                        }}
                                        disabled={flQty <= 0}
                                        className="w-6 h-6 rounded-lg bg-white border border-[#E8D5BE] disabled:opacity-35 inline-flex items-center justify-center font-black"
                                      >
                                        <Minus className="w-3 h-3" />
                                      </button>
                                      <span className="w-4 text-center font-black tabular-nums">{flQty}</span>
                                      <button
                                        type="button"
                                        aria-label={`הוסף ${g.title} ${fl}`}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          updateFlavor(1);
                                        }}
                                        className="w-6 h-6 rounded-lg bg-[#C85A17] text-white inline-flex items-center justify-center font-black"
                                      >
                                        <Plus className="w-3 h-3" />
                                      </button>
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        )}

                        {(() => {
                          const pv = hasPackOption && primaryPackEntry ? primaryPackEntry.v : null;
                          const altSizeVar =
                            !pv && g.variants.length > 1
                              ? g.variants.find((v) => v.product.id !== baseVar.product.id) || null
                              : null;
                          const pkPrice = pv ? getProductUnitPrice(pv.product) : 0;
                          const altSizePrice = altSizeVar ? getProductUnitPrice(altSizeVar.product) : 0;
                          const isTray = Boolean(
                            pv && (pv.isTray || pv.product.sale_format === 'tray' || /מגש/.test(pv.product.name))
                          );
                          const isHilbeCard = g.key === 'group_hilbe';
                          const packSubLine = pv
                            ? pv.unitsPerPack > 1
                              ? `${pv.unitsPerPack} יח' · ${formatCompactILS(pkPrice)}`
                              : formatCompactILS(pkPrice)
                            : '';

                          return (
                            <div className="flex items-stretch justify-between gap-1.5 pt-1.5 border-t border-[#F3E9DC]/70">
                              {/* ימין: בחר יחידה / גודל רגיל (250 ג' בחילבה) */}
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  e.preventDefault();
                                  triggerQuickAddVariant(g, baseVar, e.currentTarget);
                                }}
                                aria-label={
                                  isHilbeCard
                                    ? `בחר ${baseVar.label} ${g.title}`
                                    : `בחר יחידה ${g.title}`
                                }
                                className="flex-1 min-w-0 min-h-[48px] px-2 py-1 rounded-xl bg-white hover:bg-[#FFF7ED] border border-[#E8D5BE] text-slate-900 flex flex-col items-center justify-center leading-tight active:scale-[0.98] shadow-2xs transition-transform"
                              >
                                <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-[#9A3412] whitespace-nowrap">
                                  <FileText className="w-3.5 h-3.5 shrink-0" />
                                  <span>{isHilbeCard ? baseVar.label : 'בחר יחידה'}</span>
                                </span>
                                <span className="text-xs font-black text-slate-900 tabular-nums">
                                  {formatCompactILS(unitPrice)}
                                </span>
                              </button>

                              {/* אמצע: בחר מארז/מגש או חילבה גדול 500 ג' (או ריק למוצר ללא וריאנט שני) */}
                              <div className="flex-1 min-w-0">
                                {pv ? (
                                  <button
                                    type="button"
                                    aria-label={isTray ? `בחר מגש ${g.title}` : `בחר מארז ${g.title}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      e.preventDefault();
                                      triggerQuickAddVariant(g, pv, e.currentTarget);
                                    }}
                                    className="w-full h-full min-h-[48px] px-2 py-1 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white flex flex-col items-center justify-center leading-tight shadow-sm active:scale-[0.98] transition-transform"
                                  >
                                    <span className="inline-flex items-center gap-1 text-[11px] font-extrabold whitespace-nowrap">
                                      <Files className="w-3.5 h-3.5 shrink-0" />
                                      <span>{isTray ? 'בחר מגש' : 'בחר מארז'}</span>
                                    </span>
                                    <span className="text-[11px] font-black tabular-nums truncate max-w-full">
                                      {packSubLine}
                                    </span>
                                  </button>
                                ) : altSizeVar ? (
                                  <button
                                    type="button"
                                    aria-label={`בחר ${isHilbeCard ? "חילבה גדול 500 ג'" : altSizeVar.label}`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      e.preventDefault();
                                      triggerQuickAddVariant(g, altSizeVar, e.currentTarget);
                                    }}
                                    className="w-full h-full min-h-[48px] px-1.5 py-1 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white flex flex-col items-center justify-center leading-tight shadow-sm active:scale-[0.98] transition-transform"
                                  >
                                    <span className="text-[10.5px] font-extrabold whitespace-nowrap truncate max-w-full">
                                      {isHilbeCard ? "גדול 500 ג'" : altSizeVar.label}
                                    </span>
                                    <span className="text-[11px] font-black tabular-nums truncate max-w-full">
                                      {formatCompactILS(altSizePrice)}
                                    </span>
                                  </button>
                                ) : null}
                              </div>

                              {/* שמאל (קבוע בכל המוצרים): סוג כמות עם אייקון Pencil */}
                              <button
                                type="button"
                                aria-label="בחירת סוג וכמות"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  e.preventDefault();
                                  openProductModal(g, primaryPackEntry ? primaryPackEntry.idx : 0, e.currentTarget);
                                }}
                                className="shrink-0 min-h-[48px] px-2 rounded-xl bg-[#FAF6F0] hover:bg-stone-200/70 border border-[#E8D5BE] text-slate-800 font-extrabold text-[11px] inline-flex items-center justify-center gap-1 active:scale-95"
                              >
                                <Pencil className="w-3.5 h-3.5 text-slate-600 shrink-0" />
                                <span className="leading-tight text-center">
                                  סוג
                                  <br />
                                  כמות
                                </span>
                              </button>
                            </div>
                          );
                        })()}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* כפתור חזור נוח בתחתית שלב תפריט */}
              {!isRegisteredCustomer && (
                <div className="pt-1 pb-2 flex justify-start">
                  <button
                    type="button"
                    onClick={() => {
                      setError('');
                      setStep(1);
                    }}
                    className="min-h-[38px] px-3 rounded-xl bg-white hover:bg-stone-100 border border-[#E8D5BE] text-slate-700 text-xs font-extrabold inline-flex items-center gap-1 shadow-2xs"
                  >
                    <ChevronRight className="w-4 h-4 shrink-0" />
                    <span>חזור לפרטים</span>
                  </button>
                </div>
              )}
            </div>
          )}

          {/* ============== שלב 3: סיכום ותשלום ============== */}
          {step === 3 && (
            <div className="space-y-3">
              {/* סיכום פריטים */}
              <div className="bg-white rounded-2xl border border-[#E8D5BE] divide-y divide-[#F3E9DC]">
                <div className="px-3 py-2 flex items-center justify-between text-xs font-extrabold text-slate-600">
                  <span>{formatFridayLabel(orderFridayDate)}</span>
                  <button
                    type="button"
                    onClick={() => setStep(2)}
                    className="text-[#C85A17] inline-flex items-center gap-1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>הוסף</span>
                  </button>
                </div>
                {selectedItems.map((it) => (
                  <div key={it.product_id} className="p-3 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-xs font-extrabold text-slate-900 truncate">
                        {it.name}
                        {it.flavor ? ` · ${it.flavor}` : ''}
                      </div>
                      <div className="text-[11px] font-bold text-slate-500 tabular-nums">
                        {formatCompactILS(it.unitPrice)} ליח׳
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setProductQty(it.product_id, it.qty - 1)}
                        className="w-7 h-7 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="min-w-[22px] text-center text-xs font-black tabular-nums">
                        {it.qty}
                      </span>
                      <button
                        type="button"
                        onClick={() => setProductQty(it.product_id, it.qty + 1)}
                        className="w-7 h-7 rounded-lg bg-[#C85A17] text-white flex items-center justify-center"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                      <span className="min-w-[46px] text-left text-xs font-black text-[#C85A17] tabular-nums">
                        {formatCompactILS(it.lineTotal)}
                      </span>
                      <button
                        type="button"
                        onClick={() => setProductQty(it.product_id, 0)}
                        className="w-7 h-7 rounded-lg bg-red-50 text-red-700 flex items-center justify-center"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
                <div className="px-3 py-2.5 bg-[#231A14] text-white rounded-b-2xl flex items-center justify-between tabular-nums">
                  <span className="text-xs font-bold">סה״כ ({totals.units} פריטים)</span>
                  <span className="text-lg font-black text-amber-300">{formatILS(totals.amount)}</span>
                </div>
              </div>

              {/* אמצעי תשלום (ללקוח או מנהל שמזמין ללקוח — לא בספק) */}
              {normalizedRole !== 'supplier' && (
                <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3 space-y-3">
                  {/* מצב תשלום קנוני מהכרטסת + היסטוריית עריכה + נעילת תשלום קיים (למנהל בלבד) */}
                  {effectiveIsAdmin && mode === 'edit' && initialOrder && (
                    <div className="px-3 py-1.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-[11px] font-extrabold text-slate-700">
                      {formatOrderFridayContext(initialOrder.id, orderFridayDate)}
                    </div>
                  )}
                  {effectiveIsAdmin && orderType !== 'charity' && (
                    <div>
                      <label className="block text-xs font-bold text-slate-600 mb-1">
                        תאריך תשלום בפועל
                      </label>
                      <input
                        type="date"
                        dir="ltr"
                        disabled={isAdminPaymentLocked}
                        value={adminPaymentDate}
                        onChange={(e) => setAdminPaymentDate(e.target.value)}
                        className="w-full px-3 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:opacity-60 text-left tabular-nums font-bold text-xs"
                      />
                    </div>
                  )}
                  {effectiveIsAdmin && mode === 'edit' && initialOrder?.lastEditSummary && (
                    <div className="p-2.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-950 text-xs font-extrabold">
                      ✏️ {initialOrder.lastEditSummary}
                    </div>
                  )}

                  {effectiveIsAdmin && mode === 'edit' && editPaymentSummary && (
                    <>
                      <div
                        className={`p-2.5 rounded-xl border text-xs font-extrabold flex items-center justify-between gap-2 tabular-nums ${
                          editPaymentSummary.status === 'paid'
                            ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                            : editPaymentSummary.status === 'partial'
                            ? 'bg-amber-50 border-amber-300 text-amber-950'
                            : 'bg-slate-50 border-slate-200 text-slate-800'
                        }`}
                      >
                        <div>
                          {editPaymentSummary.status === 'paid' ? (
                            <span>
                              ✅ שולם במלואו: {formatILS(editPaymentSummary.paidAmount)} מתוך{' '}
                              {formatILS(editPaymentSummary.orderTotal)}
                            </span>
                          ) : editPaymentSummary.status === 'partial' ? (
                            <span>
                              ⚠️ שולם חלקית: {formatILS(editPaymentSummary.paidAmount)} מתוך{' '}
                              {formatILS(editPaymentSummary.orderTotal)} (נותר{' '}
                              {formatILS(editPaymentSummary.remainingAmount)})
                            </span>
                          ) : (
                            <span>לא שולם · נותר לגבייה: {formatILS(editPaymentSummary.orderTotal)}</span>
                          )}
                        </div>
                        <span className="px-2 py-0.5 rounded-full bg-white/80 border border-black/10 text-[11px] font-black shrink-0">
                          {editPaymentSummary.percent}%
                        </span>
                      </div>

                      {editPaymentSummary.hasRecordedPayment && (
                        <div className="p-2.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-between gap-2 text-xs">
                          <div className="inline-flex items-center gap-1.5 font-extrabold text-slate-800">
                            <Lock className="w-3.5 h-3.5 text-[#C85A17]" />
                            <span>{isAdminPaymentLocked ? 'תשלום רשום — נעול' : 'מצב עריכת תשלום קיים'}</span>
                          </div>
                          {isAdminPaymentLocked ? (
                            <button
                              type="button"
                              onClick={() => setIsEditingExistingPayment(true)}
                              className="px-3 py-1.5 rounded-lg bg-[#231A14] hover:bg-slate-800 text-white font-extrabold inline-flex items-center gap-1"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                              <span>ערוך תשלום</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={resetAdminPaymentToLedger}
                              className="px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 border border-[#E8D5BE] text-slate-700 font-extrabold inline-flex items-center gap-1"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>ביטול עריכה</span>
                            </button>
                          )}
                        </div>
                      )}
                    </>
                  )}

                  {/* כותרת בחירת אמצעי תשלום + תגית סומן ביט ✓ + כפתור קטן "שנה אמצעי תשלום" */}
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5">
                      <span className="text-xs font-extrabold text-slate-700">אמצעי תשלום</span>
                      {bitClickedAt && (
                        <span className="px-2 py-0.5 rounded-full bg-sky-100 border border-sky-300 text-sky-900 text-[10.5px] font-black">
                          סומן ביט ✓
                        </span>
                      )}
                    </div>
                    {isMethodLockedByChoice && (
                      <button
                        type="button"
                        onClick={() => {
                          const doUnlock = () => {
                            setPaymentMethodSelected(false);
                            setBitAmountEditing(false);
                          };
                          if (bitClickedAt || paymentProofImage || paymentMethodSelected) {
                            setPendingPaymentSwitch({ apply: doUnlock });
                          } else {
                            doUnlock();
                          }
                        }}
                        className="px-2.5 py-1 rounded-lg bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] text-[#9A3412] text-[11px] font-extrabold"
                      >
                        שנה אמצעי תשלום
                      </button>
                    )}
                  </div>

                  {/* בחירת שלם עכשיו (ברירת מחדל מודגשת בצבע המותג הראשי) מול תשלום בדוכן */}
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      aria-pressed={!payAtStall}
                      disabled={isAdminPaymentLocked}
                      onClick={() => {
                        const doSwitch = () => {
                          setPayAtStall(false);
                          setBitAmountEditing(false);
                        };
                        if (payAtStall && paymentMethodSelected) {
                          setPendingPaymentSwitch({ apply: doSwitch });
                        } else {
                          doSwitch();
                        }
                      }}
                      className={`h-11 px-2 rounded-xl border-2 text-xs font-black inline-flex items-center justify-center gap-1.5 transition-all focus:outline-none focus:ring-2 focus:ring-[#C85A17]/40 disabled:opacity-40 disabled:cursor-not-allowed ${
                        !payAtStall
                          ? 'bg-[#C85A17] hover:bg-[#A9440F] border-[#C85A17] text-white shadow-sm ring-2 ring-[#C85A17]/30'
                          : 'bg-[#FAF6F0] hover:bg-amber-50/60 border-[#E8D5BE] text-slate-700'
                      }`}
                    >
                      <Wallet className="w-4 h-4 shrink-0" />
                      <span>שלם עכשיו</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={payAtStall}
                      disabled={isAdminPaymentLocked}
                      onClick={() => {
                        const doSwitch = () => {
                          setPayAtStall(true);
                          setPaymentMethodSelected(true);
                          setBitAmountEditing(false);
                        };
                        if (!payAtStall && (bitClickedAt || paymentProofImage || paymentMethodSelected)) {
                          setPendingPaymentSwitch({ apply: doSwitch });
                        } else {
                          doSwitch();
                        }
                      }}
                      className={`h-11 px-2 rounded-xl border-2 text-xs font-black inline-flex items-center justify-center gap-1.5 transition-all focus:outline-none focus:ring-2 focus:ring-[#C85A17]/40 disabled:opacity-40 disabled:cursor-not-allowed ${
                        payAtStall
                          ? 'bg-[#C85A17] hover:bg-[#A9440F] border-[#C85A17] text-white shadow-sm ring-2 ring-[#C85A17]/30'
                          : 'bg-[#FAF6F0] hover:bg-amber-50/60 border-[#E8D5BE] text-slate-700'
                      }`}
                    >
                      <Store className="w-4 h-4 shrink-0" />
                      <span>תשלום בדוכן</span>
                    </button>
                  </div>

                  {/* בחירה ב-"תשלום בדוכן" מנטרלת את כל שאר אפשרויות התשלום */}
                  {!payAtStall && (
                    <div className="space-y-2.5 pt-1">
                      <div className="grid grid-cols-4 gap-1.5">
                        {CUSTOMER_PREPAY_OPTIONS.map((opt) => {
                          const isSel = paymentMethodSelected && prepayMethod === opt.key;
                          const lockedThisOpt =
                            isAdminPaymentLocked || (isMethodLockedByChoice && prepayMethod !== opt.key);
                          const Icon =
                            opt.key === 'bit'
                              ? Wallet
                              : opt.key === 'paybox'
                              ? Smartphone
                              : opt.key === 'transfer'
                              ? Building2
                              : MoreHorizontal;
                          return (
                            <button
                              key={opt.key}
                              type="button"
                              disabled={lockedThisOpt}
                              onClick={() => {
                                const doSelect = () => {
                                  setPrepayMethod(opt.key);
                                  setPaymentMethodSelected(true);
                                  setBitAmountEditing(false);
                                  if (opt.key === 'bit') {
                                    setBitClickedAt((prev) => prev || new Date().toISOString());
                                    if (totals.amount > 0) {
                                      if (effectiveIsAdmin) {
                                        setAdminPaymentAmountInput(String(totals.amount));
                                      } else {
                                        setCustomerBitAmountInput(String(totals.amount));
                                      }
                                    }
                                  }
                                };
                                if (
                                  paymentMethodSelected &&
                                  prepayMethod !== opt.key &&
                                  (bitClickedAt || paymentProofImage)
                                ) {
                                  setPendingPaymentSwitch({ apply: doSelect });
                                } else {
                                  doSelect();
                                }
                              }}
                              className={`py-2 px-1 rounded-xl border text-[11px] font-extrabold flex flex-col items-center gap-1 transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                                isSel
                                  ? 'bg-[#FFF7ED] border-[#C85A17] text-[#9A3412]'
                                  : 'bg-[#FAF6F0] border-[#E8D5BE] text-slate-700'
                              }`}
                            >
                              <Icon className="w-4 h-4" />
                              <span>{opt.label}</span>
                            </button>
                          );
                        })}
                      </div>

                      {/* שורת סכום לתשלום אוטומטית בביט (נעולה כברירת מחדל + כפתור קטן "תשלום חלקי" + אזהרת תשלום חלקי) */}
                      {paymentMethodSelected && prepayMethod === 'bit' && orderType !== 'charity' && (
                        <div className="p-2.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <label className="text-xs font-extrabold text-slate-700">
                              סכום לתשלום:
                            </label>
                            {!isAdminPaymentLocked && (
                              <div className="flex items-center gap-1.5">
                                {bitAmountEditing ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (effectiveIsAdmin) {
                                        setAdminPaymentAmountInput(String(totals.amount));
                                      } else {
                                        setCustomerBitAmountInput(String(totals.amount));
                                      }
                                      setBitAmountEditing(false);
                                      setError('');
                                    }}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] leading-tight whitespace-nowrap rounded-md border bg-white border-slate-300 text-slate-700 font-extrabold hover:bg-slate-50"
                                  >
                                    סכום מלא
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    aria-label="תשלום חלקי"
                                    title="תשלום חלקי"
                                    onClick={() => {
                                      setBitAmountEditing(true);
                                      window.setTimeout(() => {
                                        adminAmountInputRef.current?.focus();
                                        adminAmountInputRef.current?.select();
                                      }, 20);
                                    }}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] leading-tight whitespace-nowrap rounded-md border bg-white hover:bg-[#FFF7ED] border-[#C85A17]/50 text-[#9A3412] font-extrabold shadow-2xs"
                                  >
                                    <Pencil className="w-3 h-3 shrink-0" />
                                    <span>תשלום חלקי</span>
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                          <div
                            dir="ltr"
                            className={`flex items-center rounded-xl border border-[#E8D5BE] px-3 py-2 ${
                              !bitAmountEditing || isAdminPaymentLocked
                                ? 'bg-slate-100 text-slate-700'
                                : 'bg-white text-slate-900 focus-within:border-[#C85A17]'
                            }`}
                          >
                            <span className="font-black text-sm select-none mr-1">₪</span>
                            <input
                              ref={adminAmountInputRef}
                              type="number"
                              inputMode="decimal"
                              step="0.5"
                              min="0"
                              max={totals.amount}
                              dir="ltr"
                              readOnly={!bitAmountEditing || isAdminPaymentLocked}
                              disabled={!bitAmountEditing || isAdminPaymentLocked}
                              value={activeBitAmountStr}
                              onChange={(e) => {
                                if (effectiveIsAdmin) {
                                  setAdminPaymentAmountInput(e.target.value);
                                } else {
                                  setCustomerBitAmountInput(e.target.value);
                                }
                                setError('');
                              }}
                              className="w-full bg-transparent text-left tabular-nums font-black text-sm focus:outline-none disabled:text-slate-700"
                            />
                          </div>
                          {bitAmountError && (
                            <div className="p-2 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-extrabold flex items-center gap-1.5">
                              <AlertTriangle className="w-4 h-4 shrink-0" />
                              <span>{bitAmountError}</span>
                            </div>
                          )}
                          {isBitPartialWarning && (
                            <div className="p-2.5 rounded-xl bg-amber-100 border-2 border-amber-400 text-amber-950 text-xs space-y-0.5 tabular-nums">
                              <div className="font-black text-red-800 inline-flex items-center gap-1">
                                <AlertTriangle className="w-4 h-4 shrink-0" />
                                <span>אזהרה: תשלום חלקי</span>
                              </div>
                              <div className="font-extrabold">
                                ישולם כעת: {formatILS(bitPayNow)} · יישאר לתשלום: {formatILS(bitRemaining)}
                              </div>
                            </div>
                          )}
                        </div>
                      )}

                      {/* שדה סכום ששולם למנהל בשיטות שאינן ביט */}
                      {effectiveIsAdmin && orderType !== 'charity' && prepayMethod !== 'bit' && (
                        <div className="p-2.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <label className="text-xs font-extrabold text-slate-700">
                              סכום ששולם — מקסימום {formatILS(totals.amount)}:
                            </label>
                            {!isAdminPaymentLocked && (
                              <button
                                type="button"
                                onClick={() => {
                                  adminAmountInputRef.current?.focus();
                                  adminAmountInputRef.current?.select();
                                }}
                                className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] leading-tight whitespace-nowrap rounded-md border bg-white hover:bg-[#FFF7ED] border-[#C85A17]/50 text-[#9A3412] font-extrabold"
                              >
                                <Pencil className="w-3 h-3 shrink-0" />
                                <span>תשלום חלקי</span>
                              </button>
                            )}
                          </div>
                          <div
                            dir="ltr"
                            className={`flex items-center rounded-xl border border-[#E8D5BE] px-3 py-2 ${
                              isAdminPaymentLocked
                                ? 'bg-slate-100 text-slate-500'
                                : 'bg-white text-slate-900 focus-within:border-[#C85A17]'
                            }`}
                          >
                            <span className="font-black text-sm select-none mr-1">₪</span>
                            <input
                              ref={adminAmountInputRef}
                              type="number"
                              inputMode="decimal"
                              step="0.5"
                              min="0"
                              max={totals.amount}
                              dir="ltr"
                              disabled={isAdminPaymentLocked}
                              value={adminPaymentAmountInput}
                              onChange={(e) => {
                                setAdminPaymentAmountInput(e.target.value);
                                setError('');
                              }}
                              placeholder={String(totals.amount)}
                              className="w-full bg-transparent text-left tabular-nums font-extrabold text-sm focus:outline-none disabled:text-slate-500"
                            />
                          </div>
                          {adminPaymentError && (
                            <div className="p-2 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-extrabold flex items-center gap-1.5">
                              <AlertTriangle className="w-4 h-4 shrink-0" />
                              <span>{adminPaymentError}</span>
                            </div>
                          )}
                        </div>
                      )}

                      {(prepayMethod === 'bit' || prepayMethod === 'paybox') && (
                        <div className="p-2.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] space-y-2">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <span className="font-bold text-slate-600">מספר להעברה:</span>
                            <div className="flex items-center gap-1.5">
                              <span className="font-black tabular-nums" dir="ltr">
                                {paymentChannels.paymentPhoneDisplay || 'לא הוגדר'}
                              </span>
                              {paymentChannels.paymentPhoneDisplay && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await copyTextSafe(paymentChannels.paymentPhoneClean);
                                    setCopiedPhone(true);
                                    window.setTimeout(() => setCopiedPhone(false), 2000);
                                  }}
                                  className="px-2 py-0.5 rounded-lg bg-white border border-[#E8D5BE] text-[11px] font-bold inline-flex items-center gap-1"
                                >
                                  {copiedPhone ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                                  <span>{copiedPhone ? 'הועתק' : 'העתק'}</span>
                                </button>
                              )}
                            </div>
                          </div>
                          {bitReceiptScreenOpen && prepayMethod === 'bit' && (
                            <div className="p-3 rounded-2xl bg-sky-50 border-2 border-sky-300 space-y-2.5 text-xs">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-black text-sky-950">
                                  ✓ התשלום סומן בביט וממתין לאישור מוכר
                                </span>
                                <span className="px-2 py-0.5 rounded-full bg-sky-200 text-sky-950 text-[10px] font-black">
                                  מסך העלאת אסמכתא
                                </span>
                              </div>
                              <p className="text-[11px] font-semibold text-sky-900 leading-relaxed">
                                חזרת מביט? העלה כאן את צילום מסך האסמכתא (אופציונלי), או לחץ המשך לשליחת ההזמנה.
                              </p>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => setBitAmountEditing(true)}
                                  className="px-2.5 py-1 rounded-lg bg-white border border-sky-300 text-sky-950 text-[11px] font-extrabold"
                                >
                                  שנה סכום
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPendingPaymentSwitch({
                                      apply: () => {
                                        setBitReceiptScreenOpen(false);
                                        setPaymentMethodSelected(false);
                                        setBitAmountEditing(false);
                                      },
                                    })
                                  }
                                  className="px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-amber-900 text-[11px] font-extrabold"
                                >
                                  החלף אמצעי תשלום
                                </button>
                              </div>
                            </div>
                          )}
                          <a
                            href={
                              prepayMethod === 'bit'
                                ? paymentChannels.bitLink
                                : paymentChannels.payboxLink
                            }
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={() => {
                              if (prepayMethod === 'bit') {
                                setBitClickedAt((prev) => prev || new Date().toISOString());
                                setBitReceiptScreenOpen(true);
                                setPaymentMethodSelected(true);
                              }
                              try {
                                window.sessionStorage.setItem(
                                  'fsm_uof_checkpoint_v1',
                                  JSON.stringify({
                                    step,
                                    customerId: selectedUser?.id || initialCustomer?.id || 0,
                                    orderId: initialOrder?.id || 0,
                                    bitClickedAt: new Date().toISOString(),
                                    savedAt: Date.now(),
                                  })
                                );
                              } catch {
                                // ignore
                              }
                              if (paymentChannels.paymentPhoneClean) {
                                void copyTextSafe(paymentChannels.paymentPhoneClean);
                              }
                            }}
                            className={`w-full h-9 rounded-xl text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5 ${
                              prepayMethod === 'bit' ? 'bg-[#0099A8]' : 'bg-[#4338CA]'
                            }`}
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            <span>{prepayMethod === 'bit' ? 'פתח Bit' : 'פתח PayBox'}</span>
                          </a>
                          <PaymentProofUpload
                            proofImage={paymentProofImage}
                            onChangeProofImage={setPaymentProofImage}
                            reference={paymentReference}
                            onChangeReference={setPaymentReference}
                            compact
                          />
                        </div>
                      )}

                      {prepayMethod === 'transfer' && (
                        <div className="p-2.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] space-y-2 text-xs">
                          <div className="font-bold text-slate-700">
                            {paymentChannels.bankTransferDetails ||
                              'פרטי העברה בנקאית יימסרו בוואטסאפ באישור ההזמנה.'}
                          </div>
                          <PaymentProofUpload
                            proofImage={paymentProofImage}
                            onChangeProofImage={setPaymentProofImage}
                            reference={paymentReference}
                            onChangeReference={setPaymentReference}
                            compact
                          />
                        </div>
                      )}

                      {prepayMethod === 'other' && (
                        <input
                          type="text"
                          value={paymentReference}
                          onChange={(e) => setPaymentReference(e.target.value)}
                          placeholder="ציינו אמצעי תשלום אחר..."
                          className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-semibold"
                        />
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* הערות */}
              <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3">
                <label htmlFor="uof-order-notes" className="block text-xs font-extrabold text-slate-700 mb-1">
                  הערות
                </label>
                <input
                  id="uof-order-notes"
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="הערה להזמנה (אופציונלי)"
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-semibold"
                />
              </div>
            </div>
          )}

          {/* ============== שלב 4: שלח למוכר (פירוט מלא התואם 1:1 לוואטסאפ) ============== */}
          {step === 4 && (() => {
            const displayPhone = phoneInput.trim();
            const submittedAtPreview = formatIsraelDateTime(new Date());
            const paymentDisplay =
              normalizedRole === 'supplier'
                ? 'הזמנת ספק'
                : payAtStall
                ? 'תשלום בדוכן'
                : `${getPaymentMethodLabel(prepayMethod)}${
                    paymentProofImage
                      ? ' (צורפה אסמכתא)'
                      : paymentReference.trim()
                      ? ` (אסמכתא: ${paymentReference.trim()})`
                      : ''
                  }`;

            return (
              <div className="py-2 space-y-3.5 text-center">
                <div className="w-12 h-12 rounded-2xl bg-[#25D366]/15 text-[#1ebe5d] flex items-center justify-center mx-auto">
                  <MessageCircle className="w-6 h-6" />
                </div>
                <div className="space-y-1">
                  <h3 className="text-lg font-black text-slate-900">
                    {normalizedRole === 'supplier' ? 'אישור ושליחת הזמנת ספק' : 'שליחת ההזמנה למוכר'}
                  </h3>
                  <p className="text-xs text-slate-600">
                    {normalizedRole === 'supplier'
                      ? 'ההזמנה תישמר ותועבר לאישור המנהל.'
                      : 'לחיצה על "שלח למוכר" תשמור את ההזמנה ותפתח וואטסאפ עם כל הפרטים.'}
                  </p>
                </div>

                <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5 text-right space-y-2 text-xs">
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500 font-bold">שם לקוח:</span>
                    <span className="font-extrabold text-slate-900">{selectedUser?.name || customerName}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500 font-bold">טלפון:</span>
                    <span className="font-extrabold text-slate-900 tabular-nums" dir="ltr">
                      {displayPhone || 'לא הוזן'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500 font-bold">הזמנה לתאריך:</span>
                    <span className="font-extrabold text-slate-900">{formatFridayLabel(orderFridayDate)}</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span className="text-slate-500 font-bold">תאריך ושעת ביצוע:</span>
                    <span className="font-bold text-slate-700 tabular-nums" dir="ltr">
                      {submittedAtPreview}
                    </span>
                  </div>

                  {/* פירוט מוצרים מלא + אחוזי הנחה במכירה מוקדמת */}
                  <div className="pt-2 border-t border-[#F3E9DC] space-y-1.5">
                    <div className="font-extrabold text-slate-700">
                      פירוט מוצרים ({formatCartUnitCounts(cartBreakdownCounts, false)}):
                    </div>
                    {selectedItems.map((it) => (
                      <div
                        key={it.product_id}
                        className="bg-[#FAF6F0] rounded-xl px-2.5 py-1.5 space-y-0.5 tabular-nums"
                      >
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="font-bold text-slate-900 truncate">
                            {it.name}
                            {it.flavor ? ` (${it.flavor})` : ''} · {formatUnitQtyLabel(it.unitKind, it.qty)} ×{' '}
                            {formatILS(it.unitPrice)}
                          </span>
                          <span className="font-black text-slate-900 shrink-0">
                            = {formatILS(it.lineTotal)}
                          </span>
                        </div>
                        {it.discountPct > 0 && (
                          <div className="text-[10px] font-extrabold text-emerald-800">
                            הנחה מכירה מוקדמת: {it.discountPct}%
                          </div>
                        )}
                      </div>
                    ))}
                  </div>

                  {earlyBirdOrderSavings.discountPct > 0 && (
                    <div className="p-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-extrabold flex items-center justify-between gap-2 tabular-nums">
                      <span>הנחה מכירה מוקדמת: {earlyBirdOrderSavings.discountPct}%</span>
                      <span>חיסכון {formatILS(earlyBirdOrderSavings.savingsILS)}</span>
                    </div>
                  )}

                  <div className="pt-2 border-t border-[#F3E9DC] flex justify-between gap-2">
                    <span className="text-slate-500 font-bold">הגדרת תשלום:</span>
                    <span className="font-extrabold text-slate-900">{paymentDisplay}</span>
                  </div>

                  {notes.trim() && (
                    <div className="flex justify-between gap-2 text-[11px]">
                      <span className="text-slate-500 font-bold shrink-0">הערות:</span>
                      <span className="font-semibold text-slate-700 text-left">{notes.trim()}</span>
                    </div>
                  )}

                  <div className="pt-2 border-t border-[#E8D5BE] flex justify-between items-center text-sm">
                    <span className="font-black text-slate-900">סך הכל להזמנה:</span>
                    <span className="font-black text-base text-[#C85A17] tabular-nums">
                      {formatILS(totals.amount)}
                    </span>
                  </div>
                </div>
              </div>
            );
          })()}

          {/* ============== שלב 5: אישור + ביטול עצמי עד חמישי 23:59:59 IST ============== */}
          {step === 5 && completedReceipt && (
            <div className="py-3 space-y-4 text-center">
              <div
                className={`w-16 h-16 rounded-full flex items-center justify-center mx-auto ${
                  completedReceipt.cancelled
                    ? 'bg-red-100 text-red-700'
                    : 'bg-emerald-100 text-emerald-700'
                }`}
              >
                {completedReceipt.cancelled ? (
                  <XCircle className="w-9 h-9" />
                ) : (
                  <CheckCircle2 className="w-9 h-9" />
                )}
              </div>

              <div className="space-y-1.5">
                <h3 className="text-xl font-black text-slate-900">
                  {completedReceipt.cancelled
                    ? 'בקשת הביטול נשלחה'
                    : normalizedRole === 'admin'
                    ? `הזמנה ${completedReceipt.orderId > 0 ? formatOrderCode(completedReceipt.orderId) : ''} נשמרה בהצלחה`
                    : completedReceipt.isEdit
                    ? 'ההזמנה עודכנה בהצלחה'
                    : 'ההזמנה נשלחה בהצלחה'}
                </h3>
                {completedReceipt.orderId > 0 && (
                  <div className="inline-block px-3 py-1 rounded-full bg-[#231A14] text-amber-300 text-sm font-black tabular-nums">
                    מס׳ הזמנה {formatOrderCode(completedReceipt.orderId)}
                  </div>
                )}
                {completedReceipt.cancelled && completedReceipt.cancelMessage && (
                  <p className="text-xs font-bold text-slate-600 pt-1">{completedReceipt.cancelMessage}</p>
                )}
                {!completedReceipt.cancelled && completedReceipt.sentChannel === 'direct' && (
                  <div className="mt-2 px-3 py-2 rounded-xl bg-blue-50 border border-blue-200 text-blue-950 text-xs font-extrabold leading-relaxed">
                    ההזמנה נקלטה וממתינה לאישור המוכר שיחזור אליך לטלפון{' '}
                    <span dir="ltr" className="tabular-nums underline">
                      {completedReceipt.contactPhone || phoneInput.trim()}
                    </span>
                    .
                  </div>
                )}
              </div>

              {normalizedRole === 'admin' ? (
                <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5 text-right space-y-2 text-xs">
                  <div className="flex justify-between">
                    <span className="text-slate-500 font-bold">לקוח:</span>
                    <span className="font-extrabold text-slate-900">{completedReceipt.customerName}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-500 font-bold">ליום שישי:</span>
                    <span className="font-extrabold text-slate-900">{formatFridayLabel(completedReceipt.fridayDate)}</span>
                  </div>
                  <div className="pt-2 border-t border-[#F3E9DC] flex justify-between text-sm">
                    <span className="font-extrabold">סך הכל להזמנה:</span>
                    <span className="font-black text-[#C85A17] tabular-nums">
                      {formatILS(completedReceipt.totalAmount)}
                    </span>
                  </div>
                </div>
              ) : (
                /* פרטי העסק, איסוף + סטטוס דינמי מתוך מקור הגדרות העסק (getBusinessConfig) */
                <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5 text-right space-y-2.5 text-xs">
                  {bizConfig.businessName && (
                    <div className="font-black text-sm text-slate-900 border-b border-[#F3E9DC] pb-1.5">
                      {bizConfig.businessName}
                    </div>
                  )}
                  <div
                    className={`px-3 py-2 rounded-xl border font-black flex items-center justify-between gap-2 ${
                      completedReceipt.status === 'cancel_pending' || completedReceipt.status === 'cancel_requested'
                        ? 'bg-orange-50 border-orange-200 text-orange-950'
                        : completedReceipt.status === 'received' || completedReceipt.status === 'confirmed'
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                        : 'bg-amber-50 border-amber-200 text-amber-950'
                    }`}
                  >
                    <span>סטטוס הזמנה:</span>
                    <span>{getConfirmationStatusLabel(completedReceipt.status)}</span>
                  </div>

                  {!completedReceipt.cancelled && (
                    <>
                      <div className="flex items-start gap-2">
                        <Clock className="w-4 h-4 text-[#C85A17] shrink-0 mt-0.5" />
                        <div>
                          <div className="font-extrabold text-slate-800">שעות איסוף</div>
                          <div className="text-slate-600">
                            {bizConfig.pickupHours || 'יימסרו באישור המוכר'}
                          </div>
                        </div>
                      </div>
                      <div className="flex items-start gap-2">
                        <MapPin className="w-4 h-4 text-[#C85A17] shrink-0 mt-0.5" />
                        <div>
                          <div className="font-extrabold text-slate-800">כתובת הדוכן</div>
                          <div className="text-slate-600">
                            {bizConfig.pickupAddress || 'תועבר באישור המוכר'}
                          </div>
                        </div>
                      </div>
                      <div className="pt-2 border-t border-[#F3E9DC] flex justify-between text-sm">
                        <span className="font-extrabold">סך הכל להזמנה:</span>
                        <span className="font-black text-[#C85A17] tabular-nums">
                          {formatILS(completedReceipt.totalAmount)}
                        </span>
                      </div>
                    </>
                  )}
                </div>
              )}

              {/* פעולות גיבוי + ביטול עצמי עד חמישי 23:59:59 IST (ללקוח בלבד — ללא וואטסאפ למנהל או בשליחה ישירה!) */}
              {!completedReceipt.cancelled && (
                <div className="flex flex-col gap-2">
                  {normalizedRole === 'customer' && completedReceipt.sentChannel !== 'direct' && (
                    completedReceipt.whatsappUrl ? (
                      <>
                        {completedReceipt.whatsappPopupBlocked && (
                          <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-extrabold leading-relaxed">
                            הדפדפן חסם פתיחה אוטומטית של וואטסאפ — לחץ על &quot;פתח וואטסאפ שוב&quot; למטה להשלמת השליחה.
                          </div>
                        )}
                        <a
                          href={completedReceipt.whatsappUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={() => {
                            if (completedReceipt.orderId > 0) {
                              if (!isGuestCustomerFlow && currentUser) {
                                void apiFetch(`/api/orders/${completedReceipt.orderId}/whatsapp-sent`, {
                                  method: 'POST',
                                }).catch(() => {});
                              } else {
                                void apiFetch(`/api/public/orders/${completedReceipt.orderId}/whatsapp-sent`, {
                                  method: 'POST',
                                  body: JSON.stringify({
                                    customer_id: completedReceipt.customerId || undefined,
                                  }),
                                }).catch(() => {});
                              }
                            }
                          }}
                          className="h-11 rounded-xl bg-[#25D366] hover:bg-[#1ebe5d] text-white text-xs font-black inline-flex items-center justify-center gap-1.5"
                        >
                          <MessageCircle className="w-4 h-4" />
                          <span>פתח וואטסאפ שוב</span>
                        </a>
                      </>
                    ) : (
                      <div className="px-3 py-2 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
                        {SELLER_WHATSAPP_MISSING_ERROR}
                      </div>
                    )
                  )}

                  {normalizedRole === 'customer' &&
                    completedReceipt.orderId > 0 &&
                    canCustomerSelfCancel(completedReceipt.fridayDate) && (
                      <button
                        type="button"
                        disabled={cancellingOrder}
                        onClick={() => void handleSelfCancelReceiptOrder()}
                        className="h-10 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
                      >
                        <XCircle className="w-4 h-4" />
                        <span>{cancellingOrder ? 'מבטל...' : 'בטל הזמנה'}</span>
                      </button>
                    )}
                </div>
              )}
            </div>
          )}
        </main>

        {/* ================= כפתור פעולה ראשי (שלב 1 מוטמע בתוך הכרטיס ושלב 2 בסרגל הסל העליון) ================= */}
        {step !== 1 && step !== 2 && (
          <footer
            className={
              embedded
                ? 'shrink-0 px-3 pt-2'
                : 'shrink-0 bg-white border-t border-[#E8D5BE] px-3 pt-2.5'
            }
            style={{
              paddingBottom: embedded
                ? 'max(2.25rem, calc(env(safe-area-inset-bottom) + 1rem))'
                : 'max(1.35rem, calc(env(safe-area-inset-bottom) + 0.5rem))',
            }}
          >

            {step === 3 && (
              <div className="space-y-2">
                {normalizedRole === 'admin' ? (
                  <button
                    type="button"
                    disabled={saving || selectedItems.length === 0 || Boolean(adminPaymentError) || Boolean(bitAmountError)}
                    onClick={() => handleTriggerSubmit(false)}
                    className="w-full h-11 rounded-2xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-45 text-white text-sm font-black inline-flex items-center justify-center gap-1.5"
                  >
                    <Check className="w-4 h-4" />
                    <span>{saving ? 'שומר...' : mode === 'edit' ? 'שמור' : 'אישור'}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    disabled={selectedItems.length === 0 || Boolean(bitAmountError)}
                    onClick={() => {
                      setError('');
                      setStep(4);
                    }}
                    className="w-full h-11 rounded-2xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-45 text-white text-sm font-black inline-flex items-center justify-center gap-1.5"
                  >
                    <Send className="w-4 h-4" />
                    <span>המשך</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setError('');
                    setStep(2);
                  }}
                  className="w-full min-h-[40px] rounded-xl bg-white hover:bg-stone-100 border border-[#E8D5BE] text-slate-700 text-xs font-extrabold inline-flex items-center justify-center gap-1"
                >
                  <ChevronRight className="w-4 h-4 shrink-0" />
                  <span>חזור לתפריט</span>
                </button>
              </div>
            )}

            {step === 4 && (() => {
              const effectiveDirectPhone = phoneInput.trim();
              const hasValidDirectPhone = effectiveDirectPhone.replace(/\D/g, '').length >= 9;

              return (
                <div className="space-y-2">
                  <button
                    type="button"
                    disabled={saving || selectedItems.length === 0}
                    onClick={() => handleTriggerSubmit(normalizedRole !== 'supplier', 'whatsapp')}
                    className="w-full h-12 rounded-2xl bg-[#25D366] hover:bg-[#1ebe5d] disabled:opacity-45 text-white text-sm font-black inline-flex items-center justify-center gap-2 shadow-sm"
                  >
                    <MessageCircle className="w-5 h-5" />
                    <span>
                      {saving
                        ? 'שומר...'
                        : normalizedRole === 'supplier'
                        ? 'שלח הזמנה'
                        : 'שלח למוכר'}
                    </span>
                  </button>

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => {
                        setError('');
                        setStep(3);
                      }}
                      className="min-h-[42px] px-2 rounded-xl bg-white hover:bg-stone-100 border border-[#E8D5BE] text-slate-800 text-xs font-extrabold inline-flex items-center justify-center gap-1"
                    >
                      <ChevronRight className="w-4 h-4 shrink-0" />
                      <span>חזור לעריכה</span>
                    </button>
                    <button
                      type="button"
                      disabled={saving}
                      onClick={handleRequestExit}
                      className="min-h-[42px] px-2 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-xs font-extrabold inline-flex items-center justify-center gap-1"
                    >
                      <XCircle className="w-4 h-4 shrink-0" />
                      <span>בטל הזמנה</span>
                    </button>
                  </div>

                  {normalizedRole === 'customer' && (
                    <div className="pt-1 text-center space-y-2">
                      <button
                        type="button"
                        onClick={() => setNoWhatsappOpen((v) => !v)}
                        className="text-[11px] text-stone-400 hover:text-stone-600 underline underline-offset-2 font-normal py-0.5"
                      >
                        אין לי וואטסאפ
                      </button>

                      {noWhatsappOpen && (
                        <div className="p-2.5 rounded-xl bg-stone-50 border border-stone-200/80 space-y-2 text-right">
                          {hasValidDirectPhone ? (
                            <button
                              type="button"
                              disabled={saving || selectedItems.length === 0}
                              onClick={() => handleTriggerSubmit(false, 'direct')}
                              className="w-full h-9 px-3 rounded-lg bg-stone-700 hover:bg-stone-800 disabled:opacity-45 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5"
                            >
                              <Send className="w-3.5 h-3.5 shrink-0" />
                              <span>{saving ? 'שומר...' : 'שלח ללא וואטסאפ'}</span>
                            </button>
                          ) : (
                            <div className="space-y-1.5">
                              <div className="text-[11px] font-semibold text-stone-500">
                                נדרש טלפון לשליחה ללא וואטסאפ
                              </div>
                              <div className="flex items-center gap-1.5">
                                <div className="relative flex-1 min-w-0">
                                  <Phone className="w-3.5 h-3.5 text-stone-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                                  <input
                                    type="tel"
                                    inputMode="tel"
                                    autoComplete="off"
                                    dir="ltr"
                                    value={phoneInput}
                                    onChange={(e) => setPhoneInput(e.target.value)}
                                    placeholder="050-0000000"
                                    className="w-full pr-8 pl-2.5 py-1.5 rounded-lg border border-stone-300 bg-white text-xs font-semibold text-left tabular-nums focus:border-stone-500 focus:outline-none"
                                  />
                                </div>
                                <button
                                  type="button"
                                  disabled={saving || selectedItems.length === 0 || !hasValidDirectPhone}
                                  onClick={() => handleTriggerSubmit(false, 'direct')}
                                  className="h-8 px-3 rounded-lg bg-stone-700 hover:bg-stone-800 disabled:opacity-40 text-white text-xs font-bold shrink-0"
                                >
                                  שלח
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            {step === 5 && (
              <div className="grid grid-cols-2 gap-2">
                {normalizedRole === 'customer' && (onGoToMyOrders || !embedded) ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        const targetCid = resolveActiveCustomerId();
                        if (onGoToMyOrders && (targetCid > 0 || hasExistingCustomerSession)) {
                          startFreshNewOrder(true);
                          onGoToMyOrders(targetCid > 0 ? targetCid : undefined);
                        } else if (!embedded) {
                          onClose();
                        } else {
                          navigateHomeNow('לא נמצא זיהוי לקוח — חוזרים למסך הפרטים', false);
                        }
                      }}
                      className="h-12 rounded-2xl bg-[#172554] hover:bg-[#1E3A8A] text-white text-sm font-black inline-flex items-center justify-center gap-1.5 shadow-md"
                    >
                      <ListChecks className="w-4 h-4 shrink-0" />
                      <span>להזמנות שלי</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => startFreshNewOrder(true)}
                      className="h-12 rounded-2xl bg-[#FFF7ED] hover:bg-amber-100 border border-[#C85A17] text-[#9A3412] text-xs font-black inline-flex items-center justify-center gap-1"
                    >
                      <Plus className="w-4 h-4 shrink-0" />
                      <span>הזמנה נוספת</span>
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={() => startFreshNewOrder(normalizedRole === 'customer')}
                      className="h-11 rounded-2xl bg-[#FFF7ED] hover:bg-amber-100 border border-[#C85A17] text-[#9A3412] text-xs font-black inline-flex items-center justify-center gap-1"
                    >
                      <Plus className="w-4 h-4" />
                      <span>בצע הזמנה נוספת</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => (embedded ? startFreshNewOrder(false) : onClose())}
                      className="h-11 rounded-2xl bg-[#231A14] hover:bg-slate-800 text-white text-xs font-black inline-flex items-center justify-center gap-1"
                    >
                      {normalizedRole === 'admin' ? (
                        <>
                          <ListChecks className="w-4 h-4" />
                          <span>חזור להזמנות</span>
                        </>
                      ) : (
                        <>
                          <X className="w-4 h-4" />
                          <span>יציאה</span>
                        </>
                      )}
                    </button>
                  </>
                )}
              </div>
            )}
          </footer>
        )}
      </div>

      {/* ============== חלונית מוצר / כמות: [−] | קלט מספרי | [+] + וריאנט/טעם + × בטל / ✓ אישור ============== */}
      <BottomSheet
        open={Boolean(activeModalGroup)}
        onClose={cancelProductModal}
        title={activeModalGroup ? activeModalGroup.title : ''}
        subtitle={activeModalGroup?.subtitle}
        maxWidthClass="md:max-w-md"
      >
        {activeModalGroup && (() => {
          const activeVar = activeModalGroup.variants[modalActiveVariantIdx] || activeModalGroup.variants[0];
          const pid = activeVar.product.id;
          const qty = quantities[pid] || 0;
          const unitPrice = getProductUnitPrice(activeVar.product);
          const flavorOptions = deriveFlavorOptions(activeVar.product);

          return (
            <div className="space-y-4">
              {/* בחירת יחידה / מארז / מגש לפי הקטלוג האמיתי */}
              {activeModalGroup.variants.length > 1 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-extrabold text-slate-600">סוג אריזה</div>
                  <div className="grid grid-cols-2 gap-2">
                    {activeModalGroup.variants.map((v, idx) => {
                      const isSel = idx === modalActiveVariantIdx;
                      return (
                        <button
                          key={v.product.id}
                          type="button"
                          onClick={() => setModalActiveVariantIdx(idx)}
                          className={`p-2.5 rounded-xl border-2 text-xs font-extrabold flex items-center justify-between gap-1 ${
                            isSel
                              ? 'bg-[#FFF7ED] border-[#C85A17] text-[#9A3412]'
                              : 'bg-white border-[#E8D5BE] text-slate-700'
                          }`}
                        >
                          <span className="truncate">{v.label}</span>
                          <span className="tabular-nums font-black">
                            {formatCompactILS(getProductUnitPrice(v.product))}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* בחירת סוג / טעם (למשל סחוג ירוק/אדום, לחם זעתר/שום) */}
              {flavorOptions.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-extrabold text-slate-600">סוג / טעם</div>
                  <div className="flex flex-wrap gap-1.5">
                    {flavorOptions.map((fl) => {
                      const isSel = selectedFlavors[pid] === fl;
                      return (
                        <button
                          key={fl}
                          type="button"
                          onClick={() =>
                            setSelectedFlavors((prev) => ({
                              ...prev,
                              [pid]: isSel ? '' : fl,
                            }))
                          }
                          className={`px-3 py-1.5 rounded-xl text-xs font-extrabold border transition-colors ${
                            isSel
                              ? 'bg-[#231A14] text-white border-[#231A14]'
                              : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
                          }`}
                        >
                          {fl}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* כפתורי [ − ] | קלט מספרי | [ + ] */}
              <div className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-between gap-3">
                <div>
                  <div className="text-xs font-extrabold text-slate-700">כמות</div>
                  <div className="text-xs font-black text-[#C85A17] tabular-nums">
                    {formatILS(unitPrice)} ליח׳
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setProductQty(pid, Math.max(0, qty - 1))}
                    aria-label="הפחת"
                    className="w-10 h-10 rounded-xl bg-white border border-[#E8D5BE] flex items-center justify-center text-slate-800"
                  >
                    <Minus className="w-4 h-4" />
                  </button>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={0}
                    dir="ltr"
                    value={qty === 0 ? '' : String(qty)}
                    placeholder="0"
                    onChange={(e) => setProductQty(pid, Number(e.target.value) || 0)}
                    className="w-16 h-10 rounded-xl border-2 border-[#C85A17] bg-white text-center text-base font-black tabular-nums"
                  />
                  <button
                    type="button"
                    onClick={() => setProductQty(pid, qty + 1)}
                    aria-label="הוסף"
                    className="w-10 h-10 rounded-xl bg-[#C85A17] text-white flex items-center justify-center"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>
              </div>

              {/* דריסת מחיר יחידה — אך ורק למשתמש admin */}
              {effectiveIsAdmin && orderType !== 'charity' && (
                <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-xs">
                  <span className="font-extrabold text-amber-950">דריסת מחיר מנהל (₪):</span>
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.5"
                    dir="ltr"
                    value={itemPriceOverrides[pid] ?? String(unitPrice)}
                    onChange={(e) =>
                      setItemPriceOverrides((prev) => ({ ...prev, [pid]: e.target.value }))
                    }
                    className="w-20 px-2 py-1 rounded-lg border border-amber-300 bg-white text-left font-black tabular-nums"
                  />
                </div>
              )}

              {/* × בטל (משחזר מצב קודם) | ✓ אישור */}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={cancelProductModal}
                  className="h-11 rounded-2xl bg-white border border-[#E8D5BE] text-slate-700 text-xs font-black inline-flex items-center justify-center gap-1"
                >
                  <X className="w-4 h-4" />
                  <span>בטל</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    const btnRect = e.currentTarget.getBoundingClientRect();
                    const prevTotal = Object.values(modalSnapshotQty).reduce((s, n) => s + (n || 0), 0);
                    const nextTotal = Object.values(quantities).reduce((s, n) => s + (n || 0), 0);
                    if (nextTotal > prevTotal) {
                      const kind = getProductUnitKind(activeVar.product);
                      launchFlyToCart(
                        btnRect,
                        cartIconRef.current,
                        kind === 'pack' || kind === 'tray' ? '📦' : '+1',
                        triggerCartPulse,
                        modalTriggerRectRef.current
                      );
                    }
                    setModalGroupKey(null);
                  }}
                  className="h-11 rounded-2xl bg-[#231A14] text-white text-xs font-black inline-flex items-center justify-center gap-1"
                >
                  <Check className="w-4 h-4" />
                  <span>אישור</span>
                </button>
              </div>
            </div>
          );
        })()}
      </BottomSheet>

      {/* ============== מגירת הגדרות מנהל (⚙) — אך ורק ל-admin ============== */}
      {effectiveIsAdmin && (
        <BottomSheet
          open={adminDrawerOpen}
          onClose={() => setAdminDrawerOpen(false)}
          title="הגדרות מנהל להזמנה"
          subtitle="גלוי ומורשה למנהל ראשי בלבד"
          maxWidthClass="md:max-w-lg"
        >
          <div className="space-y-3 text-xs">
            {mode === 'create' && (
              <button
                type="button"
                onClick={() => setShowWhatsAppParser((v) => !v)}
                className="w-full h-10 rounded-xl bg-[#25D366] text-white font-extrabold inline-flex items-center justify-center gap-1.5"
              >
                <MessageSquareText className="w-4 h-4" />
                <span>{showWhatsAppParser ? 'סגור פענוח וואטסאפ' : 'פענוח וואטסאפ'}</span>
              </button>
            )}

            {showWhatsAppParser ? (
              <WhatsAppOrderParser
                fridayDate={orderFridayDate}
                products={products}
                users={users}
                compact
                onUserCreated={(u) => setUsers((prev) => [...prev, u])}
                onOrderCreated={async () => {
                  triggerRefresh();
                  onOrderSaved?.();
                  setAdminDrawerOpen(false);
                  onClose();
                }}
              />
            ) : (
              <>
                <div className="grid grid-cols-2 gap-1.5">
                  {(
                    [
                      ['customer', 'לקוח פרטי'],
                      ['supplier', 'ספק / גדול'],
                      ['special', 'מיוחדת'],
                      ['charity', 'מסובסדת'],
                    ] as Array<[OrderType, string]>
                  ).map(([tKey, lbl]) => (
                    <button
                      key={tKey}
                      type="button"
                      onClick={() => setOrderType(tKey)}
                      className={`h-9 rounded-xl font-extrabold border inline-flex items-center justify-center gap-1 ${
                        orderType === tKey
                          ? 'bg-[#231A14] text-white border-[#231A14]'
                          : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
                      }`}
                    >
                      {tKey === 'special' && <Sparkles className="w-3.5 h-3.5" />}
                      <span>{lbl}</span>
                    </button>
                  ))}
                </div>

                {orderType === 'special' && (
                  <div className="flex flex-wrap gap-1">
                    {SPECIAL_PRESETS.map((pr) => (
                      <button
                        key={pr}
                        type="button"
                        onClick={() => setSpecialEventLabel(pr)}
                        className={`px-2 py-1 rounded-lg border font-bold ${
                          specialEventLabel === pr
                            ? 'bg-indigo-700 text-white border-indigo-700'
                            : 'bg-white text-indigo-900 border-indigo-200'
                        }`}
                      >
                        {pr}
                      </button>
                    ))}
                  </div>
                )}

                {orderType !== 'charity' && (
                  <>
                    <div className="grid grid-cols-3 gap-1.5">
                      {(['regular', 'cost', 'custom'] as const).map((pm) => (
                        <button
                          key={pm}
                          type="button"
                          onClick={() => setPricingMode(pm)}
                          className={`h-9 rounded-xl font-extrabold border ${
                            pricingMode === pm
                              ? 'bg-[#C85A17] text-white border-[#C85A17]'
                              : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
                          }`}
                        >
                          {PRICING_MODE_LABELS[pm]}
                        </button>
                      ))}
                    </div>

                    <div className="grid grid-cols-3 gap-2">
                      <div>
                        <label className="block font-bold mb-1">הנחה %</label>
                        <input
                          type="number"
                          dir="ltr"
                          min="0"
                          max="100"
                          value={discountPercent}
                          onChange={(e) => setDiscountPercent(e.target.value)}
                          className="w-full px-2 py-1.5 rounded-xl border border-[#E8D5BE] bg-white font-bold tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block font-bold mb-1">הנחה ₪</label>
                        <input
                          type="number"
                          dir="ltr"
                          min="0"
                          value={fixedDiscount}
                          onChange={(e) => setFixedDiscount(e.target.value)}
                          className="w-full px-2 py-1.5 rounded-xl border border-[#E8D5BE] bg-white font-bold tabular-nums"
                        />
                      </div>
                      <div>
                        <label className="block font-bold mb-1">משלוח ₪</label>
                        <input
                          type="number"
                          dir="ltr"
                          min="0"
                          value={deliveryFee}
                          onChange={(e) => setDeliveryFee(e.target.value)}
                          className="w-full px-2 py-1.5 rounded-xl border border-[#E8D5BE] bg-white font-bold tabular-nums"
                        />
                      </div>
                    </div>

                    <label className="inline-flex items-center gap-2 font-extrabold">
                      <input
                        type="checkbox"
                        checked={includeVat}
                        onChange={(e) => setIncludeVat(e.target.checked)}
                        className="w-4 h-4 accent-[#C85A17]"
                      />
                      <span>+ מע״מ 18%</span>
                    </label>

                    <div className="grid grid-cols-2 gap-1.5">
                      <button
                        type="button"
                        onClick={() => setManagerPaidMode('unpaid')}
                        className={`h-9 rounded-xl font-extrabold border ${
                          managerPaidMode === 'unpaid'
                            ? 'bg-[#231A14] text-white'
                            : 'bg-[#FAF6F0] border-[#E8D5BE]'
                        }`}
                      >
                        לא שולם
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setManagerPaidMode('paid');
                          if (!managerPaidAmount && totals.amount > 0) {
                            setManagerPaidAmount(String(totals.amount));
                          }
                        }}
                        className={`h-9 rounded-xl font-extrabold border ${
                          managerPaidMode === 'paid'
                            ? 'bg-emerald-700 text-white'
                            : 'bg-[#FAF6F0] border-[#E8D5BE]'
                        }`}
                      >
                        שולם / חלקי
                      </button>
                    </div>
                    {managerPaidMode === 'paid' && (
                      <input
                        type="number"
                        dir="ltr"
                        min="0"
                        value={managerPaidAmount}
                        onChange={(e) => setManagerPaidAmount(e.target.value)}
                        placeholder="סכום ששולם (₪)"
                        className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white font-bold tabular-nums"
                      />
                    )}
                  </>
                )}

                <label className="flex items-center gap-2 font-bold">
                  <input
                    type="checkbox"
                    checked={midweekDeliveryEnabled}
                    onChange={(e) => setMidweekDeliveryEnabled(e.target.checked)}
                    className="w-4 h-4 accent-[#C85A17]"
                  />
                  <span>תאריך אספקה באמצע שבוע</span>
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
                    className="px-3 py-1.5 rounded-xl border border-[#E8D5BE] bg-white font-bold tabular-nums"
                  />
                )}

                <input
                  type="text"
                  value={internalNotes}
                  onChange={(e) => setInternalNotes(e.target.value)}
                  placeholder="הערה פנימית למנהל..."
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white font-semibold"
                />

                <button
                  type="button"
                  onClick={() => setAdminDrawerOpen(false)}
                  className="w-full h-10 rounded-xl bg-[#231A14] text-white font-black inline-flex items-center justify-center gap-1"
                >
                  <Check className="w-4 h-4" />
                  <span>אישור</span>
                </button>
              </>
            )}
          </div>
        </BottomSheet>
      )}

      <SensitiveEditConfirmModal
        open={confirmPastEditOpen}
        title="אזהרה: עריכת הזמנה משישי קודם"
        description={`הזמנה #${initialOrder?.id ?? ''} שייכת לתאריך קודם (${initialOrder?.friday_date || ''}).`}
        previousValueLabel={initialOrder ? formatILS(initialOrder.total_amount) : undefined}
        newValueLabel={formatILS(totals.amount)}
        confirmLabel="אישור"
        onCancel={() => setConfirmPastEditOpen(false)}
        onConfirm={async (reason) => {
          setConfirmPastEditOpen(false);
          await executeSubmit(false, reason);
        }}
      />

      {/* ============== אישור החלפת אמצעי תשלום ============== */}
      {pendingPaymentSwitch && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="החלפת אמצעי תשלום"
          onClick={() => setPendingPaymentSwitch(null)}
          className="fixed inset-0 z-[9999] bg-black/65 backdrop-blur-[2px] flex items-center justify-center p-4 animate-fade-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xs bg-white rounded-3xl border border-[#E8D5BE] p-4 shadow-2xl space-y-3 text-center"
          >
            <h3 className="text-sm font-black text-slate-900">
              האם אתה בטוח שברצונך להחליף אמצעי תשלום?
            </h3>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  const fn = pendingPaymentSwitch.apply;
                  setPendingPaymentSwitch(null);
                  fn();
                }}
                className="min-h-[42px] rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-xs font-black"
              >
                כן, החלף
              </button>
              <button
                type="button"
                onClick={() => setPendingPaymentSwitch(null)}
                className="min-h-[42px] rounded-xl bg-[#FAF6F0] hover:bg-stone-200/70 border border-[#E8D5BE] text-slate-800 text-xs font-extrabold"
              >
                ביטול
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ============== חלונית אזהרה באמצע הזמנה: שמור וצא / חזור להזמנה ============== */}
      {exitConfirmOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="לצאת מהזמנה לדף הבית?"
          onClick={() => setExitConfirmOpen(false)}
          className="fixed inset-0 z-[9999] bg-black/65 backdrop-blur-[2px] flex items-center justify-center p-4 animate-fade-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-xs bg-white rounded-3xl border border-[#E8D5BE] p-4 shadow-2xl space-y-3 text-center"
          >
            <div className="w-11 h-11 mx-auto rounded-2xl bg-amber-50 border border-amber-200 text-[#C85A17] flex items-center justify-center">
              <Home className="w-5 h-5" />
            </div>
            <div className="space-y-1">
              <h3 className="text-sm font-black text-slate-900">לצאת מהזמנה לדף הבית?</h3>
              <p className="text-xs font-semibold text-slate-500 leading-relaxed">
                ההזמנה טרם נשלחה למוכר. אפשר לשמור טיוטה ולהמשיך אחר כך.
              </p>
            </div>
            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                onClick={handleSaveDraftAndGoHome}
                className="w-full min-h-[44px] rounded-xl bg-[#172554] hover:bg-[#1E3A8A] text-white text-xs font-black shadow-sm"
              >
                שמור וצא
              </button>
              <button
                type="button"
                onClick={() => setExitConfirmOpen(false)}
                className="w-full min-h-[44px] rounded-xl bg-[#FAF6F0] hover:bg-stone-200/70 border border-[#E8D5BE] text-slate-800 text-xs font-extrabold"
              >
                חזור להזמנה
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ============== Lightbox להגדלת תמונת מוצר בלחיצה ============== */}
      {lightboxImage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={lightboxImage.title}
          onClick={() => setLightboxImage(null)}
          className="fixed inset-0 z-[70] bg-black/80 backdrop-blur-[2px] flex items-center justify-center p-4 animate-fade-in"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="relative max-w-md w-full bg-white rounded-3xl overflow-hidden shadow-2xl border border-white/20"
          >
            <button
              type="button"
              aria-label="סגור תמונה"
              onClick={() => setLightboxImage(null)}
              className="absolute top-3 left-3 z-10 min-w-[40px] min-h-[40px] rounded-full bg-black/70 hover:bg-black text-white inline-flex items-center justify-center shadow-lg transition-colors"
            >
              <X className="w-5 h-5" />
            </button>
            <div className="bg-[#FAF6F0] flex items-center justify-center max-h-[70dvh] overflow-hidden">
              <img
                src={lightboxImage.src}
                alt={lightboxImage.title}
                className="w-full h-full max-h-[70dvh] object-contain"
              />
            </div>
            <div className="px-4 py-3 bg-white text-center">
              <div className="text-sm font-black text-slate-900">{lightboxImage.title}</div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
