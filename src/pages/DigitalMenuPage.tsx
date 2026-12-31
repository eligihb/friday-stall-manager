import React, { useEffect, useMemo, useState } from 'react';
import { getIsraelTodayISO } from '../lib/israelDate';
import {
  Flame,
  Sparkles,
  Plus,
  Minus,
  Send,
  CheckCircle2,
  ExternalLink,
  AlertCircle,
  UserCheck,
  History,
  Wallet,
  LogOut,
  Tag,
  ChevronLeft,
  Trash2,
  ShoppingCart,
  Clock,
  MapPin,
  FileText,
  Printer,
  Copy,
  Check,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatFridayLabel, formatILS, getActiveWeekRange, ORDER_STATUS_LABELS } from '../lib/format';
import { getOrderProgressMeta } from '../lib/orderProgress';
import { buildClassicMenuRows, formatClassicMenuWhatsAppText } from '../lib/classicMenuFormat';
import { buildDigitalMenuUrl, buildWhatsAppShareUrl, formatPublicApprovalWhatsApp } from '../lib/whatsappFormat';
import { buildSellerOrderWhatsAppUrl, SELLER_WHATSAPP_MISSING_ERROR } from '../lib/businessConfig';
import { isProductInStock, loadStockMap } from '../lib/stockState';
import {
  SALE_FORMAT_LABELS,
  isCustomerPreorderActive,
  isProductVisibleToCustomers,
  loadStorefrontConfig,
} from '../lib/storefrontConfig';
import { useFriday } from '../context/FridayContext';
import { BottomSheet } from '../components/BottomSheet';
import {
  QuickCustomerPayBox,
  type CustomerPaymentChoice,
  type PrepayMethod,
} from '../components/QuickCustomerPayBox';
import type { Order, OrderStatus, SaleFormat } from '../types';

interface StorefrontProduct {
  id: number;
  sku?: string;
  name: string;
  sale_format?: SaleFormat;
  base_product_id?: number | null;
  units_per_pack?: number;
  preorder_price: number;
  customer_price: number;
  image_url?: string | null;
  is_active: boolean;
}

interface StorefrontData {
  business_name: string;
  business_address?: string;
  pickup_hours?: string;
  admin_whatsapp_phone: string;
  whatsapp_footer: string;
  products: StorefrontProduct[];
}

interface SavedCustomerProfile {
  customerId?: number | null;
  name: string;
  phone: string;
}

interface CatalogOption {
  id: string;
  label: string;
  sublabel?: string;
  price: number;
  regularPrice: number;
  unitsPerQty: number;
  productId: number;
  isFeaturedDefault?: boolean;
  mixGroup?: 'ciabatta_trio' | 'zalabia_trio';
}

type MenuCategory = 'all' | 'pastries' | 'jachnun' | 'ciabatta' | 'sweets';

const MENU_CATEGORIES: Array<{ key: MenuCategory; label: string }> = [
  { key: 'all', label: 'הכל' },
  { key: 'pastries', label: 'מאפים' },
  { key: 'jachnun', label: "ג'חנון" },
  { key: 'ciabatta', label: "ג'בטות" },
  { key: 'sweets', label: 'מתוקים ותוספות' },
];

interface CatalogCardItem {
  id: string;
  category: Exclude<MenuCategory, 'all'>;
  emoji: string;
  imageUrl?: string | null;
  title: string;
  description: string;
  priceSummary: string;
  promoBadgePct?: number;
  inStock: boolean;
  hasFlavors?: boolean;
  options: CatalogOption[];
}

interface CartRow {
  rowKey: string;
  cardId: string;
  productId: number;
  label: string;
  quantity: number;
  unitsPerQty: number;
  unitPrice: number;
  regularUnitPrice: number;
  mixGroup?: 'ciabatta_trio' | 'zalabia_trio';
}

const CUSTOMER_PROFILE_KEY = 'ht_public_customer_profile_v1';
const FLAVORS = ['רגיל', 'שום', 'זעתר'] as const;
const LIVE_STEPS = ['1. ממתין לאישור מוכר', '2. אושרה והתקבלה', '3. מוכן למסירה', '4. נמסר'];

