import React, { useEffect, useState, useMemo, useCallback } from 'react';
import { Plus, Minus, Search, ChevronDown, ChevronUp, LayoutGrid, List, ArrowDownWideNarrow, RefreshCw, Zap, Trash2, X, Edit3, Share2 } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { ensureInitialCloudHydration } from '../lib/supabaseSync';
import { isProductActiveForPricingMode } from '../lib/storefrontConfig';
import { filterUsersByNameOrPhone, getPhoneLast4 } from '../lib/whatsappParser';
import { buildWhatsAppShareUrl, formatOrderWhatsApp } from '../lib/whatsappFormat';
import {
  computeEffectiveOrderTotal,
  formatFridayLabel,
  formatHebrewDate,
  formatILS,
  getActiveWeekRange,
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
} from '../lib/format';
import { getPaymentVisualState } from '../components/SupplierInvoiceSheet';
import { useFriday } from '../context/FridayContext';
import { useContactDrawer } from '../context/ContactDrawerContext';
import { FridaySelector } from '../components/FridaySelector';
import { OrderCard } from '../components/OrderCard';
import { BottomSheet } from '../components/BottomSheet';
import { QuickPaymentSheet } from '../components/QuickPaymentSheet';
import { QuickAdminOrderModal } from '../components/QuickAdminOrderModal';
import type {
  AdminProduct,
  BusinessSettings,
  Order,
  OrderStatus,
  PaymentMethod,
  Transaction,
  User,
} from '../types';

type OrdersQuickFilter =
  | 'all'
  | 'private'
  | 'suppliers'
  | 'subsidized'
  | 'unpaid'
  | 'manual'
  | 'auto'
  | 'deleted';

