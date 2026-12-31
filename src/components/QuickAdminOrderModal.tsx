import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Zap,
  X,
  Plus,
  Minus,
  Check,
  CheckCircle2,
  Search,
  Phone,
  ArrowLeft,
  Sparkles,
  History,
  RotateCcw,
  MessageSquareText,
  MessageCircle,
  Pencil,
  Trash2,
  TrendingUp,
  UserPlus,
  Users,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatFridayLabel, formatHebrewDate, formatILS, formatShortFriday, getActiveWeekRange } from '../lib/format';
import { addDaysToIso, PRICING_MODE_LABELS } from '../lib/payerRecurring';
import { computeUserLedger, resolveAccountingFriday } from '../lib/accountingEngine';
import { resolveOrderPaymentDisplay } from '../lib/orderPaymentDisplay';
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
import { ProductMenuCards } from './ProductMenuCards';
import { notifyOrderSaved } from './OrderSavedToast';
import type { AdminProduct, DefaultPricingMode, Order, OrderType, PaymentMethod, SpecialSaleHistorySuggestion, Transaction, User } from '../types';

type QuickOrderTab = 'products' | 'date_status' | 'pricing' | 'recurring' | 'payment';

function formatCompactILS(amount: number): string {
  const num = Number(amount) || 0;
  if (Math.abs(num - Math.round(num)) < 0.005) {
    return `₪${Math.round(num).toLocaleString('he-IL')}`;
  }
  return formatILS(num);
}

const SPECIAL_PRESETS = ['בית כנסת', 'שבת חתן', 'קידוש / אזכרה', 'אירוע משפחתי'];
const ADMIN_ORDER_DRAFT_KEY = 'fsm_admin_order_draft_v1';

interface AdminOrderDraft {
  customerInput: string;
  phoneInput: string;
  orderType: OrderType;
  orderFridayDate: string;
  quantities: Record<number, number>;
  itemPriceOverrides: Record<number, string>;
  notes: string;
  discountPercent: string;
  fixedDiscount: string;
  savedAt: string;
}

