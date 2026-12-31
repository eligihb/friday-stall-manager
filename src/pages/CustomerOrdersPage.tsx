import React, { useEffect, useState, useMemo, useCallback } from 'react';
import { Plus, Minus, Search, ChevronDown, ChevronUp, LayoutGrid, List, RefreshCw, Trash2, X, Edit3, Share2, Sparkles, RotateCcw, History, CheckCircle2, SlidersHorizontal, Clock, Package, Copy, Check, Settings, BookOpen, Store, Repeat } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { downloadCsv } from '../lib/csvExport';
import { TableExportActions } from '../components/TableExportActions';
import { formatOrderEntryDateTime, getOrderProgressMeta, isRecurringOrder } from '../lib/orderProgress';
import { isBeforePreorderCutoff } from '../lib/orderCutoff';
import { ensureInitialCloudHydration } from '../lib/supabaseSync';
import { isProductActiveForPricingMode } from '../lib/storefrontConfig';
import { filterUsersByNameOrPhone, getPhoneLast4 } from '../lib/whatsappParser';
import { buildWhatsAppShareUrl, formatOrderWhatsApp } from '../lib/whatsappFormat';
import {
  computeEffectiveOrderTotal,
  formatFridayLabel,
  formatHebrewDate,
  formatILS,
  formatOrderCode,
  formatOrderFridayTag,
  getActiveWeekRange,
  getFridayTimeframeStyle,
  getNextFridayISO,
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
} from '../lib/format';
import { getPaymentVisualState } from '../components/SupplierInvoiceSheet';
import { useFriday } from '../context/FridayContext';
import { useContactDrawer } from '../context/ContactDrawerContext';
import { FridaySelector } from '../components/FridaySelector';
import { OrderCard } from '../components/OrderCard';
import { BottomSheet } from '../components/BottomSheet';
import { QuickPaymentSheet, type QuickPaymentConfirmOptions } from '../components/QuickPaymentSheet';
import { QuickAdminOrderModal } from '../components/QuickAdminOrderModal';
import { resolveOrderPaymentDisplay } from '../lib/orderPaymentDisplay';
import { BundleOrdersModal, type OrderBundleGroup } from '../components/BundleOrdersModal';
import { ReportExportBar } from '../components/ReportExportBar';
import { IconTooltipButton } from '../components/ui/IconTooltipButton';
import {
  computeOrderFinancials,
  computeUserLedger,
  formatDeliveryDayBadge,
  getOrderPaymentSummary,
  resolveOrderLedgerCoverage,
  type UserLedgerResult,
} from '../lib/accountingEngine';
import { PaymentProofViewerButton } from '../components/PaymentProofUpload';
import { notifyOrderSaved } from '../components/OrderSavedToast';
import { AdvanceOpeningCreditModal, RefundTransactionModal } from '../components/LedgerCreditRefundModals';
import type {
  AdminProduct,
  BusinessSettings,
  Order,
  OrderStatus,
  OrderType,
  PaymentMethod,
  SpecialSaleHistorySuggestion,
  Transaction,
  User,
} from '../types';

type OrdersQuickFilter =
  | 'all'
  | 'private'
  | 'special'
  | 'suppliers'
  | 'subsidized'
  | 'bundles'
  | 'unpaid'
  | 'manual'
  | 'auto'
  | 'deleted';

const SPECIAL_EVENT_PRESETS = ['בית כנסת', 'שבת חתן', 'קידוש / אזכרה', 'אירוע משפחתי'];

