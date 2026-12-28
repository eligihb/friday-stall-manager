import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Zap,
  X,
  Plus,
  Minus,
  CheckCircle2,
  Search,
  Phone,
  ArrowLeft,
  Sparkles,
  History,
  RotateCcw,
  MessageSquareText,
  TrendingUp,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatFridayLabel, formatHebrewDate, formatILS, formatShortFriday, getActiveWeekRange } from '../lib/format';
import { addDaysToIso, PRICING_MODE_LABELS } from '../lib/payerRecurring';
import { resolveAccountingFriday } from '../lib/accountingEngine';
import { filterUsersByNameOrPhone, getPhoneLast4 } from '../lib/whatsappParser';
import { getCurrentHHMM, saveOrderPaymentMeta, type PaymentMethodLabel } from '../lib/paymentMeta';
import { pushLocalStateToCloud } from '../lib/supabaseSync';
import { isProductActiveForPricingMode } from '../lib/storefrontConfig';
import { resolveListPrice, resolveUnitPrice, tierForOrder } from '../lib/pricing';
import { appendActivityLog } from '../lib/activityLog';
import { useFriday } from '../context/FridayContext';
import { useAuth } from '../context/AuthContext';
import { WhatsAppOrderParser } from './WhatsAppOrderParser';
import { SensitiveEditConfirmModal } from './SensitiveEditConfirmModal';
import { FridaySelector } from './FridaySelector';
import { SaveButton } from './ui/SaveButton';
import { PaymentProofUpload, isDigitalPaymentMethod } from './PaymentProofUpload';
import { StallClosingToggle } from './StallClosingToggle';
import type { AdminProduct, DefaultPricingMode, Order, OrderType, PaymentMethod, SpecialSaleHistorySuggestion, User } from '../types';

type QuickOrderTab = 'products' | 'date_status' | 'pricing' | 'recurring' | 'payment';

const SPECIAL_PRESETS = ['בית כנסת', 'שבת חתן', 'קידוש / אזכרה', 'אירוע משפחתי'];

interface QuickAdminOrderModalProps {
  open: boolean;
  onClose: () => void;
  onOrderSaved?: () => void;
  editOrder?: Order | null;
  initialOrderType?: OrderType;
  initialCustomer?: User | null;
}

type QuickPayOption = 'unpaid' | 'cash' | 'bit' | 'paybox' | 'transfer';

const PAY_OPTIONS: Array<{ key: QuickPayOption; label: string }> = [
  { key: 'unpaid', label: 'לא שולם' },
  { key: 'cash', label: 'מזומן' },
  { key: 'bit', label: 'Bit' },
  { key: 'paybox', label: 'PayBox' },
  { key: 'transfer', label: 'העברה' },
];

const PAY_META_LABELS: Record<Exclude<QuickPayOption, 'unpaid'>, PaymentMethodLabel> = {
  cash: 'מזומן',
  bit: 'ביט',
  paybox: 'פייבוקס',
  transfer: 'העברה בנקאית',
};