export function CustomerOrdersPage() {
  const { fridayDate: globalFriday, refreshTick } = useFriday();
  const { openContactById } = useContactDrawer();
  const [fridayDate, setFridayDate] = useState(globalFriday);
  const [quickFilter, setQuickFilter] = useState<OrdersQuickFilter>('all');
  const [statusFilter, setStatusFilter] = useState('');
  const [viewMode, setViewMode] = useState<'list' | 'cards'>('list');
  const [quickAdminOpen, setQuickAdminOpen] = useState(false);
  const [sortBy, setSortBy] = useState<'newest' | 'amount_desc' | 'amount_asc'>('newest');
  const [allTypesWeekOrders, setAllTypesWeekOrders] = useState<Order[]>([]);
  const [deletedOrders, setDeletedOrders] = useState<Order[]>([]);
  const [recentOrdersHistory, setRecentOrdersHistory] = useState<Order[]>([]);
  const [quickCustSearch, setQuickCustSearch] = useState('');
  const [showAllRecentCusts, setShowAllRecentCusts] = useState(false);
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [allNonAdminUsers, setAllNonAdminUsers] = useState<User[]>([]);
  const [bizSettings, setBizSettings] = useState<BusinessSettings | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const [refreshingCloud, setRefreshingCloud] = useState(false);
  const [error, setError] = useState('');
  const [saveToast, setSaveToast] = useState('');
  const [confirmDeleteUser, setConfirmDeleteUser] = useState<User | null>(null);
  const [deletingUser, setDeletingUser] = useState(false);
  const [confirmTableDeleteOrder, setConfirmTableDeleteOrder] = useState<Order | null>(null);
  const [deletingOrder, setDeletingOrder] = useState(false);
  const [confirmCleanupOpen, setConfirmCleanupOpen] = useState(false);
  const [cleaningStuck, setCleaningStuck] = useState(false);

  // סנכרון מול בחירת יום השישי בכותרת המובייל
  useEffect(() => {
    setFridayDate(globalFriday);
  }, [globalFriday]);

  // חלונית Bottom Sheet יצירה / עריכה
  const [modalOpen, setModalOpen] = useState(false);
  const [editingOrder, setEditingOrder] = useState<Order | null>(null);
  const [formFriday, setFormFriday] = useState(() => getActiveWeekRange().fridayDate);
  const [selectedUserId, setSelectedUserId] = useState('');
  const [userSearch, setUserSearch] = useState('');
  const [recipientName, setRecipientName] = useState('');
  const [deliveryFee, setDeliveryFee] = useState('0');
  const [discountMode, setDiscountMode] = useState<'fixed' | 'percent'>('fixed');
  const [discountValue, setDiscountValue] = useState('0');
  const [includeVat, setIncludeVat] = useState(false);
  const [isUnpaidLocked, setIsUnpaidLocked] = useState(true);
  const [paidAmount, setPaidAmount] = useState('0');
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('paybox');
  const [notes, setNotes] = useState('');
  const [quantities, setQuantities] = useState<Record<number, number>>({});
  const [saving, setSaving] = useState(false);

  // חלונית תשלום מהיר
  const [payOrder, setPayOrder] = useState<Order | null>(null);

  // חלונית כרטסת לקוח
  const [ledgerData, setLedgerData] = useState<{
    user: User;
    orders: Order[];
    transactions: Transaction[];
  } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const allTypesQs = new URLSearchParams();
      if (fridayDate) allTypesQs.set('friday_date', fridayDate);

      const [allTypesRes, deletedRes, allCustOrdRes, prodRes, usrRes, setRes] = await Promise.all([
        apiFetch<{ orders: Order[] }>(`/api/orders?${allTypesQs.toString()}`),
        apiFetch<{ orders: Order[] }>('/api/orders?status=deleted_by_vendor&include_deleted=true'),
        apiFetch<{ orders: Order[] }>('/api/orders?order_type=customer'),
        apiFetch<{ products: AdminProduct[] }>('/api/products'),
        apiFetch<{ users: User[] }>('/api/users'),
        apiFetch<{ settings: BusinessSettings }>('/api/settings'),
      ]);
      setAllTypesWeekOrders(allTypesRes.orders);
      setDeletedOrders(deletedRes.orders);
      setRecentOrdersHistory(allCustOrdRes.orders);
      setProducts(prodRes.products.filter((p) => isProductActiveForPricingMode(p)));
      setAllNonAdminUsers(usrRes.users.filter((u) => u.role !== 'admin'));
      setUsers(usrRes.users.filter((u) => u.role === 'customer'));
      setBizSettings(setRes.settings);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת ההזמנות');
    } finally {
      setLoading(false);
    }
  }, [fridayDate]);

  const handleQuickCloudRefresh = async () => {
    setRefreshingCloud(true);
    try {
      await ensureInitialCloudHydration(true);
      await loadData();
    } finally {
      setRefreshingCloud(false);
    }
  };

  useEffect(() => {
    loadData();
  }, [loadData, refreshTick]);

  const recentCustomers = useMemo(() => {
    const orderRank = new Map<number, number>();
    recentOrdersHistory.forEach((o, idx) => {
      if (o.user_id && !orderRank.has(o.user_id)) {
        orderRank.set(o.user_id, idx);
      }
    });
    return [...users].sort((a, b) => {
      const ra = orderRank.has(a.id) ? orderRank.get(a.id)! : 999999;
      const rb = orderRank.has(b.id) ? orderRank.get(b.id)! : 999999;
      if (ra !== rb) return ra - rb;
      return b.id - a.id;
    });
  }, [users, recentOrdersHistory]);

  const filteredOrders = useMemo(() => {
    let base =
      quickFilter === 'deleted' ? [...deletedOrders] : [...allTypesWeekOrders];

    if (quickFilter !== 'deleted') {
      if (quickFilter === 'private') {
        base = base.filter((o) => o.order_type === 'customer');
      } else if (quickFilter === 'suppliers') {
        base = base.filter((o) => o.order_type === 'supplier');
      } else if (quickFilter === 'subsidized') {
        base = base.filter((o) => o.order_type === 'charity');
      } else if (quickFilter === 'unpaid') {
        base = base.filter(
          (o) =>
            o.status !== 'cancelled' &&
            o.order_type !== 'charity' &&
            computeEffectiveOrderTotal(o) > (Number(o.paid_amount) || 0)
        );
      } else if (quickFilter === 'manual') {
        base = base.filter((o) => o.source !== 'auto');
      } else if (quickFilter === 'auto') {
        base = base.filter((o) => o.source === 'auto');
      }

      if (statusFilter === 'pending') {
        base = base.filter((o) => o.status === 'pending' || o.status === 'awaiting_approval');
      } else if (statusFilter) {
        base = base.filter((o) => o.status === statusFilter);
      }
    }

    const q = quickCustSearch.trim().toLowerCase();
    if (q) {
      const qDigits = q.replace(/\D/g, '');
      const userById = new Map(allNonAdminUsers.map((u) => [u.id, u]));
      base = base.filter((o) => {
        const u = o.user_id ? userById.get(o.user_id) : undefined;
        const phoneDigits = String(u?.phone || o.user_phone || '').replace(/\D/g, '');
        const itemsText = o.items.map((it) => it.product_name).join(' ').toLowerCase();
        return (
          o.recipient_name.toLowerCase().includes(q) ||
          String(o.id).includes(q) ||
          (o.notes || '').toLowerCase().includes(q) ||
          itemsText.includes(q) ||
          (qDigits.length >= 2 && phoneDigits.includes(qDigits))
        );
      });
    }

    const copy = [...base];
    if (sortBy === 'amount_desc') {
      copy.sort((a, b) => computeEffectiveOrderTotal(b) - computeEffectiveOrderTotal(a));
    } else if (sortBy === 'amount_asc') {
      copy.sort((a, b) => computeEffectiveOrderTotal(a) - computeEffectiveOrderTotal(b));
    } else {
      copy.sort((a, b) => b.id - a.id);
    }
    return copy;
  }, [
    quickFilter,
    deletedOrders,
    allTypesWeekOrders,
    statusFilter,
    quickCustSearch,
    allNonAdminUsers,
    sortBy,
  ]);

  const quickVisibleCustomers = useMemo(() => {
    const base = quickCustSearch.trim()
      ? filterUsersByNameOrPhone(quickCustSearch, recentCustomers)
      : recentCustomers;
    return showAllRecentCusts || quickCustSearch.trim() ? base : base.slice(0, 5);
  }, [recentCustomers, quickCustSearch, showAllRecentCusts]);

  const openCreateModal = (presetUser?: User) => {
    setEditingOrder(null);
    setError('');
    setFormFriday(fridayDate || getActiveWeekRange().fridayDate);
    setSelectedUserId(presetUser ? String(presetUser.id) : '');
    setUserSearch('');
    setRecipientName(presetUser ? presetUser.name : '');
    setDeliveryFee(String(bizSettings?.default_delivery_fee ?? 0));
    if (presetUser && (presetUser.discount_percent ?? 0) > 0) {
      setDiscountMode('percent');
      setDiscountValue(String(presetUser.discount_percent));
    } else {
      setDiscountMode('fixed');
      setDiscountValue('0');
    }
    setIncludeVat(false);
    setIsUnpaidLocked(true);
    setPaidAmount('0');
    setPaymentMethod('paybox');
    setNotes('');
    setQuantities({});
    setModalOpen(true);
  };

  const openEditModal = (o: Order) => {
    setEditingOrder(o);
    setError('');
    setFormFriday(o.friday_date || fridayDate || getActiveWeekRange().fridayDate);
    setSelectedUserId(o.user_id ? String(o.user_id) : '');
    setUserSearch('');
    setRecipientName(o.recipient_name);
    setDeliveryFee(String(o.delivery_fee));
    if ((o.discount_percent ?? 0) > 0) {
      setDiscountMode('percent');
      setDiscountValue(String(o.discount_percent));
    } else {
      setDiscountMode('fixed');
      setDiscountValue(String(o.credit_discount));
    }
    setIncludeVat(Boolean(o.include_vat));
    setIsUnpaidLocked((Number(o.paid_amount) || 0) <= 0);
    setPaidAmount(String(o.paid_amount));
    setNotes(o.notes);
    const qMap: Record<number, number> = {};
    for (const it of o.items) {
      qMap[it.product_id] = it.quantity;
    }
    setQuantities(qMap);
    setModalOpen(true);
  };

  const selectedCustomer = useMemo(
    () => allNonAdminUsers.find((u) => String(u.id) === selectedUserId) || null,
    [allNonAdminUsers, selectedUserId]
  );

  const filteredCustomers = useMemo(
    () => filterUsersByNameOrPhone(userSearch, users),
    [userSearch, users]
  );

  const getCustomerUnitPrice = (p: AdminProduct) => {
    if (editingOrder?.order_type === 'charity') return 0;
    const ov = selectedCustomer?.custom_prices?.[p.id];
    if (ov !== undefined && !Number.isNaN(Number(ov)) && Number(ov) >= 0) return Number(ov);
    if (editingOrder?.order_type === 'supplier') return p.supplier_price;
    return p.preorder_price;
  };

  const draftTotals = useMemo(() => {
    let sub = 0;
    for (const p of products) {
      const q = quantities[p.id] || 0;
      if (q > 0) sub += q * getCustomerUnitPrice(p);
    }
    const dv = Math.max(0, Number(discountValue) || 0);
    const discILS = discountMode === 'percent' ? Math.round(((sub * Math.min(100, dv)) / 100) * 100) / 100 : dv;
    const preVat = Math.max(0, Math.round((sub + (Number(deliveryFee) || 0) - discILS) * 100) / 100);
    const vat = includeVat ? Math.round(preVat * 0.18 * 100) / 100 : 0;
    return { total: Math.round((preVat + vat) * 100) / 100, vat, discILS };
  }, [products, quantities, deliveryFee, discountMode, discountValue, includeVat, selectedCustomer, editingOrder]);

  const handleSaveOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!recipientName.trim()) {
      setError('יש להזין שם לקוח');
      return;
    }
    const items = Object.entries(quantities)
      .filter(([, q]) => q > 0)
      .map(([product_id, quantity]) => ({ product_id: Number(product_id), quantity }));

    if (items.length === 0) {
      setError('יש לבחור לפחות מוצר אחד');
      return;
    }

    const safeFriday = formFriday || fridayDate || getActiveWeekRange().fridayDate;
    const wasEditing = Boolean(editingOrder);
    const effectivePaid = isUnpaidLocked ? 0 : Math.max(0, Number(paidAmount) || 0);
    setSaving(true);
    setError('');
    try {
      const dv = Math.max(0, Number(discountValue) || 0);
      const discPayload = {
        credit_discount: discountMode === 'fixed' ? dv : 0,
        discount_percent: discountMode === 'percent' ? Math.min(100, dv) : 0,
        include_vat: includeVat,
      };
      if (editingOrder) {
        await apiFetch(`/api/orders/${editingOrder.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            friday_date: safeFriday,
            recipient_name: recipientName.trim(),
            delivery_fee: Number(deliveryFee) || 0,
            ...discPayload,
            paid_amount: effectivePaid,
            payment_method: paymentMethod,
            notes: notes.trim(),
            price_tier:
              editingOrder.order_type === 'supplier' ? 'supplier_price' : 'preorder_price',
            items,
          }),
        });
      } else {
        await apiFetch('/api/orders', {
          method: 'POST',
          body: JSON.stringify({
            friday_date: safeFriday,
            order_type: 'customer',
            price_tier: 'preorder_price',
            user_id: selectedUserId ? Number(selectedUserId) : null,
            recipient_name: recipientName.trim(),
            delivery_fee: Number(deliveryFee) || 0,
            ...discPayload,
            paid_amount: effectivePaid,
            payment_method: paymentMethod,
            notes: notes.trim(),
            items,
          }),
        });
      }
      setModalOpen(false);
      await loadData();
      setSaveToast(wasEditing ? '✓ ההזמנה עודכנה' : '✓ ההזמנה נשמרה');
      window.setTimeout(() => setSaveToast(''), 3500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת ההזמנה');
    } finally {
      setSaving(false);
    }
  };

  const handleCycleStatus = async (order: Order, nextStatus: OrderStatus) => {
    setAllTypesWeekOrders((prev) =>
      prev.map((o) => (o.id === order.id ? { ...o, status: nextStatus } : o))
    );
    await apiFetch(`/api/orders/${order.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        status: nextStatus,
        ...(nextStatus === 'cancelled' ? { cancelled_by: 'vendor' } : {}),
      }),
    });
    if (
      nextStatus === 'cancelled' ||
      order.status === 'cancelled' ||
      nextStatus === 'deleted_by_vendor' ||
      order.status === 'deleted_by_vendor'
    ) {
      await loadData();
    }
  };

  const handleConfirmQuickPay = async (
    orderId: number,
    paid: number,
    method: PaymentMethod
  ) => {
    await apiFetch(`/api/orders/${orderId}`, {
      method: 'PATCH',
      body: JSON.stringify({ paid_amount: paid, payment_method: method }),
    });
    await loadData();
  };

  const showToast = (msg: string) => {
    setSaveToast(msg);
    window.setTimeout(() => setSaveToast(''), 3800);
  };

  const buildOrderDeleteQuery = (ord?: Order, permanent = false) => {
    const qs = new URLSearchParams();
    if (permanent) qs.set('permanent', 'true');
    if (ord?.recipient_name) qs.set('recipient', ord.recipient_name);
    if (ord?.friday_date) qs.set('friday', ord.friday_date);
    const s = qs.toString();
    return s ? `?${s}` : '';
  };

  const handleDelete = async (id: number, fallbackOrder?: Order) => {
    const safeId = id !== undefined && id !== null && !Number.isNaN(Number(id)) ? String(id) : '0';
    setAllTypesWeekOrders((prev) =>
      prev.filter((o) => String(o.id) !== safeId && (!fallbackOrder || o !== fallbackOrder))
    );
    await apiFetch(`/api/orders/${encodeURIComponent(safeId)}${buildOrderDeleteQuery(fallbackOrder, false)}`, {
      method: 'DELETE',
    });
    await loadData();
    showToast('✓ ההזמנה הועברה להזמנות שנמחקו וסונכרנה לענן');
  };

  const handlePermanentDelete = async (id: number, fallbackOrder?: Order) => {
    const safeId = id !== undefined && id !== null && !Number.isNaN(Number(id)) ? String(id) : '0';
    setAllTypesWeekOrders((prev) =>
      prev.filter((o) => String(o.id) !== safeId && (!fallbackOrder || o !== fallbackOrder))
    );
    setDeletedOrders((prev) =>
      prev.filter((o) => String(o.id) !== safeId && (!fallbackOrder || o !== fallbackOrder))
    );
    await apiFetch(`/api/orders/${encodeURIComponent(safeId)}${buildOrderDeleteQuery(fallbackOrder, true)}`, {
      method: 'DELETE',
    });
    await loadData();
    showToast('✓ ההזמנה נמחקה סופית מהמערכת וסונכרנה לענן');
  };

  const handleDeleteQuickCustomer = async (u: User) => {
    setDeletingUser(true);
    try {
      const qs = new URLSearchParams();
      if (u.name) qs.set('name', u.name);
      if (u.phone) qs.set('phone', u.phone);
      await apiFetch(`/api/users/${encodeURIComponent(String(u.id))}?${qs.toString()}`, {
        method: 'DELETE',
      });
      setConfirmDeleteUser(null);
      await loadData();
      showToast(`✓ הלקוח "${u.name}" הוסר מהרשימה וסונכרן לענן`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה במחיקת הלקוח');
    } finally {
      setDeletingUser(false);
    }
  };

  const handleCleanupStuckOrders = async () => {
    setCleaningStuck(true);
    try {
      const res = await apiFetch<{ ok: boolean; removedCount: number }>('/api/orders/cleanup-stuck', {
        method: 'POST',
      });
      setConfirmCleanupOpen(false);
      await loadData();
      showToast(
        res.removedCount > 0
          ? `✓ נוקו ${res.removedCount} הזמנות תקועות/ריקות וסונכרנו לענן`
          : '✓ לא נמצאו הזמנות תקועות או ריקות'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בניקוי הזמנות תקועות');
    } finally {
      setCleaningStuck(false);
    }
  };

  const openCustomerLedger = async (userId: number) => {
    const res = await apiFetch<{ user: User; orders: Order[]; transactions: Transaction[] }>(
      `/api/users/${userId}/ledger`
    );
    setLedgerData(res);
  };

  const consolidatedSummary = useMemo(() => {
    const activeVisible = filteredOrders.filter(
      (o) => o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
    );
    const productTotals = new Map<string, number>();
    let totalUnits = 0;
    let totalAmount = 0;
    let totalPaid = 0;
    for (const o of activeVisible) {
      if (o.order_type !== 'charity') {
        totalAmount += computeEffectiveOrderTotal(o);
        totalPaid += Number(o.paid_amount) || 0;
      }
      for (const it of o.items) {
        const qty = Number(it.quantity) || 0;
        totalUnits += qty;
        productTotals.set(it.product_name, (productTotals.get(it.product_name) || 0) + qty);
      }
    }
    const productBreakdown = Array.from(productTotals.entries()).sort((a, b) => b[1] - a[1]);
    const roundedTotal = Math.round(totalAmount * 100) / 100;
    const roundedPaid = Math.round(totalPaid * 100) / 100;
    return {
      count: activeVisible.length,
      totalUnits,
      totalAmount: roundedTotal,
      totalPaid: roundedPaid,
      unpaid: Math.max(0, Math.round((roundedTotal - roundedPaid) * 100) / 100),
      productBreakdown,
    };
  }, [filteredOrders]);

  const totals = {
    totalAmount: consolidatedSummary.totalAmount,
    totalPaid: consolidatedSummary.totalPaid,
    unpaid: consolidatedSummary.unpaid,
  };

  return (
    <div className="space-y-4">
      {/* כותרת ובורר תאריך לדסקטופ בלבד — במובייל קיים בורר ב-Header וכפתור הזמנה חדשה בסרגל התחתון */}
      <div className="hidden md:flex md:items-center md:justify-between gap-3">
        <div>
          <h2 className="font-serif text-3xl font-bold text-slateink-800">הזמנות לקוחות</h2>
          <p className="text-sm text-slate-600 mt-1">
            יצירה ועריכת הזמנות, תיעוד תשלומים ושיתוף בוואטסאפ.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2.5">
          <FridaySelector value={fridayDate} onChange={setFridayDate} allowAll />
          <button
            type="button"
            onClick={() => setQuickAdminOpen(true)}
            className="inline-flex items-center gap-1.5 px-4 min-h-[42px] rounded-xl bg-[#2B1B12] hover:bg-[#3f281b] text-amber-50 font-bold text-sm"
          >
            <Zap className="w-4 h-4 text-amber-300" />
            <span>הזמנה מהירה (מנהל)</span>
          </button>
          <button
            type="button"
            onClick={() => openCreateModal()}
            className="inline-flex items-center gap-1.5 px-4 min-h-[42px] rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white font-bold text-sm"
          >
            <Plus className="w-4 h-4" />
            <span>הזמנה חדשה</span>
          </button>
        </div>
      </div>

      {/* כפתור הזמנה מהירה (מנהל) במובייל */}
      <div className="md:hidden">
        <button
          type="button"
          onClick={() => setQuickAdminOpen(true)}
          className="w-full py-2.5 px-4 rounded-xl bg-[#2B1B12] hover:bg-[#3f281b] text-amber-50 font-extrabold text-xs flex items-center justify-center gap-1.5"
        >
          <Zap className="w-4 h-4 text-amber-300" />
          <span>הזמנה מהירה (מנהל) — שמור והמשך ללקוח הבא</span>
        </button>
      </div>

      {saveToast && (
        <div className="px-4 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-extrabold flex items-center justify-between shadow-sm">
          <span>{saveToast}</span>
          <button type="button" onClick={() => setSaveToast('')} className="text-xs opacity-80 hover:opacity-100">
            ✕
          </button>
        </div>
      )}

      {/* שורת צ'יפים קומפקטית ודקה ל-5 לקוחות אחרונים */}
      {users.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative w-36 sm:w-48">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={quickCustSearch}
              onChange={(e) => setQuickCustSearch(e.target.value)}
              placeholder="חיפוש חי: שם, טלפון, 4 ספרות או פריט..."
              className="w-full pr-8 pl-2 py-1.5 rounded-xl border border-[#E8D5BE] bg-white text-xs focus:border-[#C85A17] focus:outline-none"
            />
          </div>
          {quickVisibleCustomers.map((u) => (
            <div
              key={u.id}
              className="inline-flex items-center rounded-xl bg-white border border-[#E8D5BE] overflow-hidden"
            >
              <button
                type="button"
                onClick={() => openCreateModal(u)}
                className="px-2.5 py-1.5 hover:bg-[#FFF7ED] text-xs font-bold text-slate-800 inline-flex items-center gap-1 active:scale-[0.98]"
              >
                <Plus className="w-3 h-3 text-[#C85A17] shrink-0" />
                <span>{u.name}</span>
                {getPhoneLast4(u.phone) && (
                  <span className="text-[10px] text-slate-400 tabular-nums">#{getPhoneLast4(u.phone)}</span>
                )}
              </button>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setConfirmDeleteUser(u);
                }}
                className="px-1.5 py-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600 border-r border-[#F3E9DC] transition-colors"
                title={`מחק את ${u.name} מהרשימה`}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}
          {!quickCustSearch.trim() && recentCustomers.length > 5 && (
            <button
              type="button"
              onClick={() => setShowAllRecentCusts((v) => !v)}
              className="px-2.5 py-1.5 rounded-xl bg-white border border-dashed border-[#C85A17]/60 text-[#8A330B] text-xs font-extrabold inline-flex items-center gap-1"
            >
              {showAllRecentCusts ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
              <span>{showAllRecentCusts ? 'פחות' : `+${recentCustomers.length - 5}`}</span>
            </button>
          )}
        </div>
      )}

      {/* כרטיסי סיכום */}
      <div className="grid grid-cols-3 gap-2.5 sm:gap-3 tabular-nums">
        <div className="bg-white rounded-2xl p-3 sm:p-4 border border-[#E8D5BE]/80 shadow-soft">
          <div className="text-[11px] font-semibold text-slate-500">סה״כ</div>
          <div className="text-base sm:text-xl font-extrabold text-slate-900 mt-0.5">
            {formatILS(totals.totalAmount)}
          </div>
        </div>
        <div className="bg-white rounded-2xl p-3 sm:p-4 border border-[#E8D5BE]/80 shadow-soft">
          <div className="text-[11px] font-semibold text-slate-500">שולם</div>
          <div className="text-base sm:text-xl font-extrabold text-emerald-700 mt-0.5">
            {formatILS(totals.totalPaid)}
          </div>
        </div>
        <div className="bg-white rounded-2xl p-3 sm:p-4 border border-[#E8D5BE]/80 shadow-soft">
          <div className="text-[11px] font-semibold text-slate-500">לגבייה</div>
          <div className="text-base sm:text-xl font-extrabold text-red-700 mt-0.5">
            {formatILS(totals.unpaid)}
          </div>
        </div>
      </div>

      {/* סרגל סינון קומפקטי ונקי + מתג תצוגת רשימה / בלוקים */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] p-2.5 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          {/* כפתורי סינון מהירים (Filter Pills) */}
          <div className="flex flex-wrap gap-1">
            {(
              [
                { key: 'all', label: 'הכל' },
                { key: 'private', label: 'פרטי' },
                { key: 'suppliers', label: 'ספקים' },
                { key: 'subsidized', label: 'מסובסדות' },
                { key: 'unpaid', label: 'לא שולם' },
                { key: 'manual', label: 'ידני' },
                { key: 'auto', label: 'אוטומטי' },
                { key: 'deleted', label: 'נמחקו' },
              ] as Array<{ key: OrdersQuickFilter; label: string }>
            ).map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => setQuickFilter(f.key)}
                className={`px-2.5 py-1.5 rounded-xl text-xs font-extrabold transition-colors ${
                  quickFilter === f.key
                    ? f.key === 'deleted'
                      ? 'bg-slate-700 text-white'
                      : 'bg-[#1E242B] text-white'
                    : 'bg-[#FAF6F0] border border-[#E8D5BE] text-slate-700 hover:bg-[#FFF7ED]'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {/* מתג תצוגה: רשימה / בלוקים */}
          <div className="inline-flex items-center p-0.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE]">
            <button
              type="button"
              onClick={() => setViewMode('list')}
              className={`px-3 py-1.5 rounded-lg text-xs font-extrabold inline-flex items-center gap-1 transition-colors ${
                viewMode === 'list' ? 'bg-[#C85A17] text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
              title="תצוגת רשימה קומפקטית"
            >
              <List className="w-3.5 h-3.5" />
              <span>רשימה</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('cards')}
              className={`px-3 py-1.5 rounded-lg text-xs font-extrabold inline-flex items-center gap-1 transition-colors ${
                viewMode === 'cards' ? 'bg-[#C85A17] text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
              title="תצוגת בלוקים"
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>בלוקים</span>
            </button>
          </div>
        </div>

        {/* שורת כלים משנית דקה: סטטוס משלוח, מיון, רענון ענן וניקוי */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#F1E6D8]">
          <div className="flex flex-wrap items-center gap-1.5">
            {quickFilter !== 'deleted' && (
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="px-2.5 py-1 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] text-xs font-bold text-slate-700"
              >
                <option value="">כל השלבים ({ORDER_STATUS_LABELS.pending}..נמסר)</option>
                <option value="pending">ממתין לאישור</option>
                <option value="received">התקבל</option>
                <option value="ready">מוכן למסירה</option>
                <option value="delivered">נמסר</option>
              </select>
            )}

            <div className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE]">
              <ArrowDownWideNarrow className="w-3 h-3 text-slate-500" />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as 'newest' | 'amount_desc' | 'amount_asc')}
                className="text-xs font-bold text-slate-700 bg-transparent focus:outline-none"
              >
                <option value="newest">חדש ביותר</option>
                <option value="amount_desc">סכום: גבוה לנמוך</option>
                <option value="amount_asc">סכום: נמוך לגבוה</option>
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={refreshingCloud}
              onClick={handleQuickCloudRefresh}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-xs font-bold text-emerald-900 disabled:opacity-60"
            >
              <RefreshCw className={`w-3 h-3 ${refreshingCloud ? 'animate-spin' : ''}`} />
              <span>{refreshingCloud ? 'מרענן...' : 'רענן מהענן'}</span>
            </button>

            <button
              type="button"
              disabled={cleaningStuck}
              onClick={() => setConfirmCleanupOpen(true)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-300 text-xs font-bold text-amber-950 disabled:opacity-60"
            >
              <span>נקה תקועות</span>
            </button>
          </div>
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm font-bold">
          {error}
        </div>
      )}

      {loading ? (
        <div className="bg-white rounded-2xl p-10 text-center text-slate-400 border border-[#E8D5BE]">
          טוען הזמנות...
        </div>
      ) : viewMode === 'cards' ? (
        filteredOrders.length === 0 ? (
          <div className="bg-white rounded-2xl p-10 text-center text-slate-500 border border-[#E8D5BE]">
            לא נמצאו הזמנות לפי הסינון הנבחר.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
            {filteredOrders.map((o) => (
              <OrderCard
                key={o.id}
                order={o}
                bizSettings={bizSettings}
                showFridayDate={!fridayDate || quickFilter === 'deleted'}
                onCycleStatus={handleCycleStatus}
                onQuickPay={(ord) => setPayOrder(ord)}
                onEdit={openEditModal}
                onDelete={handleDelete}
                onPermanentDelete={handlePermanentDelete}
                onOpenLedger={openCustomerLedger}
              />
            ))}
          </div>
        )
      ) : (
        <div className="bg-white rounded-2xl border border-[#E8D5BE] overflow-hidden">
          <div className="px-3.5 py-2 bg-[#FAF6F0] border-b border-[#E8D5BE] flex items-center justify-between text-xs font-bold text-slate-600 tabular-nums">
            <span>{filteredOrders.length} הזמנות בתצוגה</span>
            <span>{consolidatedSummary.totalUnits} יחידות פעילות</span>
          </div>

          {filteredOrders.length === 0 ? (
            <div className="p-8 text-center text-slate-500 text-xs">
              לא נמצאו הזמנות לפי הסינון הנבחר.
            </div>
          ) : (
            <div className="divide-y divide-[#F1E6D8]">
              {filteredOrders.map((o) => {
                const effTotal = computeEffectiveOrderTotal(o);
                const payState = getPaymentVisualState({ ...o, total_amount: effTotal });
                const isInactive = o.status === 'cancelled' || o.status === 'deleted_by_vendor';
                const typeInfo =
                  o.order_type === 'supplier'
                    ? { label: 'ספק', cls: 'bg-orange-100 text-[#8A330B]' }
                    : o.order_type === 'charity'
                    ? { label: 'מסובסד', cls: 'bg-purple-100 text-purple-800' }
                    : { label: 'פרטי', cls: 'bg-sky-100 text-sky-800' };
                const isAuto = o.source === 'auto';

                const resolvedPhone = (() => {
                  const direct = String(o.user_phone || '').trim();
                  if (direct.replace(/\D/g, '').length >= 7) return direct;
                  const m = String(o.notes || '').match(/טלפון:\s*([0-9+\-\s]{7,})/);
                  return m ? m[1].trim() : '';
                })();
                const hasPhone = resolvedPhone.replace(/\D/g, '').length >= 7;
                const waUrl = hasPhone
                  ? buildWhatsAppShareUrl(formatOrderWhatsApp(o, bizSettings), resolvedPhone)
                  : '';

                return (
                  <div
                    key={o.id}
                    onClick={() => openEditModal(o)}
                    className={`px-3.5 py-2.5 flex flex-wrap sm:flex-nowrap items-center justify-between gap-2 hover:bg-[#FFFBF5] cursor-pointer transition-colors ${
                      isInactive ? 'opacity-60 grayscale bg-slate-50' : ''
                    }`}
                  >
                    {/* צד ימין: מספר, שם, סוג, מקור (ידני/אוטומטי) ופריטים */}
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[11px] font-bold text-slate-400 tabular-nums">
                          #{o.id}
                        </span>
                        {o.user_id ? (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openContactById(o.user_id!);
                            }}
                            className="font-bold text-sm text-slate-900 hover:text-[#C85A17] hover:underline"
                          >
                            {o.recipient_name}
                          </button>
                        ) : (
                          <span className="font-bold text-sm text-slate-900">{o.recipient_name}</span>
                        )}
                        <span className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${typeInfo.cls}`}>
                          {typeInfo.label}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${
                            isAuto
                              ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                              : 'bg-slate-100 text-slate-700 border-slate-300'
                          }`}
                        >
                          {isAuto ? 'אוטומטי' : 'ידני'}
                        </span>
                      </div>
                      <div className="text-xs text-slate-600 truncate">
                        {o.items.map((it) => `${it.quantity}× ${it.product_name}`).join(' · ')}
                      </div>
                    </div>

                    {/* צד שמאל: סכום + כפתורי פעולה מהירים (סטטוס תשלום, עריכה, וואטסאפ, מחיקה) */}
                    <div
                      className="flex items-center gap-1.5 shrink-0 tabular-nums"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <span className="font-extrabold text-sm text-slate-900 ml-1">
                        {o.order_type === 'charity' || isInactive ? '₪0' : formatILS(effTotal)}
                      </span>

                      {isInactive ? (
                        <span className="px-2 py-1 rounded-lg bg-slate-200 text-slate-700 text-[11px] font-bold">
                          {o.status === 'deleted_by_vendor' ? 'נמחקה' : 'בוטלה'}
                        </span>
                      ) : o.order_type === 'charity' ? (
                        <span className="px-2 py-1 rounded-lg bg-purple-50 border border-purple-200 text-purple-800 text-[11px] font-bold">
                          מסובסד
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setPayOrder(o)}
                          className={`px-2.5 py-1 rounded-lg text-[11px] font-extrabold border ${payState.badgeCls}`}
                          title="עדכן סטטוס תשלום"
                        >
                          {payState.label}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => openEditModal(o)}
                        className="p-1.5 rounded-lg bg-[#FAF6F0] hover:bg-slate-100 border border-[#E8D5BE] text-slate-700"
                        title="עריכה"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>

                      {hasPhone && (
                        <a
                          href={waUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="p-1.5 rounded-lg bg-[#25D366]/15 hover:bg-[#25D366]/25 border border-[#25D366]/40 text-[#128C7E]"
                          title="שלח בוואטסאפ"
                        >
                          <Share2 className="w-3.5 h-3.5" />
                        </a>
                      )}

                      <button
                        type="button"
                        onClick={() => setConfirmTableDeleteOrder(o)}
                        className="p-1.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-700"
                        title="מחק הזמנה"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* שורת סיכום תחתונה בתצוגת רשימה */}
          {filteredOrders.length > 0 && (
            <div className="px-3.5 py-3 bg-[#FAF6F0] border-t border-[#E8D5BE] space-y-1.5 text-xs tabular-nums">
              <div className="flex flex-wrap items-center justify-between gap-2 font-extrabold">
                <span className="text-slate-900">
                  סה״כ ({consolidatedSummary.count} הזמנות פעילות · {consolidatedSummary.totalUnits} יח׳)
                </span>
                <div className="flex items-center gap-3">
                  <span className="text-[#C85A17] text-sm">
                    {formatILS(consolidatedSummary.totalAmount)}
                  </span>
                  <span className="text-emerald-700">
                    שולם: {formatILS(consolidatedSummary.totalPaid)}
                  </span>
                </div>
              </div>
              {consolidatedSummary.productBreakdown.length > 0 && (
                <div className="text-[11px] font-semibold text-slate-600">
                  {consolidatedSummary.productBreakdown
                    .map(([name, qty]) => `${name}: ${qty}`)
                    .join(' · ')}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* חלונית Bottom Sheet יצירה / עריכת הזמנה עם כפתורי +/- גדולים */}
      <BottomSheet
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingOrder ? `עריכת הזמנה #${editingOrder.id}` : 'הזמנת לקוח חדשה'}
        subtitle="מחירון הזמנה מוקדמת (preorder_price)"
        maxWidthClass="md:max-w-2xl"
      >
        <form onSubmit={handleSaveOrder} noValidate className="space-y-4">
          {error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-300 text-red-800 text-xs font-bold">
              {error}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">תאריך שישי</label>
              <input
                type="date"
                required
                value={formFriday}
                onChange={(e) => setFormFriday(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7]"
              />
            </div>
            {!editingOrder && (
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  לקוח רשום (שם / 4 ספרות)
                </label>
                <input
                  type="text"
                  value={userSearch}
                  onChange={(e) => setUserSearch(e.target.value)}
                  placeholder="חיפוש מהיר (1015)..."
                  className="w-full px-3 py-1.5 mb-1.5 rounded-xl border border-[#E8D5BE] bg-white text-xs"
                />
                <select
                  value={selectedUserId}
                  onChange={(e) => {
                    setSelectedUserId(e.target.value);
                    const found = users.find((u) => String(u.id) === e.target.value);
                    if (found) {
                      setRecipientName(found.name);
                      if ((found.discount_percent ?? 0) > 0) {
                        setDiscountMode('percent');
                        setDiscountValue(String(found.discount_percent));
                      }
                    }
                  }}
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7]"
                >
                  <option value="">לקוח מזדמן</option>
                  {filteredCustomers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} {u.phone ? `(${getPhoneLast4(u.phone)})` : ''}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className={editingOrder ? 'sm:col-span-2' : ''}>
              <label className="block text-xs font-semibold text-slate-600 mb-1">שם הלקוח</label>
              <input
                type="text"
                required
                value={recipientName}
                onChange={(e) => setRecipientName(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7]"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1.5">
              מוצרים (השתמש בכפתורי + / - ללא מקלדת)
            </label>
            <div className="max-h-60 overflow-y-auto border border-[#E8D5BE] rounded-2xl divide-y divide-[#F3E9DC]">
              {products.map((p) => {
                const q = quantities[p.id] || 0;
                return (
                  <div
                    key={p.id}
                    className={`flex items-center justify-between px-3.5 py-2.5 ${
                      q > 0 ? 'bg-[#FFF7ED]/70' : 'bg-white'
                    }`}
                  >
                    <div>
                      <div className="font-bold text-sm">{p.name}</div>
                      <div className="text-xs text-slate-500 tabular-nums">
                        {formatILS(getCustomerUnitPrice(p))}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() =>
                          setQuantities((prev) => ({
                            ...prev,
                            [p.id]: Math.max(0, (prev[p.id] || 0) - 1),
                          }))
                        }
                        className="w-10 h-10 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center active:scale-95"
                      >
                        <Minus className="w-4 h-4" />
                      </button>
                      <span className="min-w-[32px] text-center tabular-nums font-extrabold text-base">
                        {q}
                      </span>
                      <button
                        type="button"
                        onClick={() =>
                          setQuantities((prev) => ({ ...prev, [p.id]: (prev[p.id] || 0) + 1 }))
                        }
                        className="w-10 h-10 rounded-xl bg-[#C85A17] text-white flex items-center justify-center active:scale-95"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">משלוח (₪)</label>
              <input
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                dir="ltr"
                value={deliveryFee}
                onChange={(e) => setDeliveryFee(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] text-left tabular-nums font-bold"
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-semibold text-slate-600">הנחה</label>
                <button
                  type="button"
                  onClick={() => setDiscountMode((m) => (m === 'fixed' ? 'percent' : 'fixed'))}
                  className="text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-amber-100 text-amber-900"
                >
                  {discountMode === 'fixed' ? '₪' : '%'}
                </button>
              </div>
              <input
                type="number"
                inputMode="decimal"
                min="0"
                step="any"
                dir="ltr"
                value={discountValue}
                onChange={(e) => setDiscountValue(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] text-left tabular-nums font-bold"
              />
            </div>
          </div>

          {editingOrder?.order_type !== 'charity' && (
            <div className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold text-slate-700">מצב תשלום</span>
                <div className="inline-flex p-0.5 rounded-xl bg-white border border-[#E8D5BE] text-xs font-extrabold">
                  <button
                    type="button"
                    onClick={() => {
                      setIsUnpaidLocked(true);
                      setPaidAmount('0');
                    }}
                    className={`px-3.5 py-1 rounded-lg transition-colors ${
                      isUnpaidLocked
                        ? 'bg-[#1E242B] text-white'
                        : 'text-slate-600 hover:bg-[#FAF6F0]'
                    }`}
                  >
                    לא שולם
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setIsUnpaidLocked(false);
                      if (Number(paidAmount) <= 0 && draftTotals.total > 0) {
                        setPaidAmount(String(draftTotals.total));
                      }
                    }}
                    className={`px-3.5 py-1 rounded-lg transition-colors ${
                      !isUnpaidLocked
                        ? 'bg-emerald-700 text-white'
                        : 'text-slate-600 hover:bg-[#FAF6F0]'
                    }`}
                  >
                    שולם / חלקי
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">שולם (₪)</label>
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="any"
                    dir="ltr"
                    disabled={isUnpaidLocked}
                    value={isUnpaidLocked ? '0' : paidAmount}
                    onChange={(e) => setPaidAmount(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed text-left tabular-nums font-bold"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">אמצעי תשלום</label>
                  <select
                    disabled={isUnpaidLocked}
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value as PaymentMethod)}
                    className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                  >
                    {(['cash', 'paybox', 'transfer'] as const).map((pm) => (
                      <option key={pm} value={pm}>
                        {PAYMENT_METHOD_LABELS[pm]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </div>
          )}

          <label className="inline-flex items-center gap-2.5 px-3 py-2 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={includeVat}
              onChange={(e) => setIncludeVat(e.target.checked)}
              className="w-4 h-4 rounded accent-[#C85A17]"
            />
            <span className="text-xs font-bold text-slate-800">+ מע״מ 18%</span>
            {includeVat && (
              <span className="text-xs font-extrabold text-[#C85A17] tabular-nums">
                ({formatILS(draftTotals.vat)})
              </span>
            )}
          </label>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">הערות</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="w-full px-3 py-2.5 rounded-xl border border-[#E8D5BE]"
            />
          </div>

          <div className="bg-[#FAF6F0] rounded-2xl p-4 border border-[#E8D5BE] flex items-center justify-between">
            <span className="font-bold text-slate-700">סה״כ להזמנה:</span>
            <span className="font-extrabold text-2xl text-[#C85A17] tabular-nums">
              {formatILS(draftTotals.total)}
            </span>
          </div>

          <div className="flex flex-col sm:flex-row gap-2">
            <button
              type="submit"
              disabled={saving}
              className="flex-1 min-h-[50px] rounded-2xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-60 text-white font-extrabold text-base"
            >
              {saving ? 'שומר...' : 'שמור הזמנה'}
            </button>
            {editingOrder && (
              <button
                type="button"
                disabled={saving}
                onClick={() => {
                  const target = editingOrder;
                  setModalOpen(false);
                  setConfirmTableDeleteOrder(target);
                }}
                className="min-h-[50px] px-4 rounded-2xl bg-red-50 hover:bg-red-100 border border-red-300 text-red-700 font-extrabold text-sm inline-flex items-center justify-center gap-1.5"
              >
                <Trash2 className="w-4 h-4 shrink-0" />
                <span>מחק הזמנה</span>
              </button>
            )}
          </div>
        </form>
      </BottomSheet>

      {/* חלונית תשלום מהיר */}
      <QuickPaymentSheet
        order={payOrder}
        onClose={() => setPayOrder(null)}
        onConfirm={handleConfirmQuickPay}
      />

      {/* חלונית כרטסת לקוח מאוחדת */}
      <BottomSheet
        open={Boolean(ledgerData)}
        onClose={() => setLedgerData(null)}
        title={ledgerData ? `כרטסת לקוח — ${ledgerData.user.name}` : ''}
        subtitle={
          ledgerData ? `יתרה נוכחית: ${formatILS(ledgerData.user.balance)}` : undefined
        }
        maxWidthClass="md:max-w-2xl"
      >
        {ledgerData && (
          <div className="space-y-4">
            <div>
              <h4 className="text-sm font-bold text-slate-800 mb-2">היסטוריית הזמנות</h4>
              <div className="divide-y divide-[#F3E9DC] border border-[#E8D5BE] rounded-2xl overflow-hidden">
                {ledgerData.orders.map((o) => (
                  <div key={o.id} className="p-3.5 bg-white flex items-center justify-between gap-2 text-xs">
                    <div>
                      <div className="font-bold text-slate-900">
                        {formatFridayLabel(o.friday_date)} (#{o.id})
                      </div>
                      <div className="text-slate-500 mt-0.5">
                        {o.items.map((i) => `${i.quantity} ${i.product_name}`).join(', ')}
                      </div>
                    </div>
                    <div className="text-left tabular-nums shrink-0">
                      <div className="font-bold text-slate-900">{formatILS(o.total_amount)}</div>
                      <div className="text-emerald-700">שולם: {formatILS(o.paid_amount)}</div>
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {ledgerData.transactions.length > 0 && (
              <div>
                <h4 className="text-sm font-bold text-slate-800 mb-2">תשלומים שנרשמו</h4>
                <div className="divide-y divide-[#F3E9DC] border border-[#E8D5BE] rounded-2xl overflow-hidden">
                  {ledgerData.transactions.map((t) => (
                    <div key={t.id} className="p-3 bg-[#FDFBF7] flex items-center justify-between text-xs tabular-nums">
                      <div>
                        <span className="font-bold">{t.category}</span> · {formatHebrewDate(t.date)} ·{' '}
                        {PAYMENT_METHOD_LABELS[t.payment_method]}
                      </div>
                      <span className="font-extrabold text-emerald-700">+{formatILS(t.amount)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </BottomSheet>

      <QuickAdminOrderModal
        open={quickAdminOpen}
        onClose={() => setQuickAdminOpen(false)}
        onOrderSaved={() => void loadData()}
      />

      {/* מודאל מחיקת לקוח מכפתור הקיצור בראש המסך */}
      {confirmDeleteUser && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => !deletingUser && setConfirmDeleteUser(null)}
        >
          <div
            className="max-w-xs w-full bg-white rounded-3xl border border-red-200 shadow-card p-5 space-y-3.5 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-12 h-12 rounded-full bg-red-100 text-red-600 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>
            <h3 className="font-serif text-lg font-extrabold text-slate-900">
              למחוק את {confirmDeleteUser.name}?
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              הלקוח והזמנותיו התקועות יוסרו מהרשימה ויסונכרנו מיד ל-Supabase.
            </p>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                disabled={deletingUser}
                onClick={() => setConfirmDeleteUser(null)}
                className="py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-slate-700 font-bold text-xs"
              >
                ביטול
              </button>
              <button
                type="button"
                disabled={deletingUser}
                onClick={() => handleDeleteQuickCustomer(confirmDeleteUser)}
                className="py-2.5 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white font-extrabold text-xs"
              >
                {deletingUser ? 'מוחק...' : 'מחק לקוח'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* מודאל מחיקת הזמנה מהטבלה המרוכזת או מחלונית העריכה */}
      {confirmTableDeleteOrder && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => !deletingOrder && setConfirmTableDeleteOrder(null)}
        >
          <div
            className="max-w-xs w-full bg-white rounded-3xl border border-red-200 shadow-card p-5 space-y-3.5 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="w-12 h-12 rounded-full bg-red-100 text-red-600 flex items-center justify-center mx-auto">
              <Trash2 className="w-6 h-6" />
            </div>
            <h3 className="font-serif text-lg font-extrabold text-slate-900">
              מחיקת הזמנה #{confirmTableDeleteOrder.id}
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              הזמנה של <strong>{confirmTableDeleteOrder.recipient_name || 'לקוח'}</strong>. ניתן להעביר לסל המחזור או למחוק סופית מהמערכת.
            </p>
            <div className="space-y-2 pt-1">
              {confirmTableDeleteOrder.status !== 'deleted_by_vendor' && (
                <button
                  type="button"
                  disabled={deletingOrder}
                  onClick={async () => {
                    setDeletingOrder(true);
                    try {
                      await handleDelete(confirmTableDeleteOrder.id, confirmTableDeleteOrder);
                      setConfirmTableDeleteOrder(null);
                    } finally {
                      setDeletingOrder(false);
                    }
                  }}
                  className="w-full py-2.5 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white font-extrabold text-xs"
                >
                  {deletingOrder ? 'מוחק...' : '🗑️ מחק הזמנה (העבר לנמחקו)'}
                </button>
              )}
              <button
                type="button"
                disabled={deletingOrder}
                onClick={async () => {
                  setDeletingOrder(true);
                  try {
                    await handlePermanentDelete(confirmTableDeleteOrder.id, confirmTableDeleteOrder);
                    setConfirmTableDeleteOrder(null);
                  } finally {
                    setDeletingOrder(false);
                  }
                }}
                className="w-full py-2.5 rounded-xl bg-red-900 hover:bg-red-950 disabled:opacity-60 text-white font-extrabold text-xs"
              >
                {deletingOrder ? 'מוחק סופית...' : '❌ מחק סופית מהמערכת'}
              </button>
              <button
                type="button"
                disabled={deletingOrder}
                onClick={() => setConfirmTableDeleteOrder(null)}
                className="w-full py-2 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-slate-700 font-bold text-xs"
              >
                ביטול
              </button>
            </div>
          </div>
        </div>
      )}

      {/* מודאל ניקוי הזמנות תקועות/ריקות */}
      {confirmCleanupOpen && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => !cleaningStuck && setConfirmCleanupOpen(false)}
        >
          <div
            className="max-w-xs w-full bg-white rounded-3xl border border-amber-300 shadow-card p-5 space-y-3.5 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-serif text-lg font-extrabold text-slate-900">
              🧹 ניקוי הזמנות תקועות/ריקות
            </h3>
            <p className="text-xs text-slate-600 leading-relaxed">
              הפעולה תאתר ותסיר הזמנות פגומות ללא פריטים, ללא שם לקוח או ללא תאריך תקין, ותשמור מיד את המצב הנקי ל-Supabase.
            </p>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                disabled={cleaningStuck}
                onClick={() => setConfirmCleanupOpen(false)}
                className="py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-slate-700 font-bold text-xs"
              >
                ביטול
              </button>
              <button
                type="button"
                disabled={cleaningStuck}
                onClick={handleCleanupStuckOrders}
                className="py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white font-extrabold text-xs"
              >
                {cleaningStuck ? 'מנקה...' : 'נקה עכשיו'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