interface QuickAdminOrderModalProps {
  open: boolean;
  onClose: () => void;
  onOrderSaved?: () => void;
  editOrder?: Order | null;
  duplicateFromOrder?: Order | null;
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
  duplicateFromOrder = null,
  initialOrderType = 'customer',
  initialCustomer = null,
}: QuickAdminOrderModalProps) {
  const { fridayDate, triggerRefresh } = useFriday();
  const { user: currentUser } = useAuth();
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [editOrderTransactions, setEditOrderTransactions] = useState<Transaction[]>([]);
  const [pendingApproveAmounts, setPendingApproveAmounts] = useState<Record<number, string>>({});
  const [pendingActionBusyId, setPendingActionBusyId] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [entryMode, setEntryMode] = useState<'form' | 'whatsapp'>('form');
  const [modalStep, setModalStep] = useState<1 | 2>(1);
  const [activeTab, setActiveTab] = useState<QuickOrderTab>('products');
  const [justSaved, setJustSaved] = useState(false);
  const [paymentProofImage, setPaymentProofImage] = useState<string | null>(null);
  const [paymentRef, setPaymentRef] = useState('');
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
  const [isPhoneFromSelectedCustomer, setIsPhoneFromSelectedCustomer] = useState(false);
  const [explicitNewCustomer, setExplicitNewCustomer] = useState(false);
  const [selectedUser, setSelectedUser] = useState<User | null>(null);
  const [selectedUserCreditSurplus, setSelectedUserCreditSurplus] = useState<number>(0);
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
  const [pickerQuickQtyProductId, setPickerQuickQtyProductId] = useState<number | null>(null);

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
      let restoredDraft: AdminOrderDraft | null = null;
      try {
        const raw = localStorage.getItem(ADMIN_ORDER_DRAFT_KEY);
        if (raw) restoredDraft = JSON.parse(raw) as AdminOrderDraft;
      } catch {
        restoredDraft = null;
      }
      if (restoredDraft && (restoredDraft.customerInput || Object.keys(restoredDraft.quantities || {}).length > 0)) {
        setOrderType(restoredDraft.orderType || initialOrderType);
        setOrderFridayDate(restoredDraft.orderFridayDate || fridayDate);
        setPricingMode('regular');
        setRecipientOverride('');
        setSpecialEventLabel('בית כנסת');
        setCustomerInput(restoredDraft.customerInput || '');
        setPhoneInput(restoredDraft.phoneInput || '');
        setSelectedUser(null);
        setQuantities(restoredDraft.quantities || {});
        setItemPriceOverrides(restoredDraft.itemPriceOverrides || {});
        setItemSubsidyOverrides({});
        setDiscountPercent(restoredDraft.discountPercent || '0');
        setFixedDiscount(restoredDraft.fixedDiscount || '0');
        setPayOption('unpaid');
        setCustomPaidAmount('');
        setNotes(restoredDraft.notes || '');
        setSavedToast('✓ שוחזרה טיוטה שמורה — לחץ "סיים" ליצירת הזמנה פעילה');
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

  useEffect(() => {
    if (!open || !editOrder) {
      setEditOrderTransactions([]);
      return;
    }
    let active = true;
    apiFetch<{ transactions: Transaction[] }>('/api/finance/transactions')
      .then((res) => {
        if (active) setEditOrderTransactions(res.transactions || []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open, editOrder]);

  useEffect(() => {
    if (!open || editOrder || !duplicateFromOrder) return;
    const qMap: Record<number, number> = {};
    for (const it of duplicateFromOrder.items || []) {
      qMap[it.product_id] = (qMap[it.product_id] || 0) + it.quantity;
    }
    setQuantities(qMap);
    if (duplicateFromOrder.recipient_name) setCustomerInput(duplicateFromOrder.recipient_name);
    if (duplicateFromOrder.notes) setNotes(duplicateFromOrder.notes);
  }, [open, editOrder, duplicateFromOrder]);

  const editPaymentDisplay = useMemo(
    () =>
      editOrder
        ? resolveOrderPaymentDisplay({
            order: editOrder,
            transactions: editOrderTransactions,
          })
        : null,
    [editOrder, editOrderTransactions]
  );

  const editPendingTxs = useMemo(() => {
    if (!editOrder) return [];
    return editOrderTransactions.filter(
      (t) =>
        t.type === 'income' &&
        String(t.status || '').toLowerCase() === 'pending' &&
        (Number(t.order_id) === Number(editOrder.id) ||
          (t.order_id == null && String(t.notes || '').includes(`#${editOrder.id}`)))
    );
  }, [editOrder, editOrderTransactions]);

  const handleApprovePendingTx = async (tx: Transaction) => {
    const raw = pendingApproveAmounts[tx.id];
    const amt = raw !== undefined && raw.trim() !== '' ? Number(raw) : Number(tx.amount);
    if (!Number.isFinite(amt) || amt <= 0) return;
    setPendingActionBusyId(tx.id);
    try {
      await apiFetch(`/api/transactions/${tx.id}/approve`, {
        method: 'POST',
        body: JSON.stringify({ approved_amount: amt }),
      });
      const res = await apiFetch<{ transactions: Transaction[] }>('/api/finance/transactions');
      setEditOrderTransactions(res.transactions || []);
      triggerRefresh();
      onOrderSaved?.();
      setSavedToast(`✓ אושר תשלום ${formatILS(amt)} ונרשם בכרטסת`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה באישור התשלום');
    } finally {
      setPendingActionBusyId(null);
    }
  };

  const handleRejectPendingTx = async (tx: Transaction) => {
    setPendingActionBusyId(tx.id);
    try {
      await apiFetch(`/api/transactions/${tx.id}/reject`, { method: 'POST' });
      const res = await apiFetch<{ transactions: Transaction[] }>('/api/finance/transactions');
      setEditOrderTransactions(res.transactions || []);
      triggerRefresh();
      onOrderSaved?.();
      setSavedToast('✓ דיווח התשלום נמחק ללא נגיעה בכרטסת');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה במחיקת הדיווח');
    } finally {
      setPendingActionBusyId(null);
    }
  };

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
  const [directoryPickerOpen, setDirectoryPickerOpen] = useState(false);
  const [directorySearch, setDirectorySearch] = useState('');
  const [directoryTab, setDirectoryTab] = useState<'all' | 'customers' | 'suppliers'>('all');

  const directoryPickerList = useMemo(() => {
    const base = users.filter((u) => {
      if (u.role === 'admin') return false;
      if (directoryTab === 'customers') return u.role !== 'supplier';
      if (directoryTab === 'suppliers') return u.role === 'supplier';
      return true;
    });
    const q = directorySearch.trim();
    const filtered = q ? filterUsersByNameOrPhone(q, base) : base;
    return [...filtered].sort((a, b) => a.name.localeCompare(b.name, 'he'));
  }, [users, directoryTab, directorySearch]);

  const applySelectedDirectoryUser = (u: User) => {
    setSelectedUser(u);
    setExplicitNewCustomer(false);
    if (prevPayerIdRef.current !== u.id) {
      prevPayerIdRef.current = u.id;
      if (!pricingTouchedRef.current) {
        setPricingMode(u.default_pricing_mode || 'regular');
      }
    }
    if (u.role === 'supplier' && orderType === 'customer') {
      setOrderType('supplier');
    } else if (u.role !== 'supplier' && orderType === 'supplier') {
      setOrderType('customer');
    }
    setCustomerInput(u.name);
    setPhoneInput(u.phone || '');
    setIsPhoneFromSelectedCustomer(Boolean(u.phone));
    setDiscountPercent(String(u.discount_percent ?? 0));
    setFixedDiscount(String(u.fixed_discount ?? 0));
    setShowSuggestions(false);
    setDirectoryPickerOpen(false);
  };

  /** משיכת פריטי ההזמנה האחרונה (שלא נמחקה/בוטלה) של הלקוח הנבחר */
  const handlePullPreviousOrder = async () => {
    if (!selectedUser) return;
    setPullingPrev(true);
    setError('');
    try {
      const res = await apiFetch<{ orders: Order[] }>('/api/orders');
      const normName = selectedUser.name.trim().replace(/\s+/g, ' ').toLowerCase();
      const matching = (res.orders || [])
        .filter((o) => {
          if (
            o.status === 'cancelled' ||
            o.status === 'deleted_by_vendor' ||
            o.visibility === 'hidden_system_deleted'
          ) {
            return false;
          }
          if (!Array.isArray(o.items) || o.items.length === 0) return false;
          if (Number(o.user_id) === Number(selectedUser.id)) return true;
          if (Number(o.payer_id) === Number(selectedUser.id)) return true;
          const recName = String(o.recipient_name || '').trim().replace(/\s+/g, ' ').toLowerCase();
          return Boolean(normName && recName === normName);
        })
        .sort((a, b) => {
          const dCmp = String(b.friday_date || '').localeCompare(String(a.friday_date || ''));
          if (dCmp !== 0) return dCmp;
          return Number(b.id || 0) - Number(a.id || 0);
        });
      const prev = matching[0];
      if (!prev) {
        setError('לא נמצאה הזמנה קודמת ללקוח זה');
        return;
      }
      const qMap: Record<number, number> = {};
      const ovMap: Record<number, string> = {};
      for (const it of prev.items || []) {
        const matchedProd =
          products.find((p) => Number(p.id) === Number(it.product_id)) ||
          products.find(
            (p) =>
              p.name.trim().toLowerCase() === String(it.product_name || '').trim().toLowerCase()
          );
        if (!matchedProd) continue;
        const qty = Number(it.quantity) || 0;
        if (qty <= 0) continue;
        qMap[matchedProd.id] = (qMap[matchedProd.id] || 0) + qty;
        if (
          it.list_price_snapshot !== undefined &&
          Math.abs(it.unit_price_snapshot - it.list_price_snapshot) > 0.005
        ) {
          ovMap[matchedProd.id] = String(it.unit_price_snapshot);
        }
      }
      const pulledCount = Object.keys(qMap).length;
      if (pulledCount === 0) {
        setError('לא נמצאו מוצרים פעילים מתאימים בהזמנה הקודמת');
        return;
      }
      setQuantities(qMap);
      setItemPriceOverrides(ovMap);
      const totalPulledUnits = Object.values(qMap).reduce((s, n) => s + n, 0);
      const msg = `✓ נמשכו ${totalPulledUnits} פריטים מהזמנה #${prev.id} (${formatFridayLabel(prev.friday_date)})`;
      setSavedToast(msg);
      window.setTimeout(() => {
        setSavedToast((cur) => (cur === msg ? '' : cur));
      }, 4000);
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
      const savedItemsSummary = items.map((it) => {
        const prod = products.find((p) => p.id === it.product_id);
        return { name: prod?.name || `מוצר #${it.product_id}`, quantity: it.quantity };
      });
      notifyOrderSaved({
        orderId: savedOrderId,
        customerName: recipientOverride.trim() || cleanName,
        fridayDate: resolvedAccountingFriday,
        totalUnits: totals.units,
        totalAmount: totals.amount,
        items: savedItemsSummary,
        isEdit: Boolean(editOrder),
      });
      setSavedToast(
        editOrder
          ? `✓ עודכנה הזמנה #${savedOrderId} עבור ${cleanName}`
          : `✓ נשמרה הזמנה #${savedOrderId} עבור ${cleanName}`
      );

      if (!editOrder && keepOpenForNext) {
        resetFormForNext();
        setIsPhoneFromSelectedCustomer(false);
        setExplicitNewCustomer(false);
        setModalStep(1);
        setActiveTab('products');
      } else {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת ההזמנה');
    } finally {
      setSaving(false);
    }
  };

  // טעינת יתרת זכות פעילה בכרטסת עבור הלקוח שנבחר (לצורך תצוגה אינפורמטיבית בלבד)
  useEffect(() => {
    if (!open || !selectedUser?.id) {
      setSelectedUserCreditSurplus(0);
      return;
    }
    let cancelled = false;
    apiFetch<{ user: User; orders: Order[]; transactions: import('../types').Transaction[] }>(
      `/api/users/${selectedUser.id}/ledger`
    )
      .then((res) => {
        if (cancelled) return;
        const led = computeUserLedger({
          userId: selectedUser.id,
          users,
          orders: res.orders || [],
          products,
          transactions: res.transactions || [],
        });
        setSelectedUserCreditSurplus(led.creditSurplus);
      })
      .catch(() => {
        if (!cancelled) setSelectedUserCreditSurplus(0);
      });
    return () => {
      cancelled = true;
    };
  }, [open, selectedUser?.id, users, products]);

  const submitOrder = async (keepOpenForNext: boolean) => {
    const activeFriday = getActiveWeekRange().fridayDate;
    if (editOrder && editOrder.friday_date && editOrder.friday_date < activeFriday) {
      setConfirmPastEditOpen(true);
      return;
    }
    await executeSubmitOrder(keepOpenForNext);
  };

  const selectedCartChips = useMemo(() => {
    return products
      .filter((p) => (quantities[p.id] || 0) > 0)
      .map((p) => ({
        id: p.id,
        name: p.name,
        qty: quantities[p.id] || 0,
      }));
  }, [products, quantities]);

  if (!open) return null;

  const isStep2Form = entryMode === 'form' && modalStep === 2;
  const shortFridayDDMM =
    orderFridayDate.length >= 10
      ? `${orderFridayDate.slice(8, 10)}/${orderFridayDate.slice(5, 7)}`
      : orderFridayDate;

  return (
    <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-0 sm:p-4 overflow-hidden">
      <div className="w-full max-w-2xl bg-[#FAF6F0] rounded-none sm:rounded-3xl border-0 sm:border sm:border-[#E8D5BE] shadow-lg overflow-hidden flex flex-col h-[100dvh] sm:h-auto sm:max-h-[90vh]">
        {isStep2Form ? (
          <>
            {/* בר 1 (שלב 2 — כותרת כהה דקה h-11): × | לקוח · DD/MM ✎ | אייקון וואטסאפ */}
            <div className="h-11 px-2 bg-[#231A14] text-white flex items-center justify-between gap-2 shrink-0">
              <button
                type="button"
                onClick={onClose}
                aria-label="סגור"
                className="w-8 h-8 rounded-lg bg-white/15 hover:bg-white/25 text-white flex items-center justify-center shrink-0"
              >
                <X className="w-4 h-4" />
              </button>

              <button
                type="button"
                onClick={() => setModalStep(1)}
                title="חזור לעריכת פרטי לקוח"
                className="flex-1 min-w-0 h-8 px-2.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs font-extrabold flex items-center justify-center gap-1.5 transition-colors"
              >
                <span className="truncate">
                  {customerInput.trim() || selectedUser?.name || 'לקוח חדש'} · {shortFridayDDMM}
                </span>
                <Pencil className="w-3 h-3 text-amber-300 shrink-0" />
              </button>

              {!editOrder ? (
                <button
                  type="button"
                  onClick={() => setEntryMode('whatsapp')}
                  aria-label="פענוח וואטסאפ"
                  title="פענוח וואטסאפ"
                  className="w-8 h-8 rounded-lg bg-[#25D366] hover:bg-[#1ebe5d] text-white flex items-center justify-center shrink-0 relative"
                >
                  <MessageCircle className="w-4 h-4" />
                  <Sparkles className="w-2.5 h-2.5 absolute -top-0.5 -right-0.5 text-amber-200" />
                </button>
              ) : (
                <div className="w-8 h-8 shrink-0" />
              )}
            </div>

            {/* בר 2 (סל + שמירה נעוץ למעלה בשורה דקה אחת — ללא פוטר תחתון!) */}
            <div className="px-2 py-1.5 bg-white border-b border-[#E8D5BE] flex items-center justify-between gap-2 shrink-0">
              <div className="text-xs font-black text-slate-900 tabular-nums whitespace-nowrap truncate">
                {totals.units} יח׳ ·{' '}
                <span className={orderType === 'charity' ? 'text-purple-800' : 'text-[#C85A17]'}>
                  {orderType === 'charity'
                    ? formatCompactILS(totals.totalSubsidy)
                    : formatCompactILS(totals.amount)}
                </span>
              </div>

              <div className="inline-flex items-center gap-1 shrink-0">
                {totals.units > 0 && (
                  <button
                    type="button"
                    onClick={() => setQuantities({})}
                    aria-label="נקה סל"
                    title="נקה סל"
                    className="w-8 h-8 rounded-lg bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 flex items-center justify-center shrink-0"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}

                {editOrder ? (
                  <button
                    type="button"
                    disabled={saving || totals.units === 0}
                    onClick={() => void submitOrder(false)}
                    className="h-8 px-3 rounded-lg bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-45 text-white text-xs font-extrabold inline-flex items-center gap-1 whitespace-nowrap transition-colors"
                  >
                    <Check className="w-3.5 h-3.5 shrink-0" />
                    <span>{saving ? '...' : 'שמור'}</span>
                  </button>
                ) : (
                  <div className="inline-flex rounded-lg overflow-hidden border border-[#2B1B12]/15">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => {
                        try {
                          const draft: AdminOrderDraft = {
                            customerInput,
                            phoneInput,
                            orderType,
                            orderFridayDate,
                            quantities,
                            itemPriceOverrides,
                            notes,
                            discountPercent,
                            fixedDiscount,
                            savedAt: new Date().toISOString(),
                          };
                          localStorage.setItem(ADMIN_ORDER_DRAFT_KEY, JSON.stringify(draft));
                          setSavedToast('✓ הטיוטה נשמרה (לא נוצרה הזמנה פעילה — לחץ "סיים" לאישור)');
                        } catch {
                          setError('שגיאה בשמירת הטיוטה');
                        }
                      }}
                      title="שמור כטיוטה בלבד (ללא יצירת הזמנה פעילה)"
                      className="h-8 px-2.5 bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-45 text-white text-xs font-extrabold inline-flex items-center gap-1 whitespace-nowrap transition-colors"
                    >
                      <span>שמור</span>
                    </button>
                    <button
                      type="button"
                      disabled={saving || totals.units === 0}
                      onClick={() => {
                        try {
                          localStorage.removeItem(ADMIN_ORDER_DRAFT_KEY);
                        } catch {
                          // ignore
                        }
                        void submitOrder(false);
                      }}
                      title="צור הזמנה פעילה וסיים"
                      className="h-8 px-2.5 bg-[#2B1B12] hover:bg-[#3e291d] disabled:opacity-45 text-amber-50 text-xs font-extrabold inline-flex items-center gap-1 whitespace-nowrap transition-colors"
                    >
                      <Check className="w-3.5 h-3.5 shrink-0" />
                      <span>{saving ? '...' : 'סיים'}</span>
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* בלוק תשלומים ואישור אסמכתאות (שער לכרטסת) במצב עריכת הזמנה */}
            {editOrder && editPaymentDisplay && editOrder.order_type !== 'charity' && (
              <div className="px-3 py-2 border-b border-[#E8D5BE] bg-[#FDFBF7] space-y-2 text-xs shrink-0">
                <div
                  className={`px-2.5 py-1.5 rounded-xl border flex flex-wrap items-center justify-between gap-2 ${editPaymentDisplay.badgeCls}`}
                >
                  <div className="flex items-center gap-1.5 min-w-0 font-extrabold flex-wrap">
                    <span className={`w-2.5 h-2.5 rounded-full shrink-0 ${editPaymentDisplay.dotCls}`} />
                    <span>{editPaymentDisplay.fullLabel}</span>
                    {editOrder.bitClickedAt && (
                      <span className="px-1.5 py-0.5 rounded-full bg-sky-100 border border-sky-300 text-sky-900 text-[10px] font-black">
                        סומן ביט ✓
                      </span>
                    )}
                    {(editOrder.whatsappMarkedSentAt || editOrder.whatsapp_sent_at) && (
                      <span className="px-1.5 py-0.5 rounded-full bg-emerald-100 border border-emerald-300 text-emerald-900 text-[10px] font-black">
                        סומן כנשלח בוואטסאפ ✓
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2 shrink-0 tabular-nums font-bold text-[11px]">
                    <span>אושר בכרטסת: {formatILS(editPaymentDisplay.paidAmount)}</span>
                    {editPaymentDisplay.pendingDeclared > 0.01 && (
                      <span className="text-sky-800">
                        ממתין: {formatILS(editPaymentDisplay.pendingDeclared)}
                      </span>
                    )}
                    {editPaymentDisplay.balanceDue > 0.01 && (
                      <span className="text-red-700 font-black">
                        יתרה: {formatILS(editPaymentDisplay.balanceDue)}
                      </span>
                    )}
                  </div>
                </div>

                {editPendingTxs.length > 0 && (
                  <div className="space-y-1.5">
                    {editPendingTxs.map((ptx) => (
                      <div
                        key={ptx.id}
                        className="p-2 rounded-xl bg-sky-50 border border-sky-200 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div className="text-[11px] font-extrabold text-sky-950">
                          דיווח לקוח ממתין ({ptx.payment_method === 'bit' ? 'ביט' : ptx.payment_method})
                          {ptx.payment_reference ? ` · אסמכתא ${ptx.payment_reference}` : ''}
                        </div>
                        <div className="flex items-center gap-1.5">
                          <input
                            type="number"
                            min="0"
                            step="0.5"
                            dir="ltr"
                            value={pendingApproveAmounts[ptx.id] ?? String(ptx.amount)}
                            onChange={(e) =>
                              setPendingApproveAmounts((prev) => ({
                                ...prev,
                                [ptx.id]: e.target.value,
                              }))
                            }
                            className="w-20 h-8 px-2 rounded-lg border border-sky-300 bg-white text-xs font-black text-slate-900 tabular-nums"
                          />
                          <button
                            type="button"
                            disabled={pendingActionBusyId === ptx.id}
                            onClick={() => void handleApprovePendingTx(ptx)}
                            className="h-8 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-[11px] font-black"
                          >
                            אשר סכום
                          </button>
                          <button
                            type="button"
                            disabled={pendingActionBusyId === ptx.id}
                            onClick={() => void handleRejectPendingTx(ptx)}
                            className="h-8 px-2 rounded-lg bg-red-50 hover:bg-red-100 border border-red-200 disabled:opacity-50 text-red-700 text-[11px] font-extrabold"
                          >
                            מחק דיווח
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* פס צ'יפים חי — מוצג רק כשיש מוצרים בסל (גובה 0 כשהסל ריק) */}
            {selectedCartChips.length > 0 && (
              <div
                className="px-2 py-1 bg-[#FAF6F0] border-b border-[#E8D5BE] flex items-center gap-1 overflow-x-auto shrink-0"
                style={{ scrollbarWidth: 'none' }}
              >
                {selectedCartChips.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setPickerQuickQtyProductId(item.id)}
                    title="לחץ לעריכת כמות"
                    className="px-2 py-0.5 rounded-full bg-emerald-50 hover:bg-emerald-100 border border-emerald-200 text-emerald-950 text-[11px] font-extrabold whitespace-nowrap shrink-0 tabular-nums"
                  >
                    {item.qty}× {item.name}
                  </button>
                ))}
              </div>
            )}
          </>
        ) : (
          /* כותרת עליונה מקובעת לשלב 1 / מצב וואטסאפ */
          <div className="bg-[#231A14] text-white px-3.5 py-2.5 space-y-2 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <div className="w-7 h-7 rounded-xl bg-[#C85A17] flex items-center justify-center shrink-0">
                  <Zap className="w-4 h-4 text-white" />
                </div>
                <h2 className="font-serif text-base font-bold leading-tight truncate">
                  {editOrder ? `עריכת הזמנה #${editOrder.id}` : 'הזמנה חדשה'}
                </h2>
                {!editOrder && sessionCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-white/15 text-amber-200 text-[11px] font-extrabold tabular-nums whitespace-nowrap shrink-0">
                    {sessionCount}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {!editOrder && (
                  <button
                    type="button"
                    onClick={() => setEntryMode((m) => (m === 'whatsapp' ? 'form' : 'whatsapp'))}
                    className={`h-8 px-2.5 rounded-full text-[11px] font-extrabold inline-flex items-center gap-1 transition-colors ${
                      entryMode === 'whatsapp'
                        ? 'bg-amber-400 text-slate-950 hover:bg-amber-300'
                        : 'bg-[#25D366] hover:bg-[#1ebe5d] text-white'
                    }`}
                  >
                    {entryMode === 'whatsapp' ? (
                      <span>חזרה</span>
                    ) : (
                      <>
                        <MessageSquareText className="w-3.5 h-3.5 shrink-0" />
                        <Sparkles className="w-3 h-3 shrink-0" />
                        <span>פענוח</span>
                      </>
                    )}
                  </button>
                )}
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="סגור"
                  className="w-8 h-8 rounded-xl bg-white/15 hover:bg-white/25 text-white flex items-center justify-center shrink-0"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {/* שורת שלבים אחידה (1. לקוח | 2. מוצרים) ברוחב שווה */}
            {entryMode === 'form' && (
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setModalStep(1)}
                  className={`w-full min-w-0 h-9 px-2 rounded-xl text-xs font-extrabold whitespace-nowrap truncate transition-colors ${
                    modalStep === 1
                      ? 'bg-[#C85A17] text-white shadow-sm'
                      : 'bg-white/10 text-stone-200 hover:bg-white/20'
                  }`}
                >
                  1. פרטי לקוח
                </button>
                <button
                  type="button"
                  onClick={() => setModalStep(2)}
                  className={`w-full min-w-0 h-9 px-2 rounded-xl text-xs font-extrabold whitespace-nowrap truncate transition-colors ${
                    modalStep === 2
                      ? 'bg-[#C85A17] text-white shadow-sm'
                      : 'bg-white/10 text-stone-200 hover:bg-white/20'
                  }`}
                >
                  2. מוצרים ({totals.units})
                </button>
              </div>
            )}
          </div>
        )}

        {/* אזור תוכן אמצעי נגלל בלבד (flex-1 min-h-0 overflow-y-auto) */}
        <div
          className={
            isStep2Form
              ? 'px-2 pt-1.5 flex-1 min-h-0 overflow-y-auto space-y-2'
              : 'p-3 sm:p-4 flex-1 min-h-0 overflow-y-auto space-y-3'
          }
          style={{
            paddingBottom: isStep2Form
              ? 'max(0.75rem, env(safe-area-inset-bottom))'
              : 'max(2.5rem, env(safe-area-inset-bottom))',
          }}
        >
          {error && (
            <div className="px-3.5 py-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
              {error}
            </div>
          )}

          {entryMode === 'whatsapp' && !editOrder ? (
            <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#F3E9DC]">
                <span className="text-xs font-black text-slate-800 inline-flex items-center gap-1.5">
                  <MessageSquareText className="w-4 h-4 text-[#25D366]" />
                  <span>פענוח הודעת וואטסאפ</span>
                </span>
                <button
                  type="button"
                  onClick={() => setEntryMode('form')}
                  className="px-2.5 py-1 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] text-slate-700 text-[11px] font-extrabold"
                >
                  חזרה לטופס
                </button>
              </div>
              <WhatsAppOrderParser
                fridayDate={orderFridayDate || fridayDate}
                products={products}
                users={users}
                compact
                onUserCreated={(newUser) => setUsers((prev) => [...prev, newUser])}
                onOrderCreated={async () => {
                  triggerRefresh();
                  onOrderSaved?.();
                  setSessionCount((c) => c + 1);
                }}
              />
            </div>
          ) : (
          <>
          {/* שלב 1 — שורת תאריך שישי נקייה + גריד 3 עמודות שוות להגדרות נוספות */}
          {modalStep === 1 && (
            <div className="space-y-2.5">
              {/* בורר שישי נקי בשורה אחת ללא פס גלילה */}
              {(() => {
                const baseFri = getActiveWeekRange().fridayDate;
                const prev1 = addDaysToIso(baseFri, -7);
                return (
                  <div className="flex items-center justify-between gap-1.5 bg-white p-2 rounded-2xl border border-[#E8D5BE]">
                    <div className="text-slate-900 min-w-0 flex-1">
                      <FridaySelector
                        value={orderFridayDate}
                        onChange={setOrderFridayDate}
                        label="שישי:"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => setOrderFridayDate(prev1)}
                      className={`h-8 px-2.5 rounded-xl text-[11px] font-extrabold whitespace-nowrap shrink-0 border transition-colors ${
                        orderFridayDate === prev1
                          ? 'bg-amber-400 text-slate-950 border-amber-500'
                          : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE] hover:bg-amber-50'
                      }`}
                    >
                      ‹ שישי קודם
                    </button>
                  </div>
                );
              })()}

              {/* גריד 3 עמודות שוות רוחב להגדרות נוספות (טוגל פתיחה/סגירה) */}
              <div className="grid grid-cols-3 gap-1.5 bg-white p-1 rounded-2xl border border-[#E8D5BE]">
                {(
                  [
                    ['date_status', 'סטטוס'],
                    ['pricing', 'תמחור וסבסוד'],
                    ['recurring', 'מתחדשת / אגד'],
                  ] as const
                ).map(([tabKey, tabLabel]) => {
                  const isOpen = activeTab === tabKey;
                  return (
                    <button
                      key={tabKey}
                      type="button"
                      onClick={() => setActiveTab(isOpen ? 'products' : tabKey)}
                      className={`w-full min-w-0 h-9 px-1.5 rounded-xl text-[11px] font-extrabold whitespace-nowrap truncate transition-colors ${
                        isOpen
                          ? 'bg-[#1E242B] text-white shadow-sm'
                          : 'text-slate-600 hover:bg-[#FAF6F0]'
                      }`}
                    >
                      {tabLabel}
                    </button>
                  );
                })}
              </div>
              {selectedUser && selectedUserCreditSurplus > 0.005 && (
                <div className="px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-extrabold tabular-nums">
                  ✓ ללקוח יתרת זכות בכרטסת: {formatILS(selectedUserCreditSurplus)} (תתקזז אוטומטית)
                </div>
              )}
              {editOrder && (Number(editOrder.paid_amount) || 0) > 0 && (
                <div className="px-3 py-2 rounded-xl bg-sky-50 border border-sky-200 text-sky-900 text-xs font-bold tabular-nums">
                  תשלום רשום להזמנה: {formatILS(editOrder.paid_amount)} · לניהול/החזר עבור לכרטסת
                </div>
              )}
            </div>
          )}

          {/* 1. סוג הזמנה + תאריך/תמחור (בשלב 1 בלבד כשטאב פתוח) */}
          <div className={`space-y-2 ${modalStep === 1 && (activeTab === 'pricing' || activeTab === 'date_status' || activeTab === 'recurring') ? '' : 'hidden'}`}>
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

          {/* 2. בחירת לקוח חכמה + "+ לקוח חדש" (בשלב 1 בלבד — ללא השלמה אוטומטית אגרסיבית) */}
          <div className={`grid grid-cols-1 sm:grid-cols-2 gap-2.5 ${modalStep === 1 ? '' : 'hidden'}`}>
            <div className="relative">
              <div className="flex items-center justify-between gap-2 mb-1">
                <label className="block text-xs font-bold text-slate-700">
                  שם לקוח / חיפוש מהיר *
                </label>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setDirectorySearch('');
                      setDirectoryTab(orderType === 'supplier' ? 'suppliers' : 'all');
                      setDirectoryPickerOpen(true);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-[#172554] hover:bg-[#1E3A8A] text-white text-[11px] font-extrabold inline-flex items-center gap-1 whitespace-nowrap shadow-xs transition-colors"
                  >
                    <Users className="w-3 h-3 shrink-0" />
                    <span>בחר מאלפון</span>
                  </button>
                  {selectedUser ? (
                    <span className="px-2 py-0.5 rounded-full bg-emerald-100 border border-emerald-300 text-emerald-900 text-[10px] font-extrabold">
                      לקוח קיים
                    </span>
                  ) : explicitNewCustomer && customerInput.trim() ? (
                    <span className="px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-950 text-[10px] font-extrabold">
                      לקוח חדש
                    </span>
                  ) : null}
                </div>
              </div>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={nameInputRef}
                  type="text"
                  name="fsm_order_recipient_query"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  value={customerInput}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setCustomerInput(nextVal);
                    if (selectedUser) {
                      setSelectedUser(null);
                    }
                    if (isPhoneFromSelectedCustomer) {
                      setPhoneInput('');
                      setIsPhoneFromSelectedCustomer(false);
                    }
                    setExplicitNewCustomer(false);
                    setShowSuggestions(true);
                  }}
                  onFocus={() => setShowSuggestions(true)}
                  placeholder="הקלד שם או 4 ספרות טלפון..."
                  className="w-full pr-9 pl-9 py-2.5 rounded-xl border border-[#E8D5BE] bg-white text-sm font-bold focus:border-[#C85A17] focus:outline-none"
                />
                {customerInput && (
                  <button
                    type="button"
                    aria-label="נקה שם לקוח"
                    onClick={() => {
                      setCustomerInput('');
                      setSelectedUser(null);
                      setExplicitNewCustomer(false);
                      if (isPhoneFromSelectedCustomer) {
                        setPhoneInput('');
                        setIsPhoneFromSelectedCustomer(false);
                      }
                      setShowSuggestions(false);
                      nameInputRef.current?.focus();
                    }}
                    className="w-6 h-6 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 hover:text-slate-800 flex items-center justify-center absolute left-2 top-1/2 -translate-y-1/2"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {selectedUser && (
                <div className="mt-1 flex items-center justify-between gap-2 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] font-bold text-emerald-800">
                  <span className="truncate">
                    {selectedUser.role === 'supplier' ? 'ספק' : 'לקוח'} קיים: {selectedUser.name}
                    {Math.abs(Number(selectedUser.balance || 0)) > 0.005
                      ? ` · יתרה ${formatCompactILS(Number(selectedUser.balance || 0))}`
                      : ''}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedUser(null);
                      setCustomerInput('');
                      if (isPhoneFromSelectedCustomer) {
                        setPhoneInput('');
                        setIsPhoneFromSelectedCustomer(false);
                      }
                      setExplicitNewCustomer(false);
                      nameInputRef.current?.focus();
                    }}
                    className="text-emerald-800 hover:underline whitespace-nowrap shrink-0 font-extrabold"
                  >
                    נקה / החלף ×
                  </button>
                </div>
              )}

              {selectedUser && !editOrder && (
                <div className="mt-1.5 flex justify-center">
                  <button
                    type="button"
                    disabled={pullingPrev}
                    onClick={() => void handlePullPreviousOrder()}
                    className="mx-auto w-fit px-4 py-1.5 rounded-full bg-sky-50 border border-sky-200 text-xs font-extrabold text-sky-800 hover:bg-sky-100 disabled:opacity-60 inline-flex items-center justify-center gap-1.5 transition-colors shadow-xs"
                  >
                    <History className="w-3.5 h-3.5 shrink-0" />
                    <span>{pullingPrev ? 'מושך נתונים...' : 'האם למשוך נתונים מההזמנה הקודמת?'}</span>
                  </button>
                </div>
              )}

              {showSuggestions && (customerInput.trim().length > 0 || suggestions.length > 0) && (
                <div className="absolute z-20 mt-1 w-full bg-white rounded-xl border border-[#E8D5BE] shadow-md divide-y divide-[#F3E9DC] max-h-52 overflow-y-auto">
                  {customerInput.trim().length > 0 && !selectedUser && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedUser(null);
                        setExplicitNewCustomer(true);
                        if (isPhoneFromSelectedCustomer) {
                          setPhoneInput('');
                          setIsPhoneFromSelectedCustomer(false);
                        }
                        setShowSuggestions(false);
                      }}
                      className="w-full px-3 py-2.5 text-right bg-amber-50 hover:bg-amber-100 flex items-center gap-2 text-xs font-black text-amber-950"
                    >
                      <UserPlus className="w-4 h-4 text-[#C85A17] shrink-0" />
                      <span className="truncate">+ לקוח חדש: &quot;{customerInput.trim()}&quot;</span>
                    </button>
                  )}
                  {suggestions.map((u) => (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => {
                        setSelectedUser(u);
                        setExplicitNewCustomer(false);
                        if (prevPayerIdRef.current !== u.id) {
                          prevPayerIdRef.current = u.id;
                          if (!pricingTouchedRef.current) {
                            setPricingMode(u.default_pricing_mode || 'regular');
                          }
                        }
                        setCustomerInput(u.name);
                        setPhoneInput(u.phone || '');
                        setIsPhoneFromSelectedCustomer(Boolean(u.phone));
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
                <Phone className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="tel"
                  inputMode="tel"
                  name="fsm_order_contact_digits"
                  autoComplete="off"
                  autoCorrect="off"
                  spellCheck={false}
                  dir="ltr"
                  value={phoneInput}
                  onChange={(e) => {
                    setPhoneInput(e.target.value);
                    setIsPhoneFromSelectedCustomer(false);
                  }}
                  placeholder="050-0000000"
                  className="w-full pr-9 pl-9 py-2.5 rounded-xl border border-[#E8D5BE] bg-white text-sm font-bold text-left tabular-nums focus:border-[#C85A17] focus:outline-none"
                />
                {phoneInput && (
                  <button
                    type="button"
                    aria-label="נקה טלפון"
                    onClick={() => {
                      setPhoneInput('');
                      setIsPhoneFromSelectedCustomer(false);
                    }}
                    className="w-6 h-6 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 hover:text-slate-800 flex items-center justify-center absolute left-2 top-1/2 -translate-y-1/2"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* 3. רשימת מוצרי המחירון (בשלב 2 בלבד — כל הגובה פנוי לשתי הקרוסלות!) */}
          <div className={modalStep === 2 ? '' : 'hidden'}>
            {loading ? (
              <div className="bg-white rounded-2xl p-6 text-center text-xs text-slate-400 border border-[#E8D5BE]">
                טוען מוצרים...
              </div>
            ) : (
              <div className="space-y-2">
                <ProductMenuCards
                  products={products}
                  quantities={quantities}
                  onSetQty={(pid, val) => setQuantities((prev) => ({ ...prev, [pid]: val }))}
                  getPrice={(p) =>
                    orderType === 'charity'
                      ? Number((p as AdminProduct).cost_price || 0)
                      : getUnitPrice(p as AdminProduct)
                  }
                />

                {/* התאמות מחיר / סבסוד ממוקדות רק למוצרים שנבחרו (q > 0) */}
                {products.some((p) => (quantities[p.id] || 0) > 0) && (
                  <div className="bg-white rounded-2xl border border-[#E8D5BE] divide-y divide-[#F3E9DC]">
                    {products
                      .filter((p) => (quantities[p.id] || 0) > 0)
                      .map((p) => {
                        const q = quantities[p.id] || 0;
                        const listPrice = getListPrice(p);
                        const unitPrice = getUnitPrice(p);
                        const hasOv =
                          itemPriceOverrides[p.id] !== undefined &&
                          itemPriceOverrides[p.id].trim() !== '' &&
                          Math.abs(unitPrice - listPrice) > 0.005;
                        const spHist = orderType === 'special' ? specialHistoryByProduct[p.id] : undefined;
                        return (
                          <div key={p.id} className="px-3 py-2 space-y-1.5 text-[11px]">
                            <div className="flex items-center justify-between gap-2 font-bold text-slate-800">
                              <span className="truncate">
                                {q}× {p.name}
                              </span>
                              <span className="tabular-nums text-[#C85A17]">
                                {formatILS(orderType === 'charity' ? q * getItemSubsidyPerUnit(p) : q * unitPrice)}
                              </span>
                            </div>

                            {orderType === 'charity' ? (
                              <div className="flex flex-wrap items-center justify-between gap-2 bg-purple-50/70 -mx-3 px-3 py-1">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-extrabold text-purple-900">סבסוד ליח׳ (₪):</span>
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
                              </div>
                            ) : (
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-bold text-slate-500">מחיר ליח׳ (₪):</span>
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
                              </div>
                            )}

                            {spHist && spHist.matches.length > 0 && (() => {
                              const recPrice = spHist.recommended_unit_price;
                              const isApplied = recPrice !== null && Math.abs(unitPrice - recPrice) <= 0.005;
                              return (
                                <div className="p-2 rounded-xl bg-indigo-50 border border-indigo-200 space-y-1">
                                  <div className="flex items-center justify-between gap-1.5">
                                    <span className="inline-flex items-center gap-1 font-extrabold text-indigo-950">
                                      <History className="w-3 h-3 text-indigo-700" />
                                      <span>
                                        הצעה ממכירות מיוחדות:{' '}
                                        {recPrice !== null ? `${formatILS(recPrice)}/יח׳` : ''}
                                      </span>
                                    </span>
                                    {recPrice !== null && (
                                      <button
                                        type="button"
                                        disabled={isApplied}
                                        onClick={() =>
                                          setItemPriceOverrides((prev) => ({ ...prev, [p.id]: String(recPrice) }))
                                        }
                                        className={`px-2 py-0.5 rounded-lg font-extrabold ${
                                          isApplied
                                            ? 'bg-emerald-600 text-white'
                                            : 'bg-indigo-700 hover:bg-indigo-800 text-white'
                                        }`}
                                      >
                                        {isApplied ? 'מוחל ✓' : 'החל'}
                                      </button>
                                    )}
                                  </div>
                                </div>
                              );
                            })()}
                          </div>
                        );
                      })}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 3.5 הנחת מנהל (מחוץ למחירון הכללי) */}
          {modalStep === 1 && orderType !== 'charity' && activeTab === 'pricing' && (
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

          {/* תובנות שולי רווח במכירות מיוחדות */}
          {modalStep === 1 && orderType === 'special' && activeTab === 'pricing' && totals.units > 0 && (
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

          <div className={modalStep === 1 ? 'space-y-4' : 'hidden'}>
            <input
              type="text"
              value={notes}
              onChange={(e) => {
                setNotes(e.target.value);
                setJustSaved(false);
              }}
              placeholder="הערה להזמנה (אופציונלי)"
              className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE] bg-white text-xs font-semibold focus:border-[#C85A17] focus:outline-none"
            />

            {/* כפתורי שלב 1 בתוך זרימת הטופס מיד מתחת להערה (ללא רווח ריק ענק וללא הידבקות לסרגל הניווט) */}
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="w-full min-w-0 h-11 px-3 rounded-xl bg-white hover:bg-slate-100 border border-[#E8D5BE] text-slate-700 font-extrabold text-xs sm:text-sm whitespace-nowrap truncate"
              >
                ביטול
              </button>
              <button
                type="button"
                onClick={() => {
                  setError('');
                  setShowSuggestions(false);
                  setModalStep(2);
                }}
                className="w-full min-w-0 h-11 px-3 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white font-extrabold text-xs sm:text-sm whitespace-nowrap truncate flex items-center justify-center gap-1.5 shadow-sm"
              >
                <span>המשך למוצרים</span>
                <ArrowLeft className="w-4 h-4 shrink-0" />
              </button>
            </div>
          </div>
          </>
          )}
        </div>
      </div>

      {directoryPickerOpen && (
        <div
          className="fixed inset-0 z-[100] bg-black/60 backdrop-blur-[1px] flex items-center justify-center p-2 sm:p-4"
          onClick={() => setDirectoryPickerOpen(false)}
        >
          <div
            className="w-full max-w-lg max-h-[85dvh] bg-[#FAF6F0] rounded-3xl border border-[#E8D5BE] shadow-2xl flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 bg-[#172554] text-white flex items-center justify-between gap-2 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <Users className="w-4 h-4 text-amber-300 shrink-0" />
                <h3 className="text-sm font-black truncate">אלפון לקוחות וספקים</h3>
              </div>
              <button
                type="button"
                onClick={() => setDirectoryPickerOpen(false)}
                aria-label="סגור אלפון"
                className="w-8 h-8 rounded-xl bg-white/15 hover:bg-white/25 text-white flex items-center justify-center shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-3 bg-white border-b border-[#E8D5BE] space-y-2 shrink-0">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  autoFocus
                  value={directorySearch}
                  onChange={(e) => setDirectorySearch(e.target.value)}
                  placeholder="חיפוש לפי שם או טלפון..."
                  className="w-full pr-9 pl-8 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] focus:bg-white text-sm font-bold focus:border-[#C85A17] focus:outline-none"
                />
                {directorySearch && (
                  <button
                    type="button"
                    onClick={() => setDirectorySearch('')}
                    className="w-6 h-6 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-500 flex items-center justify-center absolute left-2 top-1/2 -translate-y-1/2"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                {([
                  ['all', `הכל (${users.filter((u) => u.role !== 'admin').length})`],
                  ['customers', `לקוחות (${users.filter((u) => u.role !== 'admin' && u.role !== 'supplier').length})`],
                  ['suppliers', `ספקים (${users.filter((u) => u.role === 'supplier').length})`],
                ] as const).map(([tabKey, label]) => (
                  <button
                    key={tabKey}
                    type="button"
                    onClick={() => setDirectoryTab(tabKey)}
                    className={`py-1.5 px-2 rounded-xl text-xs font-extrabold transition-colors ${
                      directoryTab === tabKey
                        ? 'bg-[#C85A17] text-white shadow-xs'
                        : 'bg-[#FAF6F0] text-slate-700 border border-[#E8D5BE] hover:bg-amber-50'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-1.5">
              {directoryPickerList.length === 0 ? (
                <div className="py-10 text-center text-xs font-bold text-slate-400">
                  לא נמצאו אנשי קשר תואמים באלפון
                </div>
              ) : (
                directoryPickerList.map((u) => {
                  const bal = Number(u.balance || 0);
                  const isSelected = selectedUser?.id === u.id;
                  return (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => applySelectedDirectoryUser(u)}
                      className={`w-full text-right p-2.5 rounded-2xl border transition-colors flex items-center justify-between gap-2 ${
                        isSelected
                          ? 'bg-emerald-50 border-emerald-400 ring-1 ring-emerald-300'
                          : 'bg-white border-[#E8D5BE] hover:border-[#C85A17] hover:bg-[#FFF9F2]'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="text-sm font-black text-slate-900 truncate">{u.name}</span>
                          {u.customerNumber ? (
                            <span className="text-[10px] font-black text-slate-400 tabular-nums">
                              #{u.customerNumber}
                            </span>
                          ) : null}
                          <span
                            className={`px-1.5 py-0.5 rounded-md text-[10px] font-extrabold ${
                              u.role === 'supplier'
                                ? 'bg-indigo-100 text-indigo-800'
                                : 'bg-amber-100 text-amber-900'
                            }`}
                          >
                            {u.role === 'supplier' ? 'ספק' : 'לקוח'}
                          </span>
                        </div>
                        <div className="text-[11px] font-semibold text-slate-500 mt-0.5 tabular-nums" dir="ltr">
                          {u.phone || 'ללא טלפון'}
                        </div>
                      </div>
                      <div className="text-left shrink-0">
                        <div
                          className={`text-xs font-black tabular-nums ${
                            bal > 0.005
                              ? 'text-red-700'
                              : bal < -0.005
                              ? 'text-emerald-700'
                              : 'text-slate-400'
                          }`}
                        >
                          {Math.abs(bal) > 0.005
                            ? bal > 0
                              ? `חוב ${formatCompactILS(bal)}`
                              : `זכות ${formatCompactILS(Math.abs(bal))}`
                            : 'מאוזן'}
                        </div>
                        {isSelected && (
                          <span className="text-[10px] font-extrabold text-emerald-700">✓ נבחר</span>
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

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