function loadSavedProfile(): SavedCustomerProfile | null {
  try {
    const raw = localStorage.getItem(CUSTOMER_PROFILE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedCustomerProfile>;
    if (!parsed.name && !parsed.phone) return null;
    return {
      customerId: parsed.customerId ?? null,
      name: String(parsed.name || ''),
      phone: String(parsed.phone || ''),
    };
  } catch {
    return null;
  }
}

function getOrderStepNum(status: OrderStatus): number {
  if (status === 'awaiting_approval' || status === 'pending') return 1;
  if (status === 'received') return 2;
  if (status === 'ready') return 3;
  return 4;
}

export function DigitalMenuPage() {
  const { refreshTick } = useFriday();
  const [data, setData] = useState<StorefrontData | null>(null);
  const [stockMap] = useState(() => loadStockMap());
  const [storefrontCfg] = useState(() => loadStorefrontConfig());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [fridayDate, setFridayDate] = useState(() => getActiveWeekRange().fridayDate);
  const [eventLabel, setEventLabel] = useState('');
  const [datePickerOpen, setDatePickerOpen] = useState(false);
  const upcomingFridays = useMemo(() => {
    const base = getActiveWeekRange().fridayDate;
    const [y, m, d] = base.split('-').map(Number);
    const out: Array<{ iso: string; label: string }> = [];
    for (let i = 0; i < 6; i++) {
      const dt = new Date(y, (m || 1) - 1, (d || 1) + i * 7);
      const iso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
      const ddmm = `${String(dt.getDate()).padStart(2, '0')}/${String(dt.getMonth() + 1).padStart(2, '0')}`;
      const prefix =
        i === 0 ? 'השישי הקרוב' : i === 1 ? 'שישי הבא' : `עוד ${i} שבועות`;
      out.push({ iso, label: `${prefix} ${ddmm}` });
    }
    return out;
  }, []);
  const preorderOpen = useMemo(
    () => isCustomerPreorderActive(fridayDate, storefrontCfg.customerPriceMode),
    [fridayDate, storefrontCfg.customerPriceMode]
  );

  // סל הקניות (מערך שורות מותאמות אישית)
  const [cartRows, setCartRows] = useState<CartRow[]>([]);
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [selectedCategory, setSelectedCategory] = useState<MenuCategory>('all');
  const [mergeMode, setMergeMode] = useState<'merge' | 'new'>('merge');
  const [editingOrderId, setEditingOrderId] = useState<number | null>(null);
  const [editingOrderPaidAmount, setEditingOrderPaidAmount] = useState<number>(0);
  const [showEditCatalogAdd, setShowEditCatalogAdd] = useState(false);
  const [classicMenuOpen, setClassicMenuOpen] = useState(false);
  const [copiedClassicMenu, setCopiedClassicMenu] = useState(false);

  // חלונית התאמה אישית למוצר (ProductOptionsModal)
  const [activeCard, setActiveCard] = useState<CatalogCardItem | null>(null);
  const [selectedOptionId, setSelectedOptionId] = useState('');
  const [selectedFlavor, setSelectedFlavor] = useState<string>('שום');
  const [modalQty, setModalQty] = useState(1);
  const [modalItemNote, setModalItemNote] = useState('');

  // זיהוי אוטומטי של לקוח חוזר ללא סיסמה (localStorage)
  const [savedProfile, setSavedProfile] = useState<SavedCustomerProfile | null>(() => loadSavedProfile());
  const [customerName, setCustomerName] = useState(() => loadSavedProfile()?.name || '');
  const [customerPhone, setCustomerPhone] = useState(() => loadSavedProfile()?.phone || '');
  const [customerHistory, setCustomerHistory] = useState<{
    balance: number;
    orders: Order[];
  } | null>(null);
  const [showPastOrders, setShowPastOrders] = useState(false);

  const [notes, setNotes] = useState('');
  const [paymentChoice, setPaymentChoice] = useState<CustomerPaymentChoice>('prepay');
  const [prepayMethod, setPrepayMethod] = useState<PrepayMethod>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState<{
    orderId: number;
    waUrl: string;
    total: number;
    addedAmount?: number;
    merged?: boolean;
    savedAmount?: number;
    savingsPct?: number;
    paymentChoice: CustomerPaymentChoice;
    prepayMethod: PrepayMethod;
  } | null>(null);

  const canSubmitPayment = paymentChoice === 'cash_pickup' || prepayMethod !== null;

  // איתור הזמנה פעילה קיימת של הלקוח לאותו יום שישי (שאינה מבוטלת, לא נמחקה ואינה נמסרה)
  const activeFridayOrder = useMemo(() => {
    if (!customerHistory?.orders) return null;
    return (
      customerHistory.orders.find(
        (o) =>
          o.friday_date === fridayDate &&
          o.status !== 'cancelled' &&
          o.status !== 'deleted_by_vendor' &&
          o.status !== 'delivered'
      ) || null
    );
  }, [customerHistory, fridayDate]);

  const fetchCustomerHistory = async (profile: SavedCustomerProfile | null) => {
    if (!profile || (!profile.customerId && !profile.phone)) {
      setCustomerHistory(null);
      return;
    }
    try {
      const qs = new URLSearchParams();
      if (profile.customerId) qs.set('customer_id', String(profile.customerId));
      if (profile.phone) qs.set('phone', profile.phone);
      const res = await apiFetch<{
        customer: { id: number; name: string; phone: string; balance: number } | null;
        orders: Order[];
      }>(`/api/public/customer-history?${qs.toString()}`);
      if (res.customer) {
        setCustomerHistory({ balance: res.customer.balance, orders: res.orders || [] });
        if (!profile.customerId && res.customer.id) {
          const updated = { ...profile, customerId: res.customer.id };
          setSavedProfile(updated);
          try {
            localStorage.setItem(CUSTOMER_PROFILE_KEY, JSON.stringify(updated));
          } catch {}
        }
      }
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    fetchCustomerHistory(savedProfile);
  }, [savedProfile?.customerId, savedProfile?.phone, refreshTick]);

  const handleSwitchUser = () => {
    try {
      localStorage.removeItem(CUSTOMER_PROFILE_KEY);
    } catch {}
    setSavedProfile(null);
    setCustomerName('');
    setCustomerPhone('');
    setCustomerHistory(null);
  };

  useEffect(() => {
    let active = true;
    setLoading(true);
    apiFetch<StorefrontData>('/api/public/storefront')
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'שגיאה בטעינת התפריט');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const visibleProducts = useMemo(
    () =>
      (data?.products || []).filter(
        (p) => p.is_active && isProductVisibleToCustomers(p.id, storefrontCfg)
      ),
    [data, storefrontCfg]
  );

  // בניית כרטיסיות תפריט נקיות ללקוח: שורה אחת לכל מוצר בסיס (כולל איחוד חילבה 250/500 וכל המארזים/מגשים)
  // המארז הגדול / מגש / 500 ג' מודגש תמיד כברירת המחדל הבולטת ביותר
  const catalogCards = useMemo<CatalogCardItem[]>(() => {
    const cards: CatalogCardItem[] = [];
    const effPriceOf = (p: StorefrontProduct) =>
      preorderOpen ? p.preorder_price : p.customer_price;

    const inferCategoryAndEmoji = (name: string): { category: Exclude<MenuCategory, 'all'>; emoji: string } => {
      if (name.includes("ג'חנון") || name.includes('גחנון')) return { category: 'jachnun', emoji: '🍯' };
      if (name.includes("ג'בטה") || name.includes('זעתר') || name.includes('שום') || name.includes('שומשום')) {
        return { category: 'ciabatta', emoji: '🥖' };
      }
      if (
        name.includes('זלביה') ||
        name.includes('סחוג') ||
        name.includes('חילבה') ||
        name.includes('רוטב') ||
        name.includes('מתוק')
      ) {
        return {
          category: 'sweets',
          emoji: name.includes('חילבה') ? '🥣' : name.includes('זלביה') ? '🍩' : '🌶️',
        };
      }
      return { category: 'pastries', emoji: '🫓' };
    };

    const baseProducts = visibleProducts.filter((p) => !p.base_product_id);
    const packChildrenByBaseId = new Map<number, StorefrontProduct[]>();
    for (const p of visibleProducts) {
      if (p.base_product_id) {
        const arr = packChildrenByBaseId.get(p.base_product_id) || [];
        arr.push(p);
        packChildrenByBaseId.set(p.base_product_id, arr);
      }
    }

    const handledIds = new Set<number>();
    const hilbeProducts = visibleProducts.filter((p) => p.name.includes('חילבה'));

    for (const base of baseProducts) {
      if (handledIds.has(base.id)) continue;

      // איחוד חילבה (250 ג' + 500 ג') לשורה אחת בדיוק במיקום ה-sort_order שלה
      if (base.name.includes('חילבה') && hilbeProducts.length > 1) {
        for (const hp of hilbeProducts) handledIds.add(hp.id);
        const sortedHilbe = [...hilbeProducts].sort((a, b) => {
          const a500 = a.name.includes('500') ? 1 : 0;
          const b500 = b.name.includes('500') ? 1 : 0;
          return b500 - a500 || b.customer_price - a.customer_price;
        });
        const hilbeOptions: CatalogOption[] = sortedHilbe.map((hp, idx) => {
          const price = effPriceOf(hp);
          const reg = Math.max(hp.customer_price, price);
          const sizeLabel = hp.name.includes('500')
            ? "קופסה גדולה (500 ג')"
            : hp.name.includes('250')
            ? "קופסה רגילה (250 ג')"
            : hp.name;
          return {
            id: `hilbe_${hp.id}`,
            label: sizeLabel,
            sublabel: idx === 0 ? 'הבחירה המשתלמת ביותר לשבת' : undefined,
            price,
            regularPrice: reg,
            unitsPerQty: 1,
            productId: hp.id,
            isFeaturedDefault: idx === 0,
          };
        });
        cards.push({
          id: 'prod_hilbe_grouped',
          category: 'sweets',
          emoji: '🥣',
          imageUrl: sortedHilbe.find((h) => h.image_url)?.image_url || null,
          title: 'חילבה',
          description: "בחר גודל קופסה (500 ג' / 250 ג')",
          priceSummary: hilbeOptions
            .map((o) => `${o.label.includes('500') ? "500 ג'" : "250 ג'"}: ${formatILS(o.price)}`)
            .join(' · '),
          inStock: sortedHilbe.some((h) => isProductInStock(h.id, stockMap)),
          options: hilbeOptions,
        });
        continue;
      }

      handledIds.add(base.id);
      const children = (packChildrenByBaseId.get(base.id) || []).sort(
        (a, b) => (a.units_per_pack || 1) - (b.units_per_pack || 1)
      );
      for (const ch of children) handledIds.add(ch.id);

      const { category, emoji } = inferCategoryAndEmoji(base.name);
      const basePrice = effPriceOf(base);
      const baseRegPrice = Math.max(base.customer_price, basePrice);
      const baseFormatLabel = SALE_FORMAT_LABELS[base.sale_format || 'unit'];
      const baseUnits = base.units_per_pack || 1;

      const options: CatalogOption[] = [];

      // המארזים/מגשים הגדולים קודם (מהגדול לקטן) כשהגדול ביותר מודגש כברירת מחדל
      const reversedChildren = [...children].reverse();
      reversedChildren.forEach((ch, idx) => {
        const chPrice = effPriceOf(ch);
        const chUnits = Math.max(1, ch.units_per_pack || 1);
        const fullFromUnits = baseRegPrice * chUnits;
        const chRegPrice = Math.max(ch.customer_price, fullFromUnits, chPrice);
        const fmtLbl = SALE_FORMAT_LABELS[ch.sale_format || 'pack'];
        const isTrioMix =
          chUnits === 3 &&
          (ch.name.includes('זעתר') || ch.name.includes('שום') || ch.name.includes('שומשום') || ch.name.includes("ג'בטה"))
            ? ('ciabatta_trio' as const)
            : chUnits === 3 && ch.name.includes('זלביה')
            ? ('zalabia_trio' as const)
            : undefined;

        options.push({
          id: `pack_${ch.id}`,
          label: `${fmtLbl} (${chUnits} יח׳)`,
          sublabel:
            chRegPrice > chPrice
              ? `במקום ${formatILS(chRegPrice)}`
              : idx === 0
              ? 'הבחירה המשתלמת ביותר'
              : undefined,
          price: chPrice,
          regularPrice: chRegPrice,
          unitsPerQty: 1,
          productId: ch.id,
          isFeaturedDefault: idx === 0,
          mixGroup: isTrioMix,
        });
      });

      const baseOptionLabel =
        children.length > 0
          ? baseUnits > 1
            ? `${baseFormatLabel} (${baseUnits} יח׳)`
            : 'יחידה בודדת'
          : baseUnits > 1
          ? `${baseFormatLabel} (${baseUnits} יח׳)`
          : 'יחידה בודדת';

      options.push({
        id: `base_${base.id}`,
        label: baseOptionLabel,
        sublabel:
          baseRegPrice > basePrice ? `מחיר הזמנה מוקדמת (במקום ${formatILS(baseRegPrice)})` : undefined,
        price: basePrice,
        regularPrice: baseRegPrice,
        unitsPerQty: 1,
        productId: base.id,
        isFeaturedDefault: children.length === 0,
      });

      let maxPromoPct = 0;
      for (const opt of options) {
        if (opt.regularPrice > opt.price && opt.regularPrice > 0) {
          const pct = Math.round(((opt.regularPrice - opt.price) / opt.regularPrice) * 100);
          if (pct > maxPromoPct) maxPromoPct = pct;
        }
      }

      const summaryParts =
        options.length === 1
          ? [
              baseRegPrice > basePrice
                ? `${formatILS(basePrice)} (במקום ${formatILS(baseRegPrice)})`
                : formatILS(basePrice),
            ]
          : options.map((o) => `${o.label}: ${formatILS(o.price)}`);

      const supportsFlavors =
        base.name.includes('פרנה') ||
        base.name.includes('פיתה') ||
        base.name.includes("ג'בטה");

      cards.push({
        id: `prod_${base.id}`,
        category,
        emoji,
        imageUrl: base.image_url || children.find((c) => c.image_url)?.image_url || null,
        title: base.name,
        description:
          children.length > 0
            ? 'לחץ לבחירת גודל / מארז'
            : baseUnits > 1
            ? `${baseFormatLabel} (${baseUnits} יח׳)`
            : 'טרי מהמאפייה לשבת',
        priceSummary: summaryParts.join(' | '),
        promoBadgePct: maxPromoPct > 0 ? maxPromoPct : undefined,
        inStock:
          isProductInStock(base.id, stockMap) ||
          children.some((c) => isProductInStock(c.id, stockMap)),
        hasFlavors: supportsFlavors,
        options,
      });
    }

    return cards;
  }, [visibleProducts, preorderOpen, stockMap]);

  const classicMenuRows = useMemo(
    () => buildClassicMenuRows(visibleProducts),
    [visibleProducts]
  );

  const classicMenuText = useMemo(
    () =>
      formatClassicMenuWhatsAppText(classicMenuRows, {
        businessName: data?.business_name || 'דוכן שישי תימני',
        address: data?.business_address,
        pickupHours: data?.pickup_hours || '08:00–13:00',
        menuUrl: buildDigitalMenuUrl(),
      }),
    [classicMenuRows, data]
  );

  const openProductModal = (card: CatalogCardItem) => {
    if (!card.inStock) return;
    setActiveCard(card);
    setSelectedOptionId(card.options[0]?.id || '');
    setSelectedFlavor(card.id === 'ciabatta' ? 'שום' : 'רגיל');
    setModalQty(1);
    setModalItemNote('');
  };

  const activeOption = useMemo(() => {
    if (!activeCard) return null;
    return activeCard.options.find((o) => o.id === selectedOptionId) || activeCard.options[0] || null;
  }, [activeCard, selectedOptionId]);

  const modalPreviewPrice = useMemo(() => {
    if (!activeOption) return 0;
    if (activeOption.mixGroup === 'ciabatta_trio' || activeOption.mixGroup === 'zalabia_trio') {
      const pairs = Math.floor(modalQty / 2);
      const rem = modalQty % 2;
      return pairs * 20 + rem * 12;
    }
    return Math.round(activeOption.price * modalQty * 100) / 100;
  }, [activeOption, modalQty]);

  const handleAddFromModal = () => {
    if (!activeCard || !activeOption) return;
    const flavorPart = activeCard.hasFlavors ? ` (${selectedFlavor})` : '';
    const cleanItemNote = modalItemNote.trim();
    const notePart = cleanItemNote ? ` [${cleanItemNote}]` : '';
    const rowKey = `${activeCard.id}__${activeOption.id}__${activeCard.hasFlavors ? selectedFlavor : ''}__${cleanItemNote}`;
    const sameTitleAndOption = activeCard.title.trim() === activeOption.label.trim();
    const label = sameTitleAndOption
      ? `${activeCard.title}${flavorPart}${notePart}`
      : activeCard.options.length === 1 && !activeCard.hasFlavors
      ? `${activeCard.title} — ${activeOption.label}${notePart}`
      : `${activeCard.title}${flavorPart} — ${activeOption.label}${notePart}`;

    setCartRows((prev) => {
      const existing = prev.find((r) => r.rowKey === rowKey);
      if (existing) {
        return prev.map((r) => (r.rowKey === rowKey ? { ...r, quantity: r.quantity + modalQty } : r));
      }
      return [
        ...prev,
        {
          rowKey,
          cardId: activeCard.id,
          productId: activeOption.productId,
          label,
          quantity: modalQty,
          unitsPerQty: activeOption.unitsPerQty,
          unitPrice: activeOption.price,
          regularUnitPrice: activeOption.regularPrice,
          mixGroup: activeOption.mixGroup,
        },
      ];
    });
    setActiveCard(null);
  };

  // חישוב חכם של סל הקניות כולל מבצע Mix & Match אוטומטי (2 מארזי שלישייה ב-20 ₪!)
  const cartSummary = useMemo(() => {
    const ciabattaTrios = cartRows
      .filter((r) => r.mixGroup === 'ciabatta_trio')
      .reduce((s, r) => s + r.quantity, 0);
    const zalabiaTrios = cartRows
      .filter((r) => r.mixGroup === 'zalabia_trio')
      .reduce((s, r) => s + r.quantity, 0);

    const ciabattaMixDiscount = Math.floor(ciabattaTrios / 2) * 4;
    const zalabiaMixDiscount = Math.floor(zalabiaTrios / 2) * 4;
    const totalMixDiscount = ciabattaMixDiscount + zalabiaMixDiscount;

    const rawSubtotal = cartRows.reduce(
      (s, r) => s + (Number(r.quantity) || 0) * (Number(r.unitPrice) || 0),
      0
    );
    const regularSubtotal = cartRows.reduce(
      (s, r) => s + (Number(r.quantity) || 0) * (Number(r.regularUnitPrice) || Number(r.unitPrice) || 0),
      0
    );

    const finalTotal = Math.max(0, Math.round((rawSubtotal - totalMixDiscount) * 100) / 100);
    const totalSavings = Math.max(0, Math.round((regularSubtotal - finalTotal) * 100) / 100);
    const savingsPct =
      regularSubtotal > finalTotal && regularSubtotal > 0
        ? Math.round(((regularSubtotal - finalTotal) / regularSubtotal) * 100)
        : 0;
    const totalCount = cartRows.reduce((s, r) => s + r.quantity, 0);

    let upsell = '';
    if (ciabattaTrios > 0 && ciabattaTrios % 2 === 1) {
      upsell = 'הוסף עוד מארז אחד של ג׳בטה (בכל טעם) וקבל את שניהם ב-20 ₪ בלבד!';
    } else if (zalabiaTrios > 0 && zalabiaTrios % 2 === 1) {
      upsell = 'הוסף עוד מארז אחד של זלביה וקבל את שניהם ב-20 ₪ בלבד!';
    }

    return {
      totalCount,
      finalTotal,
      regularSubtotal,
      totalSavings,
      savingsPct,
      totalMixDiscount,
      ciabattaTrios,
      zalabiaTrios,
      upsell,
    };
  }, [cartRows]);

  // חישוב איחוד חכם עם הזמנה קיימת לאותו יום שישי (כולל השלמת מבצע זוג מארזים ב-20 ₪ בין ההזמנה הקיימת לתוספת!)
  const mergeCalculation = useMemo(() => {
    const isMerging = Boolean(activeFridayOrder && mergeMode === 'merge');
    if (!isMerging || !activeFridayOrder) {
      return {
        isMerging: false,
        existingTotal: 0,
        crossOrderMixBonus: 0,
        addedAmountToPay: cartSummary.finalTotal,
        mergedOrderTotal: cartSummary.finalTotal,
      };
    }

    const countExistingTrios = (keyword: string) => {
      const notesStr = String(activeFridayOrder.notes || '');
      const regex = new RegExp(`(\\d+)×[^|·]*${keyword}[^|·]*מארז שלישייה`, 'g');
      let countFromNotes = 0;
      let match: RegExpExecArray | null;
      while ((match = regex.exec(notesStr)) !== null) {
        countFromNotes += Number(match[1]) || 0;
      }
      if (countFromNotes > 0) return countFromNotes;
      return (activeFridayOrder.items || [])
        .filter((it) => it.product_name.includes(keyword) && Math.abs(it.unit_price_snapshot - 12) < 0.5)
        .reduce((s, it) => s + it.quantity, 0);
    };

    const existingCiabatta = countExistingTrios("ג'בטה") + countExistingTrios('ג׳בטה');
    const existingZalabia = countExistingTrios('זלביה');

    const extraCiabattaBonus =
      existingCiabatta % 2 === 1 && cartSummary.ciabattaTrios % 2 === 1 ? 4 : 0;
    const extraZalabiaBonus =
      existingZalabia % 2 === 1 && cartSummary.zalabiaTrios % 2 === 1 ? 4 : 0;
    const crossOrderMixBonus = extraCiabattaBonus + extraZalabiaBonus;

    const addedAmountToPay = Math.max(
      0,
      Math.round((cartSummary.finalTotal - crossOrderMixBonus) * 100) / 100
    );
    const mergedOrderTotal =
      Math.round((activeFridayOrder.total_amount + addedAmountToPay) * 100) / 100;

    return {
      isMerging: true,
      existingTotal: activeFridayOrder.total_amount,
      crossOrderMixBonus,
      addedAmountToPay,
      mergedOrderTotal,
    };
  }, [activeFridayOrder, mergeMode, cartSummary]);

  const cardBadgeCount = (cardId: string) =>
    cartRows.filter((r) => r.cardId === cardId).reduce((s, r) => s + r.quantity, 0);

  // טעינת פריטי הזמנה קיימת לסל לעריכה מלאה (✏️ עדכן הזמנה) — מבטיח חישוב מחיר תקין ללא איפוס ל-₪0
  const loadOrderIntoCartForEdit = (orderToEdit: Order) => {
    const rows: CartRow[] = [];
    for (const item of orderToEdit.items || []) {
      const qty = Math.max(1, Number(item.quantity) || 1);
      const snapPrice = Math.max(0, Number(item.unit_price_snapshot) || 0);
      const card = catalogCards.find((c) =>
        c.options.some((opt) => opt.productId === item.product_id)
      );
      if (!card) {
        // פריט מהזמנה קיימת שלא תואם לכרטיסייה פעילה — נשמר עם מחירו האמיתי כדי שהסה״כ לעולם לא יתאפס
        rows.push({
          rowKey: `legacy__${item.product_id}__${rows.length}`,
          cardId: `other_${item.product_id}`,
          productId: item.product_id,
          label: item.product_name || `מוצר #${item.product_id}`,
          quantity: qty,
          unitsPerQty: 1,
          unitPrice: snapPrice,
          regularUnitPrice: snapPrice,
        });
        continue;
      }
      const packOpt = card.options.find((opt) => opt.unitsPerQty === 5);
      const singleOpt = card.options.find((opt) => opt.unitsPerQty === 1);
      if (packOpt && qty >= 5) {
        const packs = Math.floor(qty / 5);
        const rem = qty % 5;
        if (packs > 0) {
          rows.push({
            rowKey: `${card.id}__${packOpt.id}____`,
            cardId: card.id,
            productId: packOpt.productId,
            label: `${card.title} — ${packOpt.label}`,
            quantity: packs,
            unitsPerQty: packOpt.unitsPerQty,
            unitPrice: Number(packOpt.price) || snapPrice * 5,
            regularUnitPrice: Number(packOpt.regularPrice) || Number(packOpt.price) || snapPrice * 5,
            mixGroup: packOpt.mixGroup,
          });
        }
        if (rem > 0 && singleOpt) {
          rows.push({
            rowKey: `${card.id}__${singleOpt.id}____`,
            cardId: card.id,
            productId: singleOpt.productId,
            label: `${card.title} — ${singleOpt.label}`,
            quantity: rem,
            unitsPerQty: singleOpt.unitsPerQty,
            unitPrice: Number(singleOpt.price) || snapPrice,
            regularUnitPrice: Number(singleOpt.regularPrice) || Number(singleOpt.price) || snapPrice,
            mixGroup: singleOpt.mixGroup,
          });
        }
      } else {
        const matchedOpt =
          card.options.find(
            (opt) =>
              opt.productId === item.product_id &&
              Math.abs(opt.price - (snapPrice || opt.price)) < 1
          ) ||
          card.options.find((opt) => opt.productId === item.product_id) ||
          card.options[0];
        if (matchedOpt) {
          const effPrice = Number(matchedOpt.price) || snapPrice;
          const sameName = card.title.trim() === matchedOpt.label.trim();
          rows.push({
            rowKey: `${card.id}__${matchedOpt.id}____${rows.length}`,
            cardId: card.id,
            productId: matchedOpt.productId,
            label: sameName ? card.title : `${card.title} — ${matchedOpt.label}`,
            quantity: qty,
            unitsPerQty: matchedOpt.unitsPerQty,
            unitPrice: effPrice,
            regularUnitPrice: Number(matchedOpt.regularPrice) || effPrice,
            mixGroup: matchedOpt.mixGroup,
          });
        }
      }
    }
    if (rows.length > 0) {
      setCartRows(rows);
    }
    setEditingOrderId(orderToEdit.id);
    setEditingOrderPaidAmount(Math.max(0, Number(orderToEdit.paid_amount) || 0));
    setShowEditCatalogAdd(false);
    if (orderToEdit.recipient_name && !customerName) {
      setCustomerName(orderToEdit.recipient_name);
    }
    setCheckoutOpen(true);
  };

  // הוספה מהירה של מוצר מהמחירון ישירות מתוך חלונית "עדכון הזמנה"
  const handleQuickAddOptionToCart = (card: CatalogCardItem, opt: CatalogOption) => {
    const flavorPart = card.hasFlavors ? ' (שום)' : '';
    const rowKey = `${card.id}__${opt.id}__${card.hasFlavors ? 'שום' : ''}__`;
    const sameName = card.title.trim() === opt.label.trim();
    const label = sameName
      ? `${card.title}${flavorPart}`
      : card.options.length === 1 && !card.hasFlavors
      ? `${card.title} — ${opt.label}`
      : `${card.title}${flavorPart} — ${opt.label}`;
    setCartRows((prev) => {
      const existing = prev.find((r) => r.rowKey === rowKey);
      if (existing) {
        return prev.map((r) => (r.rowKey === rowKey ? { ...r, quantity: r.quantity + 1 } : r));
      }
      return [
        ...prev,
        {
          rowKey,
          cardId: card.id,
          productId: opt.productId,
          label,
          quantity: 1,
          unitsPerQty: opt.unitsPerQty,
          unitPrice: Number(opt.price) || 0,
          regularUnitPrice: Number(opt.regularPrice) || Number(opt.price) || 0,
          mixGroup: opt.mixGroup,
        },
      ];
    });
  };

  useEffect(() => {
    if (catalogCards.length === 0) return;
    try {
      const rawDraft = localStorage.getItem('ht_edit_order_draft_v1');
      if (rawDraft) {
        localStorage.removeItem('ht_edit_order_draft_v1');
        const parsedOrder = JSON.parse(rawDraft) as Order;
        if (parsedOrder && parsedOrder.id) {
          loadOrderIntoCartForEdit(parsedOrder);
        }
      }
    } catch {
      // ignore
    }
  }, [catalogCards]);

  const handleSendOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || cartRows.length === 0) return;
    setSubmitting(true);
    setError('');
    try {
      const mergedItems = new Map<number, number>();
      for (const row of cartRows) {
        mergedItems.set(
          row.productId,
          (mergedItems.get(row.productId) || 0) + row.quantity * row.unitsPerQty
        );
      }
      const breakdownNote = cartRows.map((r) => `${r.quantity}× ${r.label}`).join(' | ');
      const combinedNotes = [notes.trim(), breakdownNote].filter(Boolean).join(' · ');

      const effectivePayPref =
        paymentChoice === 'cash_pickup' ? 'cash_pickup' : prepayMethod || 'prepay';
      const payLabelMap: Record<string, string> = {
        cash_pickup: 'תשלום במזומן בעת האיסוף',
        bank_transfer: 'הלקוח לחץ לתשלום מראש (העברה בנקאית) — יש לאמת קבלה',
        bit: 'הלקוח לחץ לתשלום מראש (Bit/PayBox) — יש לאמת קבלה',
        paybox: 'הלקוח לחץ לתשלום מראש (Bit/PayBox) — יש לאמת קבלה',
      };

      const isReplacing = editingOrderId !== null;
      const isMerging = !isReplacing && mergeCalculation.isMerging && activeFridayOrder;
      const targetTotal = isMerging
        ? mergeCalculation.mergedOrderTotal
        : cartSummary.finalTotal;
      const addedAmount = isMerging
        ? mergeCalculation.addedAmountToPay
        : cartSummary.finalTotal;

      const res = await apiFetch<{
        id?: number;
        merged?: boolean;
        replaced?: boolean;
        customer_id?: number;
        user_id?: number;
        order?: { id: number };
      }>('/api/public/orders', {
        method: 'POST',
        body: JSON.stringify({
          friday_date: fridayDate,
          special_event_label: eventLabel.trim() || undefined,
          replace_order_id: isReplacing ? editingOrderId : undefined,
          merge_order_id: isMerging ? activeFridayOrder.id : undefined,
          customer_id: savedProfile?.customerId || undefined,
          recipient_name: customerName.trim(),
          phone: customerPhone.trim(),
          total_amount: targetTotal,
          payment_preference: effectivePayPref,
          notes: combinedNotes,
          items: Array.from(mergedItems.entries()).map(([product_id, quantity]) => ({
            product_id,
            quantity,
          })),
        }),
      });

      const orderId = isReplacing
        ? editingOrderId!
        : isMerging
        ? activeFridayOrder.id
        : res.order?.id ?? res.id ?? Date.now();
      const resolvedCustomerId = res.customer_id ?? res.user_id ?? savedProfile?.customerId ?? null;
      const nextProfile: SavedCustomerProfile = {
        customerId: resolvedCustomerId,
        name: customerName.trim(),
        phone: customerPhone.trim(),
      };
      setSavedProfile(nextProfile);
      try {
        localStorage.setItem(CUSTOMER_PROFILE_KEY, JSON.stringify(nextProfile));
      } catch {}
      fetchCustomerHistory(nextProfile);

      const addedItemsForWa = cartRows.map((r) => ({
        product_id: r.productId,
        product_name: r.label,
        quantity: r.quantity,
        unit_price: r.unitPrice,
      }));

      // איחוד רשימת הפריטים המלאה לקישור האישור (?d=...) כך שהמוכר יאשר את כל ההזמנה המעודכנת בלחיצה אחת
      const combinedWaItems = isMerging
        ? [
            ...(activeFridayOrder.items || []).map((it) => ({
              product_id: it.product_id,
              product_name: it.product_name,
              quantity: it.quantity,
              unit_price: it.unit_price_snapshot,
            })),
            ...addedItemsForWa,
          ]
        : addedItemsForWa;

      const waText = formatPublicApprovalWhatsApp({
        id: orderId,
        customer_id: resolvedCustomerId,
        business_name: data?.business_name || 'המטבח התימני – תפריט יום שישי',
        recipient_name: customerName.trim(),
        phone: customerPhone.trim(),
        friday_date: fridayDate,
        pricing_mode: preorderOpen ? 'preorder' : 'stall',
        items: combinedWaItems,
        total_amount: targetTotal,
        mix_discount: cartSummary.totalMixDiscount + (isMerging ? mergeCalculation.crossOrderMixBonus : 0),
        payment_label: payLabelMap[effectivePayPref] || '',
        notes: notes.trim(),
        is_update: Boolean(isMerging),
        is_replace: Boolean(isReplacing),
        previous_total: isMerging ? activeFridayOrder.total_amount : undefined,
        added_items: isMerging ? addedItemsForWa : undefined,
      });
      const waUrl = buildSellerOrderWhatsAppUrl(
        { admin_whatsapp_phone: data?.admin_whatsapp_phone },
        waText
      );
      if (!waUrl) {
        setError(SELLER_WHATSAPP_MISSING_ERROR);
        return;
      }
      const totalSavedAmount = Math.round(
        (cartSummary.totalSavings + (isMerging ? mergeCalculation.crossOrderMixBonus : 0)) * 100
      ) / 100;
      const fullBeforeDiscount = addedAmount + totalSavedAmount;
      const totalSavedPct =
        fullBeforeDiscount > addedAmount && fullBeforeDiscount > 0
          ? Math.round(((fullBeforeDiscount - addedAmount) / fullBeforeDiscount) * 100)
          : 0;

      setSubmitted({
        orderId,
        waUrl,
        total: targetTotal,
        addedAmount,
        merged: Boolean(isMerging),
        savedAmount: totalSavedAmount,
        savingsPct: totalSavedPct,
        paymentChoice,
        prepayMethod,
      });
      setEditingOrderId(null);
      setEditingOrderPaidAmount(0);
      setShowEditCatalogAdd(false);
      setCartRows([]);
      setNotes('');
      setCheckoutOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשליחת ההזמנה');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF5EE] text-[#1E242B] pb-32">
      {/* סרגל עליון צף וקומפקטי (Sticky Header) */}
      <div className="sticky top-0 z-40 bg-[#1E242B]/95 backdrop-blur-md text-white border-b border-white/10 px-3.5 py-2.5 shadow-md">
        <div className="max-w-lg mx-auto flex items-center justify-between gap-2">
          {/* צד ימין: שם הלקוח המזוהה + כפתור החלף */}
          <div className="flex items-center gap-1.5 min-w-0">
            {savedProfile ? (
              <>
                <span className="font-extrabold text-xs sm:text-sm text-amber-100 truncate">
                  שלום {savedProfile.name}
                </span>
                <button
                  type="button"
                  onClick={handleSwitchUser}
                  className="px-2 py-0.5 rounded-lg bg-white/10 hover:bg-white/20 text-[10px] font-bold text-slate-200 shrink-0"
                >
                  החלף
                </button>
              </>
            ) : (
              <span className="font-serif font-extrabold text-sm text-amber-100 truncate flex items-center gap-1.5">
                <Flame className="w-4 h-4 text-[#E59838] shrink-0" />
                <span>דוכן שישי תימני</span>
              </span>
            )}
          </div>

          {/* צד שמאל: כפתור ההזמנות שלי + כפתור סל קניות צף */}
          <div className="flex items-center gap-1.5 shrink-0">
            {savedProfile?.customerId && (
              <a
                href={`#/c/${savedProfile.customerId}`}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-amber-400/20 hover:bg-amber-400/30 border border-amber-300/40 text-amber-100 text-[11px] font-extrabold transition-colors"
              >
                <span>ההזמנות שלי</span>
              </a>
            )}
            <button
              type="button"
              onClick={() => {
                if (cartSummary.totalCount > 0) setCheckoutOpen(true);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-[11px] font-extrabold tabular-nums transition-colors"
            >
              <ShoppingCart className="w-3.5 h-3.5" />
              <span>{formatILS(cartSummary.finalTotal)}</span>
              {cartSummary.totalCount > 0 && (
                <span className="px-1.5 py-0.2 rounded-full bg-white text-[#C85A17] text-[10px] font-black">
                  {cartSummary.totalCount}
                </span>
              )}
            </button>
          </div>
        </div>
      </div>

      {/* כותרת נקייה + מחירון חדש + שעות איסוף וכתובת */}
      <header className="px-4 pt-3.5 pb-3.5 bg-[#2B1B12] text-white">
        <div className="max-w-lg mx-auto space-y-2 text-center">
          <div className="flex items-center justify-center gap-2 flex-wrap">
            <div className="w-8 h-8 rounded-xl bg-[#C85A17] flex items-center justify-center">
              <Flame className="w-4 h-4 text-white" />
            </div>
            <h1 className="font-serif text-xl font-extrabold text-amber-50">
              {data?.business_name || 'תפריט יום שישי'}
            </h1>
            <span className="px-2.5 py-0.5 rounded-full bg-amber-400 text-[#2B1B12] text-[11px] font-black shadow-sm">
              🆕 מחירון חדש!
            </span>
          </div>

          <div className="inline-block px-3 py-1 rounded-xl bg-amber-400/15 border border-amber-300/35 text-amber-100 text-[11px] font-bold">
            שימו לב: המחירון עודכן — בהזמנה מוקדמת עד חמישי ב-24:00 נהנים ממחירי הזמנה מוקדמת מוזלים
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2 text-[11px] font-bold text-amber-100/95">
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white/10 border border-white/15">
              <Clock className="w-3 h-3 text-amber-300" />
              <span>איסוף בשישי: {data?.pickup_hours || '08:00–13:00'}</span>
            </span>
            {data?.business_address && (
              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-white/10 border border-white/15">
                <MapPin className="w-3 h-3 text-amber-300" />
                <span>{data.business_address}</span>
              </span>
            )}
            <button
              type="button"
              onClick={() => setClassicMenuOpen(true)}
              className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-[#C85A17]/90 hover:bg-[#C85A17] text-white font-extrabold transition-colors"
            >
              <FileText className="w-3 h-3" />
              <span>מחירון מעוצב</span>
            </button>
          </div>

          <div className="inline-flex items-center justify-center gap-1.5 px-3 py-1 rounded-full bg-white/10 border border-white/15 text-[11px] font-semibold text-amber-100">
            <span>
              {preorderOpen
                ? `מחירי מכירה מוקדמת תקפים עד חמישי 24:00 · ${formatFridayLabel(fridayDate)}`
                : `מחירון יום שישי · ${formatFridayLabel(fridayDate)}`}
            </span>
          </div>
        </div>
      </header>

      <main className="max-w-lg mx-auto px-3.5 pt-3 space-y-3">
        {/* בורר תאריך איסוף / אירוע עתידי ללקוח (למשל שבת חתן בעוד חודש) */}
        {!submitted && (
          <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3 shadow-soft space-y-2">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-extrabold text-slate-800">
                📅 תאריך איסוף / אירוע:{' '}
                <span className="text-[#C85A17]">{formatFridayLabel(fridayDate)}</span>
              </div>
              <button
                type="button"
                onClick={() => setDatePickerOpen((v) => !v)}
                className="px-2.5 py-1 rounded-xl bg-[#FAF6F0] hover:bg-[#FFF7ED] border border-[#E8D5BE] text-[11px] font-extrabold text-[#8A330B]"
              >
                {datePickerOpen ? 'סגור בחירה' : 'הזמנה לתאריך עתידי / אירוע'}
              </button>
            </div>

            {eventLabel.trim() && !datePickerOpen && (
              <div className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-950 text-[11px] font-extrabold">
                <span>🎉 אירוע: {eventLabel.trim()}</span>
              </div>
            )}

            {datePickerOpen && (
              <div className="pt-2 border-t border-[#F1E6D8] space-y-2.5">
                <div className="flex flex-wrap gap-1.5">
                  {upcomingFridays.map((f) => (
                    <button
                      key={f.iso}
                      type="button"
                      onClick={() => setFridayDate(f.iso)}
                      className={`px-2.5 py-1.5 rounded-xl text-[11px] font-extrabold border transition-colors ${
                        fridayDate === f.iso
                          ? 'bg-[#C85A17] text-white border-[#C85A17]'
                          : 'bg-[#FDFBF7] text-slate-700 border-[#E8D5BE] hover:bg-[#FFF7ED]'
                      }`}
                    >
                      {f.label}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 mb-1">
                      או בחר כל תאריך עתידי (גם לעוד חודש+):
                    </label>
                    <input
                      type="date"
                      dir="ltr"
                      min={getIsraelTodayISO()}
                      value={fridayDate}
                      onChange={(e) => {
                        if (e.target.value) setFridayDate(e.target.value);
                      }}
                      className="w-full px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold tabular-nums"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-bold text-slate-500 mb-1">
                      תגית אירוע (אופציונלי — למשל שבת חתן):
                    </label>
                    <input
                      type="text"
                      value={eventLabel}
                      onChange={(e) => setEventLabel(e.target.value)}
                      placeholder="לדוגמה: שבת חתן / אירוע"
                      className="w-full px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-semibold"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  {['שבת חתן', 'בית כנסת', 'אירוע משפחתי'].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setEventLabel(eventLabel === preset ? '' : preset)}
                      className={`px-2 py-0.5 rounded-lg text-[10px] font-bold border ${
                        eventLabel === preset
                          ? 'bg-amber-600 text-white border-amber-600'
                          : 'bg-amber-50 text-amber-900 border-amber-200 hover:bg-amber-100'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
        {error && (
          <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
            {error}
          </div>
        )}

        {/* סרגל הזמנות פעילות/חדשות לחיץ בראש התפריט + באנר איחוד הזמנה */}
        {!submitted && customerHistory && customerHistory.orders.filter((o) => o.status !== 'cancelled').length > 0 && (
          <div className="bg-white rounded-2xl border border-[#E8D5BE] p-2.5 shadow-soft space-y-2">
            <div className="flex items-center justify-between px-1">
              <span className="text-[11px] font-extrabold text-slate-500">
                ההזמנות הפעילות שלך (לחץ למעבר להזמנה):
              </span>
              {savedProfile?.customerId && (
                <a
                  href={`#/c/${savedProfile.customerId}`}
                  className="text-[11px] font-extrabold text-[#C85A17] hover:underline"
                >
                  לכל ההזמנות ←
                </a>
              )}
            </div>
            <div className="space-y-1.5">
              {customerHistory.orders
                .filter((o) => o.status !== 'cancelled')
                .slice(0, 5)
                .map((ord) => {
                  const prog = getOrderProgressMeta(ord.status);
                  return (
                    <a
                      key={ord.id}
                      href={savedProfile?.customerId ? `#/c/${savedProfile.customerId}` : '#/menu'}
                      className={`block px-3 py-2 rounded-xl border border-[#E8D5BE] transition-colors space-y-1.5 ${prog.rowCls}`}
                    >
                      <div className="flex items-center justify-between gap-2 text-xs tabular-nums">
                        <span className="font-extrabold text-slate-900">
                          הזמנה #{ord.id}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${prog.badgeCls}`}>
                            {prog.shortLabel} · {prog.percent}%
                          </span>
                          <span className="font-extrabold text-[#C85A17]">{formatILS(ord.total_amount)}</span>
                        </div>
                      </div>
                      <div className="w-full h-1.5 rounded-full bg-white/80 overflow-hidden">
                        <div
                          className={`h-full rounded-full transition-all duration-300 ${prog.barCls}`}
                          style={{ width: `${prog.percent}%` }}
                        />
                      </div>
                    </a>
                  );
                })}
            </div>
            {activeFridayOrder && (
              <div className="px-2.5 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 text-[11px] font-bold flex items-center justify-between gap-2 flex-wrap">
                <span>
                  יש לך הזמנה פעילה לשישי (#{activeFridayOrder.id} —{' '}
                  {formatILS(activeFridayOrder.total_amount)}). פריטים שתוסיף יצורפו אליה.
                </span>
                {preorderOpen && (
                  <button
                    type="button"
                    onClick={() => loadOrderIntoCartForEdit(activeFridayOrder)}
                    className="px-2.5 py-1 rounded-lg bg-white hover:bg-[#FFF7ED] border border-amber-300 text-[#8A330B] text-[11px] font-extrabold shrink-0"
                  >
                    עדכן הזמנה
                  </button>
                )}
              </div>
            )}
            {editingOrderId !== null && (
              <div className="px-2.5 py-1.5 rounded-xl bg-blue-50 border border-blue-300 text-blue-950 text-[11px] font-extrabold flex items-center justify-between gap-2">
                <span>✏️ עריכת הזמנה #{editingOrderId} — הפריטים נטענו לסל לעריכה ושמירה בענן</span>
                <button
                  type="button"
                  onClick={() => {
                    setEditingOrderId(null);
                    setEditingOrderPaidAmount(0);
                    setShowEditCatalogAdd(false);
                    setCartRows([]);
                  }}
                  className="px-2 py-0.5 rounded-md bg-white border border-blue-300 text-blue-800 text-[10px] font-bold"
                >
                  בטל עריכה
                </button>
              </div>
            )}
          </div>
        )}

        {/* מסך אישור הזמנה ממוקד (מסתיר את רשימת התפריט שמתחת) */}
        {submitted ? (
          <section className="bg-white rounded-3xl border-2 border-emerald-400 shadow-card p-5 space-y-4">
            <div className="text-center space-y-1.5">
              <div className="w-12 h-12 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-7 h-7" />
              </div>
              <h2 className="font-serif text-xl font-extrabold text-emerald-900">
                {submitted.merged
                  ? `התוספת צורפה להזמנה #${submitted.orderId} ונשלחה לאישור המוכר!`
                  : `הזמנה #${submitted.orderId} נשלחה לאישור המוכר!`}
              </h2>
              <p className="text-xs text-slate-600">
                סה״כ מעודכן להזמנה:{' '}
                <strong className="text-[#C85A17]">{formatILS(submitted.total)}</strong>
                {submitted.merged && submitted.addedAmount !== undefined && (
                  <span className="text-emerald-700 font-bold">
                    {' '}
                    (תוספת נוכחית: {formatILS(submitted.addedAmount)})
                  </span>
                )}
              </p>
              {(submitted.savedAmount ?? 0) > 0 && (
                <div className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-extrabold tabular-nums">
                  <span>
                    חיסכון של {submitted.savingsPct ?? 0}% ({formatILS(submitted.savedAmount!)})
                  </span>
                </div>
              )}
              {submitted.paymentChoice === 'prepay' && submitted.prepayMethod && (
                <div className="mt-2 p-2.5 rounded-2xl bg-orange-50 border border-orange-300 space-y-1">
                  <div className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-orange-100 text-orange-950 text-xs font-extrabold">
                    ⏳ ממתין לאימות תשלום מהמוכר
                  </div>
                  <p className="text-[11px] text-orange-900 font-semibold leading-snug">
                    התשלום יאושר ויעודכן בחשבונך מיד לאחר שהמוכר יאמת את ההעברה
                  </p>
                </div>
              )}
            </div>

            {/* סרגל 4 שלבים */}
            <div className="space-y-1.5">
              <div className="w-full h-2.5 rounded-full bg-slate-100 overflow-hidden flex gap-1">
                <div className="flex-1 bg-red-600" />
                <div className="flex-1 bg-slate-200" />
                <div className="flex-1 bg-slate-200" />
                <div className="flex-1 bg-slate-200" />
              </div>
              <div className="grid grid-cols-4 text-center text-[10px] font-bold leading-tight">
                {LIVE_STEPS.map((st, idx) => (
                  <span key={st} className={idx === 0 ? 'text-red-700 font-extrabold' : 'text-slate-400'}>
                    {st}
                  </span>
                ))}
              </div>
            </div>

            {/* קופסת תשלום מהיר ב-Bit / PayBox / מזומן */}
            <QuickCustomerPayBox
              amountToPay={submitted.addedAmount ?? submitted.total}
              paymentChoice={submitted.paymentChoice}
              onPaymentChoiceChange={(next) =>
                setSubmitted((prev) => (prev ? { ...prev, paymentChoice: next } : prev))
              }
              prepayMethod={submitted.prepayMethod}
              onPrepayMethodChange={(next) =>
                setSubmitted((prev) => (prev ? { ...prev, prepayMethod: next } : prev))
              }
            />

            {/* פעולות המשך — תמיד 2 כפתורים בשורה (50% / 50%) */}
            <div className="grid grid-cols-2 gap-2.5 pt-1">
              {savedProfile?.customerId ? (
                <a
                  href={`#/c/${savedProfile.customerId}`}
                  className="py-2.5 px-3 rounded-xl bg-[#2A1F18] hover:bg-[#3d2e24] text-white font-extrabold text-xs flex items-center justify-center gap-1.5 text-center"
                >
                  <span>ההזמנות שלי</span>
                </a>
              ) : (
                <a
                  href="#/menu"
                  onClick={() => setSubmitted(null)}
                  className="py-2.5 px-3 rounded-xl bg-[#2A1F18] hover:bg-[#3d2e24] text-white font-extrabold text-xs flex items-center justify-center gap-1.5 text-center"
                >
                  <span>לתפריט הראשי</span>
                </a>
              )}
              <button
                type="button"
                onClick={() => setSubmitted(null)}
                className="py-2.5 px-3 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-[#8A330B] font-extrabold text-xs flex items-center justify-center gap-1.5 hover:bg-[#F3E9DC] text-center"
              >
                <Plus className="w-3.5 h-3.5 shrink-0" />
                <span>+ הזמנה נוספת</span>
              </button>
            </div>

            {/* כפתור ראשי לשליחת אישור בוואטסאפ לאליה — מוצג רק לאחר שמירה מאומתת בענן */}
            <div className="pt-2 border-t border-[#F3E9DC] space-y-2 text-center">
              <div className="text-xs font-extrabold text-emerald-800">
                ✓ ההזמנה נשמרה בהצלחה במערכת (#{submitted.orderId})
              </div>
              <a
                href={submitted.waUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full py-3 px-4 rounded-xl bg-[#25D366] hover:bg-[#1EB958] text-white font-extrabold text-sm inline-flex items-center justify-center gap-2 shadow-sm"
              >
                <ExternalLink className="w-4 h-4" />
                <span>שלח אישור בוואטסאפ לאליה</span>
              </a>
            </div>
          </section>
        ) : (
          <>
            {/* סרגל סינון קטגוריות מהיר */}
            <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
              {MENU_CATEGORIES.map((cat) => {
                const active = selectedCategory === cat.key;
                return (
                  <button
                    key={cat.key}
                    type="button"
                    onClick={() => setSelectedCategory(cat.key)}
                    className={`px-3 py-1.5 rounded-full text-xs font-extrabold whitespace-nowrap transition-all border ${
                      active
                        ? 'bg-[#2B1B12] text-amber-50 border-[#2B1B12] shadow-sm'
                        : 'bg-white text-slate-700 border-[#E8D5BE] hover:border-[#C85A17]/60'
                    }`}
                  >
                    {cat.label}
                  </button>
                );
              })}
            </div>

            {/* רשימת כרטיסיות מוצר קומפקטיות — לחיצה פותחת ProductOptionsModal */}
            {loading ? (
              <div className="bg-white rounded-2xl p-8 text-center text-sm text-slate-400 border border-[#E8D5BE]">
                טוען את התפריט...
              </div>
            ) : (
              <div className="space-y-2">
                {catalogCards
                  .filter((c) => selectedCategory === 'all' || c.category === selectedCategory)
                  .map((card) => {
                    const inCartCount = cardBadgeCount(card.id);
                    return (
                      <button
                        key={card.id}
                        type="button"
                        disabled={!card.inStock}
                        onClick={() => openProductModal(card)}
                        className={`w-full text-right rounded-2xl px-3.5 py-2.5 border transition-all flex items-center justify-between gap-2.5 ${
                          !card.inStock
                            ? 'bg-slate-50 border-slate-200 opacity-60 cursor-not-allowed'
                            : inCartCount > 0
                            ? 'bg-[#FFF7ED] border-[#C85A17] shadow-sm active:scale-[0.99]'
                            : 'bg-white border-[#E8D5BE] hover:border-[#C85A17]/60 shadow-soft active:scale-[0.99]'
                        }`}
                      >
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          {card.imageUrl ? (
                            <img
                              src={card.imageUrl}
                              alt={card.title}
                              className="w-9 h-9 rounded-xl object-cover border border-[#E8D5BE] shrink-0"
                            />
                          ) : (
                            <div className="w-9 h-9 rounded-xl bg-[#FAF3E8] border border-[#E8D5BE] flex items-center justify-center text-lg shrink-0">
                              {card.emoji}
                            </div>
                          )}
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-extrabold text-sm text-slate-900">{card.title}</span>
                              <span
                                className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${
                                  card.inStock ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-700'
                                }`}
                              >
                                {card.inStock ? 'במלאי' : 'אזל'}
                              </span>
                              {card.promoBadgePct && card.promoBadgePct > 0 && (
                                <span className="px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-[#8A330B] text-[10px] font-extrabold tabular-nums">
                                  חיסכון של {card.promoBadgePct}%
                                </span>
                              )}
                              {inCartCount > 0 && (
                                <span className="px-2 py-0.5 rounded-full bg-[#C85A17] text-white text-[10px] font-extrabold tabular-nums">
                                  {inCartCount} בסל
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] font-bold text-[#8A330B] leading-snug mt-0.5">
                              {card.priceSummary}
                            </div>
                          </div>
                        </div>
                        <div className="w-7 h-7 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center text-[#C85A17] shrink-0">
                          {card.inStock ? <Plus className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4 text-slate-400" />}
                        </div>
                      </button>
                    );
                  })}
              </div>
            )}
          </>
        )}
      </main>

      {/* חלונית התאמה אישית למוצר (ProductOptionsModal) */}
      <BottomSheet
        open={Boolean(activeCard)}
        onClose={() => setActiveCard(null)}
        title={activeCard ? `${activeCard.emoji} ${activeCard.title}` : ''}
        subtitle={activeCard?.description}
        maxWidthClass="md:max-w-md"
      >
        {activeCard && activeOption && (
          <div className="space-y-4">
            {/* בחירת סוג / גודל */}
            <div className="space-y-2">
              <div className="text-xs font-extrabold text-slate-700">בחר אפשרות:</div>
              <div className="space-y-2">
                {activeCard.options.map((opt) => {
                  const selected = opt.id === activeOption.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setSelectedOptionId(opt.id)}
                      className={`w-full p-3.5 rounded-2xl border-2 text-right flex items-center justify-between gap-2 transition-all ${
                        selected
                          ? 'border-[#C85A17] bg-[#FFF7ED] shadow-sm'
                          : 'border-[#E8D5BE] bg-white hover:bg-[#FAF6F0]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-extrabold text-sm text-slate-900">{opt.label}</span>
                          {opt.isFeaturedDefault && activeCard.options.length > 1 && (
                            <span className="px-2 py-0.5 rounded-full bg-[#C85A17] text-white text-[10px] font-extrabold">
                              מומלץ ★
                            </span>
                          )}
                          {opt.regularPrice > opt.price && (
                            <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-extrabold tabular-nums">
                              חיסכון של {Math.round(((opt.regularPrice - opt.price) / opt.regularPrice) * 100)}%
                            </span>
                          )}
                          {opt.mixGroup && (
                            <span className="px-2 py-0.5 rounded-full bg-amber-100 text-[#8A330B] text-[10px] font-extrabold tabular-nums">
                              במבצע זוג: חיסכון של {Math.round(((24 - 20) / 24) * 100)}%
                            </span>
                          )}
                        </div>
                        {opt.sublabel && (
                          <div className="text-[11px] font-bold text-emerald-700 mt-0.5">{opt.sublabel}</div>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0 tabular-nums">
                        {opt.regularPrice > opt.price && (
                          <span className="text-xs font-bold text-slate-400 line-through decoration-red-600 decoration-2">
                            {formatILS(opt.regularPrice)}
                          </span>
                        )}
                        <span className="font-extrabold text-base text-[#C85A17]">
                          {formatILS(opt.price)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            {/* בחירת טעם (רגיל / שום / זעתר) */}
            {activeCard.hasFlavors && (
              <div className="space-y-2">
                <div className="text-xs font-extrabold text-slate-700">בחר טעם:</div>
                <div className="grid grid-cols-3 gap-2">
                  {FLAVORS.map((fl) => {
                    const active = selectedFlavor === fl;
                    return (
                      <button
                        key={fl}
                        type="button"
                        onClick={() => setSelectedFlavor(fl)}
                        className={`py-2.5 rounded-xl border-2 text-xs font-extrabold transition-all ${
                          active
                            ? 'border-[#1E242B] bg-[#1E242B] text-white'
                            : 'border-[#E8D5BE] bg-[#FAF6F0] text-slate-700'
                        }`}
                      >
                        {fl}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            {/* הערה אופציונלית לפריט */}
            <div>
              <label className="block text-xs font-extrabold text-slate-700 mb-1">
                הערה לפריט (אופציונלי)
              </label>
              <input
                type="text"
                value={modalItemNote}
                onChange={(e) => setModalItemNote(e.target.value)}
                placeholder="למשל: שילוב טעמים / בקשה מיוחדת..."
                className="w-full px-3.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs"
              />
            </div>

            {/* בקר כמות + כפתור הוסף לסל */}
            <div className="flex items-center justify-between gap-3 pt-2 border-t border-[#F3E9DC]">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setModalQty((q) => Math.max(1, q - 1))}
                  className="w-11 h-11 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center active:scale-95"
                >
                  <Minus className="w-4 h-4" />
                </button>
                <span className="w-8 text-center font-extrabold text-base tabular-nums">{modalQty}</span>
                <button
                  type="button"
                  onClick={() => setModalQty((q) => q + 1)}
                  className="w-11 h-11 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center active:scale-95"
                >
                  <Plus className="w-4 h-4" />
                </button>
              </div>

              <button
                type="button"
                onClick={handleAddFromModal}
                className="flex-1 min-h-[48px] px-4 py-3 rounded-2xl bg-[#C85A17] hover:bg-[#A9440F] text-white font-extrabold text-sm shadow-md active:scale-[0.98]"
              >
                הוסף לסל — {formatILS(modalPreviewPrice)}
              </button>
            </div>
          </div>
        )}
      </BottomSheet>

      {/* סרגל סיכום צף בתחתית המסך + באנר Upsell חכם (מוסתר במסך אישור ההזמנה) */}
      {!submitted && (
      <div className="fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur-md border-t border-[#E8D5BE] shadow-[0_-6px_24px_rgba(30,36,43,0.12)]">
        {cartSummary.upsell && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 py-1.5 text-center text-[11px] font-extrabold text-amber-950 flex items-center justify-center gap-1.5">
            <Tag className="w-3.5 h-3.5 text-[#C85A17] shrink-0" />
            <span>{cartSummary.upsell}</span>
          </div>
        )}
        <div className="max-w-lg mx-auto px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] flex items-center justify-between gap-3">
          <div className="tabular-nums">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-bold text-slate-500">
                {cartSummary.totalCount > 0 ? `${cartSummary.totalCount} פריטים בסל` : 'סל ריק'}
              </span>
              {cartSummary.totalSavings > 0 && (
                <span className="text-[11px] font-extrabold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full tabular-nums">
                  חיסכון {cartSummary.savingsPct}% ({formatILS(cartSummary.totalSavings)})
                </span>
              )}
            </div>
            <div className="text-xl font-extrabold text-[#C85A17]">{formatILS(cartSummary.finalTotal)}</div>
          </div>
          <button
            type="button"
            disabled={cartSummary.totalCount === 0}
            onClick={() => setCheckoutOpen(true)}
            className="px-5 py-3 rounded-2xl bg-[#25D366] hover:bg-[#1EB958] disabled:opacity-45 text-white font-extrabold text-sm flex items-center gap-2 shadow-md active:scale-[0.98]"
          >
            <Send className="w-4 h-4" />
            <span>לסל ושליחה</span>
          </button>
        </div>
      </div>
      )}

      {/* חלונית סל קניות חכם ושליחה בוואטסאפ */}
      <BottomSheet
        open={checkoutOpen}
        onClose={() => setCheckoutOpen(false)}
        title={editingOrderId !== null ? `✏️ עדכון הזמנה #${editingOrderId}` : 'סל ההזמנה שלך'}
        subtitle={
          editingOrderId !== null
            ? `סה״כ מעודכן להזמנה #${editingOrderId}: ${formatILS(cartSummary.finalTotal)} · מחירי מכירה מוקדמת תקפים להזמנות עד יום חמישי בשעה 24:00`
            : mergeCalculation.isMerging && activeFridayOrder
            ? `תוספת להזמנה #${activeFridayOrder.id}: ${formatILS(mergeCalculation.addedAmountToPay)} (סה״כ מעודכן: ${formatILS(mergeCalculation.mergedOrderTotal)}) · מחירי מכירה מוקדמת תקפים להזמנות עד יום חמישי בשעה 24:00`
            : `סה״כ לתשלום: ${formatILS(cartSummary.finalTotal)} · מחירי מכירה מוקדמת תקפים להזמנות עד יום חמישי בשעה 24:00`
        }
        maxWidthClass="md:max-w-md"
      >
        <form onSubmit={handleSendOrder} className="space-y-3.5">
          {/* בורר איחוד להזמנה קיימת לאותו יום שישי לעומת פתיחת הזמנה נפרדת */}
          {activeFridayOrder && editingOrderId === null && (
            <div className="p-3 rounded-2xl bg-amber-50/90 border border-amber-300 space-y-2">
              <div className="text-xs font-extrabold text-amber-950">
                💡 נמצאה הזמנה פעילה לשישי הקרוב (#{activeFridayOrder.id} — {formatILS(activeFridayOrder.total_amount)})
              </div>
              <div className="grid grid-cols-2 gap-1.5 p-1 rounded-xl bg-white border border-amber-300">
                <button
                  type="button"
                  onClick={() => setMergeMode('merge')}
                  className={`py-2 px-2 rounded-lg text-[11px] font-extrabold transition-all ${
                    mergeMode === 'merge'
                      ? 'bg-[#C85A17] text-white shadow-sm'
                      : 'text-slate-600 hover:bg-[#FAF6F0]'
                  }`}
                >
                  ➕ הוסף להזמנה הקיימת (#{activeFridayOrder.id})
                </button>
                <button
                  type="button"
                  onClick={() => setMergeMode('new')}
                  className={`py-2 px-2 rounded-lg text-[11px] font-extrabold transition-all ${
                    mergeMode === 'new'
                      ? 'bg-[#2B1B12] text-amber-50 shadow-sm'
                      : 'text-slate-600 hover:bg-[#FAF6F0]'
                  }`}
                >
                  🆕 פתח הזמנה נפרדת
                </button>
              </div>
              {mergeCalculation.isMerging && (
                <div className="text-[11px] text-amber-900 font-bold flex items-center justify-between pt-1 border-t border-amber-200/80 tabular-nums">
                  <span>
                    קיים: {formatILS(mergeCalculation.existingTotal)} + תוספת:{' '}
                    {formatILS(mergeCalculation.addedAmountToPay)}
                  </span>
                  <span className="text-[#8A330B] font-extrabold">
                    סה״כ מאוחד: {formatILS(mergeCalculation.mergedOrderTotal)}
                  </span>
                </div>
              )}
              {mergeCalculation.isMerging && mergeCalculation.crossOrderMixBonus > 0 && (
                <div className="text-[11px] font-extrabold text-emerald-800 bg-emerald-100/80 px-2.5 py-1 rounded-lg">
                  ✨ השלמת זוג מארזים עם ההזמנה הקיימת! הופעלה הנחת מבצע זוג ב-20 ₪ (-{formatILS(mergeCalculation.crossOrderMixBonus)})
                </div>
              )}
            </div>
          )}
          <div className="divide-y divide-[#F3E9DC] border border-[#E8D5BE] rounded-2xl overflow-hidden">
            {cartRows.map((r) => (
              <div key={r.rowKey} className="p-2.5 flex items-center justify-between gap-2 text-xs bg-[#FAF6F0]">
                <div className="min-w-0 flex-1">
                  <div className="font-bold text-slate-800">{r.label}</div>
                  <div className="text-[11px] text-slate-500 tabular-nums">
                    {r.quantity} × {formatILS(r.unitPrice)} ={' '}
                    <strong className="text-[#8A330B]">{formatILS(r.quantity * r.unitPrice)}</strong>
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      setCartRows((prev) =>
                        prev
                          .map((x) => (x.rowKey === r.rowKey ? { ...x, quantity: x.quantity - 1 } : x))
                          .filter((x) => x.quantity > 0)
                      )
                    }
                    className="w-7 h-7 rounded-lg bg-white border border-[#E8D5BE] flex items-center justify-center"
                  >
                    <Minus className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setCartRows((prev) =>
                        prev.map((x) => (x.rowKey === r.rowKey ? { ...x, quantity: x.quantity + 1 } : x))
                      )
                    }
                    className="w-7 h-7 rounded-lg bg-[#C85A17] text-white flex items-center justify-center"
                  >
                    <Plus className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setCartRows((prev) => prev.filter((x) => x.rowKey !== r.rowKey))}
                    className="w-7 h-7 rounded-lg text-slate-400 hover:text-red-600 flex items-center justify-center"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>

          {/* הוספת פריטים נוספים מהמחירון ישירות בתוך חלונית עדכון ההזמנה */}
          {editingOrderId !== null && (
            <div className="space-y-2">
              <button
                type="button"
                onClick={() => setShowEditCatalogAdd((v) => !v)}
                className="w-full py-2.5 px-3 rounded-xl bg-[#FAF6F0] hover:bg-[#FFF7ED] border border-dashed border-[#C85A17]/70 text-[#8A330B] text-xs font-extrabold flex items-center justify-center gap-1.5 transition-colors"
              >
                <Plus className="w-4 h-4 shrink-0" />
                <span>{showEditCatalogAdd ? 'הסתר פריטים מהמחירון' : '+ הוסף פריטים מהמחירון'}</span>
              </button>

              {showEditCatalogAdd && (
                <div className="max-h-56 overflow-y-auto divide-y divide-[#F3E9DC] border border-[#E8D5BE] rounded-2xl bg-white">
                  {catalogCards
                    .filter((c) => c.inStock)
                    .flatMap((card) =>
                      card.options.map((opt) => ({
                        key: `${card.id}__${opt.id}`,
                        card,
                        opt,
                      }))
                    )
                    .map(({ key, card, opt }) => (
                      <div
                        key={key}
                        className="px-3 py-2 flex items-center justify-between gap-2 text-xs hover:bg-[#FAF6F0]"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="font-bold text-slate-800 truncate">
                            {card.emoji} {card.title} — {opt.label}
                          </div>
                          <div className="text-[11px] font-extrabold text-[#C85A17] tabular-nums">
                            {formatILS(opt.price)}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleQuickAddOptionToCart(card, opt)}
                          className="px-2.5 py-1.5 rounded-lg bg-[#C85A17] hover:bg-[#A9440F] text-white text-[11px] font-extrabold shrink-0 active:scale-95"
                        >
                          + הוסף
                        </button>
                      </div>
                    ))}
                </div>
              )}
            </div>
          )}

          {cartSummary.totalMixDiscount > 0 && (
            <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-800 text-xs font-extrabold flex items-center justify-between tabular-nums">
              <span>✨ הנחת מבצע זוג מארזים (2 ב-20 ₪):</span>
              <span>-{formatILS(cartSummary.totalMixDiscount)}</span>
            </div>
          )}

          {cartSummary.upsell && (
            <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-extrabold flex items-center gap-1.5">
              <Tag className="w-4 h-4 text-[#C85A17] shrink-0" />
              <span>{cartSummary.upsell}</span>
            </div>
          )}

          {(cartSummary.totalSavings > 0 || mergeCalculation.crossOrderMixBonus > 0) && (() => {
            const combinedSaved = Math.round(
              (cartSummary.totalSavings + mergeCalculation.crossOrderMixBonus) * 100
            ) / 100;
            const effectivePaid = mergeCalculation.isMerging
              ? mergeCalculation.addedAmountToPay
              : cartSummary.finalTotal;
            const fullRef = effectivePaid + combinedSaved;
            const pct =
              fullRef > effectivePaid && fullRef > 0
                ? Math.round(((fullRef - effectivePaid) / fullRef) * 100)
                : cartSummary.savingsPct;
            return (
              <div className="p-2.5 rounded-xl bg-emerald-100/80 border border-emerald-300 text-emerald-900 text-xs font-extrabold flex items-center justify-between tabular-nums">
                <span>🎉 חסכת {pct}% ({formatILS(combinedSaved)} הנחה)</span>
                <span className="text-[11px] text-slate-500 line-through">{formatILS(fullRef)}</span>
              </div>
            );
          })()}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              type="text"
              required
              value={customerName}
              onChange={(e) => setCustomerName(e.target.value)}
              placeholder="שם מלא *"
              className="px-3.5 py-2.5 rounded-xl border border-[#E8D5BE] bg-white text-sm font-semibold"
            />
            <input
              type="tel"
              inputMode="tel"
              value={customerPhone}
              onChange={(e) => setCustomerPhone(e.target.value)}
              placeholder="טלפון נייד (אופציונלי)"
              className="px-3.5 py-2.5 rounded-xl border border-[#E8D5BE] bg-white text-sm tabular-nums"
            />
          </div>

          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="הערות להזמנה (אופציונלי)"
            className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE] bg-white text-sm"
          />

          {/* קופסת תשלום נקייה + פירוט מדויק של הפרש לתשלום בעריכת הזמנה */}
          {(() => {
            const isEditing = editingOrderId !== null;
            const editDeltaToPay = isEditing
              ? Math.max(0, Math.round((cartSummary.finalTotal - editingOrderPaidAmount) * 100) / 100)
              : cartSummary.finalTotal;
            const amountNeededNow = isEditing
              ? editDeltaToPay
              : mergeCalculation.isMerging
              ? mergeCalculation.addedAmountToPay
              : cartSummary.finalTotal;
            const isCoveredByPaid = isEditing && editingOrderPaidAmount > 0 && editDeltaToPay <= 0.01;
            const effectiveCanSubmit = isCoveredByPaid || canSubmitPayment;

            return (
              <>
                {isEditing && editingOrderPaidAmount > 0 && (
                  <div className="p-3 rounded-2xl bg-emerald-50 border border-emerald-300 text-xs space-y-1 tabular-nums">
                    <div className="flex items-center justify-between text-emerald-900 font-bold">
                      <span>סה״כ מעודכן להזמנה #{editingOrderId}:</span>
                      <span>{formatILS(cartSummary.finalTotal)}</span>
                    </div>
                    <div className="flex items-center justify-between text-emerald-800 font-bold">
                      <span>כבר שולם על ההזמנה:</span>
                      <span>-{formatILS(editingOrderPaidAmount)}</span>
                    </div>
                    <div className="pt-1 border-t border-emerald-200 flex items-center justify-between font-extrabold text-emerald-950">
                      <span>{isCoveredByPaid ? 'הזמנה מכוסה במלואה:' : 'הפרש נוסף לתשלום:'}</span>
                      <span className="text-sm text-[#C85A17]">{formatILS(editDeltaToPay)}</span>
                    </div>
                  </div>
                )}

                {!isCoveredByPaid && (
                  <QuickCustomerPayBox
                    amountToPay={amountNeededNow}
                    title={
                      isEditing && editingOrderPaidAmount > 0
                        ? `הפרש נוסף לתשלום עבור הזמנה #${editingOrderId}`
                        : isEditing
                        ? `סה״כ מעודכן לתשלום — הזמנה #${editingOrderId}`
                        : mergeCalculation.isMerging && activeFridayOrder
                        ? `תשלום עבור התוספת להזמנה #${activeFridayOrder.id}`
                        : 'אופן תשלום'
                    }
                    paymentChoice={paymentChoice}
                    onPaymentChoiceChange={setPaymentChoice}
                    prepayMethod={prepayMethod}
                    onPrepayMethodChange={setPrepayMethod}
                  />
                )}

                {error && (
                  <div className="p-3 rounded-2xl bg-red-50 border border-red-300 text-red-800 text-xs font-bold space-y-2">
                    <div>{error}</div>
                    <button
                      type="submit"
                      disabled={submitting}
                      className="px-3.5 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-extrabold"
                    >
                      נסה שוב
                    </button>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting || cartRows.length === 0 || !effectiveCanSubmit}
                  className={`w-full min-h-[52px] py-3.5 rounded-2xl font-extrabold text-sm flex items-center justify-center gap-2 shadow-md transition-all ${
                    effectiveCanSubmit
                      ? 'bg-[#25D366] hover:bg-[#1EB958] text-white'
                      : 'bg-slate-200 text-slate-600 cursor-not-allowed'
                  }`}
                >
                  <Send className="w-4 h-4 shrink-0" />
                  <span>
                    {submitting
                      ? '⏳ שומר הזמנה בענן...'
                      : !effectiveCanSubmit
                      ? 'יש ללחוץ לתשלום מראש לפני שליחת ההזמנה'
                      : isEditing
                      ? isCoveredByPaid
                        ? `שמור עדכון להזמנה #${editingOrderId} ושלח בוואטסאפ (שולם)`
                        : editingOrderPaidAmount > 0
                        ? `שמור עדכון להזמנה #${editingOrderId} (הפרש לתשלום: ${formatILS(editDeltaToPay)})`
                        : `שמור עדכון להזמנה #${editingOrderId} ושלח בוואטסאפ (${formatILS(
                            cartSummary.finalTotal
                          )})`
                      : mergeCalculation.isMerging && activeFridayOrder
                      ? `הוסף להזמנה #${activeFridayOrder.id} ושלח בוואטסאפ (+${formatILS(
                          mergeCalculation.addedAmountToPay
                        )})`
                      : `שלח הזמנה בוואטסאפ (${formatILS(cartSummary.finalTotal)})`}
                  </span>
                </button>
              </>
            );
          })()}
        </form>
      </BottomSheet>
      {/* חלונית מחירון מעוצב להדפסה ושליחה בוואטסאפ */}
      <BottomSheet
        open={classicMenuOpen}
        onClose={() => setClassicMenuOpen(false)}
        title="מחירון מעוצב להדפסה ושליחה"
        subtitle={`${data?.business_name || 'דוכן שישי תימני'} · איסוף ${data?.pickup_hours || '08:00–13:00'}`}
        maxWidthClass="md:max-w-lg"
      >
        <div className="space-y-3">
          <div className="p-4 rounded-2xl bg-[#FAF3E8] border border-[#D9B68C] space-y-2">
            <div className="text-center border-b border-[#DFC3A0] pb-2">
              <div className="font-serif text-lg font-extrabold text-[#2B1B12]">
                {data?.business_name || 'דוכן שישי תימני'}
              </div>
              <div className="text-[11px] font-bold text-[#8A330B]">
                מחירון חדש מעודכן · שעות איסוף: {data?.pickup_hours || '08:00–13:00'}
                {data?.business_address ? ` · ${data.business_address}` : ''}
              </div>
            </div>
            <div className="overflow-x-auto rounded-xl border border-[#DFC3A0] bg-white">
              <table className="w-full text-right text-xs border-collapse tabular-nums">
                <thead>
                  <tr className="bg-[#F3E9DC] text-[#4A2816] border-b border-[#DFC3A0] font-extrabold">
                    <th className="py-2 px-2.5">מוצר</th>
                    <th className="py-2 px-2 text-center whitespace-nowrap">יח׳</th>
                    <th className="py-2 px-2 text-center whitespace-nowrap">מארז</th>
                    <th className="py-2 px-2 text-center whitespace-nowrap text-emerald-800">הזמנה מוקדמת</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3E9DC]">
                  {classicMenuRows.map((row) => (
                    <tr key={row.key}>
                      <td className="py-2 px-2.5 font-extrabold text-slate-900">{row.label}</td>
                      <td className="py-2 px-2 text-center font-bold text-slate-700 whitespace-nowrap">
                        <span dir="ltr">{row.unitPrice}</span>
                      </td>
                      <td className="py-2 px-2 text-center font-bold text-[#8A330B] whitespace-nowrap">
                        <span dir="ltr">{row.packPrice}</span>
                      </td>
                      <td className="py-2 px-2 text-center font-extrabold text-emerald-700 whitespace-nowrap">
                        <span dir="ltr">{row.preorderPrice}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="py-2.5 px-3 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>הדפסה</span>
            </button>
            <button
              type="button"
              onClick={async () => {
                await navigator.clipboard.writeText(classicMenuText).catch(() => {});
                setCopiedClassicMenu(true);
                setTimeout(() => setCopiedClassicMenu(false), 1800);
              }}
              className="py-2.5 px-3 rounded-xl bg-white border border-[#E8D5BE] hover:bg-[#FAF6F0] text-slate-800 text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
            >
              {copiedClassicMenu ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              <span>{copiedClassicMenu ? 'הועתק!' : 'העתק'}</span>
            </button>
            <a
              href={buildWhatsAppShareUrl(classicMenuText)}
              target="_blank"
              rel="noopener noreferrer"
              className="py-2.5 px-3 rounded-xl bg-[#25D366] hover:bg-[#1EB958] text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
            >
              <Send className="w-3.5 h-3.5" />
              <span>וואטסאפ</span>
            </a>
          </div>
        </div>
      </BottomSheet>
    </div>
  );
}