export function QuickAdminOrderModal({
  open,
  onClose,
  onOrderSaved,
  editOrder = null,
  initialOrderType = 'customer',
  initialCustomer = null,
}: QuickAdminOrderModalProps) {
  const { fridayDate, triggerRefresh } = useFriday();
  const { user: currentUser } = useAuth();
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(false);
  const [entryMode, setEntryMode] = useState<'form' | 'whatsapp'>('form');
  const [activeTab, setActiveTab] = useState<QuickOrderTab>('products');
  const [justSaved, setJustSaved] = useState(false);
  const [paymentProofImage, setPaymentProofImage] = useState<string | null>(null);
  const [paymentRef, setPaymentRef] = useState('');
  const [includedInClosing, setIncludedInClosing] = useState(false);
  const [stallClosingDate, setStallClosingDate] = useState('');
  const [orderFridayDate, setOrderFridayDate] = useState<string>(fridayDate);
  const [midweekDeliveryEnabled, setMidweekDeliveryEnabled] = useState(false);
  const [deliveryDate, setDeliveryDate] = useState<string>('');
  const [customerPriceTier, setCustomerPriceTier] = useState<'preorder_price' | 'customer_price'>('preorder_price');
  const [pricingMode, setPricingMode] = useState<DefaultPricingMode>('regular');
  const [recipientOverride, setRecipientOverride] = useState('');
  const [confirmPastEditOpen, setConfirmPastEditOpen] = useState(false);

  // שדות הטופס
  const [orderType, setOrderType] = useState<OrderType>(initialOrderType);
  const [specialEventLabel, setSpecialEventLabel] = useState('בית כנסת');
  const [customerInput, setCustomerInput] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [selectedUser, setSelectedUser] = useState<User | null>(null);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [quantities, setQuantities] = useState<Record<number, number>>({});
  const [itemPriceOverrides, setItemPriceOverrides] = useState<Record<number, string>>({});
  const [itemSubsidyOverrides, setItemSubsidyOverrides] = useState<Record<number, string>>({});
  const [discountPercent, setDiscountPercent] = useState('0');
  const [fixedDiscount, setFixedDiscount] = useState('0');
  const [specialHistoryByProduct, setSpecialHistoryByProduct] = useState<
    Record<number, { recommended_unit_price: number | null; matches: SpecialSaleHistorySuggestion[] }>
  >({});
  const [payOption, setPayOption] = useState<QuickPayOption>('unpaid');
  const [customPaidAmount, setCustomPaidAmount] = useState('');
  const [notes, setNotes] = useState('');

  // מצב סבב ההזנה
  const [sessionCount, setSessionCount] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedToast, setSavedToast] = useState('');

  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const wasOpenRef = useRef(false);
  const prevPayerIdRef = useRef<number | null>(null);
  const pricingTouchedRef = useRef(false);

  useEffect(() => {
    if (!open) {
      wasOpenRef.current = false;
      return;
    }
    const justOpened = !wasOpenRef.current;
    wasOpenRef.current = true;
    if (!justOpened) return;

    pricingTouchedRef.current = false;
    prevPayerIdRef.current = editOrder?.user_id ?? initialCustomer?.id ?? null;
    setSessionCount(0);
    setSavedToast('');
    setError('');
    setEntryMode('form');
    setOrderFridayDate(editOrder?.friday_date || fridayDate);
    setMidweekDeliveryEnabled(Boolean(editOrder?.delivery_date && editOrder.delivery_date !== editOrder.friday_date));
    setDeliveryDate(editOrder?.delivery_date || '');
    setCustomerPriceTier(
      editOrder?.price_tier === 'customer_price' ? 'customer_price' : 'preorder_price'
    );
    setConfirmPastEditOpen(false);
    if (editOrder) {
      setOrderType(editOrder.order_type || 'customer');
      setSpecialEventLabel(editOrder.special_event_label || 'בית כנסת');
      setCustomerInput(editOrder.recipient_name || '');
      setPhoneInput(editOrder.user_phone || '');
      setDiscountPercent(String(editOrder.discount_percent ?? 0));
      setFixedDiscount(String(editOrder.fixed_discount ?? (editOrder.discount_percent ? 0 : editOrder.credit_discount || 0)));
      setNotes(editOrder.notes || '');
      setPayOption((editOrder.paid_amount || 0) > 0 ? 'cash' : 'unpaid');
      setCustomPaidAmount((editOrder.paid_amount || 0) > 0 ? String(editOrder.paid_amount) : '');
      const qMap: Record<number, number> = {};
      const ovMap: Record<number, string> = {};
      const subMap: Record<number, string> = {};
      for (const it of editOrder.items || []) {
        qMap[it.product_id] = it.quantity;
        if (
          it.list_price_snapshot !== undefined &&
          Math.abs(it.unit_price_snapshot - it.list_price_snapshot) > 0.005
        ) {
          ovMap[it.product_id] = String(it.unit_price_snapshot);
        }
        if (it.subsidy_amount_per_unit !== undefined) {
          subMap[it.product_id] = String(it.subsidy_amount_per_unit);
        }
      }
      setQuantities(qMap);
      setItemPriceOverrides(ovMap);
      setItemSubsidyOverrides(subMap);
    } else if (initialCustomer) {
      setOrderType(initialCustomer.role === 'supplier' ? 'supplier' : 'customer');
      setPricingMode(initialCustomer.default_pricing_mode || 'regular');
      setRecipientOverride('');
      setCustomerInput(initialCustomer.name || '');
      setPhoneInput(initialCustomer.phone || '');
      setSelectedUser(initialCustomer);
      setDiscountPercent(String(initialCustomer.discount_percent ?? 0));
      setFixedDiscount(String(initialCustomer.fixed_discount ?? 0));
      setNotes('');
      setPayOption('unpaid');
      setCustomPaidAmount('');
      setQuantities({});
      setItemPriceOverrides({});
      setItemSubsidyOverrides({});
    } else {
      setOrderType(initialOrderType);
      setPricingMode('regular');
      setRecipientOverride('');
      setSpecialEventLabel('בית כנסת');
      setCustomerInput('');
      setPhoneInput('');
      setSelectedUser(null);
      setQuantities({});
      setItemPriceOverrides({});
      setItemSubsidyOverrides({});
      setDiscountPercent('0');
      setFixedDiscount('0');
      setPayOption('unpaid');
      setCustomPaidAmount('');
      setNotes('');
    }
    setLoading(true);
    Promise.all([
      apiFetch<{ products: AdminProduct[] }>('/api/products'),
      apiFetch<{ users: User[] }>('/api/users'),
    ])
      .then(([prodRes, usrRes]) => {
        setProducts(prodRes.products.filter((p) => isProductActiveForPricingMode(p)));
        const nonAdmins = usrRes.users.filter((u) => u.role !== 'admin');
        setUsers(nonAdmins);
        if (editOrder?.user_id) {
          const matched = nonAdmins.find((u) => u.id === editOrder.user_id) || null;
          setSelectedUser(matched);
        }
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'שגיאה בטעינת הנתונים');
      })
      .finally(() => {
        setLoading(false);
        setTimeout(() => nameInputRef.current?.focus(), 60);
      });
  }, [open, editOrder, initialOrderType]);

  const roleFilteredUsers = useMemo(() => {
    if (orderType === 'supplier') return users.filter((u) => u.role === 'supplier');
    return users;
  }, [users, orderType]);

  const suggestions = useMemo(() => {
    const q = customerInput.trim();
    if (!q || selectedUser) return [];
    return filterUsersByNameOrPhone(q, roleFilteredUsers).slice(0, 6);
  }, [customerInput, roleFilteredUsers, selectedUser]);

  const activeTier = tierForOrder(orderType, customerPriceTier);

  const [pullingPrev, setPullingPrev] = useState(false);
  /** משיכת פריטי ההזמנה האחרונה (שלא נמחקה/בוטלה) של הלקוח הנבחר */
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
      const ovMap: Record<number, string> = {};
      for (const it of prev.items || []) {
        if (!products.some((p) => p.id === it.product_id)) continue;
        qMap[it.product_id] = (qMap[it.product_id] || 0) + it.quantity;
        if (
          it.list_price_snapshot !== undefined &&
          Math.abs(it.unit_price_snapshot - it.list_price_snapshot) > 0.005
        ) {
          ovMap[it.product_id] = String(it.unit_price_snapshot);
        }
      }
      setQuantities(qMap);
      setItemPriceOverrides(ovMap);
      setSavedToast(`✓ נמשכו ${Object.keys(qMap).length} פריטים מהזמנה #${prev.id} (${formatFridayLabel(prev.friday_date)})`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה במשיכת ההזמנה הקודמת');
    } finally {
      setPullingPrev(false);
    }
  };

  const getListPrice = (p: AdminProduct) =>
    pricingMode === 'cost'
      ? Math.round((Number(p.cost_price) || 0) * 100) / 100
      : resolveListPrice(p, activeTier, selectedUser?.custom_prices, p.id);

  const getUnitPrice = (p: AdminProduct) => {
    const rawOv = itemPriceOverrides[p.id];
    const ov = rawOv !== undefined && rawOv.trim() !== '' ? Number(rawOv) : undefined;
    if (pricingMode === 'cost') {
      return ov !== undefined && !Number.isNaN(ov) && ov >= 0
        ? Math.round(ov * 100) / 100
        : Math.round((Number(p.cost_price) || 0) * 100) / 100;
    }
    return resolveUnitPrice(p, activeTier, selectedUser?.custom_prices, p.id, ov);
  };

  // טעינת מחיר מומלץ / היסטורי במכירות מיוחדות
  useEffect(() => {
    if (!open || orderType !== 'special') {
      setSpecialHistoryByProduct({});
      return;
    }
    const activeItems = Object.entries(quantities)
      .filter(([, q]) => q > 0)
      .map(([pid, q]) => ({ pid: Number(pid), q }));
    if (activeItems.length === 0) {
      setSpecialHistoryByProduct({});
      return;
    }
    let cancelled = false;
    Promise.all(
      activeItems.map(async ({ pid, q }) => {
        try {
          const res = await apiFetch<{
            matches: SpecialSaleHistorySuggestion[];
            recommended_unit_price: number | null;
          }>(`/api/orders/special-price-history?product_id=${pid}&quantity=${q}`);
          return [
            pid,
            { recommended_unit_price: res.recommended_unit_price, matches: res.matches || [] },
          ] as [number, { recommended_unit_price: number | null; matches: SpecialSaleHistorySuggestion[] }];
        } catch {
          return [pid, { recommended_unit_price: null, matches: [] }] as [
            number,
            { recommended_unit_price: number | null; matches: SpecialSaleHistorySuggestion[] },
          ];
        }
      })
    ).then((entries) => {
      if (cancelled) return;
      const map: Record<number, { recommended_unit_price: number | null; matches: SpecialSaleHistorySuggestion[] }> = {};
      for (const [pid, val] of entries) map[pid] = val;
      setSpecialHistoryByProduct(map);
    });
    return () => {
      cancelled = true;
    };
  }, [open, orderType, quantities]);

  const getItemSubsidyPerUnit = (p: AdminProduct) => {
    const raw = itemSubsidyOverrides[p.id];
    if (raw !== undefined && raw.trim() !== '' && !Number.isNaN(Number(raw)) && Number(raw) >= 0) {
      return Number(raw);
    }
    return p.cost_price;
  };

  const totals = useMemo(() => {
    let sub = 0;
    let units = 0;
    let cost = 0;
    let totalSubsidy = 0;
    for (const p of products) {
      const q = quantities[p.id] || 0;
      if (q <= 0) continue;
      units += q;
      sub += q * getUnitPrice(p);
      cost += q * p.cost_price;
      if (orderType === 'charity') {
        totalSubsidy += q * getItemSubsidyPerUnit(p);
      }
    }
    const pct = orderType === 'charity' ? 0 : Math.max(0, Math.min(100, Number(discountPercent) || 0));
    const fixed = orderType === 'charity' ? 0 : Math.max(0, Number(fixedDiscount) || 0);
    const pctILS = pct > 0 ? Math.round(((sub * pct) / 100) * 100) / 100 : 0;
    const totalDiscount = Math.round((pctILS + fixed) * 100) / 100;
    const amount = orderType === 'charity' ? 0 : Math.max(0, Math.round((sub - totalDiscount) * 100) / 100);
    const roundedCost = Math.round(cost * 100) / 100;
    const profit = Math.round((amount - roundedCost) * 100) / 100;
    const profitMarginPct = amount > 0 ? Math.round((profit / amount) * 100) : 0;
    return {
      amount,
      totalDiscount,
      units,
      cost: roundedCost,
      totalSubsidy: Math.round(totalSubsidy * 100) / 100,
      profit,
      profitMarginPct,
    };
  }, [products, quantities, itemPriceOverrides, itemSubsidyOverrides, discountPercent, fixedDiscount, orderType, selectedUser, customerPriceTier, pricingMode]);

  const resetFormForNext = () => {
    pricingTouchedRef.current = false;
    prevPayerIdRef.current = null;
    setPricingMode('regular');
    setRecipientOverride('');
    setCustomerInput('');
    setPhoneInput('');
    setSelectedUser(null);
    setShowSuggestions(false);
    setQuantities({});
    setItemPriceOverrides({});
    setDiscountPercent('0');
    setFixedDiscount('0');
    setSpecialHistoryByProduct({});
    setPayOption('unpaid');
    setCustomPaidAmount('');
    setNotes('');
    setError('');
    setTimeout(() => nameInputRef.current?.focus(), 40);
  };

  const executeSubmitOrder = async (keepOpenForNext: boolean, editReason?: string) => {
    const cleanName = (selectedUser?.name || customerInput).trim();
    if (!cleanName) {
      setError('יש להזין שם לקוח או לבחור מהרשימה');
      nameInputRef.current?.focus();
      return;
    }

    const items = Object.entries(quantities)
      .filter(([, q]) => q > 0)
      .map(([product_id, quantity]) => {
        const pid = Number(product_id);
        const rawOv = itemPriceOverrides[pid];
        const hasOv =
          rawOv !== undefined && rawOv.trim() !== '' && !Number.isNaN(Number(rawOv)) && Number(rawOv) >= 0;
        const rawSub = itemSubsidyOverrides[pid];
        const hasSub =
          orderType === 'charity' &&
          rawSub !== undefined &&
          rawSub.trim() !== '' &&
          !Number.isNaN(Number(rawSub)) &&
          Number(rawSub) >= 0;
        const prod = products.find((p) => p.id === pid);
        const resolvedOverridePrice = hasOv
          ? Number(rawOv)
          : pricingMode === 'cost' && prod
          ? Math.round((Number(prod.cost_price) || 0) * 100) / 100
          : undefined;
        return {
          product_id: pid,
          quantity,
          ...(resolvedOverridePrice !== undefined ? { unit_price: resolvedOverridePrice } : {}),
          ...(hasSub ? { subsidy_amount_per_unit: Number(rawSub) } : {}),
        };
      });

    if (items.length === 0) {
      setError('יש לבחור לפחות מוצר אחד');
      return;
    }

    setSaving(true);
    setError('');
    try {
      let resolvedUserId: number | null = selectedUser?.id ?? null;

      // אם הוזן לקוח חדש עם טלפון שאינו במאגר — יוצרים כרטיס לקוח אוטומטית
      if (!editOrder && !resolvedUserId && phoneInput.trim() && orderType !== 'charity') {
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

      const isPaid = orderType !== 'charity' && payOption !== 'unpaid';
      const resolvedPaidAmt = isPaid
        ? customPaidAmount.trim() !== ''
          ? Math.max(0, Number(customPaidAmount) || 0)
          : totals.amount
        : 0;
      const apiMethod: PaymentMethod =
        payOption === 'bit' || payOption === 'paybox'
          ? 'paybox'
          : payOption === 'transfer'
          ? 'transfer'
          : 'cash';

      const combinedNotes = [
        phoneInput.trim() && !resolvedUserId && !editOrder ? `טלפון: ${phoneInput.trim()}` : '',
        notes.trim(),
      ]
        .filter(Boolean)
        .join(' | ');

      const effectivePriceTier =
        orderType === 'supplier'
          ? 'supplier_price'
          : orderType === 'customer'
          ? customerPriceTier
          : 'preorder_price';

      const resolvedDeliveryDate = midweekDeliveryEnabled && deliveryDate ? deliveryDate : null;
      const resolvedAccountingFriday = resolvedDeliveryDate
        ? resolveAccountingFriday(resolvedDeliveryDate)
        : orderFridayDate || editOrder?.friday_date || fridayDate;

      let savedOrderId = editOrder?.id || 0;
      if (editOrder) {
        await apiFetch(`/api/orders/${editOrder.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            friday_date: resolvedAccountingFriday,
            delivery_date: resolvedDeliveryDate,
            order_type: orderType,
            special_event_label: orderType === 'special' ? specialEventLabel.trim() : null,
            price_tier: effectivePriceTier,
            recipient_name: cleanName,
            discount_percent: orderType === 'charity' ? 0 : Math.max(0, Math.min(100, Number(discountPercent) || 0)),
            fixed_discount: orderType === 'charity' ? 0 : Math.max(0, Number(fixedDiscount) || 0),
            credit_discount: orderType === 'charity' ? 0 : Math.max(0, Number(fixedDiscount) || 0),
            paid_amount: resolvedPaidAmt,
            payment_method: apiMethod,
            ...(paymentProofImage ? { payment_proof_image: paymentProofImage } : {}),
            ...(paymentRef.trim() ? { payment_reference: paymentRef.trim() } : {}),
            included_in_stall_closing: includedInClosing,
            stall_closing_date: includedInClosing ? (stallClosingDate || orderFridayDate) : null,
            notes: combinedNotes,
            items,
          }),
        });
        if (editReason) {
          appendActivityLog({
            actorId: currentUser?.id || 1,
            actorName: currentUser?.name || 'מנהל',
            actorRole: currentUser?.role || 'admin',
            action: 'עריכת הזמנה קודמת',
            targetLabel: `הזמנה #${editOrder.id} — ${cleanName}`,
            previousValue: formatILS(editOrder.total_amount),
            newValue: formatILS(totals.amount),
            reason: editReason,
          });
        }
      } else {
        const finalRecipientName = recipientOverride.trim() || cleanName;
        const res = await apiFetch<{ id: number; total_amount: number }>('/api/orders', {
          method: 'POST',
          body: JSON.stringify({
            friday_date: resolvedAccountingFriday,
            ...(resolvedDeliveryDate ? { delivery_date: resolvedDeliveryDate } : {}),
            order_type: orderType,
            special_event_label: orderType === 'special' ? specialEventLabel.trim() : null,
            price_tier: effectivePriceTier,
            user_id: resolvedUserId,
            ...(resolvedUserId ? { payer_id: resolvedUserId, payer_name: cleanName } : {}),
            recipient_name: finalRecipientName,
            discount_percent: orderType === 'charity' ? 0 : Math.max(0, Math.min(100, Number(discountPercent) || 0)),
            fixed_discount: orderType === 'charity' ? 0 : Math.max(0, Number(fixedDiscount) || 0),
            credit_discount: orderType === 'charity' ? 0 : Math.max(0, Number(fixedDiscount) || 0),
            paid_amount: resolvedPaidAmt,
            payment_method: apiMethod,
            ...(paymentProofImage ? { payment_proof_image: paymentProofImage } : {}),
            ...(paymentRef.trim() ? { payment_reference: paymentRef.trim() } : {}),
            included_in_stall_closing: includedInClosing,
            stall_closing_date: includedInClosing ? (stallClosingDate || orderFridayDate) : null,
            notes: combinedNotes,
            items,
          }),
        });
        savedOrderId = res.id;
      }

      if (orderType !== 'charity' && payOption !== 'unpaid' && savedOrderId) {
        saveOrderPaymentMeta(savedOrderId, {
          methodLabel: PAY_META_LABELS[payOption],
          paidTime: getCurrentHHMM(),
        });
      }

      // סנכרון מיידי לענן Supabase
      void pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true });
      triggerRefresh();
      onOrderSaved?.();

      const nextCount = sessionCount + 1;
      setSessionCount(nextCount);
      setSavedToast(
        editOrder
          ? `✓ עודכנה הזמנה #${savedOrderId} עבור ${cleanName}`
          : `✓ נשמרה הזמנה #${savedOrderId} עבור ${cleanName}`
      );

      if (!editOrder && keepOpenForNext) {
        resetFormForNext();
      } else {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת ההזמנה');
    } finally {
      setSaving(false);
    }
  };

  const submitOrder = async (keepOpenForNext: boolean) => {
    const activeFriday = getActiveWeekRange().fridayDate;
    if (editOrder && editOrder.friday_date && editOrder.friday_date < activeFriday) {
      setConfirmPastEditOpen(true);
      return;
    }
    await executeSubmitOrder(keepOpenForNext);
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
      <div className="w-full max-w-2xl bg-[#FAF6F0] rounded-3xl border border-[#E8D5BE] shadow-lg overflow-hidden my-auto max-h-[94vh] flex flex-col">
        {/* כותרת עליונה קומפקטית ב-2 שורות נקיות (✕ למעלה, שמירה למטה — ללא חפיפות במובייל) */}
        <div className="bg-[#231A14] text-white px-4 py-3 space-y-2.5 shrink-0">
          {/* שורה 1: כותרת + מונה + כפתור ✕ בלבד */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <div className="w-7 h-7 rounded-xl bg-[#C85A17] flex items-center justify-center shrink-0">
                <Zap className="w-4 h-4 text-white" />
              </div>
              <h2 className="font-serif text-base sm:text-lg font-bold leading-tight truncate">
                {editOrder ? `עריכת הזמנה #${editOrder.id}` : 'הזמנה חדשה'}
              </h2>
              {!editOrder && sessionCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-white/15 text-amber-200 text-[11px] font-extrabold tabular-nums whitespace-nowrap shrink-0">
                  הוזנו: {sessionCount}
                </span>
              )}
            </div>
            <button
              type="button"
              onClick={onClose}
              aria-label="סגור"
              className="w-8 h-8 rounded-xl bg-white/10 hover:bg-white/20 text-white flex items-center justify-center shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* שורה 2: בורר שישי + קיצורי תאריך חד-שורתיים ללא שבירה */}
          <div className="flex items-center gap-1.5 overflow-x-auto flex-nowrap pb-0.5">
            <div className="text-slate-900 shrink-0">
              <FridaySelector
                value={orderFridayDate}
                onChange={setOrderFridayDate}
                label="שישי:"
              />
            </div>
            {(() => {
              const baseFri = getActiveWeekRange().fridayDate;
              const prev1 = addDaysToIso(baseFri, -7);
              const prev2 = addDaysToIso(baseFri, -14);
              return (
                <>
                  <button
                    type="button"
                    onClick={() => setOrderFridayDate(prev1)}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold whitespace-nowrap shrink-0 ${
                      orderFridayDate === prev1
                        ? 'bg-amber-400 text-slate-950'
                        : 'bg-white/10 text-stone-200 hover:bg-white/20'
                    }`}
                  >
                    שישי קודם ({formatShortFriday(prev1)})
                  </button>
                  <button
                    type="button"
                    onClick={() => setOrderFridayDate(prev2)}
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold whitespace-nowrap shrink-0 ${
                      orderFridayDate === prev2
                        ? 'bg-amber-400 text-slate-950'
                        : 'bg-white/10 text-stone-200 hover:bg-white/20'
                    }`}
                  >
                    לפני שבועיים ({formatShortFriday(prev2)})
                  </button>
                </>
              );
            })()}
          </div>
        </div>

        {/* גוף הטופס */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1">
          {savedToast && (
            <div className="px-3.5 py-2.5 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-900 text-xs font-extrabold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{savedToast}</span>
            </div>
          )}

          {error && (
            <div className="px-3.5 py-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
              {error}
            </div>
          )}

          {/* בורר מצב: טופס הזמנה מאוחד / פענוח וואטסאפ */}
          {!editOrder && (
            <div className="grid grid-cols-2 gap-1.5 bg-white p-1 rounded-2xl border border-[#E8D5BE]">
              <button
                type="button"
                onClick={() => setEntryMode('form')}
                className={`py-2 px-3 rounded-xl text-xs font-extrabold transition-colors ${
                  entryMode === 'form' ? 'bg-[#C85A17] text-white' : 'text-slate-600 hover:bg-[#FAF6F0]'
                }`}
              >
                טופס הזמנה מלא
              </button>
              <button
                type="button"
                onClick={() => setEntryMode('whatsapp')}
                className={`py-2 px-3 rounded-xl text-xs font-extrabold inline-flex items-center justify-center gap-1.5 transition-colors ${
                  entryMode === 'whatsapp' ? 'bg-[#25D366] text-white' : 'text-slate-700 hover:bg-[#FAF6F0]'
                }`}
              >
                <MessageSquareText className="w-3.5 h-3.5" />
                <span>פענוח הודעת וואטסאפ</span>
              </button>
            </div>
          )}

          {entryMode === 'whatsapp' && !editOrder ? (
            <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3">
              <WhatsAppOrderParser
                fridayDate={fridayDate}
                products={products}
                users={users}
                compact
                onUserCreated={(newUser) => setUsers((prev) => [...prev, newUser])}
                onOrderCreated={async () => {
                  triggerRefresh();
                  onOrderSaved?.();
                  setSessionCount((c) => c + 1);
                  setSavedToast('✓ ההזמנה מוואטסאפ נשמרה בהצלחה');
                }}
              />
            </div>
          ) : (
          <>
          {/* סרגל טאבים מודולרי (ללא גלילה ארוכה) */}
          <div className="flex items-center gap-1 bg-white p-1 rounded-2xl border border-[#E8D5BE] flex-nowrap overflow-x-auto">
            {(
              [
                ['products', 'מוצרים'],
                ['date_status', 'תאריך וסטטוס'],
                ['pricing', 'תמחור וסבסוד'],
                ['recurring', 'מתחדשת / אגד'],
                ['payment', 'תשלום'],
              ] as const
            ).map(([tabKey, tabLabel]) => (
              <button
                key={tabKey}
                type="button"
                onClick={() => setActiveTab(tabKey)}
                className={`px-2.5 py-1.5 rounded-xl text-[11px] font-extrabold whitespace-nowrap shrink-0 transition-colors ${
                  activeTab === tabKey
                    ? 'bg-[#1E242B] text-white shadow-sm'
                    : 'text-slate-600 hover:bg-[#FAF6F0]'
                }`}
              >
                {tabLabel}
              </button>
            ))}
          </div>

          {/* 1. סוג הזמנה + תאריך/תמחור */}
          <div className={`space-y-2 ${activeTab === 'pricing' || activeTab === 'date_status' || activeTab === 'recurring' ? '' : 'hidden'}`}>
            <div className={`grid grid-cols-3 gap-1.5 bg-white p-1.5 rounded-2xl border border-[#E8D5BE] ${activeTab === 'pricing' ? '' : 'hidden'}`}>
              {(
                [
                  ['customer', 'לקוח פרטי'],
                  ['supplier', 'לקוח גדול / ספק'],
                  ['special', 'מכירה מיוחדת'],
                ] as Array<[OrderType, string]>
              ).map(([typeKey, label]) => (
                <button
                  key={typeKey}
                  type="button"
                  onClick={() => {
                    setOrderType(typeKey);
                  }}
                  className={`py-2 px-2 rounded-xl text-xs font-extrabold transition-colors inline-flex items-center justify-center gap-1 ${
                    orderType === typeKey
                      ? typeKey === 'special'
                        ? 'bg-indigo-700 text-white'
                        : 'bg-[#2B1B12] text-amber-50'
                      : 'text-slate-600 hover:bg-[#FAF6F0]'
                  }`}
                >
                  {typeKey === 'special' && <Sparkles className="w-3.5 h-3.5" />}
                  <span>{label}</span>
                </button>
              ))}
            </div>

            {/* אפשרות אספקה באמצע שבוע — משייכת אוטומטית לשישי החשבונאי הקרוב */}
            <div className={`px-3 py-2 rounded-xl bg-white border border-[#E8D5BE] space-y-1.5 ${activeTab === 'date_status' ? '' : 'hidden'}`}>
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
                <span>אספקה באמצע שבוע</span>
              </label>
              {midweekDeliveryEnabled && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  <input
                    type="date"
                    dir="ltr"
                    value={deliveryDate}
                    onChange={(e) => {
                      const v = e.target.value;
                      setDeliveryDate(v);
                      if (v) setOrderFridayDate(resolveAccountingFriday(v));
                    }}
                    className="px-2.5 py-1.5 rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold tabular-nums"
                  />
                  {deliveryDate && (
                    <span className="text-[11px] font-extrabold text-amber-900 bg-amber-50 border border-amber-200 px-2 py-1 rounded-lg">
                      משויך לחישוב של: {formatFridayLabel(resolveAccountingFriday(deliveryDate))}
                    </span>
                  )}
                </div>
              )}
            </div>

            {orderType !== 'charity' && (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-3 py-2 rounded-xl bg-white border border-[#E8D5BE] text-xs">
                <span className="font-bold text-slate-600">תמחור להזמנה:</span>
                <div className="grid grid-cols-3 gap-1">
                  {(['regular', 'cost', 'custom'] as const).map((pm) => (
                    <button
                      key={pm}
                      type="button"
                      onClick={() => {
                        pricingTouchedRef.current = true;
                        setPricingMode(pm);
                      }}
                      className={`px-2 py-1 rounded-lg text-[11px] font-extrabold transition-colors ${
                        pricingMode === pm
                          ? 'bg-[#1E242B] text-white'
                          : 'bg-[#FAF6F0] text-slate-700 hover:bg-[#F1E6D8]'
                      }`}
                    >
                      {PRICING_MODE_LABELS[pm]}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {selectedUser && !editOrder && (
              <div className="px-3 py-2 rounded-xl bg-white border border-[#E8D5BE] space-y-1">
                <label className="block text-[11px] font-bold text-slate-600">
                  שם מקבל / כותרת מארז (אופציונלי — למשל ״שרפי 1 - מעין״; החיוב נכנס לכרטסת {selectedUser.name}):
                </label>
                <input
                  type="text"
                  value={recipientOverride}
                  onChange={(e) => setRecipientOverride(e.target.value)}
                  placeholder={selectedUser.name}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold"
                />
              </div>
            )}

            {orderType === 'customer' && pricingMode === 'regular' && (
              <div className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-xl bg-white border border-[#E8D5BE] text-xs">
                <span className="font-bold text-slate-600">מחירון להזמנה:</span>
                <div className="inline-flex p-0.5 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE]">
                  <button
                    type="button"
                    onClick={() => setCustomerPriceTier('preorder_price')}
                    className={`px-2.5 py-1 rounded-md font-extrabold ${
                      customerPriceTier === 'preorder_price' ? 'bg-teal-700 text-white' : 'text-slate-600'
                    }`}
                  >
                    הזמנה מוקדמת
                  </button>
                  <button
                    type="button"
                    onClick={() => setCustomerPriceTier('customer_price')}
                    className={`px-2.5 py-1 rounded-md font-extrabold ${
                      customerPriceTier === 'customer_price' ? 'bg-emerald-700 text-white' : 'text-slate-600'
                    }`}
                  >
                    מחיר דוכן
                  </button>
                </div>
              </div>
            )}

            {orderType === 'special' && (
              <div className="p-2.5 rounded-2xl bg-indigo-50 border border-indigo-200 space-y-1.5">
                <div className="flex flex-wrap items-center gap-1">
                  {SPECIAL_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setSpecialEventLabel(preset)}
                      className={`px-2 py-0.5 rounded-lg text-[11px] font-bold border ${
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
                  placeholder="סוג אירוע (בית כנסת / שבת חתן / קידוש)..."
                  className="w-full px-3 py-1.5 rounded-xl border border-indigo-200 bg-white text-xs font-bold"
                />
              </div>
            )}
          </div>

          {/* 2. בחירת לקוח / שם וטלפון עם Auto-complete */}
          <div className={`grid grid-cols-1 sm:grid-cols-2 gap-2.5 ${activeTab === 'products' ? '' : 'hidden'}`}>
            <div className="relative">
              <label className="block text-xs font-bold text-slate-700 mb-1">
                שם לקוח / חיפוש מהיר *
              </label>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  ref={nameInputRef}
                  type="text"
                  value={customerInput}
                  onChange={(e) => {
                    setCustomerInput(e.target.value);
                    setSelectedUser(null);
                    setShowSuggestions(true);
                  }}
                  onFocus={() => setShowSuggestions(true)}
                  placeholder="הקלד שם או 4 ספרות טלפון..."
                  className="w-full pr-9 pl-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-white text-sm font-bold focus:border-[#C85A17] focus:outline-none"
                />
              </div>

              {selectedUser && (
                <div className="mt-1 flex items-center justify-between px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] font-bold text-emerald-800">
                  <span>נבחר: {selectedUser.name}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedUser(null);
                      setCustomerInput('');
                      setPhoneInput('');
                      nameInputRef.current?.focus();
                    }}
                    className="text-emerald-700 hover:underline"
                  >
                    שנה
                  </button>
                </div>
              )}

              {selectedUser && !editOrder && (
                <button
                  type="button"
                  disabled={pullingPrev}
                  onClick={() => void handlePullPreviousOrder()}
                  className="mt-1 w-full px-2.5 py-1.5 rounded-lg bg-sky-50 border border-sky-200 text-[11px] font-extrabold text-sky-800 hover:bg-sky-100 disabled:opacity-60"
                >
                  {pullingPrev ? 'מושך נתונים...' : 'האם למשוך נתונים מההזמנה הקודמת?'}
                </button>
              )}

              {showSuggestions && suggestions.length > 0 && (
                <div className="absolute z-20 mt-1 w-full bg-white rounded-xl border border-[#E8D5BE] shadow-md divide-y divide-[#F3E9DC] max-h-48 overflow-y-auto">
                  {suggestions.map((u) => (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => {
                        setSelectedUser(u);
                        if (prevPayerIdRef.current !== u.id) {
                          prevPayerIdRef.current = u.id;
                          if (!pricingTouchedRef.current) {
                            setPricingMode(u.default_pricing_mode || 'regular');
                          }
                        }
                        setCustomerInput(u.name);
                        setPhoneInput(u.phone || '');
                        setDiscountPercent(String(u.discount_percent ?? 0));
                        setFixedDiscount(String(u.fixed_discount ?? 0));
                        setShowSuggestions(false);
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
              <label className="block text-xs font-bold text-slate-700 mb-1">
                טלפון (אופציונלי)
              </label>
              <div className="relative">
                <Phone className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  type="tel"
                  inputMode="tel"
                  dir="ltr"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  placeholder="050-0000000"
                  className="w-full pr-9 pl-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-white text-sm font-bold text-left tabular-nums focus:border-[#C85A17] focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* 3. רשימת מוצרי המחירון עם + / - והקלדת כמות ישירה */}
          <div className={activeTab === 'products' ? '' : 'hidden'}>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-extrabold text-slate-700">מוצרים וכמויות</label>
              <span className="text-xs font-bold text-slate-500 tabular-nums">
                {totals.units} יחידות נבחרו
              </span>
            </div>

            {loading ? (
              <div className="bg-white rounded-2xl p-6 text-center text-xs text-slate-400 border border-[#E8D5BE]">
                טוען מוצרים...
              </div>
            ) : (
              <div className="bg-white rounded-2xl border border-[#E8D5BE] divide-y divide-[#F3E9DC] max-h-60 overflow-y-auto">
                {products.map((p) => {
                  const q = quantities[p.id] || 0;
                  const listPrice = getListPrice(p);
                  const unitPrice = getUnitPrice(p);
                  const hasOv =
                    itemPriceOverrides[p.id] !== undefined &&
                    itemPriceOverrides[p.id].trim() !== '' &&
                    Math.abs(unitPrice - listPrice) > 0.005;
                  const spHist = orderType === 'special' && q > 0 ? specialHistoryByProduct[p.id] : undefined;
                  return (
                    <div
                      key={p.id}
                      className={`px-3 py-2 space-y-1.5 ${
                        q > 0 ? 'bg-[#FFF7ED]/70' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="font-bold text-sm text-slate-900 truncate">{p.name}</div>
                          <div className="text-[11px] text-slate-500 tabular-nums flex items-center gap-1.5">
                            {orderType === 'charity' ? (
                              <span>עלות {formatILS(p.cost_price)}</span>
                            ) : (
                              <>
                                <span className={hasOv ? 'line-through text-slate-400' : ''}>
                                  {formatILS(listPrice)}
                                </span>
                                {hasOv && (
                                  <span className="font-extrabold text-[#C85A17]">
                                    {formatILS(unitPrice)}
                                  </span>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              setQuantities((prev) => ({
                                ...prev,
                                [p.id]: Math.max(0, (prev[p.id] || 0) - 1),
                              }))
                            }
                            className="w-8 h-8 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center active:scale-95"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <input
                            type="number"
                            min="0"
                            inputMode="numeric"
                            dir="ltr"
                            value={q === 0 ? '' : q}
                            placeholder="0"
                            onChange={(e) => {
                              const val = Math.max(0, Math.floor(Number(e.target.value) || 0));
                              setQuantities((prev) => ({ ...prev, [p.id]: val }));
                            }}
                            className="w-12 h-8 rounded-lg border border-[#E8D5BE] bg-white text-center font-extrabold text-sm tabular-nums focus:border-[#C85A17] focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setQuantities((prev) => ({
                                ...prev,
                                [p.id]: (prev[p.id] || 0) + 1,
                              }))
                            }
                            className="w-8 h-8 rounded-lg bg-[#C85A17] text-white flex items-center justify-center active:scale-95"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {/* סבסוד דינמי ברמת ההזמנה בלבד — מוצג רק כשהזמנה מסומנת כמסובסדת */}
                      {q > 0 && orderType === 'charity' && (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-purple-200 bg-purple-50/60 -mx-3 px-3 py-1.5 text-[11px]">
                          <div className="flex items-center gap-1.5">
                            <span className="font-extrabold text-purple-900">גובה סבסוד ליח׳ (₪):</span>
                            <input
                              type="number"
                              min="0"
                              step="0.5"
                              dir="ltr"
                              value={itemSubsidyOverrides[p.id] ?? String(p.cost_price)}
                              onChange={(e) =>
                                setItemSubsidyOverrides((prev) => ({ ...prev, [p.id]: e.target.value }))
                              }
                              className="w-16 px-1.5 py-0.5 rounded-lg border border-purple-300 bg-white text-left font-extrabold tabular-nums text-purple-950"
                            />
                          </div>
                          <span className="font-extrabold text-purple-900 tabular-nums">
                            סבסוד שורה: {formatILS(q * getItemSubsidyPerUnit(p))}
                          </span>
                        </div>
                      )}

                      {q > 0 && orderType !== 'charity' && (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#E8D5BE]/60 text-[11px]">
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold text-slate-600">מחיר ליח׳ (₪):</span>
                            <input
                              type="number"
                              min="0"
                              step="0.5"
                              dir="ltr"
                              value={itemPriceOverrides[p.id] ?? String(listPrice)}
                              onChange={(e) =>
                                setItemPriceOverrides((prev) => ({ ...prev, [p.id]: e.target.value }))
                              }
                              className="w-16 px-1.5 py-0.5 rounded-lg border border-[#E8D5BE] bg-white text-left font-extrabold tabular-nums"
                            />
                            {hasOv && (
                              <button
                                type="button"
                                onClick={() =>
                                  setItemPriceOverrides((prev) => {
                                    const next = { ...prev };
                                    delete next[p.id];
                                    return next;
                                  })
                                }
                                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-100 hover:bg-slate-200 text-slate-700 font-bold"
                                title="החזר למחיר מחירון"
                              >
                                <RotateCcw className="w-2.5 h-2.5" />
                                <span>למחירון</span>
                              </button>
                            )}
                          </div>
                          <span className="font-extrabold text-slate-700 tabular-nums">
                            {formatILS(q * unitPrice)}
                          </span>
                        </div>
                      )}

                      {spHist && spHist.matches.length > 0 && (() => {
                        const recPrice = spHist.recommended_unit_price;
                        const isApplied =
                          recPrice !== null && Math.abs(unitPrice - recPrice) <= 0.005;
                        return (
                        <div className="p-2 rounded-xl bg-indigo-50 border border-indigo-200 text-[11px] space-y-1">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="inline-flex items-center gap-1 font-extrabold text-indigo-950">
                              <History className="w-3 h-3 text-indigo-700" />
                              <span>
                                הצעה מהיסטוריית מכירות מיוחדות:{' '}
                                {recPrice !== null ? `${formatILS(recPrice)}/יח׳` : ''}
                              </span>
                            </span>
                            {recPrice !== null && (
                              <button
                                type="button"
                                disabled={isApplied}
                                onClick={() =>
                                  setItemPriceOverrides((prev) => ({
                                    ...prev,
                                    [p.id]: String(recPrice),
                                  }))
                                }
                                className={`px-2.5 py-0.5 rounded-lg font-extrabold transition-colors ${
                                  isApplied
                                    ? 'bg-emerald-600 text-white cursor-default'
                                    : 'bg-indigo-700 hover:bg-indigo-800 text-white'
                                }`}
                              >
                                {isApplied ? 'מוחל ✓' : 'החל'}
                              </button>
                            )}
                          </div>
                          {spHist.matches[0] && (
                            <div className="text-[10px] text-indigo-900/80 tabular-nums">
                              לדוגמה: {spHist.matches[0].event_label} · {spHist.matches[0].recipient_name} (
                              {formatHebrewDate(spHist.matches[0].friday_date)}) — {spHist.matches[0].quantity} יח׳ ב-
                              {formatILS(spHist.matches[0].unit_price)}/יח׳
                            </div>
                          )}
                        </div>
                        );
                      })()}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 3.5 הנחת מנהל (מחוץ למחירון הכללי) */}
          {orderType !== 'charity' && activeTab === 'pricing' && (
            <div className="bg-amber-50/70 rounded-2xl border border-amber-200 p-3 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-extrabold text-amber-950">הנחת מנהל (מחוץ למחירון הכללי)</span>
                {totals.totalDiscount > 0 && (
                  <span className="font-extrabold text-emerald-800 tabular-nums">
                    -{formatILS(totals.totalDiscount)}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-amber-950 mb-1">הנחה באחוזים (%)</label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.5"
                    dir="ltr"
                    value={discountPercent}
                    onChange={(e) => setDiscountPercent(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-xl border border-amber-300 bg-white text-left text-xs font-extrabold tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-amber-950 mb-1">הנחה בסכום קבוע (₪)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    dir="ltr"
                    value={fixedDiscount}
                    onChange={(e) => setFixedDiscount(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-xl border border-amber-300 bg-white text-left text-xs font-extrabold tabular-nums"
                  />
                </div>
              </div>
            </div>
          )}

          {/* 4. סטטוס תשלום + כפתור "לא שולם" שנועל אוטומטית את שדות התשלום */}
          {orderType !== 'charity' && activeTab === 'payment' && (
            <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold text-slate-700">סטטוס תשלום</span>
                <div className="inline-flex p-0.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-xs font-extrabold">
                  <button
                    type="button"
                    onClick={() => {
                      setPayOption('unpaid');
                      setCustomPaidAmount('');
                    }}
                    className={`px-3.5 py-1 rounded-lg transition-colors ${
                      payOption === 'unpaid'
                        ? 'bg-slate-800 text-white'
                        : 'text-slate-600 hover:bg-white'
                    }`}
                  >
                    לא שולם
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (payOption === 'unpaid') setPayOption('cash');
                      if (!customPaidAmount && totals.amount > 0) {
                        setCustomPaidAmount(String(totals.amount));
                      }
                    }}
                    className={`px-3.5 py-1 rounded-lg transition-colors ${
                      payOption !== 'unpaid'
                        ? 'bg-emerald-700 text-white'
                        : 'text-slate-600 hover:bg-white'
                    }`}
                  >
                    שולם / חלקי
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                <div className="sm:col-span-8 grid grid-cols-4 gap-1.5">
                  {PAY_OPTIONS.filter((opt) => opt.key !== 'unpaid').map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      disabled={payOption === 'unpaid'}
                      onClick={() => setPayOption(opt.key)}
                      className={`py-2 px-1.5 rounded-xl border text-xs font-extrabold transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                        payOption === opt.key
                          ? 'bg-emerald-700 text-white border-emerald-700'
                          : 'bg-[#FDFBF7] text-slate-700 border-[#E8D5BE] hover:bg-[#FAF6F0]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <div className="sm:col-span-4">
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    dir="ltr"
                    disabled={payOption === 'unpaid'}
                    value={payOption === 'unpaid' ? '0' : customPaidAmount || (totals.amount > 0 ? String(totals.amount) : '')}
                    onChange={(e) => setCustomPaidAmount(e.target.value)}
                    placeholder="סכום ששולם (₪)"
                    className="w-full h-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed text-left text-xs font-extrabold tabular-nums"
                  />
                </div>
              </div>
            </div>
          )}

            {activeTab === 'payment' && isDigitalPaymentMethod(payOption) && (
              <PaymentProofUpload
                compact
                proofImage={paymentProofImage}
                onChangeProofImage={(img) => {
                  setPaymentProofImage(img);
                  setJustSaved(false);
                }}
                reference={paymentRef}
                onChangeReference={(r) => {
                  setPaymentRef(r);
                  setJustSaved(false);
                }}
              />
            )}

            {activeTab === 'payment' && payOption !== 'unpaid' && (
              <StallClosingToggle
                checked={includedInClosing}
                onChangeChecked={(next) => {
                  setIncludedInClosing(next);
                  setJustSaved(false);
                }}
                closingDate={stallClosingDate}
                onChangeClosingDate={(dt) => {
                  setStallClosingDate(dt);
                  setJustSaved(false);
                }}
                defaultFridayDate={orderFridayDate}
              />
            )}

          {/* תובנות שולי רווח במכירות מיוחדות */}
          {orderType === 'special' && activeTab === 'pricing' && totals.units > 0 && (
            <div className="p-3 rounded-2xl bg-indigo-50/80 border border-indigo-200 space-y-1.5 text-xs tabular-nums">
              <div className="flex items-center gap-1.5 font-extrabold text-indigo-950">
                <TrendingUp className="w-3.5 h-3.5 text-indigo-700" />
                <span>תובנות שולי רווח למכירה המיוחדת</span>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div className="p-2 rounded-xl bg-white border border-indigo-100">
                  <div className="text-[10px] font-bold text-slate-500">מכירה</div>
                  <div className="font-extrabold text-slate-900">{formatILS(totals.amount)}</div>
                </div>
                <div className="p-2 rounded-xl bg-white border border-indigo-100">
                  <div className="text-[10px] font-bold text-slate-500">עלות ייצור</div>
                  <div className="font-extrabold text-slate-700">{formatILS(totals.cost)}</div>
                </div>
                <div className="p-2 rounded-xl bg-white border border-indigo-100">
                  <div className="text-[10px] font-bold text-slate-500">רווח (%)</div>
                  <div
                    className={`font-extrabold ${
                      totals.profit >= 0 ? 'text-emerald-700' : 'text-red-700'
                    }`}
                  >
                    {formatILS(totals.profit)} ({totals.profitMarginPct}%)
                  </div>
                </div>
              </div>
            </div>
          )}

          <div className={activeTab === 'date_status' || activeTab === 'products' ? '' : 'hidden'}>
            <input
              type="text"
              value={notes}
              onChange={(e) => {
                setNotes(e.target.value);
                setJustSaved(false);
              }}
              placeholder="הערה להזמנה (אופציונלי)"
              className="w-full px-3.5 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs font-semibold focus:border-[#C85A17] focus:outline-none"
            />
          </div>
          </>
          )}
        </div>

        {/* פוטר פעולות קבוע */}
        {entryMode === 'form' && (
        <div className="bg-white border-t border-[#E8D5BE] px-4 sm:px-5 py-3.5 space-y-2.5 shrink-0">
          <div className="flex items-center justify-between text-sm font-extrabold tabular-nums">
            <span className="text-slate-600">
              {orderType === 'charity' ? 'סה״כ גובה הסבסוד להזמנה:' : 'סה״כ לתשלום:'}
            </span>
            <span className={orderType === 'charity' ? 'text-xl text-purple-800' : 'text-xl text-[#C85A17]'}>
              {orderType === 'charity' ? formatILS(totals.totalSubsidy) : formatILS(totals.amount)}
            </span>
          </div>

          {editOrder ? (
            <SaveButton
              type="button"
              saving={saving}
              saved={justSaved}
              disabled={totals.units === 0}
              onClick={async () => {
                await submitOrder(false);
                setJustSaved(true);
              }}
              label="שמור"
              className="w-full min-h-[46px]"
            />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <button
                type="button"
                disabled={saving || totals.units === 0}
                onClick={() => void submitOrder(true)}
                className="sm:col-span-8 min-h-[46px] px-4 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-50 text-white font-extrabold text-sm flex items-center justify-center gap-2 transition-colors"
              >
                <span>{saving ? 'שומר...' : 'שמור ועבור להזמנה הבאה'}</span>
                <ArrowLeft className="w-4 h-4 shrink-0" />
              </button>
              <button
                type="button"
                disabled={saving || totals.units === 0}
                onClick={() => void submitOrder(false)}
                className="sm:col-span-4 min-h-[46px] px-4 rounded-xl bg-[#2B1B12] hover:bg-[#3e291d] disabled:opacity-50 text-amber-50 font-extrabold text-xs transition-colors"
              >
                שמור וסיים
              </button>
            </div>
          )}
        </div>
        )}
      </div>

      <SensitiveEditConfirmModal
        open={confirmPastEditOpen}
        title="אזהרה: עריכת הזמנה משישי קודם"
        description={`הזמנה #${editOrder?.id ?? ''} שייכת לתאריך קודם (${editOrder?.friday_date || ''}). שינוי בהזמנה היסטורית משפיע על הדוחות והיתרות ויישמר בהיסטוריית השינויים.`}
        previousValueLabel={editOrder ? formatILS(editOrder.total_amount) : undefined}
        newValueLabel={formatILS(totals.amount)}
        confirmLabel="אשר ועדכן הזמנה"
        onCancel={() => setConfirmPastEditOpen(false)}
        onConfirm={async (reason) => {
          setConfirmPastEditOpen(false);
          await executeSubmitOrder(false, reason);
        }}
      />
    </div>
  );
}