export function CustomerOrdersPage() {
  const { fridayDate: globalFriday, refreshTick } = useFriday();
  const { openContactById } = useContactDrawer();
  const [fridayDate, setFridayDate] = useState(globalFriday);
  const [quickFilter, setQuickFilter] = useState<OrdersQuickFilter>(() => {
    try {
      const preset = sessionStorage.getItem('fsm_orders_initial_filter');
      if (preset) {
        sessionStorage.removeItem('fsm_orders_initial_filter');
        if (
          preset === 'special' ||
          preset === 'private' ||
          preset === 'suppliers' ||
          preset === 'subsidized' ||
          preset === 'unpaid'
        ) {
          return preset;
        }
      }
    } catch {
      // ignore
    }
    return 'all';
  });
  const [statusFilter, setStatusFilter] = useState(() => {
    try {
      const preset = sessionStorage.getItem('fsm_orders_initial_status');
      if (preset) {
        sessionStorage.removeItem('fsm_orders_initial_status');
        return preset;
      }
    } catch {
      // ignore
    }
    return '';
  });
  const [viewOrder, setViewOrder] = useState<Order | null>(null);
  const [ledgerInfoTarget, setLedgerInfoTarget] = useState<{
    order: Order;
    label: string;
    ownerName: string;
    ownerId: number | null;
    balance: number | null;
  } | null>(null);
  const [paymentDotInfo, setPaymentDotInfo] = useState<{
    orderId?: number;
    title: string;
    statusLabel: string;
    dotCls: string;
    paid: number;
    billed: number;
    methods: string[];
  } | null>(null);
  const [activeBundleKey, setActiveBundleKey] = useState<string | null>(null);
  const [summaryModalKind, setSummaryModalKind] = useState<'total' | 'paid' | 'unpaid' | null>(null);
  const [bulkSelectMode, setBulkSelectMode] = useState(false);
  const [selectedOrderIds, setSelectedOrderIds] = useState<number[]>([]);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkStatusChoice, setBulkStatusChoice] = useState<OrderStatus>('received');
  const [bulkDeleteConfirmOpen, setBulkDeleteConfirmOpen] = useState(false);
  const [viewMode, setViewMode] = useState<'list' | 'cards'>('list');
  const [quickAdminOpen, setQuickAdminOpen] = useState(false);
  const [quickAdminPresetCustomer, setQuickAdminPresetCustomer] = useState<User | null>(null);
  const [allCustomersModalOpen, setAllCustomersModalOpen] = useState(false);
  const [allCustomersModalSearch, setAllCustomersModalSearch] = useState('');
  const [sortBy, setSortBy] = useState<'friday_desc' | 'newest' | 'oldest' | 'amount_desc' | 'amount_asc' | 'name'>('friday_desc');
  const [cancelReasonChoice, setCancelReasonChoice] = useState<string>('לבקשת הלקוח');
  const [cancelReasonFree, setCancelReasonFree] = useState<string>('');
  const [cancelRejectPending, setCancelRejectPending] = useState<boolean>(true);
  const [cancelPaidResolution, setCancelPaidResolution] = useState<'credit_kept' | 'refund_manual'>('credit_kept');
  const [showDangerDeleteZone, setShowDangerDeleteZone] = useState<boolean>(false);
  const [cancelModalStage, setCancelModalStage] = useState<'menu' | 'cancel_reasons' | 'delete_options'>('menu');
  const [cancelDeleteApprovedPayment, setCancelDeleteApprovedPayment] = useState<boolean>(false);
  const [auditModalOrder, setAuditModalOrder] = useState<Order | null>(null);
  const [unpaidDeliverModalOrder, setUnpaidDeliverModalOrder] = useState<Order | null>(null);
  const [deliverPayMethod, setDeliverPayMethod] = useState<'cash' | 'bit' | 'transfer'>('cash');
  const [deliverBusy, setDeliverBusy] = useState(false);
  const [dotPendingAmounts, setDotPendingAmounts] = useState<Record<number, string>>({});
  const [dotPendingBusyId, setDotPendingBusyId] = useState<number | null>(null);
  const [searchFocused, setSearchFocused] = useState(false);
  const [filterDrawerOpen, setFilterDrawerOpen] = useState(false);
  const [allTypesWeekOrders, setAllTypesWeekOrders] = useState<Order[]>([]);
  const [deletedOrders, setDeletedOrders] = useState<Order[]>([]);
  const [recentOrdersHistory, setRecentOrdersHistory] = useState<Order[]>([]);
  const [quickCustSearch, setQuickCustSearch] = useState('');
  const [showAllRecentCusts, setShowAllRecentCusts] = useState(false);
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [allNonAdminUsers, setAllNonAdminUsers] = useState<User[]>([]);
  const [allTransactions, setAllTransactions] = useState<Transaction[]>([]);
  const [allOrdersForLedger, setAllOrdersForLedger] = useState<Order[]>([]);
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

  // חלון ההזמנה והעריכה המאוחד (UnifiedOrderFlow)
  const [unifiedFlowMode, setUnifiedFlowMode] = useState<'create' | 'edit'>('create');
  const [unifiedFlowOrder, setUnifiedFlowOrder] = useState<Order | null>(null);
  const [unifiedFlowDuplicate, setUnifiedFlowDuplicate] = useState<Order | null>(null);
  const [unifiedFlowOrderType, setUnifiedFlowOrderType] = useState<OrderType>('customer');

  // חלונית תשלום מהיר
  const [payOrder, setPayOrder] = useState<Order | null>(null);

  // חלונית כרטסת לקוח
  const [ledgerData, setLedgerData] = useState<{
    user: User;
    orders: Order[];
    transactions: Transaction[];
  } | null>(null);
  const [ledgerAdvanceOpen, setLedgerAdvanceOpen] = useState(false);
  const [ledgerRefundingTx, setLedgerRefundingTx] = useState<Transaction | null>(null);

  const hasLoadedOrdersOnceRef = React.useRef(false);
  const lastLoadedFridayRef = React.useRef(fridayDate);

  const loadData = useCallback(async (silent = false) => {
    const isFridaySwitch = lastLoadedFridayRef.current !== fridayDate;
    if (!silent && (!hasLoadedOrdersOnceRef.current || isFridaySwitch)) {
      setLoading(true);
    }
    try {
      const allTypesQs = new URLSearchParams();
      if (fridayDate) allTypesQs.set('friday_date', fridayDate);

      const [allTypesRes, deletedRes, allCustOrdRes, allOrdRes, txRes, prodRes, usrRes, setRes] = await Promise.all([
        apiFetch<{ orders: Order[] }>(`/api/orders?${allTypesQs.toString()}`),
        apiFetch<{ orders: Order[] }>('/api/orders?status=deleted_by_vendor&include_deleted=true'),
        apiFetch<{ orders: Order[] }>('/api/orders?order_type=customer'),
        apiFetch<{ orders: Order[] }>('/api/orders'),
        apiFetch<{ transactions: Transaction[] }>('/api/finance/transactions').catch(() => ({ transactions: [] })),
        apiFetch<{ products: AdminProduct[] }>('/api/products'),
        apiFetch<{ users: User[] }>('/api/users'),
        apiFetch<{ settings: BusinessSettings }>('/api/settings'),
      ]);
      setAllTypesWeekOrders(allTypesRes.orders);
      setDeletedOrders(deletedRes.orders);
      setRecentOrdersHistory(allCustOrdRes.orders);
      setAllOrdersForLedger(allOrdRes.orders);
      setAllTransactions(txRes.transactions || []);
      setProducts(prodRes.products.filter((p) => isProductActiveForPricingMode(p)));
      setAllNonAdminUsers(usrRes.users.filter((u) => u.role !== 'admin'));
      setUsers(usrRes.users.filter((u) => u.role === 'customer'));
      setBizSettings(setRes.settings);
      hasLoadedOrdersOnceRef.current = true;
      lastLoadedFridayRef.current = fridayDate;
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
      await loadData(true);
    } finally {
      setRefreshingCloud(false);
    }
  };

  useEffect(() => {
    void loadData(hasLoadedOrdersOnceRef.current && lastLoadedFridayRef.current === fridayDate);
  }, [loadData, refreshTick, fridayDate]);

  const customerStatsMap = useMemo(() => {
    const map = new Map<number, { count: number; totalSpent: number; lastDate: string }>();
    for (const o of recentOrdersHistory) {
      if (!o.user_id || o.status === 'cancelled' || o.status === 'deleted_by_vendor') continue;
      const prev = map.get(o.user_id) || { count: 0, totalSpent: 0, lastDate: '' };
      prev.count += 1;
      prev.totalSpent += Number(o.total_amount) || 0;
      if (o.friday_date && o.friday_date > prev.lastDate) prev.lastDate = o.friday_date;
      map.set(o.user_id, prev);
    }
    return map;
  }, [recentOrdersHistory]);

  const recentCustomers = useMemo(() => {
    return [...users].sort((a, b) => {
      const sa = customerStatsMap.get(a.id);
      const sb = customerStatsMap.get(b.id);
      const countA = sa?.count || 0;
      const countB = sb?.count || 0;
      // עדיפות ללקוחות פעילים (אחרונים / קבועים / גדולים)
      const dateA = sa?.lastDate || '';
      const dateB = sb?.lastDate || '';
      if (dateA !== dateB) return dateB.localeCompare(dateA);
      if (countA !== countB) return countB - countA;
      const spentA = sa?.totalSpent || 0;
      const spentB = sb?.totalSpent || 0;
      if (spentA !== spentB) return spentB - spentA;
      return b.id - a.id;
    });
  }, [users, customerStatsMap]);

  const futureOrdersInfo = useMemo(() => {
    const nextFri = getNextFridayISO();
    const list = recentOrdersHistory
      .filter(
        (o) =>
          o.status !== 'cancelled' &&
          o.status !== 'deleted_by_vendor' &&
          Boolean(o.friday_date) &&
          o.friday_date > nextFri
      )
      .sort((a, b) => a.friday_date.localeCompare(b.friday_date));
    return { count: list.length, nearestDate: list[0]?.friday_date || '' };
  }, [recentOrdersHistory]);

  const modalFilteredCustomers = useMemo(() => {
    const q = allCustomersModalSearch.trim().toLowerCase();
    const qDigits = q.replace(/\D/g, '');
    if (!q) return recentCustomers;
    return recentCustomers.filter((u) => {
      if (u.name.toLowerCase().includes(q)) return true;
      if (String(u.id) === q) return true;
      const phoneDigits = String(u.phone || '').replace(/\D/g, '');
      if (qDigits && phoneDigits.includes(qDigits)) return true;
      return (u.phone || '').toLowerCase().includes(q);
    });
  }, [recentCustomers, allCustomersModalSearch]);

  const openQuickOrderForCustomer = (u: User) => {
    setAllCustomersModalOpen(false);
    setQuickAdminPresetCustomer(u);
    setQuickAdminOpen(true);
  };

  // מקור אמת יחיד: חישוב כרטסת FIFO וסטטוס כיסוי לכל משתמש/משלם לפני הסינון והסיכומים
  const { paidByOrderFromLedger, ledgerByUserId, userByIdMap } = useMemo(() => {
    const paidMap: Record<number, number> = {};
    const ledgerMap: Record<number, UserLedgerResult> = {};
    const uMap = new Map<number, User>(allNonAdminUsers.map((u) => [Number(u.id), u]));
    const uids = new Set<number>();
    for (const o of allTypesWeekOrders) {
      const owner = o.payer_id != null ? Number(o.payer_id) : o.user_id != null ? Number(o.user_id) : null;
      if (owner) uids.add(owner);
    }
    const baseOrders = allOrdersForLedger.length > 0 ? allOrdersForLedger : allTypesWeekOrders;
    for (const uid of uids) {
      const ledger = computeUserLedger({
        userId: uid,
        users: allNonAdminUsers,
        orders: baseOrders,
        products,
        transactions: allTransactions,
      });
      ledgerMap[uid] = ledger;
      for (const [oid, amt] of Object.entries(ledger.paidByOrderId)) {
        paidMap[Number(oid)] = amt;
      }
    }
    return { paidByOrderFromLedger: paidMap, ledgerByUserId: ledgerMap, userByIdMap: uMap };
  }, [allTypesWeekOrders, allOrdersForLedger, allNonAdminUsers, products, allTransactions]);

  const getOrderCoverage = useCallback(
    (o: Order) => {
      const ownerId = o.payer_id != null ? Number(o.payer_id) : o.user_id != null ? Number(o.user_id) : null;
      const ownerUser = ownerId ? userByIdMap.get(ownerId) || null : null;
      const userLedger = ownerId ? ledgerByUserId[ownerId] || null : null;
      const effTotal = computeEffectiveOrderTotal(o);
      return resolveOrderLedgerCoverage({
        order: {
          ...o,
          paid_amount: getOrderPaymentSummary(o, allTransactions, {
            effectiveTotalOverride: computeEffectiveOrderTotal(o),
          }).paidAmount,
        },
        ownerUser,
        userLedger,
        effectiveTotal: effTotal,
      });
    },
    [userByIdMap, ledgerByUserId, allTransactions]
  );

  const filteredOrders = useMemo(() => {
    let base =
      quickFilter === 'deleted' ? [...deletedOrders] : [...allTypesWeekOrders];

    if (quickFilter !== 'deleted') {
      if (quickFilter === 'private') {
        base = base.filter((o) => o.order_type === 'customer');
      } else if (quickFilter === 'special') {
        base = base.filter((o) => o.order_type === 'special');
      } else if (quickFilter === 'suppliers') {
        base = base.filter((o) => o.order_type === 'supplier');
      } else if (quickFilter === 'subsidized') {
        base = base.filter(
          (o) => o.order_type === 'charity' || Boolean(o.subsidized_entity_id)
        );
      } else if (quickFilter === 'bundles') {
        base = base.filter((o) => Boolean(o.bundle_id || o.recurring_template_id));
      } else if (quickFilter === 'unpaid') {
        base = base.filter((o) => getOrderCoverage(o).isCollectibleUnpaid);
      } else if (quickFilter === 'manual') {
        base = base.filter((o) => o.source !== 'auto' && !isRecurringOrder(o));
      } else if (quickFilter === 'auto') {
        base = base.filter((o) => o.source === 'auto' || isRecurringOrder(o));
      }

      if (statusFilter === 'pending') {
        base = base.filter((o) => o.status === 'pending' || o.status === 'awaiting_approval');
      } else if (statusFilter === 'in_progress') {
        base = base.filter((o) => o.status === 'received' || o.status === 'ready');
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
    } else if (sortBy === 'oldest') {
      copy.sort((a, b) => a.id - b.id);
    } else if (sortBy === 'name') {
      copy.sort((a, b) => String(a.recipient_name || '').localeCompare(String(b.recipient_name || ''), 'he'));
    } else if (sortBy === 'newest') {
      copy.sort(
        (a, b) =>
          String(b.created_at || '').localeCompare(String(a.created_at || '')) || b.id - a.id
      );
    } else {
      // ברירת מחדל: מיון לפי תאריך שישי יורד (השישי החדש למעלה), ובתוכו לפי מועד כניסה / #id יורד
      copy.sort(
        (a, b) =>
          String(b.friday_date || '').localeCompare(String(a.friday_date || '')) ||
          String(b.created_at || '').localeCompare(String(a.created_at || '')) ||
          b.id - a.id
      );
    }
    return copy;
  }, [
    quickFilter,
    deletedOrders,
    allTypesWeekOrders,
    statusFilter,
    quickCustSearch,
    getOrderCoverage,
    allNonAdminUsers,
    sortBy,
  ]);

  // קיבוץ משותף של אגדי הזמנות (כולל #1..#10, bundle_id, תבנית חוזרת, או משלם מסובסד) עבור גם "רשימה" וגם "בלוקים"
  const groupedDisplay = useMemo(() => {
    const stripSerial = (name: string) =>
      String(name || '')
        .replace(/\s*(?:#\d+|—\s*.+)$/, '')
        .trim();

    const getBucketMeta = (o: Order): { key: string; name: string } | null => {
      if (o.status === 'cancelled' || o.status === 'deleted_by_vendor') return null;
      if (o.bundle_id) {
        return {
          key: `b:${o.bundle_id}`,
          name: o.bundle_name || stripSerial(o.recipient_name) || 'אגד הזמנות',
        };
      }
      const tpl = String(o.recurring_template_id || '');
      if (tpl.startsWith('pr2:')) {
        const parts = tpl.split(':');
        if (parts.length >= 3) {
          return {
            key: `pr2:${parts[1]}:${o.friday_date}`,
            name: stripSerial(o.recipient_name) || 'אגד מארזים',
          };
        }
      }
      if (tpl.startsWith('kollel-')) {
        return {
          key: `kollel:${o.friday_date}:${o.payer_id || o.payer_name || 'kollel'}`,
          name: 'כולל',
        };
      }
      const serialMatch = String(o.recipient_name || '').trim().match(/^(.+?)\s*#\d+$/);
      if (serialMatch && serialMatch[1].trim()) {
        const prefix = serialMatch[1].trim();
        return {
          key: `ser:${o.friday_date}:${o.payer_id || o.user_id || ''}:${prefix}`,
          name: prefix,
        };
      }
      if (o.order_type === 'charity' && (o.payer_id || o.payer_name)) {
        return {
          key: `c:${o.friday_date}:${o.payer_id || o.payer_name}`,
          name: o.payer_name ? `אגד מארזים — ${o.payer_name}` : 'אגד הזמנות',
        };
      }
      return null;
    };

    const buckets = new Map<string, { name: string; orders: Order[] }>();
    for (const o of filteredOrders) {
      const meta = getBucketMeta(o);
      if (!meta) continue;
      const existing = buckets.get(meta.key);
      if (existing) existing.orders.push(o);
      else buckets.set(meta.key, { name: meta.name, orders: [o] });
    }

    const renderedBundles = new Set<string>();
    const bundleMap = new Map<string, OrderBundleGroup>();
    const entries: Array<
      { type: 'single'; order: Order } | { type: 'bundle'; group: OrderBundleGroup }
    > = [];

    for (const o of filteredOrders) {
      const meta = getBucketMeta(o);
      const bucket = meta ? buckets.get(meta.key) : undefined;
      if (meta && bucket && bucket.orders.length >= 2) {
        if (renderedBundles.has(meta.key)) continue;
        renderedBundles.add(meta.key);
        const totalAmt = bucket.orders.reduce((sum, item) => {
          if (item.order_type === 'charity') {
            const subAmt =
              item.total_subsidy_amount ??
              (item.items || []).reduce(
                (s, it) => s + it.quantity * (it.cost_price_snapshot ?? it.unit_price_snapshot),
                0
              );
            return sum + subAmt;
          }
          return sum + computeEffectiveOrderTotal(item);
        }, 0);
        const deliveredCount = bucket.orders.filter((x) => x.status === 'delivered').length;
        const first = bucket.orders[0];
        const group: OrderBundleGroup = {
          bundleKey: meta.key,
          bundleName: bucket.name,
          payerName: first.payer_name || first.user_name || 'משלם מרוכז',
          fridayDate: first.friday_date,
          orders: bucket.orders,
          totalAmount: Math.round(totalAmt * 100) / 100,
          deliveredCount,
        };
        bundleMap.set(meta.key, group);
        entries.push({ type: 'bundle', group });
      } else {
        entries.push({ type: 'single', order: o });
      }
    }

    return { entries, bundleMap };
  }, [filteredOrders]);

  const toggleOrderIdsSelection = (ids: number[]) => {
    setSelectedOrderIds((prev) => {
      const allPresent = ids.every((id) => prev.includes(id));
      if (allPresent) return prev.filter((id) => !ids.includes(id));
      return Array.from(new Set([...prev, ...ids]));
    });
  };

  useEffect(() => {
    setSelectedOrderIds([]);
  }, [fridayDate, quickFilter, statusFilter]);

  const handleBulkDeleteConfirm = async () => {
    const targets = filteredOrders.filter((o) => selectedOrderIds.includes(o.id));
    if (targets.length === 0) {
      setBulkDeleteConfirmOpen(false);
      return;
    }
    setBulkBusy(true);
    try {
      await apiFetch('/api/orders/batch-cancel', {
        method: 'POST',
        body: JSON.stringify({
          ids: targets.map((o) => o.id),
          note: 'מחיקה מרוכזת ממסך ההזמנות',
        }),
      });
      setSelectedOrderIds([]);
      setBulkSelectMode(false);
      setBulkDeleteConfirmOpen(false);
      void loadData();
      setSaveToast(`✓ נמחקו ${targets.length} הזמנות`);
      window.setTimeout(() => setSaveToast(''), 3500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה במחיקה מרוכזת');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkStatusApply = async (nextStatus: OrderStatus, explicitOrders?: Order[]) => {
    const targets =
      explicitOrders ||
      filteredOrders.filter((o) => selectedOrderIds.includes(o.id));
    if (targets.length === 0) return;
    setBulkBusy(true);
    try {
      for (const ord of targets) {
        await handleCycleStatus(ord, nextStatus);
      }
      if (!explicitOrders) {
        setSelectedOrderIds([]);
        setBulkSelectMode(false);
      }
      setSaveToast(`✓ עודכן סטטוס ל-${targets.length} הזמנות (${ORDER_STATUS_LABELS[nextStatus]})`);
      window.setTimeout(() => setSaveToast(''), 3000);
    } finally {
      setBulkBusy(false);
    }
  };

  const handleQuickMarkPaid = async (ord: Order) => {
    const effTotal = computeEffectiveOrderTotal(ord);
    if (effTotal <= 0) return;
    try {
      await apiFetch(`/api/orders/${ord.id}`, {
        method: 'PUT',
        body: JSON.stringify({ paid_amount: effTotal }),
      });
      await loadData();
      setSaveToast(`✓ הזמנה #${ord.id} סומנה כשולמה (${formatILS(effTotal)})`);
      window.setTimeout(() => setSaveToast(''), 3000);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בעדכון התשלום');
    }
  };

  const quickVisibleCustomers = useMemo(() => {
    const base = quickCustSearch.trim()
      ? filterUsersByNameOrPhone(quickCustSearch, recentCustomers)
      : recentCustomers;
    return showAllRecentCusts || quickCustSearch.trim() ? base : base.slice(0, 5);
  }, [recentCustomers, quickCustSearch, showAllRecentCusts]);

  const openCreateModal = (presetUser?: User, presetType: 'customer' | 'special' = 'customer') => {
    setUnifiedFlowMode('create');
    setUnifiedFlowOrder(null);
    setUnifiedFlowDuplicate(null);
    setUnifiedFlowOrderType(presetType);
    setQuickAdminPresetCustomer(presetUser || null);
    setQuickAdminOpen(true);
  };

  const openEditModal = (o: Order) => {
    setUnifiedFlowMode('edit');
    setUnifiedFlowOrder(o);
    setUnifiedFlowDuplicate(null);
    setUnifiedFlowOrderType(o.order_type || 'customer');
    setQuickAdminPresetCustomer(null);
    setQuickAdminOpen(true);
  };

  const openDuplicateModal = (o: Order) => {
    setUnifiedFlowMode('create');
    setUnifiedFlowOrder(null);
    setUnifiedFlowDuplicate(o);
    setUnifiedFlowOrderType(o.order_type || 'customer');
    setQuickAdminPresetCustomer(null);
    setQuickAdminOpen(true);
  };

  const [approvingSupplierOrderId, setApprovingSupplierOrderId] = useState<number | null>(null);

  const handleApproveSupplierOrder = async (orderId: number) => {
    setApprovingSupplierOrderId(orderId);
    setError('');
    try {
      await apiFetch(`/api/supplier/orders/${orderId}/approve`, { method: 'POST' });
      await loadData(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה באישור הזמנת הספק');
    } finally {
      setApprovingSupplierOrderId(null);
    }
  };

  const handleRejectSupplierOrder = async (orderId: number) => {
    setApprovingSupplierOrderId(orderId);
    setError('');
    try {
      await apiFetch(`/api/supplier/orders/${orderId}/reject`, { method: 'POST' });
      await loadData(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בדחיית הזמנת הספק');
    } finally {
      setApprovingSupplierOrderId(null);
    }
  };

  const commitCycleStatus = async (order: Order, nextStatus: OrderStatus) => {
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

  const handleCycleStatus = async (order: Order, nextStatus: OrderStatus) => {
    if (
      nextStatus === 'delivered' &&
      order.status !== 'delivered' &&
      order.order_type !== 'charity' &&
      !order.is_test_order
    ) {
      const disp = resolveOrderPaymentDisplay({
        order,
        transactions: allTransactions,
        coverage: getOrderCoverage(order),
        effectiveTotalOverride: computeEffectiveOrderTotal(order),
        pendingTx: pendingTxByOrderId.get(order.id) || null,
      });
      if (disp.statusKind !== 'paid' && disp.balanceDue > 0.01) {
        setDeliverPayMethod(disp.method === 'bit' ? 'bit' : disp.method === 'transfer' ? 'transfer' : 'cash');
        setUnpaidDeliverModalOrder(order);
        return;
      }
    }
    await commitCycleStatus(order, nextStatus);
  };

  const handleConfirmQuickPay = async (
    orderId: number,
    paid: number,
    method: PaymentMethod,
    options?: QuickPaymentConfirmOptions
  ) => {
    await apiFetch(`/api/orders/${orderId}`, {
      method: 'PATCH',
      body: JSON.stringify({
        paid_amount: paid,
        payment_method: method,
        ...(options?.editExistingPayment ? { edit_existing_payment: true } : {}),
        ...(options?.paymentDate ? { paymentDate: options.paymentDate } : {}),
        ...(options?.paymentProofImage ? { payment_proof_image: options.paymentProofImage } : {}),
        ...(options?.paymentReference ? { payment_reference: options.paymentReference } : {}),
      }),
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

  const pendingTxByOrderId = useMemo(() => {
    const m = new Map<number, Transaction>();
    for (const t of allTransactions) {
      if (t.type === 'income' && t.status === 'pending' && t.order_id) {
        m.set(Number(t.order_id), t);
      }
    }
    return m;
  }, [allTransactions]);

  const handleApprovePendingTx = async (txId: number) => {
    try {
      await apiFetch(`/api/transactions/${txId}/approve`, { method: 'POST' });
      await loadData(true);
      showToast('התשלום אושר ונקלט בכרטסת ✓');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'שגיאה באישור התשלום');
    }
  };

  const handleRejectPendingTx = async (txId: number) => {
    if (!window.confirm('לדחות ולמחוק את דיווח התשלום הממתין?')) return;
    try {
      await apiFetch(`/api/transactions/${txId}/reject`, { method: 'POST' });
      await loadData(true);
      showToast('דיווח התשלום נדחה והוסר');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'שגיאה בדחיית התשלום');
    }
  };

  const consolidatedSummary = useMemo(() => {
    const activeVisible = filteredOrders.filter(
      (o) => !o.is_test_order && o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
    );
    const productTotals = new Map<string, number>();
    let totalUnits = 0;
    let totalAmount = 0;
    let totalPaid = 0;
    let totalOpen = 0;
    let totalFutureDue = 0;
    for (const o of activeVisible) {
      const fin = computeOrderFinancials({
        order: {
          ...o,
          paid_amount: getOrderPaymentSummary(o, allTransactions, {
            effectiveTotalOverride: computeEffectiveOrderTotal(o),
          }).paidAmount,
        },
        products,
        transactions: allTransactions,
        paidOverride: paidByOrderFromLedger[o.id],
      });
      const cov = getOrderCoverage(o);
      totalAmount += fin.billedAmount;
      totalPaid += cov.effectivePaidAmount;
      totalOpen += cov.openCollectibleAmount;
      totalFutureDue += cov.futureDueAmount || 0;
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
      unpaid: Math.round(totalOpen * 100) / 100,
      futureDue: Math.round(totalFutureDue * 100) / 100,
      productBreakdown,
    };
  }, [filteredOrders, products, allTransactions, paidByOrderFromLedger, getOrderCoverage]);

  const totals = {
    totalAmount: consolidatedSummary.totalAmount,
    totalPaid: consolidatedSummary.totalPaid,
    unpaid: consolidatedSummary.unpaid,
    futureDue: consolidatedSummary.futureDue,
  };

  const timeframeStyle = getFridayTimeframeStyle(fridayDate);

  return (
    <div className={`space-y-4 transition-colors ${timeframeStyle.containerCls}`}>
      {timeframeStyle.bannerText && (
        <div className={`px-3.5 py-2 rounded-2xl border text-xs font-extrabold ${timeframeStyle.bannerCls}`}>
          📅 {timeframeStyle.bannerText}
        </div>
      )}
      {/* בורר תאריך שישי קבוע ובולט בראש המסך (מובייל + דסקטופ) */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2.5">
        <div className="hidden md:block">
          <h2 className="font-serif text-3xl font-bold text-slateink-800">הזמנות לקוחות</h2>
          <p className="text-sm text-slate-600 mt-1">
            יצירה ועריכת הזמנות, תיעוד תשלומים ושיתוף בוואטסאפ.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-between md:justify-end gap-2 w-full md:w-auto">
          <div className="flex-1 md:flex-none flex items-center justify-center">
            <FridaySelector value={fridayDate} onChange={setFridayDate} allowAll />
          </div>
          {futureOrdersInfo.count > 0 && (
            <button
              type="button"
              onClick={() => setFridayDate(futureOrdersInfo.nearestDate)}
              className="inline-flex items-center gap-1 px-2.5 min-h-[38px] rounded-xl bg-purple-50 hover:bg-purple-100 border border-purple-300 text-purple-900 font-extrabold text-xs"
              title="מעבר להזמנות העתידיות"
            >
              <span>📅 עתידיות: {futureOrdersInfo.count}</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setQuickAdminPresetCustomer(null);
              setQuickAdminOpen(true);
            }}
            className="hidden md:inline-flex items-center gap-1.5 px-4 min-h-[42px] rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white font-bold text-sm"
          >
            <Plus className="w-4 h-4" />
            <span>הזמנה חדשה</span>
          </button>
        </div>
      </div>

      {saveToast && (
        <div className="px-4 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-extrabold flex items-center justify-between shadow-sm">
          <span>{saveToast}</span>
          <button
            type="button"
            onClick={() => {
              setSaveToast('');
              setQuickAdminPresetCustomer(null);
              setUnifiedFlowOrder(null);
              setUnifiedFlowDuplicate(null);
              setUnifiedFlowMode('create');
              setQuickAdminOpen(true);
            }}
            className="px-2.5 py-1 rounded-lg bg-white/20 hover:bg-white/30 text-white text-xs font-black mr-auto ml-2"
          >
            + בצע הזמנה נוספת
          </button>
          <button type="button" onClick={() => setSaveToast('')} className="text-xs opacity-80 hover:opacity-100">
            ✕
          </button>
        </div>
      )}

      {/* כרטיסי סיכום לחיצים: סה״כ | שולם | לגבייה */}
      <div className="grid grid-cols-3 gap-2.5 sm:gap-3 tabular-nums">
        <button
          type="button"
          onClick={() => setSummaryModalKind('total')}
          className="text-right bg-white hover:bg-[#FFFBF7] rounded-2xl p-3 sm:p-4 border border-[#E8D5BE]/80 hover:border-[#C85A17]/60 shadow-soft transition-all active:scale-[0.98] cursor-pointer"
        >
          <div className="flex items-center justify-between gap-1 text-[11px] font-semibold text-slate-500">
            <span>סה״כ</span>
            <span className="text-[10px] text-slate-400">פירוט ↗</span>
          </div>
          <div className="text-base sm:text-xl font-extrabold text-slate-900 mt-0.5">
            {formatILS(totals.totalAmount)}
          </div>
        </button>
        <button
          type="button"
          onClick={() => setSummaryModalKind('paid')}
          className="text-right bg-white hover:bg-emerald-50/40 rounded-2xl p-3 sm:p-4 border border-[#E8D5BE]/80 hover:border-emerald-300 shadow-soft transition-all active:scale-[0.98] cursor-pointer"
        >
          <div className="flex items-center justify-between gap-1 text-[11px] font-semibold text-slate-500">
            <span>שולם</span>
            <span className="text-[10px] text-emerald-600/70">פירוט ↗</span>
          </div>
          <div className="text-base sm:text-xl font-extrabold text-emerald-700 mt-0.5">
            {formatILS(totals.totalPaid)}
          </div>
        </button>
        <button
          type="button"
          onClick={() => setSummaryModalKind('unpaid')}
          className="text-right bg-white hover:bg-red-50/40 rounded-2xl p-3 sm:p-4 border border-[#E8D5BE]/80 hover:border-red-300 shadow-soft transition-all active:scale-[0.98] cursor-pointer"
        >
          <div className="flex items-center justify-between gap-1 text-[11px] font-semibold text-slate-500">
            <span>לגבייה</span>
            <span className="text-[10px] text-red-500/80">גבייה ↗</span>
          </div>
          <div className="text-base sm:text-xl font-extrabold text-red-700 mt-0.5">
            {formatILS(totals.unpaid)}
          </div>
        </button>
      </div>

      {totals.futureDue > 0.01 && (
        <div className="px-3 py-1.5 rounded-xl bg-slate-100/80 border border-slate-200 text-[11px] font-extrabold text-slate-700 flex items-center justify-between tabular-nums">
          <span>לתשלום בדוכן (הזמנות עתידיות שטרם חויבו):</span>
          <span className="text-slate-900">{formatILS(totals.futureDue)}</span>
        </div>
      )}

      {/* התראה על הזמנות ספק נוספות שממתינות לאישור מנהל */}
      {(() => {
        const pendingSupplierOrders = allTypesWeekOrders.filter(
          (o) => o.order_type === 'supplier' && o.status === 'awaiting_approval'
        );
        if (pendingSupplierOrders.length === 0) return null;
        return (
          <div className="bg-amber-50 border-2 border-amber-300 rounded-2xl p-3 space-y-2 shadow-sm">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs sm:text-sm font-extrabold text-amber-900">
                ⏳ הזמנות ספק ממתינות לאישור ({pendingSupplierOrders.length})
              </div>
              <span className="text-[11px] font-bold text-amber-700">
                לא נכנס לייצור או לכרטסת עד לאישור
              </span>
            </div>
            <div className="space-y-2">
              {pendingSupplierOrders.map((o) => {
                const isBusy = approvingSupplierOrderId === o.id;
                return (
                  <div
                    key={o.id}
                    className="bg-white rounded-xl border border-amber-200 p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                  >
                    <div className="min-w-0 text-xs">
                      <div className="font-extrabold text-slate-900 truncate">
                        #{o.id} · {o.recipient_name || o.user_name} ·{' '}
                        <span className="text-amber-800">{formatILS(computeEffectiveOrderTotal(o))}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 truncate mt-0.5">
                        {(o.items || []).map((it) => `${it.product_name} ×${it.quantity}`).join(' · ')}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleApproveSupplierOrder(o.id)}
                        className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center gap-1"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>{isBusy ? 'מאשר...' : 'אשר והכנס לייצור וכרטסת'}</span>
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleRejectSupplierOrder(o.id)}
                        className="px-2.5 py-1.5 rounded-xl bg-red-50 hover:bg-red-100 disabled:opacity-50 border border-red-200 text-red-700 text-xs font-extrabold inline-flex items-center gap-1"
                      >
                        <X className="w-3.5 h-3.5" />
                        <span>דחה</span>
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {/* סרגל סינון אחיד ב-2 שורות נקיות בלבד */}
      {(() => {
        const activeWeek = allTypesWeekOrders.filter(
          (o) => o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
        );
        const countNew = activeWeek.filter(
          (o) => o.status === 'pending' || o.status === 'awaiting_approval'
        ).length;
        const countWaiting = activeWeek.filter(
          (o) => o.status === 'received' || o.status === 'ready'
        ).length;
        const countDelivered = activeWeek.filter((o) => o.status === 'delivered').length;
        const hasActiveFilter =
          quickFilter !== 'all' || sortBy !== 'friday_desc' || bulkSelectMode;

        return (
          <div className="bg-white rounded-2xl border border-[#E8D5BE] p-2.5 space-y-2">
            {/* שורה 1: 4 טאבי סטטוס עם אייקון ומונה מספרי */}
            <div className="grid grid-cols-4 gap-1.5">
              {(
                [
                  { key: 'pending', label: 'חדשות', count: countNew, icon: Sparkles },
                  { key: 'in_progress', label: 'ממתינות', count: countWaiting, icon: Clock },
                  { key: 'delivered', label: 'נמסרו', count: countDelivered, icon: CheckCircle2 },
                  { key: '', label: 'הכל', count: activeWeek.length, icon: Package },
                ] as const
              ).map(({ key, label, count, icon: Icon }) => {
                const isActive = statusFilter === key && quickFilter !== 'deleted';
                const btnColors = (() => {
                  if (key === 'pending') {
                    if (isActive) return 'bg-red-600 text-white shadow-sm border border-red-600';
                    if (count > 0) return 'bg-orange-50 border border-red-300 text-red-700 hover:bg-red-100/70';
                    return 'bg-[#FAF6F0] border border-[#E8D5BE] text-slate-600 hover:bg-[#FFF7ED]';
                  }
                  if (key === 'in_progress') {
                    if (isActive) return 'bg-amber-600 text-white shadow-sm border border-amber-600';
                    if (count > 0) return 'bg-amber-50 border border-amber-300 text-amber-900 hover:bg-amber-100/70';
                    return 'bg-[#FAF6F0] border border-[#E8D5BE] text-slate-600 hover:bg-[#FFF7ED]';
                  }
                  if (key === 'delivered') {
                    if (isActive) return 'bg-emerald-600 text-white shadow-sm border border-emerald-600';
                    return 'bg-emerald-50/60 border border-emerald-200 text-emerald-800 hover:bg-emerald-100/60';
                  }
                  return isActive
                    ? 'bg-[#1E242B] text-white shadow-sm border border-[#1E242B]'
                    : 'bg-[#FAF6F0] border border-[#E8D5BE] text-slate-700 hover:bg-[#FFF7ED]';
                })();
                return (
                  <button
                    key={key || 'all'}
                    type="button"
                    onClick={() => {
                      if (quickFilter === 'deleted') setQuickFilter('all');
                      setStatusFilter(key);
                    }}
                    className={`relative px-2 py-2 rounded-xl text-[11px] font-extrabold transition-colors flex items-center justify-center gap-1 tabular-nums ${btnColors}`}
                  >
                    {key === 'pending' && count > 0 && (
                      <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse shrink-0" />
                    )}
                    <Icon className="w-3.5 h-3.5 shrink-0 hidden sm:inline" />
                    <span className="truncate">{label}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded-full text-[10px] font-black leading-none ${
                        isActive ? 'bg-white/20 text-white' : 'bg-white/80 text-slate-700'
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* שורה 2: חיפוש קומפקטי + כפתור אייקון "סנן" + כפתור אייקון "רענן מהענן" */}
            <div className="flex items-center gap-1.5">
              <div className="relative flex-1 min-w-0">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={quickCustSearch}
                  onFocus={() => setSearchFocused(true)}
                  onBlur={() => window.setTimeout(() => setSearchFocused(false), 180)}
                  onChange={(e) => setQuickCustSearch(e.target.value)}
                  placeholder="חיפוש לפי שם, טלפון או פריט..."
                  className="w-full pr-8 pl-7 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-semibold focus:border-[#C85A17] focus:bg-white focus:outline-none"
                />
                {quickCustSearch && (
                  <button
                    type="button"
                    onClick={() => setQuickCustSearch('')}
                    className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                    aria-label="נקה חיפוש"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => setFilterDrawerOpen(true)}
                className="relative h-9 px-3 rounded-xl bg-[#FAF6F0] hover:bg-[#FFF7ED] border border-[#E8D5BE] text-slate-800 text-xs font-extrabold inline-flex items-center gap-1.5 shrink-0"
                title="סינון, מיון ותצוגה"
              >
                <SlidersHorizontal className="w-3.5 h-3.5 text-[#C85A17]" />
                <span>סנן</span>
                {hasActiveFilter && (
                  <span className="w-2 h-2 rounded-full bg-[#C85A17] absolute -top-0.5 -left-0.5 ring-2 ring-white" />
                )}
              </button>

              <IconTooltipButton
                icon={<RefreshCw className={`w-4 h-4 text-emerald-700 ${refreshingCloud ? 'animate-spin' : ''}`} />}
                tooltip={refreshingCloud ? 'מרענן מהענן...' : 'רענן מהענן'}
                size="md"
                onClick={() => void handleQuickCloudRefresh()}
              />
            </div>

            {/* תגיות לקוחות מהירים — מוסתרות כברירת מחדל, מוצגות רק בלחיצה/הקלדה בשדה החיפוש */}
            {users.length > 0 && (searchFocused || quickCustSearch.trim().length > 0) && (
              <div className="pt-1 border-t border-[#F1E6D8] flex flex-wrap items-center gap-1.5">
                {(quickCustSearch.trim() ? quickVisibleCustomers : recentCustomers.slice(0, 6)).map((u) => (
                  <button
                    key={u.id}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      openQuickOrderForCustomer(u);
                    }}
                    className="px-2.5 py-1 rounded-xl bg-[#FAF6F0] hover:bg-[#FFF7ED] border border-[#E8D5BE] text-xs font-bold text-slate-800 inline-flex items-center gap-1"
                  >
                    <Plus className="w-3 h-3 text-[#C85A17] shrink-0" />
                    <span>{u.name}</span>
                    {getPhoneLast4(u.phone) && (
                      <span className="text-[10px] text-slate-400 tabular-nums">#{getPhoneLast4(u.phone)}</span>
                    )}
                  </button>
                ))}
              </div>
            )}

            {/* סרגל "סמן הכל" + פס פעולות מרוכזות (שינוי סטטוס / מחיקה מרוכזת / בטל בחירה) */}
            {filteredOrders.length > 0 && (() => {
              const visibleSelected = filteredOrders.filter((o) => selectedOrderIds.includes(o.id));
              const allVisibleSelected =
                filteredOrders.length > 0 && visibleSelected.length === filteredOrders.length;
              return (
                <div className="pt-1.5 border-t border-[#F1E6D8] space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <label className="inline-flex items-center gap-2 min-h-[32px] px-2 rounded-lg bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] cursor-pointer font-extrabold text-slate-800 select-none">
                      <input
                        type="checkbox"
                        checked={allVisibleSelected}
                        onChange={() =>
                          setSelectedOrderIds(
                            allVisibleSelected ? [] : filteredOrders.map((o) => o.id)
                          )
                        }
                        className="w-4 h-4 accent-[#C85A17] cursor-pointer"
                      />
                      <span>סמן הכל</span>
                    </label>
                    <span className="font-bold text-slate-600 tabular-nums">
                      נבחרו <strong className="text-slate-900">{visibleSelected.length}</strong> מתוך{' '}
                      <strong className="text-slate-900">{filteredOrders.length}</strong>
                    </span>
                  </div>

                  {visibleSelected.length > 0 && (
                    <div className="p-2 rounded-xl bg-[#231A14] text-white flex flex-wrap items-center gap-1.5">
                      <select
                        aria-label="בחר סטטוס להחלה מרוכזת"
                        value={bulkStatusChoice}
                        onChange={(e) => setBulkStatusChoice(e.target.value as OrderStatus)}
                        className="h-9 px-2 rounded-lg bg-white text-slate-900 text-xs font-extrabold flex-1 min-w-[110px]"
                      >
                        {(['pending', 'received', 'ready', 'delivered', 'cancelled'] as OrderStatus[]).map(
                          (st) => (
                            <option key={st} value={st}>
                              {ORDER_STATUS_LABELS[st]}
                            </option>
                          )
                        )}
                      </select>
                      <button
                        type="button"
                        disabled={bulkBusy}
                        onClick={() => void handleBulkStatusApply(bulkStatusChoice)}
                        className="h-9 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-black shrink-0"
                      >
                        {bulkBusy ? 'מעדכן...' : 'החל סטטוס'}
                      </button>
                      <button
                        type="button"
                        disabled={bulkBusy}
                        onClick={() => setBulkDeleteConfirmOpen(true)}
                        className="h-9 px-2.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-black shrink-0"
                      >
                        מחק נבחרים
                      </button>
                      <button
                        type="button"
                        disabled={bulkBusy}
                        onClick={() => {
                          setSelectedOrderIds([]);
                          setBulkSelectMode(false);
                        }}
                        className="h-9 px-2 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-bold shrink-0"
                      >
                        בטל בחירה
                      </button>
                    </div>
                  )}
                </div>
              );
            })()}
            {/* סרגל בחירה מרובה קומפקטי כשמצב בחירה מרובה פעיל */}
            {bulkSelectMode && (
              <div className="pt-1.5 border-t border-[#F1E6D8] flex items-center justify-between gap-2 text-xs">
                <span className="font-extrabold text-slate-700">מצב בחירה מרובה פעיל</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedOrderIds(
                        selectedOrderIds.length === filteredOrders.length
                          ? []
                          : filteredOrders.map((o) => o.id)
                      )
                    }
                    className="px-2.5 py-1 rounded-lg bg-white border border-[#E8D5BE] font-bold text-slate-700"
                  >
                    {selectedOrderIds.length === filteredOrders.length ? 'נקה' : 'סמן הכל'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setBulkSelectMode(false);
                      setSelectedOrderIds([]);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-[#1E242B] text-white font-bold"
                  >
                    סיום
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })()}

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
            {groupedDisplay.entries.map((entry) => {
              if (entry.type === 'single') {
                const o = entry.order;
                const isChecked = selectedOrderIds.includes(o.id);
                return (
                  <div key={o.id} className={`relative rounded-2xl transition-shadow ${isChecked ? 'ring-2 ring-[#C85A17]/70' : ''}`}>
                    <label
                      className="absolute top-2.5 left-2.5 z-10 min-w-[32px] min-h-[32px] bg-white/95 rounded-xl shadow-xs border border-[#E8D5BE] flex items-center justify-center cursor-pointer"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="checkbox"
                        aria-label={`בחר הזמנה #${o.id}`}
                        checked={isChecked}
                        onChange={() => toggleOrderIdsSelection([o.id])}
                        className="w-4 h-4 accent-[#C85A17] cursor-pointer"
                      />
                    </label>
                    {bulkSelectMode && (
                      <div
                        className="absolute top-3 left-3 z-10 bg-white/95 rounded-lg p-1 shadow border border-[#E8D5BE]"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() => toggleOrderIdsSelection([o.id])}
                          className="w-4 h-4 accent-[#C85A17] cursor-pointer"
                        />
                      </div>
                    )}
                    <OrderCard
                      order={o}
                      bizSettings={bizSettings}
                      showFridayDate={!fridayDate || quickFilter === 'deleted'}
                      ledgerCoverage={getOrderCoverage(o)}
                      pendingPaymentTx={pendingTxByOrderId.get(o.id) || null}
                      transactions={allTransactions}
                      onApprovePendingPayment={handleApprovePendingTx}
                      onRejectPendingPayment={handleRejectPendingTx}
                      onCycleStatus={handleCycleStatus}
                      onQuickPay={(ord) => setPayOrder(ord)}
                      onEdit={openEditModal}
                      onDuplicate={openDuplicateModal}
                      onDelete={(_id, ord) => {
                        const target = ord || o;
                        setCancelReasonChoice('לבקשת הלקוח');
                        setCancelReasonFree('');
                        setCancelRejectPending(true);
                        setCancelPaidResolution('credit_kept');
                        setShowDangerDeleteZone(false);
                        setConfirmTableDeleteOrder(target);
                      }}
                      onPermanentDelete={handlePermanentDelete}
                      onOpenLedger={openCustomerLedger}
                    />
                  </div>
                );
              }
              const g = entry.group;
              const groupIds = g.orders.map((x) => x.id);
              const allGroupChecked = groupIds.every((id) => selectedOrderIds.includes(id));
              const pct = Math.round((g.deliveredCount / Math.max(1, g.orders.length)) * 100);
              const allDone = g.deliveredCount === g.orders.length;
              return (
                <div
                  key={g.bundleKey}
                  onClick={() => setActiveBundleKey(g.bundleKey)}
                  className={`cursor-pointer text-right rounded-2xl border-2 p-4 bg-white shadow-sm hover:shadow-md transition-all space-y-2.5 ${
                    allDone ? 'border-emerald-300' : 'border-purple-300'
                  } ${allGroupChecked && bulkSelectMode ? 'ring-2 ring-[#C85A17]' : ''}`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-start gap-2 min-w-0">
                      {bulkSelectMode && (
                        <input
                          type="checkbox"
                          checked={allGroupChecked}
                          onClick={(e) => e.stopPropagation()}
                          onChange={() => toggleOrderIdsSelection(groupIds)}
                          className="w-4 h-4 mt-1 accent-[#C85A17] shrink-0 cursor-pointer"
                        />
                      )}
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="px-2 py-0.5 rounded-full bg-purple-100 text-purple-900 text-[10px] font-extrabold">
                            אגד הזמנות · {g.orders.length} מארזים
                          </span>
                          <span className="text-[11px] font-bold text-slate-500">
                            {formatFridayLabel(g.fridayDate)}
                          </span>
                        </div>
                        <div className="font-extrabold text-base text-slate-900 mt-1 truncate">
                          {g.bundleName} ({g.orders.length} מארזים)
                        </div>
                        <div className="text-xs text-slate-500">משלם: {g.payerName}</div>
                      </div>
                    </div>
                    <div className="text-left shrink-0 tabular-nums">
                      <div className="text-base font-extrabold text-slate-900">
                        {formatILS(g.totalAmount)}
                      </div>
                      <div className="text-[11px] font-bold text-emerald-700">
                        נמסרו {g.deliveredCount}/{g.orders.length}
                      </div>
                    </div>
                  </div>

                  <div className="space-y-1">
                    <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-all ${
                          allDone ? 'bg-emerald-500' : 'bg-purple-600'
                        }`}
                        style={{ width: `${Math.max(8, pct)}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] font-bold text-slate-500">
                      <span>לחץ לפתיחת כל תתי-ההזמנות באגד</span>
                      <span className="tabular-nums">{pct}%</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : (
        <div className="bg-white rounded-2xl border border-[#E8D5BE] overflow-hidden">
          <div className="px-3.5 py-2 bg-[#FAF6F0] border-b border-[#E8D5BE] flex items-center justify-between gap-2 text-xs font-bold text-slate-600 tabular-nums">
            <span>
              {groupedDisplay.entries.length} שורות ({filteredOrders.length} הזמנות) · {consolidatedSummary.totalUnits} יח׳
            </span>
            <ReportExportBar
              title="דוח הזמנות"
              periodLabel={`תקופה: ${fridayDate ? formatFridayLabel(fridayDate) : 'כל התאריכים'}`}
              filename={`orders-${fridayDate || 'all'}.csv`}
              headers={['#', 'לקוח / מקבל', 'שישי', 'אספקה', 'סטטוס', 'סכום', 'שולם']}
              rows={filteredOrders.map((o) => {
                const fin = computeOrderFinancials({
                  order: {
          ...o,
          paid_amount: getOrderPaymentSummary(o, allTransactions, {
            effectiveTotalOverride: computeEffectiveOrderTotal(o),
          }).paidAmount,
        },
                  products,
                  transactions: allTransactions,
                  paidOverride: paidByOrderFromLedger[o.id],
                });
                return [
                  o.id,
                  o.recipient_name,
                  o.friday_date,
                  o.delivery_date || o.friday_date,
                  ORDER_STATUS_LABELS[o.status],
                  fin.billedAmount,
                  fin.paidAmount,
                ];
              })}
              summaryRow={['סה״כ', `${consolidatedSummary.count} הזמנות`, '', '', '', consolidatedSummary.totalAmount, consolidatedSummary.totalPaid]}
            />
          </div>

          {filteredOrders.length === 0 ? (
            <div className="p-8 text-center text-slate-500 text-xs">
              לא נמצאו הזמנות לפי הסינון הנבחר.
            </div>
          ) : (
            <div className="divide-y divide-[#F1E6D8]">
              {groupedDisplay.entries.map((entry) => {
                if (entry.type === 'bundle') {
                  const g = entry.group;
                  const groupIds = g.orders.map((x) => x.id);
                  const allGroupChecked = groupIds.every((id) => selectedOrderIds.includes(id));
                  const pct = Math.round((g.deliveredCount / Math.max(1, g.orders.length)) * 100);
                  const allDone = g.deliveredCount === g.orders.length;
                  const hasRecurring = g.orders.some((x) => isRecurringOrder(x));
                  let bundleBilled = 0;
                  let bundlePaid = 0;
                  const bundleMethodsSet = new Set<string>();
                  for (const bo of g.orders) {
                    const bEff = computeEffectiveOrderTotal(bo);
                    const bCov = getOrderCoverage(bo);
                    bundleBilled += bEff;
                    const boPaid =
                      bCov.kind === 'paid' || bCov.kind === 'covered_by_ledger'
                        ? bEff
                        : bCov.effectivePaidAmount;
                    bundlePaid += boPaid;
                    for (const t of allTransactions) {
                      if (
                        t.type === 'income' &&
                        (t.order_id === bo.id || String(t.notes || '').includes(`#${bo.id}`))
                      ) {
                        bundleMethodsSet.add(PAYMENT_METHOD_LABELS[t.payment_method] || t.payment_method);
                      }
                    }
                  }
                  bundleBilled = Math.round(bundleBilled * 100) / 100;
                  bundlePaid = Math.round(Math.min(bundleBilled, bundlePaid) * 100) / 100;
                  const bundleHasPending = g.orders.some((bo) => pendingTxByOrderId.has(bo.id));
                  const bundleDotCls =
                    bundleBilled > 0 && bundlePaid >= bundleBilled - 0.01
                      ? 'bg-emerald-500'
                      : bundleHasPending
                      ? 'bg-sky-500 ring-2 ring-sky-200'
                      : bundlePaid > 0.01
                      ? 'bg-amber-500'
                      : 'bg-stone-300';
                  const bundlePayStatusLabel =
                    bundleBilled > 0 && bundlePaid >= bundleBilled - 0.01
                      ? 'שולם מלא'
                      : bundleHasPending
                      ? 'ממתין לאישור תשלום'
                      : bundlePaid > 0.01
                      ? 'שולם חלקית'
                      : 'לא שולם';

                  return (
                    <div
                      key={g.bundleKey}
                      onClick={() => setActiveBundleKey(g.bundleKey)}
                      className="px-3.5 py-2.5 cursor-pointer transition-colors space-y-1.5 border-r-4 border-r-purple-500 bg-purple-50/40 hover:bg-purple-50/70"
                    >
                      <div className="flex items-center justify-between gap-2 min-w-0">
                        <div className="flex items-center gap-1.5 min-w-0 flex-1">
                          {bulkSelectMode && (
                            <input
                              type="checkbox"
                              checked={allGroupChecked}
                              onClick={(e) => e.stopPropagation()}
                              onChange={() => toggleOrderIdsSelection(groupIds)}
                              className="w-4 h-4 accent-[#C85A17] shrink-0 cursor-pointer"
                            />
                          )}
                          <Repeat className="w-3.5 h-3.5 text-purple-600 shrink-0" aria-label="אגד מתחדש" />
                          <span className="px-2 py-0.5 rounded-full bg-purple-100 text-purple-900 text-[10px] font-extrabold shrink-0">
                            אגד · {g.orders.length}
                          </span>
                          {g.fridayDate && g.fridayDate.length >= 10 && (
                            <span className="px-1.5 py-0.5 rounded-full bg-[#FAF6F0] border border-[#E8D5BE] text-[10px] font-extrabold text-slate-700 shrink-0 tabular-nums">
                              שישי {g.fridayDate.slice(8, 10)}/{g.fridayDate.slice(5, 7)}
                            </span>
                          )}
                          <span className="font-extrabold text-sm text-slate-900 truncate">
                            {g.bundleName} ({g.orders.length} מארזים)
                          </span>
                        </div>
                        <div
                          className="flex items-center gap-1.5 shrink-0 tabular-nums"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setPaymentDotInfo({
                                title: `${g.bundleName} (${g.orders.length} מארזים)`,
                                statusLabel: bundlePayStatusLabel,
                                dotCls: bundleDotCls,
                                paid: bundlePaid,
                                billed: bundleBilled,
                                methods: Array.from(bundleMethodsSet),
                              })
                            }
                            title={`${bundlePayStatusLabel} — לחץ לפרטי תשלום`}
                            aria-label={`סטטוס תשלום: ${bundlePayStatusLabel}`}
                            className="p-1 rounded-full hover:bg-black/5 transition-colors shrink-0"
                          >
                            <span className={`block w-2.5 h-2.5 rounded-full ${bundleDotCls}`} />
                          </button>
                          <span className="font-extrabold text-sm text-slate-900 whitespace-nowrap">
                            {formatILS(g.totalAmount)}
                          </span>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 min-w-0 text-[11px] tabular-nums">
                        <div className="flex items-center gap-1.5 flex-1 min-w-[90px]">
                          <div className="flex-1 h-1.5 rounded-full bg-white/85 overflow-hidden border border-black/5">
                            <div
                              className={`h-full rounded-full transition-all duration-300 ${
                                allDone ? 'bg-emerald-500' : 'bg-purple-600'
                              }`}
                              style={{ width: `${Math.max(10, pct)}%` }}
                            />
                          </div>
                          <span className="font-extrabold text-[10px] text-slate-700 w-7 text-left shrink-0">
                            {pct}%
                          </span>
                        </div>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold shrink-0 ${
                            allDone
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-purple-100 text-purple-900'
                          }`}
                        >
                          נמסרו {g.deliveredCount}/{g.orders.length}
                        </span>
                        {hasRecurring && (
                          <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-900 text-[10px] font-extrabold whitespace-nowrap shrink-0">
                            מתחדשת אוטומטית
                          </span>
                        )}
                      </div>
                    </div>
                  );
                }

                const o = entry.order;
                const isChecked = selectedOrderIds.includes(o.id);
                const effTotal = computeEffectiveOrderTotal(o);
                const isInactive = o.status === 'cancelled' || o.status === 'deleted_by_vendor';
                const cov = getOrderCoverage(o);
                const prog = getOrderProgressMeta(o.status);
                const recurring = isRecurringOrder(o);
                const ownerUser = o.user_id ? allNonAdminUsers.find((u) => u.id === o.user_id) : undefined;
                const payerUser = o.payer_id ? allNonAdminUsers.find((u) => u.id === o.payer_id) : undefined;
                const isWholesale = o.order_type === 'supplier' || ownerUser?.role === 'supplier';
                const hasLedgerIcon =
                  !isInactive && (cov.kind === 'in_ledger_payer' || cov.kind === 'covered_by_ledger');
                const entryTime = formatOrderEntryDateTime(o.created_at, o.updated_at);

                const rowStyleCls = isInactive
                  ? 'bg-slate-100/70 opacity-75'
                  : isWholesale
                  ? 'border-r-4 border-r-sky-500 bg-sky-50/40 hover:bg-sky-50/70'
                  : recurring
                  ? 'border-r-4 border-r-purple-500 bg-purple-50/40 hover:bg-purple-50/70'
                  : 'bg-white hover:bg-[#FFFBF5]';

                return (
                  <div
                    key={o.id}
                    onClick={() => setViewOrder(o)}
                    className={`px-3.5 py-2.5 cursor-pointer transition-colors space-y-1.5 ${rowStyleCls}`}
                  >
                    {/* שורה 1: אייקון סוג + #מספר + שם הלקוח המלא + אייקון כרטסת | משמאל: סכום + מחיקה (ללא חפיפה במובייל) */}
                    <div className="flex items-start justify-between gap-2 min-w-0">
                      <div className="flex items-center gap-1.5 min-w-0 flex-1 flex-wrap">
                        <label
                          onClick={(e) => e.stopPropagation()}
                          className="min-w-[32px] min-h-[32px] -mr-1 rounded-lg hover:bg-amber-50 flex items-center justify-center shrink-0 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            aria-label={`בחר הזמנה #${o.id}`}
                            checked={isChecked}
                            onChange={() => toggleOrderIdsSelection([o.id])}
                            className="w-4 h-4 accent-[#C85A17] cursor-pointer"
                          />
                        </label>
                        {bulkSelectMode && (
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onClick={(e) => e.stopPropagation()}
                            onChange={() => toggleOrderIdsSelection([o.id])}
                            className="w-4 h-4 accent-[#C85A17] shrink-0 cursor-pointer"
                          />
                        )}
                        {isWholesale && (
                          <Store className="w-3.5 h-3.5 text-sky-600 shrink-0" aria-label="סיטונאי / ספק" />
                        )}
                        {!isWholesale && recurring && (
                          <Repeat className="w-3.5 h-3.5 text-purple-600 shrink-0" aria-label="הזמנה קבועה / מתחדשת" />
                        )}
                        <span className="text-[11px] font-extrabold text-slate-500 tabular-nums shrink-0">
                          {formatOrderCode(o.id)}
                        </span>
                        <span className="font-extrabold text-sm text-slate-900 break-words">
                          {o.recipient_name}
                        </span>
                        {hasLedgerIcon && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              const targetId = o.payer_id || o.user_id || null;
                              const targetUser = payerUser || ownerUser;
                              const ledgerObj = targetId ? ledgerByUserId[targetId] : undefined;
                              setLedgerInfoTarget({
                                order: {
          ...o,
          paid_amount: getOrderPaymentSummary(o, allTransactions, {
            effectiveTotalOverride: computeEffectiveOrderTotal(o),
          }).paidAmount,
        },
                                label: cov.label || 'מכוסה בכרטסת ✓',
                                ownerName: o.payer_name || targetUser?.name || o.recipient_name,
                                ownerId: targetId,
                                balance: ledgerObj ? ledgerObj.balance : targetUser ? targetUser.balance : null,
                              });
                            }}
                            title={cov.label || 'משויך לכרטסת — לחץ לפרטים'}
                            className="p-1 rounded-lg bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 text-indigo-700 shrink-0 transition-colors"
                          >
                            <BookOpen className="w-3.5 h-3.5" />
                          </button>
                        )}
                        {(() => {
                          const fTag = formatOrderFridayTag(o.friday_date, o.delivery_date, o.status);
                          return (
                            <span
                              className={`px-1.5 py-0.5 rounded-md text-[10px] font-extrabold border whitespace-nowrap shrink-0 ${
                                fTag.tone === 'future'
                                  ? 'bg-sky-50 text-sky-800 border-sky-200'
                                  : fTag.tone === 'past'
                                  ? 'bg-slate-100 text-slate-600 border-slate-300'
                                  : fTag.tone === 'early'
                                  ? 'bg-teal-50 text-teal-800 border-teal-200'
                                  : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
                              }`}
                            >
                              {fTag.stateTag ? `${fTag.shortLabel} · ${fTag.stateTag}` : fTag.shortLabel}
                            </span>
                          );
                        })()}
                        {o.is_test_order && (
                          <span className="px-1.5 py-0.5 rounded-full bg-fuchsia-100 border border-fuchsia-300 text-fuchsia-900 text-[10px] font-black whitespace-nowrap shrink-0">
                            🧪 בדיקה
                          </span>
                        )}
                        {o.delivery_date && o.delivery_date !== o.friday_date && (
                          <span className="px-1.5 py-0.5 rounded-full bg-sky-50 border border-sky-200 text-sky-900 text-[10px] font-extrabold whitespace-nowrap shrink-0">
                            {formatDeliveryDayBadge(o.delivery_date)}
                          </span>
                        )}
                        {(o.whatsappMarkedSentAt || o.whatsapp_sent_at) && (
                          <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-extrabold whitespace-nowrap shrink-0">
                            סומן כנשלח בוואטסאפ ✓
                          </span>
                        )}
                        {o.bitClickedAt && (
                          <span className="px-1.5 py-0.5 rounded-full bg-sky-50 border border-sky-300 text-sky-900 text-[10px] font-extrabold whitespace-nowrap shrink-0">
                            סומן ביט ✓
                            {(() => {
                              const d = new Date(o.bitClickedAt);
                              return Number.isNaN(d.getTime())
                                ? ''
                                : ` ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
                            })()}
                          </span>
                        )}
                        {((o.auditLog && o.auditLog.length > 0) ||
                          (o.editHistory && o.editHistory.length > 0)) && (() => {
                          const lastIso =
                            (o.auditLog && o.auditLog.length > 0
                              ? o.auditLog[o.auditLog.length - 1].at
                              : o.editHistory && o.editHistory.length > 0
                              ? o.editHistory[o.editHistory.length - 1].editedAt
                              : '') || '';
                          const d = new Date(lastIso);
                          const tsLbl = Number.isNaN(d.getTime())
                            ? ''
                            : ` ${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
                          return (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setAuditModalOrder(o);
                              }}
                              title="לחץ לצפייה ביומן העריכות המלא"
                              className="px-1.5 py-0.5 rounded-full bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-extrabold whitespace-nowrap shrink-0 transition-colors"
                            >
                              ✏️ נערכה{tsLbl}
                            </button>
                          );
                        })()}
                      </div>

                      <div
                        className="flex items-center gap-1.5 shrink-0 tabular-nums"
                        onClick={(e) => e.stopPropagation()}
                      >
                        {!isInactive && o.order_type !== 'charity' && (() => {
                          const pendingTx = pendingTxByOrderId.get(o.id) || null;
                          const payDisp = resolveOrderPaymentDisplay({
                            order: o,
                            transactions: allTransactions,
                            coverage: cov,
                            effectiveTotalOverride: effTotal,
                            pendingTx,
                          });
                          const linkedMethods = Array.from(
                            new Set(
                              allTransactions
                                .filter(
                                  (t) =>
                                    t.type === 'income' &&
                                    (t.order_id === o.id ||
                                      (t.user_id === o.user_id &&
                                        new RegExp(`#${o.id}(?!\\d)`).test(String(t.notes || ''))))
                                )
                                .map((t) => PAYMENT_METHOD_LABELS[t.payment_method] || t.payment_method)
                            )
                          );
                          const methodsForPopup =
                            linkedMethods.length > 0
                              ? linkedMethods
                              : payDisp.methodLabel
                              ? [payDisp.methodLabel]
                              : [];
                          return (
                            <div className="inline-flex items-center gap-1 shrink-0">
                              <button
                                type="button"
                                onClick={() =>
                                  setPaymentDotInfo({
                                    orderId: o.id,
                                    title: `${formatOrderCode(o.id)} · ${o.recipient_name}`,
                                    statusLabel: payDisp.fullLabel,
                                    dotCls: payDisp.dotCls,
                                    paid: payDisp.paidAmount,
                                    billed: effTotal,
                                    methods: methodsForPopup,
                                  })
                                }
                                title={`${payDisp.fullLabel} — לחץ לפרטי תשלום`}
                                aria-label={`סטטוס תשלום: ${payDisp.fullLabel}`}
                                className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border text-[10px] font-extrabold whitespace-nowrap transition-opacity hover:opacity-90 shrink-0 ${payDisp.badgeCls}`}
                              >
                                <span className={`block w-2 h-2 rounded-full shrink-0 ${payDisp.dotCls}`} />
                                <span>{payDisp.fullLabel}</span>
                              </button>
                            </div>
                          );
                        })()}
                        <span className="font-extrabold text-sm text-slate-900 whitespace-nowrap">
                          {o.order_type === 'charity' || isInactive ? '₪0' : formatILS(effTotal)}
                        </span>
                        <IconTooltipButton
                          icon={<Trash2 className="w-3.5 h-3.5" />}
                          tooltip="בטל / מחק הזמנה"
                          variant="danger"
                          onClick={() => {
                            setCancelReasonChoice('לבקשת הלקוח');
                            setCancelReasonFree('');
                            setCancelRejectPending(true);
                            setCancelPaidResolution('credit_kept');
                            setShowDangerDeleteZone(false);
                            setCancelModalStage('menu');
                            setCancelDeleteApprovedPayment(false);
                            setConfirmTableDeleteOrder(o);
                          }}
                        />
                      </div>
                    </div>

                    {/* שורה 2: סרגל התקדמות דק עם אחוזים + תגית סטטוס קצרה + חיווי מקור/זמן קומפקטי */}
                    <div className="flex items-center gap-2 min-w-0 text-[11px] tabular-nums">
                      <div className="flex items-center gap-1.5 flex-1 min-w-[90px]">
                        <div className="flex-1 h-1.5 rounded-full bg-white/85 overflow-hidden border border-black/5">
                          <div
                            className={`h-full rounded-full transition-all duration-300 ${prog.barCls}`}
                            style={{ width: `${prog.percent}%` }}
                          />
                        </div>
                        <span className="font-extrabold text-[10px] text-slate-700 w-7 text-left shrink-0">
                          {prog.percent}%
                        </span>
                      </div>

                      <span className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold shrink-0 ${prog.badgeCls}`}>
                        {prog.shortLabel}
                      </span>

                      {recurring ? (
                        <span className="px-2 py-0.5 rounded-full bg-indigo-100 text-indigo-900 text-[10px] font-extrabold whitespace-nowrap shrink-0">
                          מתחדשת אוטומטית
                        </span>
                      ) : (
                        entryTime && (
                          <span className="text-[10px] font-semibold text-slate-600 whitespace-nowrap shrink-0">
                            נכנסה: {entryTime}
                          </span>
                        )
                      )}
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
                <div className="flex items-center gap-3 flex-wrap">
                  <span className="text-[#C85A17] text-sm">
                    {formatILS(consolidatedSummary.totalAmount)}
                  </span>
                  <span className="text-emerald-700">
                    שולם: {formatILS(consolidatedSummary.totalPaid)}
                  </span>
                  {consolidatedSummary.futureDue > 0.01 && (
                    <span className="text-slate-600">
                      לתשלום בדוכן: {formatILS(consolidatedSummary.futureDue)}
                    </span>
                  )}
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

      {/* תצוגת אגד הזמנות משותפת לתצוגת רשימה ובלוקים */}
      <BundleOrdersModal
        bundle={activeBundleKey ? groupedDisplay.bundleMap.get(activeBundleKey) || null : null}
        onClose={() => setActiveBundleKey(null)}
        onCycleStatus={handleCycleStatus}
        onEditOrder={openEditModal}
        onMarkAllDelivered={async (ordsToDeliver) => {
          await handleBulkStatusApply('delivered', ordsToDeliver);
        }}
        onBulkStatusChange={async (ords, nextStatus) => {
          await handleBulkStatusApply(nextStatus, ords);
        }}
      />

      {/* מודאל פירוט כרטיסיות סיכום (לגבייה / שולם / סה״כ) עם ציון תקופה, תיעוד תשלום, סמן שולם ועריכת הזמנה */}
      <BottomSheet
        open={Boolean(summaryModalKind)}
        onClose={() => setSummaryModalKind(null)}
        title={
          summaryModalKind === 'unpaid'
            ? `פירוט לגבייה (${formatILS(totals.unpaid)})`
            : summaryModalKind === 'paid'
            ? `פירוט ששולם (${formatILS(totals.totalPaid)})`
            : `פירוט כלל ההזמנות (${formatILS(totals.totalAmount)})`
        }
        subtitle={`תקופה: ${fridayDate ? formatFridayLabel(fridayDate) : 'כל התאריכים'}`}
        maxWidthClass="md:max-w-xl"
      >
        {(() => {
          const activeList = allTypesWeekOrders.filter(
            (o) => o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
          );
          const matching = activeList.filter((o) => {
            const fin = computeOrderFinancials({
              order: {
          ...o,
          paid_amount: getOrderPaymentSummary(o, allTransactions, {
            effectiveTotalOverride: computeEffectiveOrderTotal(o),
          }).paidAmount,
        },
              products,
              transactions: allTransactions,
              paidOverride: paidByOrderFromLedger[o.id],
            });
            const cov = getOrderCoverage(o);
            if (summaryModalKind === 'unpaid') return cov.isCollectibleUnpaid;
            if (summaryModalKind === 'paid') return cov.effectivePaidAmount > 0.01;
            return true;
          });

          if (matching.length === 0) {
            return (
              <div className="p-8 text-center text-xs text-slate-400">
                אין הזמנות בקטגוריה זו לשישי הנבחר.
              </div>
            );
          }

          return (
            <div className="divide-y divide-[#F1E6D8] border border-[#E8D5BE] rounded-2xl overflow-hidden bg-white max-h-[65vh] overflow-y-auto">
              {matching.map((o) => {
                const fin = computeOrderFinancials({
                  order: {
          ...o,
          paid_amount: getOrderPaymentSummary(o, allTransactions, {
            effectiveTotalOverride: computeEffectiveOrderTotal(o),
          }).paidAmount,
        },
                  products,
                  transactions: allTransactions,
                  paidOverride: paidByOrderFromLedger[o.id],
                });
                const eff = fin.billedAmount;
                const paid = fin.paidAmount;
                const rem = Math.max(0, Math.round((eff - paid) * 100) / 100);
                return (
                  <div key={o.id} className="p-3 space-y-2 hover:bg-[#FDFBF7]">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap text-xs">
                          <span className="font-extrabold text-slate-900">{o.recipient_name}</span>
                          <span className="text-slate-400 tabular-nums">#{o.id}</span>
                          <span className="px-1.5 py-0.5 rounded-full bg-[#FAF6F0] border border-[#E8D5BE] text-[10px] font-bold text-slate-700">
                            {ORDER_STATUS_LABELS[o.status]}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                          סה״כ {formatILS(eff)} · שולם {formatILS(paid)}
                          {rem > 0.01 && (
                            <span className="text-red-600 font-extrabold"> · יתרה {formatILS(rem)}</span>
                          )}
                        </div>
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => {
                          setSummaryModalKind(null);
                          setPayOrder(o);
                        }}
                        className="px-2.5 py-1.5 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white text-[11px] font-extrabold"
                      >
                        תעד תשלום
                      </button>
                      {rem > 0.01 && (
                        <button
                          type="button"
                          onClick={() => void handleQuickMarkPaid(o)}
                          className="px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-extrabold"
                        >
                          סמן שולם
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setSummaryModalKind(null);
                          openEditModal(o);
                        }}
                        className="px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] hover:bg-[#F3E9DC] text-slate-800 text-[11px] font-bold"
                      >
                        ערוך הזמנה
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })()}
      </BottomSheet>

      {/* סרגל פעולה צף לשינוי סטטוס מרוכז (Bulk Status) */}
      {selectedOrderIds.length > 0 && (
        <div className="fixed bottom-20 left-3 right-3 z-40 max-w-2xl mx-auto bg-[#1E242B] text-white rounded-2xl shadow-xl border border-white/15 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-extrabold tabular-nums">
              נבחרו {selectedOrderIds.length} הזמנות
            </span>
            <button
              type="button"
              onClick={() => setSelectedOrderIds([])}
              className="text-[11px] text-slate-300 hover:text-white underline"
            >
              נקה
            </button>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {(
              [
                ['pending', 'ממתין', 'bg-amber-500 hover:bg-amber-600 text-white'],
                ['received', 'פעילה', 'bg-blue-600 hover:bg-blue-700 text-white'],
                ['delivered', 'נמסר', 'bg-emerald-600 hover:bg-emerald-700 text-white'],
                ['cancelled', 'מבוטלת', 'bg-red-600 hover:bg-red-700 text-white'],
              ] as const
            ).map(([st, lbl, cls]) => (
              <button
                key={st}
                type="button"
                disabled={bulkBusy}
                onClick={() => void handleBulkStatusApply(st)}
                className={`px-2.5 py-1.5 rounded-xl text-[11px] font-extrabold disabled:opacity-50 transition-colors ${cls}`}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>
      )}

      {/* חלונית צפייה מפורטת לקריאה בלבד (ללא עריכה בטעות — עריכה רק בלחיצה יזומה על "עריכה") */}
      <BottomSheet
        open={Boolean(viewOrder)}
        onClose={() => setViewOrder(null)}
        title={viewOrder ? `הזמנה #${viewOrder.id} — ${viewOrder.recipient_name}` : ''}
        subtitle={
          viewOrder
            ? `${formatFridayLabel(viewOrder.friday_date)} · ${ORDER_STATUS_LABELS[viewOrder.status]}`
            : undefined
        }
        maxWidthClass="md:max-w-lg"
      >
        {viewOrder && (() => {
          const eff = computeEffectiveOrderTotal(viewOrder);
          const viewCov = getOrderCoverage(viewOrder);
          const viewPayDisp = resolveOrderPaymentDisplay({
            order: viewOrder,
            transactions: allTransactions,
            coverage: viewCov,
            effectiveTotalOverride: eff,
            pendingTx: pendingTxByOrderId.get(viewOrder.id) || null,
          });
          const prog = getOrderProgressMeta(viewOrder.status);
          const recurring = isRecurringOrder(viewOrder);
          const entryTime = formatOrderEntryDateTime(viewOrder.created_at, viewOrder.updated_at);
          const isInact = viewOrder.status === 'cancelled' || viewOrder.status === 'deleted_by_vendor';
          const resolvedPhone = (() => {
            const direct = String(viewOrder.user_phone || '').trim();
            if (direct.replace(/\D/g, '').length >= 7) return direct;
            const m = String(viewOrder.notes || '').match(/טלפון:\s*([0-9+\-\s]{7,})/);
            return m ? m[1].trim() : '';
          })();
          const hasPhone = resolvedPhone.replace(/\D/g, '').length >= 7;
          const waUrl = hasPhone
            ? buildWhatsAppShareUrl(formatOrderWhatsApp(viewOrder, bizSettings), resolvedPhone)
            : '';
          const nextSt: { status: OrderStatus; label: string } | null = isInact
            ? null
            : viewOrder.status === 'pending' || viewOrder.status === 'awaiting_approval'
            ? { status: 'received', label: 'אשר הזמנה (50%) ✓' }
            : viewOrder.status === 'received'
            ? { status: 'ready', label: 'סמן כמוכן (75%)' }
            : viewOrder.status === 'ready'
            ? { status: 'delivered', label: 'סמן כנמסר (100%) ✓' }
            : null;
          return (
            <div className="space-y-4 text-xs">
              {/* סרגל התקדמות עם אחוזים */}
              <div className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] space-y-2">
                <div className="flex items-center justify-between gap-2 tabular-nums">
                  <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-extrabold ${prog.badgeCls}`}>
                    {ORDER_STATUS_LABELS[viewOrder.status]}
                  </span>
                  <span className="font-extrabold text-slate-800">{prog.percent}%</span>
                </div>
                <div className="w-full h-2 rounded-full bg-white overflow-hidden border border-[#E8D5BE]">
                  <div
                    className={`h-full rounded-full transition-all duration-300 ${prog.barCls}`}
                    style={{ width: `${prog.percent}%` }}
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 font-semibold">
                  <span>
                    מקור:{' '}
                    <strong className="text-slate-900">
                      {recurring ? 'מתחדשת אוטומטית' : viewOrder.source === 'auto' ? 'הזמנה אונליין' : 'הזנה ידנית'}
                    </strong>
                  </span>
                  {entryTime && <span>נכנסה: {entryTime}</span>}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2 tabular-nums">
                <div className="p-2.5 rounded-xl bg-white border border-[#E8D5BE]">
                  <div className="text-slate-500">לקוח</div>
                  <div className="font-extrabold text-slate-900 mt-0.5">
                    {viewOrder.user_id ? (
                      <button
                        type="button"
                        onClick={() => openContactById(viewOrder.user_id!)}
                        className="hover:text-[#C85A17] hover:underline"
                      >
                        {viewOrder.recipient_name}
                      </button>
                    ) : (
                      viewOrder.recipient_name
                    )}
                  </div>
                </div>
                <div className="p-2.5 rounded-xl bg-white border border-[#E8D5BE] space-y-1.5">
                  <div className="text-slate-500">תשלום ({viewPayDisp.fullLabel})</div>
                  <div className="font-extrabold text-[#C85A17]">
                    {viewOrder.order_type === 'charity'
                      ? 'מסובסד (₪0)'
                      : `${formatILS(eff)} · שולם ${formatILS(viewPayDisp.paidAmount)}`}
                  </div>
                  {viewOrder.order_type !== 'charity' && (() => {
                    const orderPayments = allTransactions.filter(
                      (t) =>
                        t.type === 'income' &&
                        (t.order_id === viewOrder.id ||
                          (t.user_id === viewOrder.user_id &&
                            new RegExp(`#${viewOrder.id}(?!\\d)`).test(String(t.notes || ''))))
                    );
                    if (orderPayments.length > 0) {
                      return (
                        <div className="space-y-1.5 pt-1 border-t border-[#F3EAE0]">
                          {orderPayments.map((tx) => {
                            const pmLabel = PAYMENT_METHOD_LABELS[tx.payment_method] || tx.payment_method;
                            const isPendingTx = tx.status === 'pending';
                            return (
                              <div key={tx.id} className="flex items-center justify-between gap-1.5 flex-wrap text-[10px]">
                                <div className="flex items-center gap-1 flex-wrap">
                                  <span
                                    className={`px-1.5 py-0.5 rounded-md border font-extrabold ${
                                      isPendingTx
                                        ? 'bg-sky-50 border-sky-300 text-sky-900'
                                        : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                    }`}
                                  >
                                    {isPendingTx ? `⏳ ממתין לאישור · ${pmLabel}` : pmLabel}
                                  </span>
                                  <PaymentProofViewerButton
                                    proofImage={tx.payment_proof_image}
                                    reference={tx.reference}
                                  />
                                  <span className="font-bold text-slate-700">{formatILS(tx.amount)}</span>
                                </div>
                                {isPendingTx && (
                                  <div className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => void handleApprovePendingTx(tx.id)}
                                      className="px-2 py-0.5 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold"
                                    >
                                      ✓ אשר תשלום
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => void handleRejectPendingTx(tx.id)}
                                      className="px-2 py-0.5 rounded-md bg-red-600 hover:bg-red-700 text-white font-extrabold"
                                    >
                                      דחה
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      );
                    }
                    if (viewOrder.paid_amount > 0) {
                      return (
                        <div className="pt-1 border-t border-[#F3EAE0]">
                          <span className="inline-block px-1.5 py-0.5 rounded-md border text-[10px] font-extrabold bg-emerald-50 border-emerald-200 text-emerald-800">
                            שולם
                          </span>
                        </div>
                      );
                    }
                    return null;
                  })()}
                </div>
              </div>

              <div className="border border-[#E8D5BE] rounded-2xl divide-y divide-[#F1E6D8] overflow-hidden">
                {viewOrder.items.map((it) => (
                  <div key={it.id} className="px-3.5 py-2.5 bg-white flex items-center justify-between gap-2 tabular-nums">
                    <div>
                      <span className="font-extrabold text-slate-900">{it.quantity}×</span>{' '}
                      <span className="font-bold text-slate-800">{it.product_name}</span>
                    </div>
                    <div className="font-bold text-slate-700">
                      {formatILS(it.unit_price_snapshot)} × {it.quantity} = {formatILS(it.unit_price_snapshot * it.quantity)}
                    </div>
                  </div>
                ))}
              </div>

              {viewOrder.credit_discount > 0 && (
                <div className="px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 font-bold tabular-nums">
                  {isBeforePreorderCutoff(viewOrder.friday_date, viewOrder.created_at) ? 'הנחה מכירה מוקדמת' : 'הנחה'}: -{formatILS(viewOrder.credit_discount)}
                  {(viewOrder.discount_percent ?? 0) > 0 ? ` (${viewOrder.discount_percent}%)` : ''}
                  {viewOrder.manager_discount_note ? ` · ${viewOrder.manager_discount_note}` : ''}
                </div>
              )}

              {viewOrder.lastEditSummary && (
                <div className="px-3 py-2 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-950 font-extrabold">
                  ✏️ {viewOrder.lastEditSummary}
                </div>
              )}

              {viewOrder.notes && (
                <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 font-semibold">
                  הערות: {viewOrder.notes}
                </div>
              )}

              <div className="grid grid-cols-2 gap-2.5 w-full pt-2 border-t border-[#F1E6D8]">
                {nextSt && (
                  <button
                    type="button"
                    onClick={() => {
                      void handleCycleStatus(viewOrder, nextSt.status);
                      setViewOrder({ ...viewOrder, status: nextSt.status });
                    }}
                    className="h-11 w-full rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold inline-flex items-center justify-center gap-1.5"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{nextSt.label}</span>
                  </button>
                )}
                {!isInact && viewOrder.order_type !== 'charity' && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = viewOrder;
                      setViewOrder(null);
                      setPayOrder(target);
                    }}
                    className="h-11 w-full rounded-xl bg-white border border-[#E8D5BE] hover:bg-[#FAF6F0] text-slate-800 font-extrabold inline-flex items-center justify-center"
                  >
                    עדכון תשלום
                  </button>
                )}
                {hasPhone && (
                  <a
                    href={waUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="h-11 w-full rounded-xl bg-[#25D366]/15 hover:bg-[#25D366]/25 border border-[#25D366]/40 text-[#128C7E] font-extrabold inline-flex items-center justify-center gap-1.5"
                  >
                    <Share2 className="w-4 h-4" />
                    <span>וואטסאפ</span>
                  </a>
                )}
                <button
                  type="button"
                  onClick={() => {
                    const target = viewOrder;
                    setViewOrder(null);
                    openDuplicateModal(target);
                  }}
                  className="h-11 w-full rounded-xl bg-[#FFF7ED] hover:bg-[#FFEDD5] border border-[#F3D2B3] text-[#9A420E] font-extrabold inline-flex items-center justify-center gap-1.5"
                >
                  <Copy className="w-4 h-4" />
                  <span>שכפל הזמנה</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const target = viewOrder;
                    setViewOrder(null);
                    openEditModal(target);
                  }}
                  className="h-11 w-full rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white font-extrabold inline-flex items-center justify-center gap-1.5"
                >
                  <Edit3 className="w-4 h-4" />
                  <span>עריכה</span>
                </button>
              </div>
            </div>
          );
        })()}
      </BottomSheet>

      {/* מגירת סינון, מיון ותצוגה מאוחדת */}
      <BottomSheet
        open={filterDrawerOpen}
        onClose={() => setFilterDrawerOpen(false)}
        title="סינון, מיון ותצוגה"
        maxWidthClass="md:max-w-lg"
      >
        <div dir="rtl" className="space-y-4 text-xs">
          <div className="space-y-1.5">
            <div className="font-extrabold text-slate-700">סוג לקוח</div>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { key: 'all', label: 'הכל' },
                  { key: 'auto', label: '↻ מתחדשות אוטומטית' },
                  { key: 'subsidized', label: 'מסובסדות' },
                  { key: 'special', label: 'מיוחדות' },
                  { key: 'bundles', label: 'מרוכזות (אגדים)' },
                  { key: 'suppliers', label: 'ספקים' },
                  { key: 'private', label: 'פרטי' },
                ] as Array<{ key: OrdersQuickFilter; label: string }>
              ).map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setQuickFilter(f.key)}
                  className={`px-3 py-1.5 rounded-xl font-extrabold ${
                    quickFilter === f.key
                      ? 'bg-[#1E242B] text-white'
                      : 'bg-[#FAF6F0] border border-[#E8D5BE] text-slate-700'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="font-extrabold text-slate-700">תשלום ומקור</div>
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  { key: 'unpaid', label: 'לא שולם' },
                  { key: 'manual', label: 'ידני' },
                  { key: 'auto', label: 'אוטומטי' },
                  { key: 'deleted', label: 'נמחקו' },
                ] as Array<{ key: OrdersQuickFilter; label: string }>
              ).map((f) => (
                <button
                  key={f.key}
                  type="button"
                  onClick={() => setQuickFilter(quickFilter === f.key ? 'all' : f.key)}
                  className={`px-3 py-1.5 rounded-xl font-extrabold ${
                    quickFilter === f.key
                      ? 'bg-[#1E242B] text-white'
                      : 'bg-[#FAF6F0] border border-[#E8D5BE] text-slate-700'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <div className="font-extrabold text-slate-700">מיון</div>
              <select
                value={sortBy}
                onChange={(e) =>
                  setSortBy(
                    e.target.value as 'friday_desc' | 'newest' | 'oldest' | 'amount_desc' | 'amount_asc' | 'name'
                  )
                }
                className="w-full px-3 py-2 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] font-bold text-slate-800"
              >
                <option value="friday_desc">לפי שישי (חדש למעלה)</option>
                <option value="newest">לפי מועד כניסה</option>
                <option value="oldest">ישן ביותר</option>
                <option value="amount_desc">סכום: גבוה לנמוך</option>
                <option value="amount_asc">סכום: נמוך לגבוה</option>
                <option value="name">לפי שם (א׳–ת׳)</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <div className="font-extrabold text-slate-700">תצוגה</div>
              <div className="grid grid-cols-2 gap-1 p-1 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE]">
                <button
                  type="button"
                  onClick={() => setViewMode('list')}
                  className={`py-1.5 rounded-lg font-extrabold inline-flex items-center justify-center gap-1 ${
                    viewMode === 'list' ? 'bg-[#C85A17] text-white' : 'text-slate-600'
                  }`}
                >
                  <List className="w-3.5 h-3.5" />
                  <span>רשימה</span>
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('cards')}
                  className={`py-1.5 rounded-lg font-extrabold inline-flex items-center justify-center gap-1 ${
                    viewMode === 'cards' ? 'bg-[#C85A17] text-white' : 'text-slate-600'
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  <span>בלוקים</span>
                </button>
              </div>
            </div>
          </div>

          <div className="pt-2 border-t border-[#F1E6D8] space-y-2">
            <div className="font-extrabold text-slate-700">פעולות ניהול</div>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setBulkSelectMode((v) => {
                    if (v) setSelectedOrderIds([]);
                    return !v;
                  });
                  setFilterDrawerOpen(false);
                }}
                className="py-2 px-3 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] font-extrabold text-slate-800"
              >
                {bulkSelectMode ? 'בטל בחירה מרובה' : 'בחירה מרובה'}
              </button>
              <button
                type="button"
                disabled={cleaningStuck}
                onClick={() => {
                  setFilterDrawerOpen(false);
                  setConfirmCleanupOpen(true);
                }}
                className="py-2 px-3 rounded-xl bg-amber-50 border border-amber-300 font-extrabold text-amber-950"
              >
                נקה תקועות
              </button>
            </div>
            {users.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setFilterDrawerOpen(false);
                  setAllCustomersModalSearch('');
                  setAllCustomersModalOpen(true);
                }}
                className="w-full py-2 px-3 rounded-xl bg-[#2B1B12] text-amber-50 font-extrabold"
              >
                כל הלקוחות ({users.length})
              </button>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#F1E6D8]">
            <button
              type="button"
              onClick={() => {
                setQuickFilter('all');
                setStatusFilter('');
                setSortBy('friday_desc');
                setFilterDrawerOpen(false);
              }}
              className="px-3 py-2 rounded-xl border border-[#E8D5BE] text-slate-600 font-bold"
            >
              אפס סננים
            </button>
            <button
              type="button"
              onClick={() => setFilterDrawerOpen(false)}
              className="px-5 py-2 rounded-xl bg-[#1E242B] text-white font-extrabold"
            >
              החל וסגור
            </button>
          </div>
        </div>
      </BottomSheet>

      {/* חלונית תשלום מהיר */}
      {/* חלונית מידע קצרה על שיוך לכרטסת (בלחיצה על אייקון BookOpen) */}
      {ledgerInfoTarget && (
        <div
          className="fixed inset-0 z-[105] bg-black/50 flex items-center justify-center p-4"
          onClick={() => setLedgerInfoTarget(null)}
        >
          <div
            dir="rtl"
            onClick={(e) => e.stopPropagation()}
            className="bg-white rounded-2xl border border-[#E8D5BE] shadow-xl max-w-sm w-full p-4 space-y-3 text-xs"
          >
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#F1E6D8]">
              <div className="font-extrabold text-sm text-slate-900 flex items-center gap-1.5">
                <BookOpen className="w-4 h-4 text-indigo-600 shrink-0" />
                <span>שיוך לכרטסת שוטפת</span>
              </div>
              <button
                type="button"
                onClick={() => setLedgerInfoTarget(null)}
                className="p-1 rounded-lg hover:bg-slate-100 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="space-y-2 tabular-nums">
              <div className="flex items-center justify-between">
                <span className="text-slate-500 font-bold">הזמנה:</span>
                <span className="font-extrabold text-slate-900">
                  {formatOrderCode(ledgerInfoTarget.order.id)} · {ledgerInfoTarget.order.recipient_name}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 font-bold">משויך לכרטסת:</span>
                <span className="font-extrabold text-indigo-900">{ledgerInfoTarget.ownerName}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-slate-500 font-bold">סטטוס כיסוי:</span>
                <span className="px-2 py-0.5 rounded-full bg-indigo-50 border border-indigo-200 text-indigo-900 font-extrabold text-[11px]">
                  {ledgerInfoTarget.label}
                </span>
              </div>
              {ledgerInfoTarget.balance !== null && (
                <div className="flex items-center justify-between pt-1 border-t border-[#F3EAE0]">
                  <span className="text-slate-500 font-bold">יתרה נוכחית בכרטסת:</span>
                  <span
                    className={`font-black text-sm ${
                      ledgerInfoTarget.balance > 0.01
                        ? 'text-emerald-700'
                        : ledgerInfoTarget.balance < -0.01
                        ? 'text-red-600'
                        : 'text-slate-700'
                    }`}
                  >
                    {ledgerInfoTarget.balance > 0.01
                      ? `זכות ${formatILS(ledgerInfoTarget.balance)}`
                      : ledgerInfoTarget.balance < -0.01
                      ? `חוב ${formatILS(Math.abs(ledgerInfoTarget.balance))}`
                      : 'מאוזן (₪0)'}
                  </span>
                </div>
              )}
            </div>
            <div className="flex items-center gap-2 pt-1">
              {ledgerInfoTarget.ownerId && (
                <button
                  type="button"
                  onClick={() => {
                    const uid = ledgerInfoTarget.ownerId!;
                    setLedgerInfoTarget(null);
                    openContactById(uid);
                  }}
                  className="flex-1 py-2 rounded-xl bg-indigo-700 hover:bg-indigo-800 text-white font-extrabold"
                >
                  פתח כרטסת מלאה
                </button>
              )}
              <button
                type="button"
                onClick={() => setLedgerInfoTarget(null)}
                className="px-3.5 py-2 rounded-xl bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] text-slate-700 font-extrabold"
              >
                סגור
              </button>
            </div>
          </div>
        </div>
      )}

      {/* חלונית מידע אחידה לנקודת סטטוס התשלום (כמה מתוך כמה, אמצעי תשלום, תאריך ושעה + אישור/מחיקת דיווחים) */}
      {paymentDotInfo && (() => {
        const orderTxs = allTransactions
          .filter(
            (t) =>
              t.type === 'income' &&
              (Number(t.order_id) === Number(paymentDotInfo.orderId) ||
                String(t.notes || '').includes(`#${paymentDotInfo.orderId}`))
          )
          .sort((a, b) => String(a.date || '').localeCompare(String(b.date || '')) || Number(a.id) - Number(b.id));
        return (
          <div
            className="fixed inset-0 z-[105] bg-black/45 flex items-center justify-center p-4"
            onClick={() => setPaymentDotInfo(null)}
          >
            <div
              dir="rtl"
              onClick={(e) => e.stopPropagation()}
              className="bg-white rounded-2xl border border-[#E8D5BE] shadow-xl max-w-sm w-full p-4 space-y-2.5 text-xs tabular-nums max-h-[85vh] overflow-y-auto"
            >
              <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#F1E6D8]">
                <div className="font-extrabold text-sm text-slate-900 flex items-center gap-2 min-w-0">
                  <span className={`w-3 h-3 rounded-full shrink-0 ${paymentDotInfo.dotCls}`} />
                  <span className="truncate">{paymentDotInfo.statusLabel}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setPaymentDotInfo(null)}
                  className="p-1 rounded-lg hover:bg-slate-100 text-slate-500"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="font-bold text-slate-800">{paymentDotInfo.title}</div>
              <div className="p-2.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] font-extrabold text-slate-900">
                שולם {formatILS(paymentDotInfo.paid)} מתוך {formatILS(paymentDotInfo.billed)}
              </div>
              {paymentDotInfo.methods.length > 0 && (
                <div className="text-[11px] text-slate-600 font-semibold">
                  אמצעי תשלום: <strong className="text-slate-900">{paymentDotInfo.methods.join(' · ')}</strong>
                </div>
              )}

              {orderTxs.length > 0 && (
                <div className="space-y-1.5 pt-1 border-t border-[#F1E6D8]">
                  <div className="text-[11px] font-extrabold text-slate-600">פירוט רשומות תשלום:</div>
                  {orderTxs.map((tx) => {
                    const isPending = String(tx.status || '').toLowerCase() === 'pending';
                    const methodLbl = PAYMENT_METHOD_LABELS[tx.payment_method] || tx.payment_method;
                    const dtStr = String(tx.paid_at || tx.date || '').slice(0, 16).replace('T', ' ');
                    return (
                      <div
                        key={tx.id}
                        className={`p-2 rounded-xl border space-y-1.5 ${
                          isPending
                            ? 'bg-sky-50 border-sky-200 text-sky-950'
                            : 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2 font-extrabold">
                          <span>
                            {formatILS(tx.amount)} מתוך {formatILS(paymentDotInfo.billed)} · {methodLbl}
                          </span>
                          <span className="text-[10px] font-bold opacity-80" dir="ltr">
                            {dtStr}
                          </span>
                        </div>
                        {isPending && (
                          <div className="flex items-center gap-1.5 pt-1">
                            <input
                              type="number"
                              min="0"
                              step="0.5"
                              dir="ltr"
                              value={dotPendingAmounts[tx.id] ?? String(tx.amount)}
                              onChange={(e) =>
                                setDotPendingAmounts((prev) => ({ ...prev, [tx.id]: e.target.value }))
                              }
                              className="w-20 h-7 px-2 rounded-lg border border-sky-300 bg-white text-xs font-black text-slate-900"
                            />
                            <button
                              type="button"
                              disabled={dotPendingBusyId === tx.id}
                              onClick={async () => {
                                const raw = dotPendingAmounts[tx.id];
                                const amt = raw !== undefined && raw.trim() !== '' ? Number(raw) : Number(tx.amount);
                                if (!Number.isFinite(amt) || amt <= 0) return;
                                setDotPendingBusyId(tx.id);
                                try {
                                  await apiFetch(`/api/transactions/${tx.id}/approve`, {
                                    method: 'POST',
                                    body: JSON.stringify({ approved_amount: amt }),
                                  });
                                  await loadData(true);
                                  setPaymentDotInfo(null);
                                  showToast(`✓ אושר תשלום ${formatILS(amt)} ונרשם בכרטסת`);
                                } finally {
                                  setDotPendingBusyId(null);
                                }
                              }}
                              className="h-7 px-2 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-black"
                            >
                              אשר סכום
                            </button>
                            <button
                              type="button"
                              disabled={dotPendingBusyId === tx.id}
                              onClick={async () => {
                                setDotPendingBusyId(tx.id);
                                try {
                                  await apiFetch(`/api/transactions/${tx.id}/reject`, { method: 'POST' });
                                  await loadData(true);
                                  setPaymentDotInfo(null);
                                  showToast('✓ דיווח התשלום נמחק ללא נגיעה בכרטסת');
                                } finally {
                                  setDotPendingBusyId(null);
                                }
                              }}
                              className="h-7 px-2 rounded-lg bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-[11px] font-extrabold"
                            >
                              מחק דיווח
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* הגנת "נמסר" כשההזמנה לא שולמה */}
      {unpaidDeliverModalOrder && (() => {
        const ord = unpaidDeliverModalOrder;
        const effTot = computeEffectiveOrderTotal(ord);
        const disp = resolveOrderPaymentDisplay({
          order: ord,
          transactions: allTransactions,
          coverage: getOrderCoverage(ord),
          effectiveTotalOverride: effTot,
          pendingTx: pendingTxByOrderId.get(ord.id) || null,
        });
        const pendingTx = disp.pendingTx;
        return (
          <div
            className="fixed inset-0 z-[110] bg-black/55 flex items-center justify-center p-4"
            onClick={() => !deliverBusy && setUnpaidDeliverModalOrder(null)}
          >
            <div
              dir="rtl"
              onClick={(e) => e.stopPropagation()}
              className="max-w-sm w-full bg-white rounded-3xl border border-amber-300 shadow-2xl p-5 space-y-3.5 text-right text-xs"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-serif text-base font-black text-amber-950">
                  ⚠️ שים לב, הזמנה זו לא שולמה
                </h3>
                <button
                  type="button"
                  onClick={() => setUnpaidDeliverModalOrder(null)}
                  className="p-1 rounded-lg text-slate-400 hover:text-slate-700"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <div className="p-3 rounded-2xl bg-amber-50 border border-amber-200 space-y-1 font-bold text-amber-950">
                <div>
                  הזמנה #{ord.id} · {ord.recipient_name}
                </div>
                <div className="text-sm font-black tabular-nums">
                  יתרה פתוחה לתשלום: {formatILS(disp.balanceDue)}
                </div>
              </div>

              {!pendingTx && (
                <div className="space-y-1.5">
                  <div className="font-extrabold text-slate-700">אמצעי תשלום לסימון &quot;שולם ונמסר&quot;:</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {(
                      [
                        ['cash', 'מזומן'],
                        ['bit', 'ביט'],
                        ['transfer', 'העברה'],
                      ] as const
                    ).map(([mKey, mLbl]) => (
                      <button
                        key={mKey}
                        type="button"
                        onClick={() => setDeliverPayMethod(mKey)}
                        className={`py-2 rounded-xl border text-xs font-extrabold ${
                          deliverPayMethod === mKey
                            ? 'bg-[#172554] text-white border-[#172554]'
                            : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
                        }`}
                      >
                        {mLbl}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="flex flex-col gap-2 pt-1">
                <button
                  type="button"
                  disabled={deliverBusy}
                  onClick={async () => {
                    setDeliverBusy(true);
                    try {
                      if (pendingTx) {
                        await apiFetch(`/api/transactions/${pendingTx.id}/approve`, {
                          method: 'POST',
                          body: JSON.stringify({ approved_amount: effTot }),
                        });
                      } else {
                        await handleConfirmQuickPay(ord.id, effTot, deliverPayMethod);
                      }
                      await commitCycleStatus(ord, 'delivered');
                      setUnpaidDeliverModalOrder(null);
                      await loadData(true);
                      showToast(`✓ הזמנה #${ord.id} סומנה כשולם ונמסר`);
                    } finally {
                      setDeliverBusy(false);
                    }
                  }}
                  className="w-full py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-black text-xs"
                >
                  {pendingTx ? '✓ אשר תשלום ביט וסמן "שולם ונמסר"' : '✓ שולם ונמסר'}
                </button>
                <button
                  type="button"
                  disabled={deliverBusy}
                  onClick={async () => {
                    setDeliverBusy(true);
                    try {
                      await commitCycleStatus(ord, 'delivered');
                      setUnpaidDeliverModalOrder(null);
                      showToast(`הזמנה #${ord.id} סומנה כנמסר ללא תשלום`);
                    } finally {
                      setDeliverBusy(false);
                    }
                  }}
                  className="w-full py-2.5 rounded-2xl bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white font-extrabold text-xs"
                >
                  נמסר ללא תשלום (נשאר ב&quot;לגבייה&quot;)
                </button>
                <button
                  type="button"
                  disabled={deliverBusy}
                  onClick={() => setUnpaidDeliverModalOrder(null)}
                  className="w-full py-2 rounded-2xl bg-[#FAF6F0] hover:bg-stone-200 border border-[#E8D5BE] text-slate-700 font-bold text-xs"
                >
                  ביטול
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      <QuickPaymentSheet
        order={payOrder}
        orderUser={
          payOrder?.user_id
            ? allNonAdminUsers.find((u) => u.id === payOrder.user_id) || null
            : null
        }
        transactions={allTransactions}
        onClose={() => setPayOrder(null)}
        onConfirm={handleConfirmQuickPay}
      />

      {/* חלונית אישור מחיקה מרוכזת (כולל אזהרה אם חלק מההזמנות משולמות לפי הכרטסת) */}
      <BottomSheet
        open={bulkDeleteConfirmOpen}
        onClose={() => !bulkBusy && setBulkDeleteConfirmOpen(false)}
        title="אישור מחיקה מרוכזת"
        maxWidthClass="md:max-w-md"
      >
        {(() => {
          const targets = filteredOrders.filter((o) => selectedOrderIds.includes(o.id));
          const paidTargetsCount = targets.filter(
            (o) => getOrderPaymentSummary(o, allTransactions).hasRecordedPayment
          ).length;
          return (
            <div className="space-y-4 text-xs">
              <p className="text-sm font-extrabold text-slate-900">
                האם למחוק {targets.length} הזמנות שנבחרו?
              </p>
              {paidTargetsCount > 0 && (
                <div className="p-3 rounded-xl bg-amber-100 border-2 border-amber-400 text-amber-950 font-extrabold">
                  ⚠️ שים לב: ל-{paidTargetsCount} מתוך {targets.length} ההזמנות שנבחרו קיים תשלום רשום בכרטסת.
                </div>
              )}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={() => setBulkDeleteConfirmOpen(false)}
                  className="h-11 rounded-xl bg-white border border-[#E8D5BE] text-slate-700 font-extrabold"
                >
                  ביטול
                </button>
                <button
                  type="button"
                  disabled={bulkBusy || targets.length === 0}
                  onClick={() => void handleBulkDeleteConfirm()}
                  className="h-11 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-black"
                >
                  {bulkBusy ? 'מוחק...' : `מחק ${targets.length} הזמנות`}
                </button>
              </div>
            </div>
          );
        })()}
      </BottomSheet>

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
            <div className="flex justify-end">
              <button
                type="button"
                onClick={() => setLedgerAdvanceOpen(true)}
                className="px-3 py-1.5 rounded-xl bg-purple-50 hover:bg-purple-100 border border-purple-200 text-purple-900 text-xs font-extrabold"
              >
                + מקדמה / יתרת פתיחה בזכות
              </button>
            </div>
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
                  {ledgerData.transactions.map((t) => {
                    const isRefunded = t.status === 'refunded';
                    return (
                      <div
                        key={t.id}
                        className={`p-3 bg-[#FDFBF7] flex items-center justify-between gap-2 text-xs tabular-nums ${
                          isRefunded ? 'opacity-60' : ''
                        }`}
                      >
                        <div className="space-y-0.5">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-bold">{t.category}</span>
                            <span>· {formatHebrewDate(t.date)} · {PAYMENT_METHOD_LABELS[t.payment_method]}</span>
                            {t.is_opening_balance && (
                              <span className="px-1.5 py-0.5 rounded bg-purple-50 border border-purple-200 text-purple-900 text-[10px] font-extrabold">
                                יתרת פתיחה בזכות
                              </span>
                            )}
                            {isRefunded && (
                              <span className="px-1.5 py-0.5 rounded-full bg-slate-200 border border-slate-300 text-slate-700 text-[10px] font-extrabold">
                                הוחזר{t.refunded_at ? ` · ${t.refunded_at}` : ''}
                                {t.refund_reason ? ` (${t.refund_reason})` : ''}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {t.type === 'income' && !isRefunded && t.status !== 'pending' && (
                            <button
                              type="button"
                              onClick={() => setLedgerRefundingTx(t)}
                              className="px-2 py-0.5 rounded-full bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-extrabold"
                            >
                              סמן כהוחזר
                            </button>
                          )}
                          <span
                            className={`font-extrabold ${
                              isRefunded ? 'line-through text-slate-400' : 'text-emerald-700'
                            }`}
                          >
                            +{formatILS(t.amount)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
        )}
      </BottomSheet>

      {ledgerData && (
        <>
          <AdvanceOpeningCreditModal
            open={ledgerAdvanceOpen}
            userId={ledgerData.user.id}
            userName={ledgerData.user.name}
            onClose={() => setLedgerAdvanceOpen(false)}
            onSaved={async () => {
              await loadData(true);
              await openCustomerLedger(ledgerData.user.id);
              showToast('המקדמה / יתרת הפתיחה נשמרה בכרטסת ✓');
            }}
          />
          <RefundTransactionModal
            tx={ledgerRefundingTx}
            onClose={() => setLedgerRefundingTx(null)}
            onRefunded={async () => {
              await loadData(true);
              await openCustomerLedger(ledgerData.user.id);
              showToast('התשלום סומן כהוחזר והיתרה עודכנה ✓');
            }}
          />
        </>
      )}

      <QuickAdminOrderModal
        open={quickAdminOpen}
        onClose={() => {
          setQuickAdminOpen(false);
          setQuickAdminPresetCustomer(null);
          setUnifiedFlowOrder(null);
          setUnifiedFlowDuplicate(null);
          setUnifiedFlowMode('create');
        }}
        editOrder={unifiedFlowMode === 'edit' ? unifiedFlowOrder : null}
        duplicateFromOrder={unifiedFlowMode === 'create' ? unifiedFlowDuplicate : null}
        initialOrderType={unifiedFlowOrderType}
        initialCustomer={quickAdminPresetCustomer}
        onOrderSaved={() => {
          void loadData();
          if (unifiedFlowMode === 'edit' && unifiedFlowOrder?.id) {
            showToast(`הזמנה #${unifiedFlowOrder.id} עודכנה בהצלחה`);
          }
        }}
      />

      {/* מודאל "כל הלקוחות" לבחירה מהירה ופתיחת הזמנה חדשה מיד */}
      <BottomSheet
        open={allCustomersModalOpen}
        onClose={() => setAllCustomersModalOpen(false)}
        title={`כל הלקוחות (${users.length})`}
        subtitle="לחץ על כל לקוח כדי לפתוח עבורו הזמנה חדשה כשהפרטים כבר מוזנים"
        maxWidthClass="md:max-w-lg"
      >
        <div dir="rtl" className="space-y-3">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              autoFocus
              value={allCustomersModalSearch}
              onChange={(e) => setAllCustomersModalSearch(e.target.value)}
              placeholder="חפש לפי שם, טלפון או מספר לקוח..."
              className="w-full pr-9 pl-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold focus:bg-white focus:border-[#C85A17] focus:outline-none"
            />
          </div>

          <div className="max-h-[55vh] overflow-y-auto divide-y divide-[#F1E6D8] border border-[#E8D5BE] rounded-2xl bg-white">
            {modalFilteredCustomers.length === 0 ? (
              <div className="p-6 text-center text-xs text-slate-400">לא נמצאו לקוחות התואמים לחיפוש</div>
            ) : (
              modalFilteredCustomers.map((u) => {
                const st = customerStatsMap.get(u.id);
                return (
                  <button
                    key={u.id}
                    type="button"
                    onClick={() => openQuickOrderForCustomer(u)}
                    className="w-full px-3.5 py-2.5 text-right hover:bg-[#FFF7ED] flex items-center justify-between gap-2 transition-colors"
                  >
                    <div className="min-w-0">
                      <div className="text-sm font-extrabold text-slate-900 truncate flex items-center gap-1.5">
                        <span>{u.name}</span>
                        <span className="text-[10px] font-bold text-slate-400 tabular-nums">#{u.id}</span>
                      </div>
                      <div className="text-[11px] text-slate-500 flex items-center gap-2 flex-wrap">
                        {u.phone && <span dir="ltr" className="tabular-nums">{u.phone}</span>}
                        {st && (
                          <span className="text-emerald-700 font-bold tabular-nums">
                            {st.count} הזמ׳ · {formatILS(st.totalSpent)}
                          </span>
                        )}
                      </div>
                    </div>
                    <span className="shrink-0 px-2.5 py-1 rounded-lg bg-[#C85A17]/10 text-[#8A330B] text-[11px] font-extrabold inline-flex items-center gap-1">
                      <Plus className="w-3 h-3" />
                      <span>הזמנה</span>
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </BottomSheet>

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
      {/* מודאל ביטול הזמנה (ראשי) + מחיקה לצמיתות (אזור סכנה משני) */}
      {confirmTableDeleteOrder && (() => {
        const linkedTxs = allTransactions.filter(
          (t) =>
            t.type === 'income' &&
            (Number(t.order_id) === Number(confirmTableDeleteOrder.id) ||
              (t.user_id === confirmTableDeleteOrder.user_id &&
                String(t.notes || '').includes(`#${confirmTableDeleteOrder.id}`)))
        );
        const pendingTxs = linkedTxs.filter((t) => t.status === 'pending');
        const approvedTxs = linkedTxs.filter((t) => t.status !== 'pending');
        const approvedSum = Math.round(approvedTxs.reduce((s, t) => s + (Number(t.amount) || 0), 0) * 100) / 100;
        const effectiveReason =
          cancelReasonChoice === 'טקסט חופשי'
            ? cancelReasonFree.trim() || 'בוטלה ע"י המוכר'
            : cancelReasonChoice;

        return (
          <div
            className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
            onClick={() => !deletingOrder && setConfirmTableDeleteOrder(null)}
          >
            <div
              className="max-w-sm w-full bg-white rounded-3xl border border-[#E8D5BE] shadow-card p-5 space-y-3.5 text-right max-h-[90vh] overflow-y-auto"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="font-serif text-lg font-extrabold text-slate-900">
                  {cancelModalStage === 'cancel_reasons'
                    ? `ביטול הזמנה #${confirmTableDeleteOrder.id}`
                    : cancelModalStage === 'delete_options'
                    ? `מחיקת הזמנה #${confirmTableDeleteOrder.id}`
                    : `הזמנה #${confirmTableDeleteOrder.id}`}
                </h3>
                <button
                  type="button"
                  onClick={() => {
                    setConfirmTableDeleteOrder(null);
                    setCancelModalStage('menu');
                  }}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                הזמנה של <strong>{confirmTableDeleteOrder.recipient_name || 'לקוח'}</strong> (
                {formatILS(computeEffectiveOrderTotal(confirmTableDeleteOrder))}).
              </p>

              {/* שלב 1: 2 כפתורים ברורים בלבד — ביטול הזמנה | מחיקת הזמנה */}
              {cancelModalStage === 'menu' && (
                <div className="space-y-2.5 pt-1">
                  {confirmTableDeleteOrder.status !== 'cancelled' &&
                    confirmTableDeleteOrder.status !== 'deleted_by_vendor' && (
                      <button
                        type="button"
                        onClick={() => setCancelModalStage('cancel_reasons')}
                        className="w-full py-3 rounded-2xl bg-amber-600 hover:bg-amber-700 text-white font-black text-sm shadow-sm"
                      >
                        ביטול הזמנה
                      </button>
                    )}
                  <button
                    type="button"
                    onClick={() => setCancelModalStage('delete_options')}
                    className="w-full py-3 rounded-2xl bg-red-600 hover:bg-red-700 text-white font-black text-sm shadow-sm"
                  >
                    מחיקת הזמנה
                  </button>
                </div>
              )}

              {/* תת-מסך 1: בחירת סיבת ביטול + אישור (נשמר וגלוי ללקוח כ"מבוטלת") */}
              {cancelModalStage === 'cancel_reasons' && (
                <div className="space-y-2.5">
                  <div className="text-xs font-extrabold text-slate-700">בחר סיבת ביטול:</div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {(['לבקשת הלקוח', 'נגמר המלאי', 'לא התקבל תשלום', 'טקסט חופשי'] as const).map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setCancelReasonChoice(r)}
                        className={`py-2 px-2 rounded-xl text-xs font-extrabold border transition-colors ${
                          cancelReasonChoice === r
                            ? 'bg-[#1E242B] text-white border-[#1E242B]'
                            : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
                        }`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                  {cancelReasonChoice === 'טקסט חופשי' && (
                    <input
                      type="text"
                      value={cancelReasonFree}
                      onChange={(e) => setCancelReasonFree(e.target.value)}
                      placeholder="הזן סיבת ביטול קצרה..."
                      className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-xs"
                    />
                  )}

                  {pendingTxs.length > 0 && (
                    <label className="flex items-start gap-2 p-2.5 rounded-xl bg-sky-50 border border-sky-200 text-xs text-sky-950 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={cancelRejectPending}
                        onChange={(e) => setCancelRejectPending(e.target.checked)}
                        className="mt-0.5 accent-sky-600"
                      />
                      <span>
                        <strong>דחה גם את דיווח התשלום הממתין ({formatILS(pendingTxs[0].amount)})</strong>
                      </span>
                    </label>
                  )}

                  {approvedSum > 0 && (
                    <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 space-y-2 text-xs text-amber-950">
                      <div className="font-extrabold">
                        ⚠️ קיים תשלום מאושר בסך {formatILS(approvedSum)} (ברירת מחדל: יישמר כיתרת זכות ללקוח בכרטסת).
                      </div>
                      <label className="flex items-start gap-2 cursor-pointer font-bold">
                        <input
                          type="checkbox"
                          checked={cancelDeleteApprovedPayment}
                          onChange={(e) => setCancelDeleteApprovedPayment(e.target.checked)}
                          className="mt-0.5 accent-red-600"
                        />
                        <span>מחק גם את התשלום המאושר מהכרטסת</span>
                      </label>
                    </div>
                  )}

                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => setCancelModalStage('menu')}
                      className="py-2.5 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] text-slate-700 font-extrabold text-xs"
                    >
                      חזור
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        if (deletingOrder) return;
                        setDeletingOrder(true);
                        try {
                          await apiFetch(`/api/orders/${confirmTableDeleteOrder.id}/cancel`, {
                            method: 'POST',
                            body: JSON.stringify({
                              cancel_kind: 'customer_request',
                              reason: effectiveReason,
                              reject_pending_tx: cancelRejectPending,
                              paid_resolution: cancelDeleteApprovedPayment ? 'refund_manual' : 'credit_kept',
                              delete_approved_payment: cancelDeleteApprovedPayment,
                            }),
                          });
                          setConfirmTableDeleteOrder(null);
                          setCancelModalStage('menu');
                          setCancelDeleteApprovedPayment(false);
                          void loadData(true);
                          showToast(`הזמנה #${confirmTableDeleteOrder.id} בוטלה (${effectiveReason})`);
                        } finally {
                          setDeletingOrder(false);
                        }
                      }}
                      className="py-2.5 rounded-2xl bg-amber-600 hover:bg-amber-700 text-white font-black text-xs shadow-sm"
                    >
                      בטל הזמנה
                    </button>
                  </div>
                </div>
              )}

              {/* תת-מסך 2: בחירה בין מחיקה מהמערכת לבין מחיקה לצמיתות */}
              {cancelModalStage === 'delete_options' && (
                <div className="space-y-3">
                  {approvedSum > 0 && (
                    <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 space-y-2 text-xs text-amber-950">
                      <div className="font-extrabold">
                        ⚠️ קיים תשלום מאושר בסך {formatILS(approvedSum)} (ברירת מחדל: יישמר כיתרת זכות ללקוח).
                      </div>
                      <label className="flex items-start gap-2 cursor-pointer font-bold">
                        <input
                          type="checkbox"
                          checked={cancelDeleteApprovedPayment}
                          onChange={(e) => setCancelDeleteApprovedPayment(e.target.checked)}
                          className="mt-0.5 accent-red-600"
                        />
                        <span>מחק גם את התשלום המאושר מהכרטסת</span>
                      </label>
                    </div>
                  )}

                  {/* (א) מחיקה מהמערכת */}
                  <div className="p-3 rounded-2xl bg-orange-50 border border-orange-200 space-y-2 text-xs">
                    <div className="font-black text-orange-950">מחיקה מהמערכת</div>
                    <p className="text-[11px] text-orange-900 font-semibold leading-relaxed">
                      מוסתרת לחלוטין מהלקוח, עוברת ל&quot;הזמנות שנמחקו&quot;, מסירה חיוב ומחזירה מלאי.
                    </p>
                    <button
                      type="button"
                      onClick={async () => {
                        if (deletingOrder) return;
                        setDeletingOrder(true);
                        try {
                          await apiFetch(`/api/orders/${confirmTableDeleteOrder.id}/cancel`, {
                            method: 'POST',
                            body: JSON.stringify({
                              cancel_kind: 'system_delete',
                              mode: 'admin_delete',
                              cancellationReason: 'admin_delete',
                              cancellationVisibility: 'hidden',
                              cancellationNote: effectiveReason,
                              reject_pending_tx: cancelRejectPending,
                              paid_resolution: cancelDeleteApprovedPayment ? 'refund_manual' : 'credit_kept',
                              delete_approved_payment: cancelDeleteApprovedPayment,
                            }),
                          });
                          setConfirmTableDeleteOrder(null);
                          setCancelModalStage('menu');
                          setCancelDeleteApprovedPayment(false);
                          void loadData(true);
                          showToast(`הזמנה #${confirmTableDeleteOrder.id} הועברה ל"הזמנות שנמחקו"`);
                        } finally {
                          setDeletingOrder(false);
                        }
                      }}
                      className="w-full py-2.5 rounded-xl bg-orange-700 hover:bg-orange-800 text-white font-black text-xs"
                    >
                      מחק מהמערכת
                    </button>
                  </div>

                  {/* (ב) מחיקה לצמיתות */}
                  <div className="p-3 rounded-2xl bg-red-50 border-2 border-red-300 space-y-2 text-xs">
                    <div className="font-black text-red-950">🚨 מחיקה לצמיתות (פעולה בלתי הפיכה)</div>
                    <p className="text-[11px] text-red-900 font-bold leading-relaxed">
                      נמחקת לגמרי גם מההיסטוריה וגם מ&quot;הזמנות שנמחקו&quot; ללא יכולת שחזור!
                    </p>
                    <button
                      type="button"
                      onClick={async () => {
                        if (deletingOrder) return;
                        if (
                          !window.confirm(
                            `אזהרה חמורה: למחוק לצמיתות את הזמנה #${confirmTableDeleteOrder.id}? הפעולה בלתי הפיכה!`
                          )
                        ) {
                          return;
                        }
                        if (
                          approvedSum > 0 &&
                          !window.confirm(
                            `אישור שני: קיים תשלום מאושר בסך ${formatILS(approvedSum)}! למחוק לצמיתות בכל זאת?`
                          )
                        ) {
                          return;
                        }
                        setDeletingOrder(true);
                        try {
                          await handlePermanentDelete(confirmTableDeleteOrder.id, confirmTableDeleteOrder);
                          setConfirmTableDeleteOrder(null);
                          setCancelModalStage('menu');
                          setCancelDeleteApprovedPayment(false);
                        } finally {
                          setDeletingOrder(false);
                        }
                      }}
                      className="w-full py-2.5 rounded-xl bg-red-800 hover:bg-red-900 text-white font-black text-xs"
                    >
                      מחק לצמיתות
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => setCancelModalStage('menu')}
                    className="w-full py-2 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-slate-700 font-extrabold text-xs"
                  >
                    חזור
                  </button>
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* חלונית יומן עריכות הזמנה (OrderAuditEntry) */}
      <BottomSheet
        open={Boolean(auditModalOrder)}
        onClose={() => setAuditModalOrder(null)}
        title={auditModalOrder ? `יומן עריכות — הזמנה #${auditModalOrder.id}` : 'יומן עריכות'}
        subtitle={auditModalOrder?.recipient_name || ''}
        maxWidthClass="md:max-w-md"
      >
        {auditModalOrder && (
          <div dir="rtl" className="space-y-2.5 text-xs">
            {(auditModalOrder.auditLog && auditModalOrder.auditLog.length > 0
              ? [...auditModalOrder.auditLog].reverse()
              : []
            ).map((entry) => {
              const d = new Date(entry.at);
              const ts = Number.isNaN(d.getTime())
                ? entry.at
                : `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
              return (
                <div
                  key={entry.id}
                  className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2 font-extrabold text-slate-800">
                    <span>
                      {entry.actor === 'customer' ? '👤 לקוח' : '🛠️ מנהל'}
                      {entry.actorName ? ` · ${entry.actorName}` : ''}
                    </span>
                    <span className="text-[11px] text-slate-500 tabular-nums" dir="ltr">
                      {ts}
                    </span>
                  </div>
                  {entry.addedItems.length > 0 && (
                    <div className="text-emerald-800 font-bold">
                      + נוסף: {entry.addedItems.map((i) => `${i.qty}× ${i.label}`).join(', ')}
                    </div>
                  )}
                  {entry.removedItems.length > 0 && (
                    <div className="text-red-700 font-bold">
                      − הופחת: {entry.removedItems.map((i) => `${i.qty}× ${i.label}`).join(', ')}
                    </div>
                  )}
                  <div className="font-black text-slate-900 tabular-nums">
                    מחיר: {formatILS(entry.priceBefore)} ← {formatILS(entry.priceAfter)}
                  </div>
                </div>
              );
            })}

            {(!auditModalOrder.auditLog || auditModalOrder.auditLog.length === 0) &&
              (auditModalOrder.editHistory || []).map((eh, idx) => (
                <div
                  key={idx}
                  className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] space-y-1"
                >
                  <div className="font-extrabold text-slate-800">{eh.note || eh.editedBy}</div>
                  <div className="font-black text-slate-900 tabular-nums">
                    {formatILS(eh.previousTotal)} ← {formatILS(eh.newTotal)}
                  </div>
                </div>
              ))}
          </div>
        )}
      </BottomSheet>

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
