import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  CreditCard,
  Edit3,
  Eye,
  History,
  Plus,
  Search,
  Settings,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react';
import { ReportExportBar } from './ReportExportBar';
import { BakeryLedgerModal } from './BakeryLedgerModal';
import { IconTooltipButton } from './ui/IconTooltipButton';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { formatISOToDDMMYYYY } from '../lib/ledgerFormat';
import { pushLocalStateToCloud } from '../lib/supabaseSync';
import {
  CUSTOMER_TYPE_LABELS,
  CUSTOMER_TYPE_ORDER,
  countOrdersByUser,
  deriveCustomerType,
  getEffectiveCustomerType,
} from '../lib/customerTypes';
import {
  formatFridayLabel,
  formatILS,
  getActiveWeekRange,
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
} from '../lib/format';
import { computeOrderCostAndPreorder } from '../lib/pricing';
import { computeOrderFinancials, computeUserLedger, findUnlinkedOrderPayments } from '../lib/accountingEngine';
import { deduplicateTransactionsDefensive } from '../lib/dedupTransactions';
import { OrderPaymentReconcileModal } from './OrderPaymentReconcileModal';
import { filterUsersByNameOrPhone } from '../lib/whatsappParser';
import { BottomSheet } from './BottomSheet';
import { UnifiedOrderFlow } from './UnifiedOrderFlow';
import { PaymentProofUpload, PaymentProofViewerButton, isDigitalPaymentMethod } from './PaymentProofUpload';
import { AdvanceOpeningCreditModal, RefundTransactionModal } from './LedgerCreditRefundModals';
import { DeletionAuditLogModal, LedgerDeleteConfirmModal } from './LedgerDeleteConfirmModal';
import { appendDeletionAuditLog } from '../lib/deletionAuditLog';
import { PayerRecurringPackagesPanel } from './PayerRecurringPackagesPanel';
import { PRICING_MODE_LABELS } from '../lib/payerRecurring';
import { isOrderBillableInLedger } from '../lib/orderLifecycle';
import type {
  AdminProduct,
  CustomerType,
  DefaultPricingMode,
  Order,
  PaymentMethod,
  SubsidizedOverviewResponse,
  SupplierPaymentReport,
  Transaction,
  User,
  UserRole,
} from '../types';

interface UsersDirectoryViewProps {
  /** אופציונלי: הצגת כותרת עמוד מלאה (כשמוצג כטאב עצמאי) */
  showHeader?: boolean;
  /** אופציונלי: לשונית סינון התחלתית */
  defaultTab?: DirectoryTab;
}

type DirectoryTab = 'all' | 'customers' | 'bakery' | 'suppliers_payers';
type ProfileTab = 'orders' | 'ledger' | 'settings';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function UsersDirectoryView({ showHeader = false, defaultTab = 'all' }: UsersDirectoryViewProps) {
  const { user: currentUser, isRealAdmin, startImpersonation } = useAuth();
  const [deletionLogOpen, setDeletionLogOpen] = useState(false);
  const [reconcileOpen, setReconcileOpen] = useState(false);
  const [users, setUsers] = useState<User[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [allTransactions, setAllTransactions] = useState<Transaction[]>([]);
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [subsidizedOverview, setSubsidizedOverview] = useState<SubsidizedOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  // בחירה מרובה ברשימת הלקוחות (נפרדת מ-selectedOrderIdsByFriday של הזמנות בתוך כרטסת)
  const [selectedUserIds, setSelectedUserIds] = useState<number[]>([]);
  const [bulkDeleteUsersOpen, setBulkDeleteUsersOpen] = useState(false);
  const [bulkDeletingUsers, setBulkDeletingUsers] = useState(false);

  // רמה 1: חיפוש + 3 לשוניות סינון בלבד
  const [search, setSearch] = useState('');
  const [dirTab, setDirTab] = useState<DirectoryTab>(defaultTab);

  // רמה 2: תיק לקוח / ספק + 3 לשוניות נקיות בלבד
  const [selectedUserId, setSelectedUserId] = useState<number | null>(null);
  const [profileTab, setProfileTab] = useState<ProfileTab>('orders');
  const [profileLedger, setProfileLedger] = useState<{
    user: User;
    orders: Order[];
    transactions: Transaction[];
    paymentReports?: SupplierPaymentReport[];
  } | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(false);
  const [approvalBusyKey, setApprovalBusyKey] = useState<string | null>(null);

  // מודאל הוספת משתמש חדש (ברמה 1)
  const [createOpen, setCreateOpen] = useState(false);
  const [savingUser, setSavingUser] = useState(false);
  const [showCustomPrices, setShowCustomPrices] = useState(false);
  const [form, setForm] = useState({
    name: '',
    phone: '',
    role: 'customer' as UserRole,
    customer_type: '' as '' | CustomerType,
    balance: '0',
    discount_percent: '0',
    fixed_discount: '0',
    discount_note: '',
    notes: '',
    default_pricing_mode: 'regular' as DefaultPricingMode,
    custom_prices: {} as Record<number, string>,
  });

  // מודאל תיעוד תשלום עסקי (תאריך, שיוך, פיצול אמצעי תשלום, צ'ק דחוי)
  const localTodayISO = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  })();
  const [payOpen, setPayOpen] = useState(false);
  const [payDate, setPayDate] = useState(localTodayISO);
  const [payAllocationType, setPayAllocationType] = useState<'general' | 'friday' | 'order'>('general');
  const [payFridayDate, setPayFridayDate] = useState(() => getActiveWeekRange().fridayDate);
  const [payOrderId, setPayOrderId] = useState('');
  const [paySplits, setPaySplits] = useState<
    Array<{ id: string; payment_method: PaymentMethod; amount: string; reference: string; due_date: string }>
  >([{ id: 's1', payment_method: 'paybox', amount: '', reference: '', due_date: '' }]);
  const [payNotes, setPayNotes] = useState('');
  const [payProofImage, setPayProofImage] = useState<string | null>(null);
  const [payError, setPayError] = useState('');
  const [savingPay, setSavingPay] = useState(false);

  // עריכת תשלום בדיעבד עם אזהרה ותיעוד היסטורי
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [editTxDate, setEditTxDate] = useState('');
  const [editTxAmount, setEditTxAmount] = useState('');
  const [editTxMethod, setEditTxMethod] = useState<PaymentMethod>('paybox');
  const [editTxRef, setEditTxRef] = useState('');
  const [editTxDueDate, setEditTxDueDate] = useState('');
  const [editTxNotes, setEditTxNotes] = useState('');
  const [editTxError, setEditTxError] = useState('');
  const [savingEditTx, setSavingEditTx] = useState(false);

  // איחוד כרטיס כפול (user_id) + הרשאות מתקדם (מנהל ראשי בלבד)
  const isPrimaryAdmin = currentUser?.role === 'admin';
  const [advancedSettingsOpen, setAdvancedSettingsOpen] = useState(false);
  const [deleteConfirmStep, setDeleteConfirmStep] = useState<1 | 2>(1);
  const [mergeConfirmStep, setMergeConfirmStep] = useState<1 | 2>(1);
  const [mergeModalOpen, setMergeModalOpen] = useState(false);
  const [mergeTargetId, setMergeTargetId] = useState('');
  const [mergingBusy, setMergingBusy] = useState(false);
  const [mergeError, setMergeError] = useState('');

  // עריכה מלאה של הזמנה דרך UnifiedOrderFlow
  const [fullEditOrder, setFullEditOrder] = useState<Order | null>(null);
  const [bakeryLedgerOpen, setBakeryLedgerOpen] = useState(false);
  const [expandedTxHistoryId, setExpandedTxHistoryId] = useState<number | null>(null);
  const [deletingTx, setDeletingTx] = useState<Transaction | null>(null);
  const [advanceCreditOpen, setAdvanceCreditOpen] = useState(false);
  const [refundingTx, setRefundingTx] = useState<Transaction | null>(null);
  const [deletingTxBusy, setDeletingTxBusy] = useState(false);
  const [deleteTxError, setDeleteTxError] = useState('');
  const [expandedLedgerFridays, setExpandedLedgerFridays] = useState<Record<string, boolean>>({});
  const [selectedOrderIdsByFriday, setSelectedOrderIdsByFriday] = useState<Record<string, number[]>>({});
  const [deleteOrdersModal, setDeleteOrdersModal] = useState<{
    title: string;
    fridayDate: string;
    orders: Order[];
  } | null>(null);
  const [deletingOrdersBusy, setDeletingOrdersBusy] = useState(false);
  const [deleteOrdersError, setDeleteOrdersError] = useState('');

  // עריכת הזמנה בתוך מודאל פרטי ההזמנה
  const [editingInspectOrder, setEditingInspectOrder] = useState(false);
  const [editOrderItems, setEditOrderItems] = useState<
    Array<{ product_id: number; product_name: string; quantity: number; unit_price: number }>
  >([]);
  const [editOrderNotes, setEditOrderNotes] = useState('');
  const [savingEditOrder, setSavingEditOrder] = useState(false);
  const [editOrderError, setEditOrderError] = useState('');

  // מודאל הזמנה חדשה
  const [quickOrderOpen, setQuickOrderOpen] = useState(false);

  // מודאל מחיקה
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  // רמה 2: בלוקים לפי יום שישי + מודאל פרטי הזמנה מלאים
  const [expandedFridays, setExpandedFridays] = useState<Record<string, boolean>>({});
  const [inspectOrder, setInspectOrder] = useState<Order | null>(null);

  const toggleOrderSelection = (friKey: string, orderId: number) => {
    setSelectedOrderIdsByFriday((prev) => {
      const curr = prev[friKey] || [];
      const next = curr.includes(orderId)
        ? curr.filter((id) => id !== orderId)
        : [...curr, orderId];
      return { ...prev, [friKey]: next };
    });
  };

  const selectAllInFriday = (friKey: string, ids: number[]) => {
    setSelectedOrderIdsByFriday((prev) => ({ ...prev, [friKey]: ids }));
  };

  const clearFridaySelection = (friKey: string) => {
    setSelectedOrderIdsByFriday((prev) => {
      const next = { ...prev };
      delete next[friKey];
      return next;
    });
  };

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 3200);
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [uRes, oRes, txRes, pRes, subRes] = await Promise.all([
        apiFetch<{ users: User[] }>('/api/users'),
        apiFetch<{ orders: Order[] }>('/api/orders').catch(() => ({ orders: [] as Order[] })),
        apiFetch<{ transactions: Transaction[] }>('/api/finance/transactions').catch(() => ({
          transactions: [] as Transaction[],
        })),
        apiFetch<{ products: AdminProduct[] }>('/api/products').catch(() => ({ products: [] as AdminProduct[] })),
        apiFetch<SubsidizedOverviewResponse>('/api/subsidized').catch(() => null),
      ]);
      setUsers(uRes.users.filter((u) => u.role !== 'admin' && u.role !== 'staff'));
      setOrders(oRes.orders || []);
      setAllTransactions(txRes.transactions || []);
      setProducts((pRes.products || []).filter((p) => p.is_active));
      setSubsidizedOverview(subRes);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת רשימת הלקוחות והספקים');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    setSelectedUserIds([]);
  }, [dirTab, search]);

  const isUserBulkSelectable = useCallback(
    (u: User): boolean => {
      if (!isPrimaryAdmin) return false;
      if (Number(u.id) === 1) return false;
      if (u.role === 'admin' || u.role === 'staff' || u.role === 'supplier') return false;
      if (currentUser && Number(u.id) === Number(currentUser.id)) return false;
      return true;
    },
    [isPrimaryAdmin, currentUser]
  );

  const toggleUserSelection = (uid: number) => {
    setSelectedUserIds((prev) =>
      prev.includes(uid) ? prev.filter((id) => id !== uid) : [...prev, uid]
    );
  };

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const loadSelectedProfile = useCallback(async (uid: number) => {
    setLoadingProfile(true);
    try {
      const res = await apiFetch<{
        user: User;
        orders: Order[];
        transactions: Transaction[];
        paymentReports?: SupplierPaymentReport[];
      }>(`/api/users/${uid}/ledger`);
      setProfileLedger(res);
      const u = res.user;
      const cp: Record<number, string> = {};
      if (u.custom_prices) {
        for (const [k, v] of Object.entries(u.custom_prices)) cp[Number(k)] = String(v);
      }
      setShowCustomPrices(Object.keys(cp).length > 0);
      setForm({
        name: u.name,
        phone: u.phone || '',
        role: u.role === 'supplier' ? 'supplier' : 'customer',
        customer_type: (u.customer_type || '') as '' | CustomerType,
        balance: String(u.balance ?? 0),
        discount_percent: String(u.discount_percent ?? 0),
        fixed_discount: String(u.fixed_discount ?? 0),
        discount_note: u.discount_note || '',
        notes: u.notes || '',
        default_pricing_mode: (u.default_pricing_mode || 'regular') as DefaultPricingMode,
        custom_prices: cp,
      });
      setExpandedFridays({});
      setSelectedOrderIdsByFriday({});
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת תיק הלקוח');
    } finally {
      setLoadingProfile(false);
    }
  }, []);

  useEffect(() => {
    if (selectedUserId != null) {
      void loadSelectedProfile(selectedUserId);
    } else {
      setProfileLedger(null);
    }
  }, [selectedUserId, loadSelectedProfile]);

  const handleApproveSupplierOrder = async (orderId: number) => {
    setApprovalBusyKey(`order-${orderId}`);
    setError('');
    try {
      await apiFetch(`/api/supplier/orders/${orderId}/approve`, { method: 'POST' });
      showToast(`הזמנה #${orderId} אושרה ונכנסה לייצור וכרטסת`);
      if (selectedUserId != null) await loadSelectedProfile(selectedUserId);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה באישור הזמנת ספק');
    } finally {
      setApprovalBusyKey(null);
    }
  };

  const handleRejectSupplierOrder = async (orderId: number) => {
    setApprovalBusyKey(`order-${orderId}`);
    setError('');
    try {
      await apiFetch(`/api/supplier/orders/${orderId}/reject`, { method: 'POST' });
      showToast(`הזמנה #${orderId} נדחתה`);
      if (selectedUserId != null) await loadSelectedProfile(selectedUserId);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בדחיית הזמנת ספק');
    } finally {
      setApprovalBusyKey(null);
    }
  };

  const handleApprovePaymentReport = async (reportId: number) => {
    setApprovalBusyKey(`pay-${reportId}`);
    setError('');
    try {
      await apiFetch(`/api/supplier/payment-reports/${reportId}/approve`, { method: 'POST' });
      showToast('דיווח התשלום אושר ונרשם בכרטסת');
      if (selectedUserId != null) await loadSelectedProfile(selectedUserId);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה באישור דיווח התשלום');
    } finally {
      setApprovalBusyKey(null);
    }
  };

  const handleRejectPaymentReport = async (reportId: number) => {
    setApprovalBusyKey(`pay-${reportId}`);
    setError('');
    try {
      await apiFetch(`/api/supplier/payment-reports/${reportId}/reject`, { method: 'POST' });
      showToast('דיווח התשלום נדחה');
      if (selectedUserId != null) await loadSelectedProfile(selectedUserId);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בדחיית דיווח התשלום');
    } finally {
      setApprovalBusyKey(null);
    }
  };

  const orderCountsByUser = useMemo(() => countOrdersByUser(orders), [orders]);

  const isSupplierOrPayer = useCallback(
    (u: User) => {
      const cType = getEffectiveCustomerType(u, orderCountsByUser.get(u.id) || 0);
      if (u.role === 'supplier') return true;
      if (cType === 'supplier' || cType === 'bakery' || cType === 'vip_regular') return true;
      if (u.default_pricing_mode === 'cost' || u.default_pricing_mode === 'custom') return true;
      return false;
    },
    [orderCountsByUser]
  );

  // חישוב סיכום מהיר לכל בלוק ברמה 1 (כולל הזמנות משויכות כמשלם!)
  const userSummaryMap = useMemo(() => {
    const map = new Map<
      number,
      { activeCount: number; toPay: number; paid: number; orderTotal: number; isPayer: boolean }
    >();
    const activeFriday = getActiveWeekRange().fridayDate;

    for (const u of users) {
      const norm = u.name.trim().toLowerCase();
      const isYair = /יאיר\s*שרפי|שרפי\s*יאיר/.test(norm);
      const userOrds = orders.filter((o) => {
        if (o.status === 'cancelled' || o.status === 'deleted_by_vendor') return false;
        if (o.user_id === u.id) return true;
        if (o.payer_id === u.id) return true;
        if (norm && String(o.payer_name || '').trim().toLowerCase() === norm) return true;
        if (
          o.order_type === 'charity' &&
          (String(o.notes || '').toLowerCase().includes(norm) ||
            (isYair &&
              (String(o.recurring_template_id || '').startsWith('kollel-') ||
                String(o.recurring_template_id || '').startsWith('sharafi-'))))
        ) {
          return true;
        }
        return false;
      });

      const activeWeekOrds = userOrds.filter(
        (o) => o.friday_date >= activeFriday && o.status !== 'delivered'
      );
      let orderTotal = 0;
      let paid = 0;
      for (const o of userOrds) {
        if (o.order_type === 'charity') {
          orderTotal += computeOrderCostAndPreorder(o.items || [], products).costTotal;
        } else {
          orderTotal += Number(o.total_amount) || 0;
          paid += Number(o.paid_amount) || 0;
        }
      }
      map.set(u.id, {
        activeCount: activeWeekOrds.length,
        toPay: round2(Math.max(0, orderTotal - paid)),
        paid: round2(paid),
        orderTotal: round2(orderTotal),
        isPayer: isSupplierOrPayer(u),
      });
    }
    return map;
  }, [users, orders, products, isSupplierOrPayer]);

  const counts = useMemo(() => {
    let customers = 0;
    let suppliersPayers = 0;
    for (const u of users) {
      if (isSupplierOrPayer(u)) suppliersPayers += 1;
      else customers += 1;
    }
    return { all: users.length, customers, suppliersPayers };
  }, [users, isSupplierOrPayer]);

  const filteredUsers = useMemo(() => {
    let base = users;
    if (dirTab === 'customers') base = base.filter((u) => !isSupplierOrPayer(u));
    if (dirTab === 'suppliers_payers') base = base.filter((u) => isSupplierOrPayer(u));
    if (search.trim()) base = filterUsersByNameOrPhone(search, base);
    return [...base].sort((a, b) => {
      const aAct = userSummaryMap.get(a.id)?.activeCount || 0;
      const bAct = userSummaryMap.get(b.id)?.activeCount || 0;
      if (bAct !== aAct) return bAct - aAct;
      return a.name.localeCompare(b.name, 'he');
    });
  }, [users, dirTab, search, isSupplierOrPayer, userSummaryMap]);

  const selectedUser = useMemo(
    () => users.find((u) => u.id === selectedUserId) || profileLedger?.user || null,
    [users, selectedUserId, profileLedger]
  );

  const openCreateModal = () => {
    setShowCustomPrices(false);
    setForm({
      name: '',
      phone: '',
      role: dirTab === 'suppliers_payers' ? 'supplier' : 'customer',
      customer_type: '',
      balance: '0',
      discount_percent: '0',
      fixed_discount: '0',
      discount_note: '',
      notes: '',
      default_pricing_mode: 'regular',
      custom_prices: {},
    });
    setCreateOpen(true);
  };

  const handleSaveForm = async (e: React.FormEvent, targetUser: User | null) => {
    e.preventDefault();
    if (!form.name.trim()) {
      setError('יש להזין שם מלא');
      return;
    }
    setSavingUser(true);
    setError('');
    const parsedCustomPrices: Record<number, number> = {};
    for (const [pid, val] of Object.entries(form.custom_prices)) {
      if (val.trim() !== '' && !Number.isNaN(Number(val)) && Number(val) >= 0) {
        parsedCustomPrices[Number(pid)] = Number(val);
      }
    }
    const payload: Record<string, unknown> = {
      name: form.name.trim(),
      phone: form.phone.trim(),
      role: form.role,
      customer_type: form.customer_type || null,
      notes: form.notes.trim(),
    };
    // שדות תמחור/הנחות/סבסוד נשלחים אך ורק ע"י מנהל ראשי (admin), לעולם ללא דריסת balance
    if (isPrimaryAdmin) {
      payload.discount_percent = Math.max(0, Math.min(100, Number(form.discount_percent) || 0));
      payload.fixed_discount = Math.max(0, Number(form.fixed_discount) || 0);
      payload.discount_note = form.discount_note.trim();
      payload.custom_prices = parsedCustomPrices;
      payload.default_pricing_mode = form.default_pricing_mode || 'regular';
    }
    try {
      if (targetUser) {
        await apiFetch(`/api/users/${targetUser.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        showToast('✓ ההגדרות נשמרו');
        await Promise.all([loadData(), loadSelectedProfile(targetUser.id)]);
      } else {
        await apiFetch('/api/users', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setCreateOpen(false);
        showToast('✓ נוסף בהצלחה');
        await loadData();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירה');
    } finally {
      setSavingUser(false);
    }
  };

  const paySplitsTotal = useMemo(
    () =>
      round2(
        paySplits.reduce((s, row) => {
          const n = Number(row.amount);
          return s + (Number.isFinite(n) && n > 0 ? n : 0);
        }, 0)
      ),
    [paySplits]
  );

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedUser) return;
    const validSplits = paySplits
      .map((r) => ({
        payment_method: r.payment_method,
        amount: round2(Number(r.amount) || 0),
        reference: r.reference.trim(),
        due_date: r.payment_method === 'check' && r.due_date ? r.due_date : null,
      }))
      .filter((r) => r.amount > 0);
    if (validSplits.length === 0) {
      setPayError('יש להזין לפחות שורת תשלום אחת עם סכום חיובי');
      return;
    }
    setSavingPay(true);
    setPayError('');
    try {
      await apiFetch(`/api/users/${selectedUser.id}/pay`, {
        method: 'POST',
        body: JSON.stringify({
          date: payDate || localTodayISO,
          allocation_type: payAllocationType,
          friday_date: payAllocationType === 'friday' ? payFridayDate : null,
          order_id: payAllocationType === 'order' && payOrderId ? Number(payOrderId) : null,
          notes: payNotes.trim(),
          payment_proof_image: payProofImage || undefined,
          included_in_stall_closing: false,
          stall_closing_date: null,
          splits: validSplits,
        }),
      });
      const totalRecorded = round2(validSplits.reduce((s, r) => s + r.amount, 0));
      setPayOpen(false);
      setPaySplits([{ id: 's1', payment_method: 'paybox', amount: '', reference: '', due_date: '' }]);
      setPayAllocationType('general');
      setPayOrderId('');
      setPayNotes('');
      setPayProofImage(null);
      setPayError('');
      showToast(
        validSplits.length > 1
          ? `✓ נרשמו ${validSplits.length} שורות תשלום בסך ${formatILS(totalRecorded)}`
          : `✓ נרשם תשלום ${formatILS(totalRecorded)}`
      );
      await Promise.all([loadData(), loadSelectedProfile(selectedUser.id)]);
    } catch (err) {
      setPayError(err instanceof Error ? err.message : 'שגיאה בתיעוד התשלום');
    } finally {
      setSavingPay(false);
    }
  };

  const handleConfirmMergeUser = async () => {
    if (!selectedUser || !mergeTargetId) {
      setMergeError('יש לבחור כרטיס יעד לאיחוד');
      return;
    }
    setMergingBusy(true);
    setMergeError('');
    try {
      const targetIdNum = Number(mergeTargetId);
      const res = await apiFetch<{ ok: boolean; targetId: number; movedOrders: number; movedTx: number }>(
        `/api/users/${selectedUser.id}/merge`,
        {
          method: 'POST',
          body: JSON.stringify({ target_user_id: targetIdNum }),
        }
      );
      setMergeModalOpen(false);
      setMergeTargetId('');
      setSelectedUserId(targetIdNum);
      showToast(`✓ אוחד בהצלחה! הועברו ${res.movedOrders} הזמנות ו-${res.movedTx} תנועות`);
      await Promise.all([loadData(), loadSelectedProfile(targetIdNum)]);
    } catch (err) {
      setMergeError(err instanceof Error ? err.message : 'שגיאה באיחוד הכרטיס');
    } finally {
      setMergingBusy(false);
    }
  };

  const openEditTxModal = (tx: Transaction) => {
    setEditingTx(tx);
    setEditTxDate(tx.date || localTodayISO);
    setEditTxAmount(String(tx.amount));
    setEditTxMethod(tx.payment_method);
    setEditTxRef(tx.reference || '');
    setEditTxDueDate(tx.due_date || '');
    setEditTxNotes(tx.notes || '');
    setEditTxError('');
  };

  const handleSaveEditTx = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingTx || !selectedUser) return;
    const amt = Number(editTxAmount);
    if (!amt || amt <= 0) {
      setEditTxError('יש להזין סכום תשלום חיובי');
      return;
    }
    setSavingEditTx(true);
    setEditTxError('');
    try {
      await apiFetch(`/api/transactions/${editingTx.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          date: editTxDate || editingTx.date,
          amount: amt,
          payment_method: editTxMethod,
          reference: editTxRef.trim(),
          due_date: editTxMethod === 'check' && editTxDueDate ? editTxDueDate : null,
          notes: editTxNotes.trim(),
        }),
      });
      setEditingTx(null);
      showToast('✓ התשלום עודכן בדיעבד והשינוי תועד בהיסטוריה');
      await Promise.all([loadData(), loadSelectedProfile(selectedUser.id)]);
    } catch (err) {
      setEditTxError(err instanceof Error ? err.message : 'שגיאה בעריכת התשלום');
    } finally {
      setSavingEditTx(false);
    }
  };

  const handleConfirmDeleteTx = async (reason: string) => {
    if (!deletingTx || !selectedUser) return;
    setDeletingTxBusy(true);
    setDeleteTxError('');
    try {
      await apiFetch(`/api/transactions/${deletingTx.id}`, { method: 'DELETE' });
      appendDeletionAuditLog({
        ledgerType: 'user',
        targetLabel: deletingTx.notes || deletingTx.category || `תשלום #${deletingTx.id}`,
        amount: deletingTx.amount,
        deletedBy: currentUser?.name || 'מנהל',
        reason,
        entityId: selectedUser.id,
        entityName: selectedUser.name,
      });
      setDeletingTx(null);
      showToast('✓ התשלום נמחק והיתרה עודכנה');
      await Promise.all([loadData(), loadSelectedProfile(selectedUser.id)]);
    } catch (err) {
      setDeleteTxError(err instanceof Error ? err.message : 'שגיאה במחיקת התשלום');
    } finally {
      setDeletingTxBusy(false);
    }
  };

  const handleConfirmDeleteLedgerOrders = async () => {
    if (!deleteOrdersModal || !selectedUser) return;
    setDeletingOrdersBusy(true);
    setDeleteOrdersError('');
    try {
      for (const ord of deleteOrdersModal.orders) {
        await apiFetch(`/api/orders/${ord.id}`, { method: 'DELETE' });
      }
      const count = deleteOrdersModal.orders.length;
      setDeleteOrdersModal(null);
      setSelectedOrderIdsByFriday({});
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      showToast(
        count > 1
          ? `✓ נמחקו ${count} הזמנות של ${selectedUser.name} והיתרה עודכנה`
          : `✓ ההזמנה של ${selectedUser.name} נמחקה והיתרה עודכנה`
      );
      await Promise.all([loadData(), loadSelectedProfile(selectedUser.id)]);
    } catch (err) {
      setDeleteOrdersError(err instanceof Error ? err.message : 'שגיאה במחיקת ההזמנה');
    } finally {
      setDeletingOrdersBusy(false);
    }
  };

  const startEditInspectOrder = (ord: Order) => {
    setEditOrderItems(
      (ord.items || []).map((it) => ({
        product_id: it.product_id,
        product_name: it.product_name,
        quantity: it.quantity,
        unit_price: it.unit_price_snapshot,
      }))
    );
    setEditOrderNotes(ord.notes || '');
    setEditOrderError('');
    setEditingInspectOrder(true);
  };

  const handleSaveInspectOrderEdit = async () => {
    if (!inspectOrder || !selectedUser) return;
    const validItems = editOrderItems.filter((it) => it.quantity > 0);
    if (validItems.length === 0) {
      setEditOrderError('חייב להישאר לפחות פריט אחד עם כמות גדולה מ-0');
      return;
    }
    setSavingEditOrder(true);
    setEditOrderError('');
    try {
      await apiFetch(`/api/orders/${inspectOrder.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          notes: editOrderNotes.trim(),
          items: validItems.map((it) => ({
            product_id: it.product_id,
            quantity: it.quantity,
            unit_price: it.unit_price,
          })),
        }),
      });
      setEditingInspectOrder(false);
      setInspectOrder(null);
      showToast(`✓ הזמנה #${inspectOrder.id} עודכנה וסונכרנה לענן`);
      await Promise.all([loadData(), loadSelectedProfile(selectedUser.id)]);
    } catch (err) {
      setEditOrderError(err instanceof Error ? err.message : 'שגיאה בעדכון ההזמנה');
    } finally {
      setSavingEditOrder(false);
    }
  };

  const handleDeleteSelected = async () => {
    if (!selectedUser) return;
    setDeleting(true);
    try {
      await apiFetch(`/api/users/${selectedUser.id}`, { method: 'DELETE' });
      setDeleteConfirmOpen(false);
      setSelectedUserId(null);
      showToast(`✓ "${selectedUser.name}" נמחק`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה במחיקה');
    } finally {
      setDeleting(false);
    }
  };

  const handleBulkDeleteUsersConfirm = async () => {
    const targets = filteredUsers.filter(
      (u) => selectedUserIds.includes(u.id) && isUserBulkSelectable(u)
    );
    if (targets.length === 0) {
      setBulkDeleteUsersOpen(false);
      return;
    }
    setBulkDeletingUsers(true);
    let deletedCount = 0;
    let skippedCount = 0;
    try {
      for (const u of targets) {
        try {
          await apiFetch(`/api/users/${u.id}`, { method: 'DELETE' });
          deletedCount += 1;
        } catch {
          skippedCount += 1;
        }
      }
      setSelectedUserIds([]);
      setBulkDeleteUsersOpen(false);
      await loadData();
      showToast(
        skippedCount > 0
          ? `✓ נמחקו ${deletedCount} לקוחות (${skippedCount} דולגו)`
          : `✓ נמחקו ${deletedCount} לקוחות`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה במחיקה מרוכזת');
    } finally {
      setBulkDeletingUsers(false);
    }
  };

  // נתוני כרטסת לתיק הפתוח (רמה 2)
  const profileDualTotals = useMemo(() => {
    const list = profileLedger?.orders || [];
    let totalCost = 0;
    let totalPreorder = 0;
    let totalBilled = 0;
    let totalPaidOrders = 0;
    let hasSubsidized = false;
    for (const o of list) {
      if (o.status === 'cancelled' || o.status === 'deleted_by_vendor') continue;
      const dual = computeOrderCostAndPreorder(o.items || [], products);
      totalCost += dual.costTotal;
      totalPreorder += dual.preorderTotal;
      if (o.order_type === 'charity') {
        hasSubsidized = true;
        totalBilled += dual.costTotal;
      } else {
        totalBilled += Number(o.total_amount) || 0;
        totalPaidOrders += Number(o.paid_amount) || 0;
      }
    }
    const txPaid = (profileLedger?.transactions || []).reduce(
      (s, t) => s + (Number(t.amount) || 0),
      0
    );
    return {
      totalCost: round2(totalCost),
      totalPreorder: round2(totalPreorder),
      totalBilled: round2(totalBilled),
      totalPaid: round2(Math.max(totalPaidOrders, txPaid)),
      hasSubsidized,
    };
  }, [profileLedger, products, selectedUser]);

  // בניית כרטסת עסקית מאוחדת (גישה 3: מחויב רק כשנמסר או משישי 06:00; ביטול מסיר אוטומטית) + יתרה מצטברת
  const unifiedLedger = useMemo(() => {
    const ords = (profileLedger?.orders || []).filter((o) => isOrderBillableInLedger(o));
    const txs = (profileLedger?.transactions || []).filter((t) => t.type === 'income');

    type GroupedOrderItem = {
      order: Order;
      amount: number;
      preorderAmount: number;
      isSub: boolean;
      label: string;
    };

    type LedgerRow = {
      id: string;
      date: string;
      sortKey: string;
      kind: 'debit' | 'credit';
      label: string;
      sublabel?: string;
      amount: number;
      runningBalance: number;
      tx?: Transaction;
      order?: Order;
      groupedOrders?: GroupedOrderItem[];
    };

    const rawRows: Omit<LedgerRow, 'runningBalance'>[] = [];
    const safeTxs = deduplicateTransactionsDefensive(txs);

    // קיבוץ חיובי הזמנות לפי תאריך שישי
    const debitsByFriday = new Map<string, GroupedOrderItem[]>();

    for (const o of ords) {
      const isSub = o.order_type === 'charity';
      const dual = computeOrderCostAndPreorder(o.items || [], products);
      const fin = computeOrderFinancials({ order: o, products, user: selectedUser });
      const debitAmt = fin.billedAmount;
      const recipientTag =
        selectedUser && o.recipient_name && o.recipient_name !== selectedUser.name
          ? ` — ${o.recipient_name}`
          : '';
      if (debitAmt > 0) {
        const list = debitsByFriday.get(o.friday_date) || [];
        list.push({
          order: o,
          amount: round2(debitAmt),
          preorderAmount: round2(dual.preorderTotal),
          isSub,
          label: `הזמנה #${o.id}${recipientTag}`,
        });
        debitsByFriday.set(o.friday_date, list);
      }
      // 1א: לא מייצרים שורות זכות סינתטיות ord-pay-* — כל הזכויות מגיעות אך ורק מ-db.transactions
    }

    for (const [fri, list] of debitsByFriday.entries()) {
      if (list.length === 1) {
        const item = list[0];
        rawRows.push({
          id: `ord-${item.order.id}`,
          date: fri,
          sortKey: `${fri}|1|${String(item.order.id).padStart(8, '0')}`,
          kind: 'debit',
          label: item.label,
          sublabel: item.isSub
            ? `עלות מארז (מוקדמת ${formatILS(item.preorderAmount)})`
            : undefined,
          amount: item.amount,
          order: item.order,
        });
      } else {
        const sumAmt = round2(list.reduce((s, x) => s + x.amount, 0));
        const sumPreorder = round2(list.reduce((s, x) => s + x.preorderAmount, 0));
        const hasAnySub = list.some((x) => x.isSub);
        rawRows.push({
          id: `fri-group-${fri}`,
          date: fri,
          sortKey: `${fri}|1|00000000`,
          kind: 'debit',
          label: `סיכום הזמנות (${list.length} מארזים)`,
          sublabel: hasAnySub
            ? `לחץ לפירוט השמות והמארזים · שווי מוקדמת ${formatILS(sumPreorder)}`
            : 'לחץ לפירוט ההזמנות של שישי זה',
          amount: sumAmt,
          groupedOrders: list.sort((a, b) => a.order.id - b.order.id),
        });
      }
    }

    for (const t of safeTxs) {
      const dt = t.date || t.friday_date || '';
      rawRows.push({
        id: `tx-${t.id}`,
        date: dt,
        sortKey: `${dt}|2|${String(t.id).padStart(8, '0')}`,
        kind: 'credit',
        label: t.notes || t.category || 'תשלום',
        sublabel: PAYMENT_METHOD_LABELS[t.payment_method] || t.payment_method,
        amount: round2(Number(t.amount) || 0),
        tx: t,
      });
    }

    const unlinkedOrderPayments = findUnlinkedOrderPayments({
      orders: ords,
      transactions: safeTxs,
      users,
    });

    rawRows.sort((a, b) => a.sortKey.localeCompare(b.sortKey));

    let running = 0;
    let totalDebits = 0;
    let totalCredits = 0;
    const rows: LedgerRow[] = rawRows.map((r) => {
      if (r.kind === 'debit') {
        totalDebits += r.amount;
        running = round2(running - r.amount);
      } else if (r.tx?.status !== 'refunded' && r.tx?.status !== 'pending') {
        totalCredits += r.amount;
        running = round2(running + r.amount);
      }
      return { ...r, runningBalance: running };
    });

    const engineSummary = selectedUser
      ? computeUserLedger({
          userId: selectedUser.id,
          users,
          orders: profileLedger?.orders || [],
          products,
          transactions: profileLedger?.transactions || [],
        })
      : null;

    return {
      rows: rows.reverse(), // חדש למעלה עם היתרה המצטברת הכרונולוגית על כל שורה
      totalDebits: engineSummary ? engineSummary.totalDebit : round2(totalDebits),
      totalCredits: engineSummary ? engineSummary.totalCredit : round2(totalCredits),
      netBalance: engineSummary ? engineSummary.balance : round2(totalCredits - totalDebits),
      unlinkedOrderPayments,
    };
  }, [profileLedger, products, selectedUser, users]);

  // =========================================================================
  // רמה 2: תיק לקוח / ספק (כותרת קומפקטית + 3 לשוניות נקיות בלבד)
  // =========================================================================
  if (selectedUser) {
    const balance = profileLedger ? unifiedLedger.netBalance : Number(selectedUser.balance) || 0;
    const isPayer = isSupplierOrPayer(selectedUser);
    const isSubsidizedPayer =
      profileDualTotals.hasSubsidized ||
      selectedUser.customer_type === 'vip_regular' ||
      selectedUser.default_pricing_mode === 'cost' ||
      selectedUser.default_pricing_mode === 'custom';

    return (
      <div className="space-y-4">
        {toast && (
          <div className="px-4 py-2.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold">
            {toast}
          </div>
        )}
        {error && (
          <div className="px-4 py-2.5 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
            {error}
          </div>
        )}

        {/* כותרת קומפקטית: חזרה + שם + יתרה נוכחית */}
        <div className="bg-white rounded-3xl border border-[#E8D5BE] p-4 sm:p-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => {
                setSelectedUserId(null);
                setProfileTab('orders');
              }}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] hover:bg-[#F3E9DC] text-xs font-extrabold text-slate-700 shrink-0"
            >
              <ArrowRight className="w-4 h-4" />
              <span>חזרה</span>
            </button>
            <div className="min-w-0">
              <h2 className="text-lg sm:text-xl font-extrabold text-slate-900 truncate">
                {selectedUser.name}
              </h2>
              <div className="text-xs text-slate-500 flex items-center gap-2 flex-wrap">
                <span>
                  {CUSTOMER_TYPE_LABELS[getEffectiveCustomerType(selectedUser, orderCountsByUser.get(selectedUser.id) || 0)]}
                </span>
                {selectedUser.phone && (
                  <span dir="ltr" className="tabular-nums">
                    · {selectedUser.phone}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {isRealAdmin && selectedUser.role !== 'admin' && (
              <button
                type="button"
                onClick={() => startImpersonation(selectedUser)}
                title="צפה כמשתמש"
                className="px-3 py-2 rounded-2xl border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 text-xs font-extrabold inline-flex items-center gap-1.5"
              >
                <Eye className="w-4 h-4" />
                <span>צפה כמשתמש</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setProfileTab('ledger')}
              title="לחץ לפתיחת כרטסת החיובים והתשלומים"
              className={`px-3.5 py-2 rounded-2xl text-sm font-extrabold tabular-nums border inline-flex items-center gap-1.5 transition-all hover:shadow-sm active:scale-[0.98] cursor-pointer ${
                balance > 0
                  ? 'bg-emerald-50 hover:bg-emerald-100/80 text-emerald-700 border-emerald-200'
                  : balance < 0
                  ? 'bg-red-50 hover:bg-red-100/80 text-red-700 border-red-200'
                  : 'bg-slate-50 hover:bg-slate-100 text-slate-600 border-slate-200'
              }`}
            >
              <span>
                {balance > 0
                  ? `זכות ${formatILS(balance)}`
                  : balance < 0
                  ? `חובה ${formatILS(Math.abs(balance))}`
                  : 'יתרה ₪0.00'}
              </span>
              <span className="text-[10px] font-bold opacity-75">· כרטסת</span>
            </button>
          </div>
        </div>

        {/* 3 לשוניות נקיות בלבד */}
        <div className="inline-flex p-1 rounded-2xl bg-white border border-[#E8D5BE] gap-1">
          {(
            [
              ['orders', `הזמנות (${profileLedger?.orders.length ?? 0})`],
              ['ledger', 'כרטסת ותשלומים'],
              ['settings', 'הגדרות'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setProfileTab(key)}
              className={`px-4 py-2 rounded-xl text-xs font-extrabold transition-colors ${
                profileTab === key
                  ? 'bg-[#1E242B] text-white'
                  : 'text-slate-600 hover:bg-[#FAF6F0]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {loadingProfile ? (
          <div className="bg-white rounded-3xl border border-[#E8D5BE] p-10 text-center text-xs text-slate-400">
            טוען נתונים...
          </div>
        ) : (
          <>
            {/* לשונית 1: הזמנות */}
            {profileTab === 'orders' && (
              <div className="bg-white rounded-3xl border border-[#E8D5BE] overflow-hidden">
                <div className="px-4 py-3.5 border-b border-[#F1E6D8] flex items-center justify-between gap-2">
                  <span className="text-sm font-extrabold text-slate-900">הזמנות פעילות והיסטוריה</span>
                  <button
                    type="button"
                    onClick={() => setQuickOrderOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white text-xs font-extrabold"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>הזמנה חדשה</span>
                  </button>
                </div>

                {/* התראת הזמנות נוספות מהפורטל שממתינות לאישור מנהל */}
                {(() => {
                  const awaitingOrders = (profileLedger?.orders || []).filter(
                    (o) => o.status === 'awaiting_approval'
                  );
                  if (awaitingOrders.length === 0) return null;
                  return (
                    <div className="p-3 bg-amber-50 border-b border-amber-200 space-y-2">
                      <div className="text-xs font-extrabold text-amber-900">
                        ⏳ הזמנות נוספות ממתינות לאישור מנהל ({awaitingOrders.length})
                      </div>
                      {awaitingOrders.map((o) => {
                        const busy = approvalBusyKey === `order-${o.id}`;
                        return (
                          <div
                            key={o.id}
                            className="bg-white rounded-xl border border-amber-200 p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                          >
                            <div className="text-xs min-w-0">
                              <div className="font-extrabold text-slate-900">
                                #{o.id} · {formatFridayLabel(o.friday_date)} ·{' '}
                                <span className="text-amber-800">{formatILS(o.total_amount)}</span>
                              </div>
                              <div className="text-[11px] text-slate-500 truncate mt-0.5">
                                {(o.items || []).map((it) => `${it.product_name} ×${it.quantity}`).join(' · ')}
                              </div>
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0">
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => void handleApproveSupplierOrder(o.id)}
                                className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center gap-1"
                              >
                                <Check className="w-3.5 h-3.5" />
                                <span>{busy ? 'מאשר...' : 'אשר והכנס לייצור וכרטסת'}</span>
                              </button>
                              <button
                                type="button"
                                disabled={busy}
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
                  );
                })()}

                {!profileLedger || profileLedger.orders.length === 0 ? (
                  <div className="p-10 text-center text-xs text-slate-400">
                    אין עדיין הזמנות רשומות.
                  </div>
                ) : isPayer ? (
                  /* בלוקים מאוחדים לפי תאריך יום שישי (מהאחרון לישן) */
                  (() => {
                    const byFri = new Map<string, Order[]>();
                    for (const o of profileLedger.orders) {
                      const list = byFri.get(o.friday_date) || [];
                      list.push(o);
                      byFri.set(o.friday_date, list);
                    }
                    const fridays = Array.from(byFri.entries()).sort((a, b) =>
                      b[0].localeCompare(a[0])
                    );

                    return (
                      <div className="divide-y divide-[#F1E6D8]">
                        {fridays.map(([fri, friOrders], idx) => {
                          const activeFriOrders = friOrders.filter(
                            (o) => o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
                          );
                          let costSum = 0;
                          let preorderSum = 0;
                          let orderAmountSum = 0;
                          let paidSum = 0;
                          for (const o of activeFriOrders) {
                            const dual = computeOrderCostAndPreorder(o.items || [], products);
                            costSum += dual.costTotal;
                            preorderSum += dual.preorderTotal;
                            orderAmountSum += Number(o.total_amount) || 0;
                            paidSum += Number(o.paid_amount) || 0;
                          }
                          costSum = round2(costSum);
                          preorderSum = round2(preorderSum);
                          orderAmountSum = round2(orderAmountSum);
                          paidSum = round2(paidSum);
                          const friRemaining = round2(Math.max(0, orderAmountSum - paidSum));
                          const subsidySum = round2(Math.max(0, preorderSum - costSum));
                          const isOpen =
                            expandedFridays[fri] !== undefined ? expandedFridays[fri] : idx === 0;
                          const selKey = `ord:${fri}`;
                          const selectedIds = selectedOrderIdsByFriday[selKey] || [];
                          const allIds = friOrders.map((o) => o.id);
                          const allSelected = allIds.length > 0 && selectedIds.length === allIds.length;

                          return (
                            <div key={fri} className="bg-white">
                              <button
                                type="button"
                                onClick={() =>
                                  setExpandedFridays((prev) => ({ ...prev, [fri]: !isOpen }))
                                }
                                className="w-full px-4 py-3.5 text-right hover:bg-[#FDFBF7] transition-colors space-y-2"
                              >
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-2">
                                    {isOpen ? (
                                      <ChevronUp className="w-4 h-4 text-slate-400" />
                                    ) : (
                                      <ChevronDown className="w-4 h-4 text-slate-400" />
                                    )}
                                    <span className="font-extrabold text-sm text-slate-900">
                                      {formatFridayLabel(fri)}
                                    </span>
                                    <span className="px-2 py-0.5 rounded-full bg-[#FAF6F0] border border-[#E8D5BE] text-[11px] font-bold text-slate-700 tabular-nums">
                                      {activeFriOrders.length} {isSubsidizedPayer ? 'מארזים / הזמנות' : 'הזמנות'}
                                    </span>
                                  </div>
                                  <span className="text-xs font-extrabold text-slate-900 tabular-nums">
                                    {isSubsidizedPayer ? `עלות ${formatILS(costSum)}` : formatILS(orderAmountSum)}
                                  </span>
                                </div>

                                {isSubsidizedPayer ? (
                                  <div className="grid grid-cols-3 gap-2 text-[11px] tabular-nums pr-6">
                                    <div className="px-2.5 py-1.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE]">
                                      <div className="text-slate-500">עלות מארזים (חיוב בפועל)</div>
                                      <div className="font-extrabold text-slate-900">{formatILS(costSum)}</div>
                                    </div>
                                    <div className="px-2.5 py-1.5 rounded-xl bg-amber-50/70 border border-amber-200">
                                      <div className="text-amber-900">שווי מוקדמת</div>
                                      <div className="font-extrabold text-amber-950">{formatILS(preorderSum)}</div>
                                    </div>
                                    <div className="px-2.5 py-1.5 rounded-xl bg-purple-50/70 border border-purple-200">
                                      <div className="text-purple-900">פער מול מוקדמת</div>
                                      <div className="font-extrabold text-purple-950">{formatILS(subsidySum)}</div>
                                    </div>
                                  </div>
                                ) : (
                                  <div className="grid grid-cols-3 gap-2 text-[11px] tabular-nums pr-6">
                                    <div className="px-2.5 py-1.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE]">
                                      <div className="text-slate-500">סה״כ הזמנה</div>
                                      <div className="font-extrabold text-slate-900">{formatILS(orderAmountSum)}</div>
                                    </div>
                                    <div className="px-2.5 py-1.5 rounded-xl bg-emerald-50/70 border border-emerald-200">
                                      <div className="text-emerald-900">שולם</div>
                                      <div className="font-extrabold text-emerald-800">{formatILS(paidSum)}</div>
                                    </div>
                                    <div className="px-2.5 py-1.5 rounded-xl bg-white border border-[#E8D5BE]">
                                      <div className="text-slate-500">יתרה</div>
                                      <div className={`font-extrabold ${friRemaining > 0 ? 'text-red-600' : 'text-emerald-700'}`}>
                                        {formatILS(friRemaining)}
                                      </div>
                                    </div>
                                  </div>
                                )}
                              </button>

                              {isOpen && (
                                <div className="border-t border-[#F3E9DC] bg-[#FDFBF7]">
                                  {/* סרגל בחירה ומחיקה מרוכזת לשישי זה (להזמנות של משלם זה בלבד) */}
                                  <div className="px-4 py-2 bg-[#FAF6F0] border-b border-[#EFE4D6] flex items-center justify-between gap-2 flex-wrap">
                                    <div className="flex items-center gap-2">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          allSelected
                                            ? clearFridaySelection(selKey)
                                            : selectAllInFriday(selKey, allIds)
                                        }
                                        className="px-2.5 py-1 rounded-lg border border-[#E8D5BE] bg-white hover:bg-[#FFF7ED] text-[11px] font-extrabold text-slate-700"
                                      >
                                        {allSelected ? 'נקה בחירה' : 'סמן הכל'}
                                      </button>
                                      {selectedIds.length > 0 && (
                                        <span className="text-[11px] font-bold text-slate-500 tabular-nums">
                                          נבחרו {selectedIds.length} מתוך {allIds.length}
                                        </span>
                                      )}
                                    </div>
                                    {selectedIds.length > 0 && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const picked = friOrders.filter((o) =>
                                            selectedIds.includes(o.id)
                                          );
                                          setDeleteOrdersError('');
                                          setDeleteOrdersModal({
                                            title: `מחיקת ${picked.length} הזמנות נבחרות`,
                                            fridayDate: fri,
                                            orders: picked,
                                          });
                                        }}
                                        className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-extrabold"
                                      >
                                        <Trash2 className="w-3 h-3" />
                                        <span>מחק מסומנות ({selectedIds.length})</span>
                                      </button>
                                    )}
                                  </div>

                                  <div className="divide-y divide-[#F3E9DC]">
                                    {friOrders.map((o) => {
                                      const dual = computeOrderCostAndPreorder(o.items || [], products);
                                      const isSub = o.order_type === 'charity';
                                      const isChecked = selectedIds.includes(o.id);
                                      return (
                                        <div
                                          key={o.id}
                                          className={`px-4 py-2.5 flex items-center gap-2.5 hover:bg-white transition-colors ${
                                            isChecked ? 'bg-red-50/40' : ''
                                          }`}
                                        >
                                          <input
                                            type="checkbox"
                                            checked={isChecked}
                                            onChange={() => toggleOrderSelection(selKey, o.id)}
                                            aria-label={`בחר הזמנה #${o.id}`}
                                            className="w-4 h-4 rounded accent-red-600 shrink-0 cursor-pointer"
                                          />
                                          <button
                                            type="button"
                                            onClick={() => setInspectOrder(o)}
                                            className="flex-1 min-w-0 text-right flex flex-wrap items-center justify-between gap-2"
                                          >
                                            <div className="min-w-0">
                                              <div className="flex items-center gap-1.5 flex-wrap text-xs">
                                                <span className="font-extrabold text-slate-900">
                                                  {o.recipient_name}
                                                </span>
                                                <span className="text-slate-400 tabular-nums">#{o.id}</span>
                                                <span className="text-slate-500">
                                                  · {ORDER_STATUS_LABELS[o.status]}
                                                </span>
                                              </div>
                                              <div className="text-[11px] text-slate-500 truncate">
                                                {(o.items || [])
                                                  .map((it) => `${it.quantity} ${it.product_name}`)
                                                  .join(' · ')}
                                              </div>
                                            </div>
                                            <div className="text-left tabular-nums text-xs shrink-0">
                                              <div className="font-extrabold text-slate-900">
                                                {isSub ? `עלות ${formatILS(dual.costTotal)}` : formatILS(o.total_amount)}
                                              </div>
                                              <div className="text-[10px] text-slate-500">
                                                {isSub
                                                  ? `מוקדמת ${formatILS(dual.preorderTotal)}`
                                                  : `שולם ${formatILS(o.paid_amount)}`}
                                              </div>
                                            </div>
                                          </button>
                                        </div>
                                      );
                                    })}
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()
                ) : (
                  <div className="divide-y divide-[#F3E9DC]">
                    {profileLedger.orders.map((o) => {
                      const dual = computeOrderCostAndPreorder(o.items || [], products);
                      const isSub = o.order_type === 'charity';
                      return (
                        <button
                          key={o.id}
                          type="button"
                          onClick={() => setInspectOrder(o)}
                          className="w-full text-right px-4 py-3.5 flex flex-wrap items-center justify-between gap-3 hover:bg-[#FDFBF7]"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="font-extrabold text-sm text-slate-900">
                                {formatFridayLabel(o.friday_date)}
                              </span>
                              <span className="text-xs text-slate-400 tabular-nums">#{o.id}</span>
                              {o.recipient_name && o.recipient_name !== selectedUser.name && (
                                <span className="px-2 py-0.5 rounded-full bg-[#FAF6F0] border border-[#E8D5BE] text-[11px] font-bold text-slate-800">
                                  {o.recipient_name}
                                </span>
                              )}
                              <span className="text-[11px] font-bold text-slate-500">
                                · {ORDER_STATUS_LABELS[o.status]}
                              </span>
                            </div>
                            <div className="text-xs text-slate-600">
                              {(o.items || []).map((it) => `${it.quantity} ${it.product_name}`).join(' · ')}
                            </div>
                          </div>

                          <div className="text-left tabular-nums shrink-0">
                            {isSub ? (
                              <>
                                <div className="text-sm font-extrabold text-slate-900">
                                  עלות {formatILS(dual.costTotal)}
                                </div>
                                <div className="text-[11px] text-slate-500">
                                  מוקדמת {formatILS(dual.preorderTotal)}
                                </div>
                              </>
                            ) : (
                              <>
                                <div className="text-sm font-extrabold text-slate-900">
                                  {formatILS(o.total_amount)}
                                </div>
                                <div className="text-[11px] text-emerald-700 font-bold">
                                  שולם {formatILS(o.paid_amount)}
                                </div>
                              </>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {/* לשונית 2: כרטסת עסקית מאוחדת (חיובים + תשלומים + יתרה מצטברת) */}
            {profileTab === 'ledger' && (
              <div className="space-y-4">
                {/* התראת דיווחי תשלום מהספק שממתינים לאישור מנהל */}
                {(() => {
                  const pendingReports = (profileLedger?.paymentReports || []).filter(
                    (r) => r.status === 'pending'
                  );
                  if (pendingReports.length === 0) return null;
                  return (
                    <div className="bg-amber-50 border-2 border-amber-300 rounded-3xl p-3.5 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <div className="text-xs sm:text-sm font-extrabold text-amber-900">
                          ⏳ דיווחי תשלום ממתינים לאישור מנהל ({pendingReports.length})
                        </div>
                        <span className="text-[11px] font-bold text-amber-700">
                          לא משנה יתרה עד לאישור
                        </span>
                      </div>
                      <div className="space-y-2">
                        {pendingReports.map((r) => {
                          const busy = approvalBusyKey === `pay-${r.id}`;
                          const methodLabel =
                            PAYMENT_METHOD_LABELS[(r.payment_method || 'transfer') as PaymentMethod] ||
                            r.payment_method ||
                            'העברה';
                          return (
                            <div
                              key={r.id}
                              className="bg-white rounded-2xl border border-amber-200 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                            >
                              <div className="text-xs min-w-0">
                                <div className="font-extrabold text-slate-900">
                                  {formatILS(r.amount)} · {methodLabel}
                                </div>
                                <div className="text-[11px] text-slate-500 mt-0.5">
                                  {r.created_at?.slice(0, 10)}
                                  {r.notes ? ` · ${r.notes}` : ''}
                                </div>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleApprovePaymentReport(r.id)}
                                  className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center gap-1"
                                >
                                  <Check className="w-3.5 h-3.5" />
                                  <span>{busy ? 'מאשר...' : 'אשר תשלום'}</span>
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleRejectPaymentReport(r.id)}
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

                {/* שורת סיכום עליונה: סה"כ חיובים | סה"כ תשלומים | יתרה נוכחית + כפתור תיעוד תשלום */}
                <div className="bg-white rounded-3xl border border-[#E8D5BE] p-4 space-y-3 tabular-nums">
                  <div className="grid grid-cols-3 gap-2">
                    <div className="p-2.5 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE]">
                      <div className="text-[11px] font-bold text-slate-500">סה״כ חיובים</div>
                      <div className="text-base sm:text-lg font-extrabold text-red-700 mt-0.5">
                        {formatILS(unifiedLedger.totalDebits)}
                      </div>
                    </div>
                    <div className="p-2.5 rounded-2xl bg-emerald-50/70 border border-emerald-200">
                      <div className="text-[11px] font-bold text-emerald-900">סה״כ תשלומים</div>
                      <div className="text-base sm:text-lg font-extrabold text-emerald-700 mt-0.5">
                        {formatILS(unifiedLedger.totalCredits)}
                      </div>
                    </div>
                    <div
                      className={`p-2.5 rounded-2xl border ${
                        unifiedLedger.netBalance > 0
                          ? 'bg-emerald-50 border-emerald-300'
                          : unifiedLedger.netBalance < 0
                          ? 'bg-red-50 border-red-300'
                          : 'bg-slate-50 border-slate-200'
                      }`}
                    >
                      <div className="text-[11px] font-bold text-slate-600">יתרה נוכחית</div>
                      <div
                        className={`text-base sm:text-lg font-extrabold mt-0.5 ${
                          unifiedLedger.netBalance > 0
                            ? 'text-emerald-700'
                            : unifiedLedger.netBalance < 0
                            ? 'text-red-700'
                            : 'text-slate-700'
                        }`}
                      >
                        {unifiedLedger.netBalance > 0
                          ? `זכות ${formatILS(unifiedLedger.netBalance)}`
                          : unifiedLedger.netBalance < 0
                          ? `חובה ${formatILS(Math.abs(unifiedLedger.netBalance))}`
                          : '₪0.00'}
                      </div>
                    </div>
                  </div>

                  {isSubsidizedPayer && (
                    <div className="flex flex-wrap items-center gap-4 px-1 text-xs text-slate-600">
                      <span>
                        עלות מארזים: <strong className="text-slate-900">{formatILS(profileDualTotals.totalCost)}</strong>
                      </span>
                      <span>
                        שווי מכירה מוקדמת:{' '}
                        <strong className="text-amber-900">{formatILS(profileDualTotals.totalPreorder)}</strong>
                      </span>
                    </div>
                  )}

                  {unifiedLedger.unlinkedOrderPayments && unifiedLedger.unlinkedOrderPayments.length > 0 && (
                    <div className="p-3 rounded-2xl bg-amber-50 border border-amber-300 flex items-center justify-between gap-2 flex-wrap text-xs">
                      <span className="font-extrabold text-amber-950">
                        ⚠ זוהו {unifiedLedger.unlinkedOrderPayments.length} הזמנות עם תשלום לא מקושר לכרטסת
                      </span>
                      <button
                        type="button"
                        onClick={() => setReconcileOpen(true)}
                        className="px-3 py-1 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-extrabold text-[11px]"
                      >
                        בדוק והתאם לכרטסת ›
                      </button>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <button
                        type="button"
                        onClick={() => setDeletionLogOpen(true)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#FAF6F0] hover:bg-[#FFF7ED] border border-[#E8D5BE] text-xs font-extrabold text-slate-700"
                      >
                        <History className="w-3.5 h-3.5 text-[#C85A17]" />
                        <span>יומן מחיקות</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setAdvanceCreditOpen(true)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-purple-50 hover:bg-purple-100 border border-purple-200 text-xs font-extrabold text-purple-900"
                      >
                        <span>+ מקדמה / יתרת פתיחה</span>
                      </button>
                    </div>
                    <ReportExportBar
                      title={`כרטסת — ${selectedUser.name}`}
                      periodLabel="תקופה: כלל התנועות בכרטסת"
                      filename={`ledger-${selectedUser.id}.csv`}
                      headers={['תאריך', 'תיאור', 'סוג', 'סכום (₪)', 'יתרה מצטברת (₪)']}
                      rows={unifiedLedger.rows.map((r) => [
                        r.date,
                        r.label,
                        r.kind === 'credit' ? 'זכות (תשלום)' : 'חובה (חיוב)',
                        r.kind === 'credit' ? r.amount : -r.amount,
                        r.runningBalance,
                      ])}
                      summaryRow={[
                        'סה״כ',
                        `חיובים: ${unifiedLedger.totalDebits} | תשלומים: ${unifiedLedger.totalCredits}`,
                        '',
                        '',
                        unifiedLedger.netBalance,
                      ]}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        setPayError('');
                        setPayOpen(true);
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white text-xs font-extrabold"
                    >
                      <CreditCard className="w-3.5 h-3.5" />
                      <span>+ תעד תשלום</span>
                    </button>
                  </div>
                </div>

                {/* רשימה כרונולוגית מאוחדת של כל החיובים והזיכויים + יתרה מצטברת */}
                <div className="bg-white rounded-3xl border border-[#E8D5BE] overflow-hidden">
                  <div className="px-4 py-3 border-b border-[#F1E6D8] flex items-center justify-between text-xs font-extrabold text-slate-700">
                    <span>כרטסת תנועות ({unifiedLedger.rows.length})</span>
                    <span className="text-[11px] font-bold text-slate-400">חובה (אדום) · זכות (ירוק)</span>
                  </div>
                  {unifiedLedger.rows.length === 0 ? (
                    <div className="p-8 text-center text-xs text-slate-400">
                      אין עדיין תנועות בכרטסת זו.
                    </div>
                  ) : (
                    <div className="divide-y divide-[#F3E9DC] text-xs tabular-nums">
                      {unifiedLedger.rows.map((row) => {
                        const t = row.tx;
                        const hasHistory = Boolean(t?.edit_history && t.edit_history.length > 0);
                        const historyOpen = Boolean(t && expandedTxHistoryId === t.id);
                        const isGroupedFriday = Boolean(row.groupedOrders && row.groupedOrders.length > 1);
                        const groupOpen = Boolean(isGroupedFriday && expandedLedgerFridays[row.date]);

                        return (
                          <div key={row.id} className="px-3.5 py-3 space-y-2 hover:bg-[#FDFBF7]">
                            <div
                              onClick={
                                isGroupedFriday
                                  ? () =>
                                      setExpandedLedgerFridays((prev) => ({
                                        ...prev,
                                        [row.date]: !prev[row.date],
                                      }))
                                  : undefined
                              }
                              className={`flex items-start justify-between gap-2 ${
                                isGroupedFriday ? 'cursor-pointer select-none' : ''
                              }`}
                            >
                              <div className="min-w-0 space-y-0.5">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  {isGroupedFriday &&
                                    (groupOpen ? (
                                      <ChevronUp className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                                    ) : (
                                      <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                                    ))}
                                  <span dir="ltr" className="inline-block text-[11px] font-bold text-slate-500 tabular-nums">
                                    {formatISOToDDMMYYYY(t?.paymentDate || row.date)}
                                  </span>
                                  <span
                                    className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${
                                      row.kind === 'credit'
                                        ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                        : 'bg-red-50 text-red-700 border border-red-200'
                                    }`}
                                  >
                                    {row.kind === 'credit' ? 'זכות' : 'חובה'}
                                  </span>
                                  {isGroupedFriday ? (
                                    <span className="font-extrabold text-slate-900">
                                      · {row.label}
                                    </span>
                                  ) : row.order ? (
                                    <button
                                      type="button"
                                      onClick={() => setInspectOrder(row.order!)}
                                      className="font-extrabold text-slate-900 hover:underline text-right"
                                    >
                                      {row.label}
                                    </button>
                                  ) : (
                                    <span className="font-extrabold text-slate-900">{row.label}</span>
                                  )}
                                  {t && t.payment_method === 'check' && t.due_date && t.due_date > localTodayISO && (
                                    <span className="px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-950 text-[10px] font-extrabold">
                                      צ׳ק דחוי · פירעון {t.due_date}
                                    </span>
                                  )}
                                  {t && t.reference && (
                                    <span className="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[10px] font-bold tabular-nums">
                                      אסמכתא: {t.reference}
                                    </span>
                                  )}
                                  {t && (
                                    <PaymentProofViewerButton
                                      proofImage={t.payment_proof_image}
                                      reference={t.reference}
                                    />
                                  )}
                                  {t && row.kind === 'credit' && (
                                    <>
                                      <span className="px-1.5 py-0.5 rounded-md bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-bold">
                                        {PAYMENT_METHOD_LABELS[t.payment_method] || t.payment_method}
                                      </span>
                                      {t.is_opening_balance && (
                                        <span className="px-1.5 py-0.5 rounded-md bg-purple-50 border border-purple-200 text-purple-900 text-[10px] font-extrabold">
                                          יתרת פתיחה בזכות
                                        </span>
                                      )}
                                      {t.status === 'refunded' ? (
                                        <span className="px-2 py-0.5 rounded-full bg-slate-200 border border-slate-300 text-slate-700 text-[10px] font-extrabold">
                                          הוחזר{t.refunded_at ? ` · ${t.refunded_at}` : ''}
                                          {t.refund_reason ? ` (${t.refund_reason})` : ''}
                                        </span>
                                      ) : t.status !== 'pending' ? (
                                        <button
                                          type="button"
                                          onClick={() => setRefundingTx(t)}
                                          className="px-2 py-0.5 rounded-full bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-extrabold"
                                        >
                                          סמן כהוחזר
                                        </button>
                                      ) : null}
                                    </>
                                  )}
                                  {hasHistory && t && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setExpandedTxHistoryId(historyOpen ? null : t.id)
                                      }
                                      className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-300 text-amber-900 text-[10px] font-extrabold hover:bg-amber-100"
                                    >
                                      נערך בדיעבד ({t.edit_history!.length})
                                    </button>
                                  )}
                                </div>
                                {row.sublabel && (
                                  <div className="text-[11px] text-slate-500">{row.sublabel}</div>
                                )}
                              </div>

                              <div className="text-left shrink-0 space-y-0.5">
                                <div
                                  dir="ltr"
                                  className={`inline-block font-extrabold text-sm ${
                                    t?.status === 'refunded'
                                      ? 'line-through text-slate-400'
                                      : row.kind === 'credit'
                                      ? 'text-emerald-700'
                                      : 'text-red-600'
                                  }`}
                                >
                                  {row.kind === 'credit' ? '+' : '-'}
                                  {formatILS(row.amount)}
                                </div>
                                <div className="text-[10px] font-bold text-slate-500">
                                  יתרה:{' '}
                                  <span
                                    className={
                                      row.runningBalance > 0
                                        ? 'text-emerald-700'
                                        : row.runningBalance < 0
                                        ? 'text-red-600'
                                        : 'text-slate-600'
                                    }
                                  >
                                    {row.runningBalance > 0
                                      ? `זכות ${formatILS(row.runningBalance)}`
                                      : row.runningBalance < 0
                                      ? `חובה ${formatILS(Math.abs(row.runningBalance))}`
                                      : '₪0.00'}
                                  </span>
                                </div>
                              </div>
                            </div>

                            {/* אקורדיון פירוט מארזים לאותו שישי + סימון וי ומחיקה מרוכזת */}
                            {isGroupedFriday && groupOpen && row.groupedOrders && (() => {
                              const ledKey = `led:${row.date}`;
                              const ledSelectedIds = selectedOrderIdsByFriday[ledKey] || [];
                              const allGroupIds = row.groupedOrders.map((x) => x.order.id);
                              const allGroupSelected =
                                allGroupIds.length > 0 && ledSelectedIds.length === allGroupIds.length;
                              return (
                                <div className="mt-2 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] overflow-hidden">
                                  {/* סרגל בחירה: סמן הכל / נקה בחירה + מחק מסומנות */}
                                  <div className="px-3 py-2 bg-white/80 border-b border-[#EFE4D6] flex items-center justify-between gap-2 flex-wrap">
                                    <div className="flex items-center gap-2">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          allGroupSelected
                                            ? clearFridaySelection(ledKey)
                                            : selectAllInFriday(ledKey, allGroupIds)
                                        }
                                        className="px-2.5 py-1 rounded-lg border border-[#E8D5BE] bg-white hover:bg-[#FFF7ED] text-[11px] font-extrabold text-slate-700"
                                      >
                                        {allGroupSelected ? 'נקה בחירה' : 'סמן הכל'}
                                      </button>
                                      {ledSelectedIds.length > 0 && (
                                        <span className="text-[10px] font-bold text-slate-500 tabular-nums">
                                          נבחרו {ledSelectedIds.length} מתוך {allGroupIds.length}
                                        </span>
                                      )}
                                    </div>
                                    {ledSelectedIds.length > 0 && (
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const picked = row.groupedOrders!
                                            .filter((x) => ledSelectedIds.includes(x.order.id))
                                            .map((x) => x.order);
                                          setDeleteOrdersError('');
                                          setDeleteOrdersModal({
                                            title: `מחיקת ${picked.length} הזמנות נבחרות`,
                                            fridayDate: row.date,
                                            orders: picked,
                                          });
                                        }}
                                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-extrabold"
                                      >
                                        <Trash2 className="w-3 h-3" />
                                        <span>מחק מסומנות ({ledSelectedIds.length})</span>
                                      </button>
                                    )}
                                  </div>

                                  <div className="divide-y divide-[#EFE4D6]">
                                    {row.groupedOrders.map((item) => {
                                      const isChecked = ledSelectedIds.includes(item.order.id);
                                      return (
                                        <div
                                          key={item.order.id}
                                          className={`px-3 py-2 flex items-center justify-between gap-2 text-[11px] ${
                                            isChecked ? 'bg-red-50/50' : ''
                                          }`}
                                        >
                                          <input
                                            type="checkbox"
                                            checked={isChecked}
                                            onChange={() => toggleOrderSelection(ledKey, item.order.id)}
                                            aria-label={`בחר ${item.label}`}
                                            className="w-4 h-4 rounded accent-red-600 shrink-0 cursor-pointer"
                                          />
                                          <button
                                            type="button"
                                            onClick={() => setInspectOrder(item.order)}
                                            className="min-w-0 text-right flex-1 hover:underline"
                                          >
                                            <div className="font-extrabold text-slate-900 truncate">
                                              {item.label}
                                            </div>
                                            <div className="text-[10px] text-slate-500 truncate">
                                              {(item.order.items || [])
                                                .map((it) => `${it.quantity}× ${it.product_name}`)
                                                .join(' · ')}
                                            </div>
                                          </button>
                                          <div className="flex items-center gap-2 shrink-0">
                                            <span className="font-extrabold text-red-600 tabular-nums">
                                              -{formatILS(item.amount)}
                                            </span>
                                            <button
                                              type="button"
                                              onClick={() => {
                                                setDeleteOrdersError('');
                                                setDeleteOrdersModal({
                                                  title: `מחיקת ${item.label}`,
                                                  fridayDate: row.date,
                                                  orders: [item.order],
                                                });
                                              }}
                                              className="p-1.5 rounded-lg text-red-500 hover:bg-red-50"
                                              title="מחק הזמנה זו"
                                            >
                                              <Trash2 className="w-3.5 h-3.5" />
                                            </button>
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>
                                </div>
                              );
                            })()}

                            {/* מחיקה מהירה להזמנה בודדת בכרטסת */}
                            {!isGroupedFriday && row.kind === 'debit' && row.order && (
                              <div className="flex items-center justify-end gap-1.5 pt-0.5">
                                <button
                                  type="button"
                                  onClick={() => setInspectOrder(row.order!)}
                                  className="px-2.5 py-1 rounded-lg border border-[#E8D5BE] bg-[#FAF6F0] hover:bg-[#F3E9DC] text-[11px] font-bold text-slate-700"
                                >
                                  צפה / ערוך
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setDeleteOrdersError('');
                                    setDeleteOrdersModal({
                                      title: `מחיקת ${row.label}`,
                                      fridayDate: row.date,
                                      orders: [row.order!],
                                    });
                                  }}
                                  className="px-2.5 py-1 rounded-lg border border-red-200 bg-white hover:bg-red-50 text-[11px] font-bold text-red-600"
                                >
                                  מחק
                                </button>
                              </div>
                            )}

                            {t && (
                              <div className="flex items-center justify-end gap-1.5 pt-0.5">
                                <IconTooltipButton
                                  icon={<Edit3 className="w-3.5 h-3.5" />}
                                  tooltip="ערוך תשלום בדיעבד"
                                  onClick={() => openEditTxModal(t)}
                                />
                                <IconTooltipButton
                                  icon={<Trash2 className="w-3.5 h-3.5" />}
                                  tooltip="מחק תשלום היסטורי"
                                  variant="danger"
                                  onClick={() => {
                                    setDeleteTxError('');
                                    setDeletingTx(t);
                                  }}
                                />
                              </div>
                            )}

                            {hasHistory && historyOpen && t && (
                              <div className="p-2.5 rounded-xl bg-amber-50/70 border border-amber-200 space-y-1 text-[11px] text-amber-950">
                                <div className="font-extrabold">תיעוד היסטורי של עריכות:</div>
                                {t.edit_history!.map((h, i) => (
                                  <div key={i} className="flex flex-wrap justify-between gap-2">
                                    <span>
                                      ערכים מקוריים: <strong>{formatILS(h.previous_amount)}</strong> ·{' '}
                                      {PAYMENT_METHOD_LABELS[h.previous_method] || h.previous_method}
                                      {h.previous_notes ? ` (${h.previous_notes})` : ''}
                                    </span>
                                    <span className="text-amber-800">
                                      נערך ב-{new Date(h.edited_at).toLocaleString('he-IL')}
                                      {h.edited_by ? ` ע״י ${h.edited_by}` : ''}
                                    </span>
                                  </div>
                                ))}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* לשונית 3: הגדרות */}
            {profileTab === 'settings' && (
              <div className="space-y-4">
                <form
                  onSubmit={(e) => void handleSaveForm(e, selectedUser)}
                  className="bg-white rounded-3xl border border-[#E8D5BE] p-4 sm:p-5 space-y-4"
                >
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-bold text-slate-600 mb-1">שם מלא</label>
                      <input
                        type="text"
                        required
                        value={form.name}
                        onChange={(e) => setForm({ ...form, name: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-bold"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-600 mb-1">טלפון</label>
                      <input
                        type="tel"
                        dir="ltr"
                        value={form.phone}
                        onChange={(e) => setForm({ ...form, phone: e.target.value })}
                        className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm tabular-nums"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div>
                      <label className="block text-xs font-bold text-slate-600 mb-1">תפקיד במערכת</label>
                      <select
                        value={form.role}
                        onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })}
                        className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm"
                      >
                        <option value="customer">לקוח</option>
                        <option value="supplier">ספק</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-600 mb-1">סוג לקוח / משלם</label>
                      <select
                        value={form.customer_type}
                        onChange={(e) =>
                          setForm({ ...form, customer_type: e.target.value as '' | CustomerType })
                        }
                        className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm"
                      >
                        <option value="">
                          אוטומטי ({CUSTOMER_TYPE_LABELS[deriveCustomerType(selectedUser, orderCountsByUser.get(selectedUser.id) || 0)]})
                        </option>
                        {CUSTOMER_TYPE_ORDER.map((ct) => (
                          <option key={ct} value={ct}>
                            {CUSTOMER_TYPE_LABELS[ct]}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs font-bold text-slate-600 mb-1">יתרה (₪)</label>
                      <div
                        dir="ltr"
                        className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-slate-100/80 text-left text-sm font-extrabold tabular-nums text-slate-800 select-text"
                      >
                        {formatILS(unifiedLedger.netBalance)}
                      </div>
                      <div className="mt-0.5 text-[10px] font-bold text-slate-500">
                        מחושב אוטומטית מהכרטסת
                      </div>
                    </div>
                  </div>

                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">הערות</label>
                    <input
                      type="text"
                      value={form.notes}
                      onChange={(e) => setForm({ ...form, notes: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm"
                    />
                  </div>

                  <div className="flex items-center justify-end pt-2 border-t border-[#F1E6D8]">
                    <button
                      type="submit"
                      disabled={savingUser}
                      className="px-5 py-2.5 rounded-xl bg-[#1E242B] hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-extrabold"
                    >
                      {savingUser ? 'שומר...' : 'שמור הגדרות'}
                    </button>
                  </div>

                  {/* כלים מתקדמים — מנהל ראשי בלבד (סגור כברירת מחדל) */}
                  {isPrimaryAdmin && (
                    <div className="rounded-2xl border border-[#E8D5BE] bg-[#FDFBF7] overflow-hidden">
                      <button
                        type="button"
                        onClick={() => setAdvancedSettingsOpen((v) => !v)}
                        className="w-full px-3.5 py-2.5 bg-[#FAF6F0] hover:bg-[#F3E9DC]/70 flex items-center justify-between text-xs font-extrabold text-slate-800 transition-colors"
                      >
                        <span className="inline-flex items-center gap-1.5">
                          <Settings className="w-3.5 h-3.5 text-[#C85A17]" />
                          <span>מתקדם (מנהל ראשי)</span>
                        </span>
                        <span className="text-[11px] text-slate-500">
                          {advancedSettingsOpen ? 'הסתר ▲' : 'פתח ▼'}
                        </span>
                      </button>

                      {advancedSettingsOpen && (
                        <div className="p-3.5 space-y-3 border-t border-[#E8D5BE]">
                          {/* אזור מחירון אישי קבוע — נמשך אוטומטית בכל הזמנה של לקוח/ספק זה */}
                          <div className="p-3 rounded-2xl bg-white border border-[#E8D5BE] space-y-3">
                            <div>
                              <div className="text-sm font-extrabold text-slate-900">💰 מחירון אישי קבוע</div>
                              <div className="text-[11px] text-slate-500">
                                המחירים וההנחות שיוגדרו כאן יימשכו אוטומטית בכל הזמנה חדשה או עריכה (עם אפשרות דריסה נקודתית).
                              </div>
                            </div>

                            <div className="grid grid-cols-2 gap-3">
                              <div>
                                <label className="block text-xs font-bold text-slate-600 mb-1">הנחה קבועה (%)</label>
                                <input
                                  type="number"
                                  min="0"
                                  max="100"
                                  step="any"
                                  dir="ltr"
                                  value={form.discount_percent}
                                  onChange={(e) => setForm({ ...form, discount_percent: e.target.value })}
                                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-left text-sm tabular-nums"
                                />
                              </div>
                              <div>
                                <label className="block text-xs font-bold text-slate-600 mb-1">הנחה / תקרת סבסוד (₪)</label>
                                <input
                                  type="number"
                                  min="0"
                                  step="any"
                                  dir="ltr"
                                  value={form.fixed_discount}
                                  onChange={(e) => setForm({ ...form, fixed_discount: e.target.value })}
                                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-left text-sm tabular-nums"
                                />
                              </div>
                            </div>

                            {/* מסלול תמחור ברירת מחדל */}
                            <div>
                              <label className="block text-xs font-bold text-slate-600 mb-1.5">
                                מסלול תמחור ברירת מחדל (דוכן / מוקדמת / ספק / עלות)
                              </label>
                              <div className="grid grid-cols-3 gap-2">
                                {(['regular', 'cost', 'custom'] as const).map((pm) => (
                                  <button
                                    key={pm}
                                    type="button"
                                    onClick={() => setForm({ ...form, default_pricing_mode: pm })}
                                    className={`px-2.5 py-2 rounded-xl text-xs font-extrabold border transition-colors ${
                                      form.default_pricing_mode === pm
                                        ? 'bg-[#1E242B] text-white border-[#1E242B]'
                                        : 'bg-white text-slate-700 border-[#E8D5BE] hover:bg-[#FAF6F0]'
                                    }`}
                                  >
                                    {PRICING_MODE_LABELS[pm]}
                                  </button>
                                ))}
                              </div>
                            </div>

                            {products.length > 0 && (
                              <div className="border border-[#E8D5BE] rounded-2xl overflow-hidden bg-white">
                                <button
                                  type="button"
                                  onClick={() => setShowCustomPrices((v) => !v)}
                                  className="w-full px-3.5 py-2.5 bg-[#FAF6F0] flex items-center justify-between text-xs font-extrabold text-slate-800"
                                >
                                  <span>מחיר מיוחד קבוע למוצר ספציפי</span>
                                  <span>{showCustomPrices ? 'הסתר' : 'הצג'}</span>
                                </button>
                                {showCustomPrices && (
                                  <div className="p-3 grid grid-cols-1 sm:grid-cols-2 gap-2 max-h-56 overflow-y-auto">
                                    {products.map((p) => (
                                      <div key={p.id} className="flex items-center justify-between gap-2 text-xs">
                                        <span className="truncate font-semibold text-slate-700">{p.name}</span>
                                        <input
                                          type="number"
                                          min="0"
                                          step="any"
                                          dir="ltr"
                                          placeholder={String(form.role === 'supplier' ? p.supplier_price : p.preorder_price)}
                                          value={form.custom_prices[p.id] ?? ''}
                                          onChange={(e) =>
                                            setForm({
                                              ...form,
                                              custom_prices: { ...form.custom_prices, [p.id]: e.target.value },
                                            })
                                          }
                                          className="w-20 px-2 py-1 rounded-lg border border-[#E8D5BE] text-left tabular-nums"
                                        />
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            )}

                            <div className="flex justify-end">
                              <button
                                type="submit"
                                disabled={savingUser}
                                className="px-4 py-2 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-50 text-white text-xs font-extrabold"
                              >
                                {savingUser ? 'שומר...' : 'שמור הגדרות תמחור'}
                              </button>
                            </div>
                          </div>

                          <div className="flex items-center justify-between flex-wrap gap-2 pt-1 border-t border-[#E8D5BE]">
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteConfirmStep(1);
                                setDeleteConfirmOpen(true);
                              }}
                              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-bold text-red-600 hover:bg-red-50 border border-red-200 bg-white"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>מחק איש קשר</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setMergeError('');
                                setMergeTargetId('');
                                setMergeConfirmStep(1);
                                setMergeModalOpen(true);
                              }}
                              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white hover:bg-[#F3E9DC] text-xs font-bold text-slate-700"
                            >
                              <span>אחד כרטיס כפול</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </form>

                {/* הזמנות קבועות ומארזים תחת המשלם — מנהל ראשי בלבד תחת מתקדם */}
                {isPrimaryAdmin && advancedSettingsOpen && (
                  <PayerRecurringPackagesPanel
                    fridayDate={getActiveWeekRange().fridayDate}
                    products={products}
                    users={users}
                    allOrders={orders}
                    fixedPayer={{ id: selectedUser.id, name: selectedUser.name }}
                    onRefresh={async () => {
                      await Promise.all([loadData(), loadSelectedProfile(selectedUser.id)]);
                    }}
                    onToast={showToast}
                    onError={setError}
                  />
                )}
              </div>
            )}
          </>
        )}

        {/* מודאל פרטי הזמנה מלאים + עריכת הזמנה */}
        <BottomSheet
          open={Boolean(inspectOrder)}
          onClose={() => {
            setInspectOrder(null);
            setEditingInspectOrder(false);
            setEditOrderError('');
          }}
          title={inspectOrder ? `הזמנה #${inspectOrder.id} — ${inspectOrder.recipient_name}` : ''}
          subtitle={
            inspectOrder
              ? `${formatFridayLabel(inspectOrder.friday_date)} · ${ORDER_STATUS_LABELS[inspectOrder.status]}`
              : undefined
          }
          maxWidthClass="md:max-w-lg"
        >
          {inspectOrder && (() => {
            const dual = computeOrderCostAndPreorder(inspectOrder.items || [], products);
            const isSub = inspectOrder.order_type === 'charity';
            const editedTotal = round2(
              editOrderItems.reduce((s, it) => s + (Number(it.quantity) || 0) * (Number(it.unit_price) || 0), 0)
            );
            return (
              <div className="space-y-3 text-xs">
                {editOrderError && (
                  <div className="px-3 py-2 rounded-xl bg-red-50 border border-red-200 text-red-700 font-bold">
                    {editOrderError}
                  </div>
                )}

                <div className="rounded-2xl border border-[#E8D5BE] overflow-hidden">
                  <table className="w-full">
                    <thead className="bg-[#FAF6F0] text-slate-600 font-extrabold border-b border-[#E8D5BE]">
                      <tr>
                        <th className="py-2 px-3 text-right">מוצר</th>
                        <th className="py-2 px-2 text-center">כמות</th>
                        <th className="py-2 px-2 text-left">מחיר ליח׳</th>
                        <th className="py-2 px-3 text-left">סה״כ</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F3E9DC] tabular-nums">
                      {editingInspectOrder
                        ? editOrderItems.map((it, idx) => (
                            <tr key={`${it.product_id}-${idx}`}>
                              <td className="py-2 px-3 font-bold text-slate-900">{it.product_name}</td>
                              <td className="py-1.5 px-2 text-center">
                                <input
                                  type="number"
                                  min="0"
                                  dir="ltr"
                                  value={it.quantity}
                                  onChange={(e) => {
                                    const q = Math.max(0, Math.floor(Number(e.target.value) || 0));
                                    setEditOrderItems((prev) =>
                                      prev.map((row, i) => (i === idx ? { ...row, quantity: q } : row))
                                    );
                                  }}
                                  className="w-16 px-2 py-1 rounded-lg border border-[#E8D5BE] text-center font-extrabold"
                                />
                              </td>
                              <td className="py-1.5 px-2 text-left">
                                <input
                                  type="number"
                                  min="0"
                                  step="any"
                                  dir="ltr"
                                  disabled={isSub}
                                  value={it.unit_price}
                                  onChange={(e) => {
                                    const up = Math.max(0, Number(e.target.value) || 0);
                                    setEditOrderItems((prev) =>
                                      prev.map((row, i) => (i === idx ? { ...row, unit_price: up } : row))
                                    );
                                  }}
                                  className="w-20 px-2 py-1 rounded-lg border border-[#E8D5BE] text-left font-bold disabled:bg-slate-100"
                                />
                              </td>
                              <td className="py-2 px-3 text-left font-extrabold text-slate-900">
                                {formatILS(round2(it.quantity * it.unit_price))}
                              </td>
                            </tr>
                          ))
                        : (inspectOrder.items || []).map((it) => {
                            const prod = products.find((p) => p.id === it.product_id);
                            const unitPrice = isSub
                              ? prod?.cost_price ?? it.cost_price_snapshot ?? 0
                              : it.unit_price_snapshot;
                            return (
                              <tr key={it.id}>
                                <td className="py-2 px-3 font-bold text-slate-900">{it.product_name}</td>
                                <td className="py-2 px-2 text-center font-extrabold">{it.quantity}</td>
                                <td className="py-2 px-2 text-left text-slate-600">{formatILS(unitPrice)}</td>
                                <td className="py-2 px-3 text-left font-extrabold text-slate-900">
                                  {formatILS(round2(unitPrice * it.quantity))}
                                </td>
                              </tr>
                            );
                          })}
                    </tbody>
                  </table>
                </div>

                {editingInspectOrder && (
                  <div>
                    <label className="block text-xs font-bold text-slate-600 mb-1">הערות להזמנה</label>
                    <input
                      type="text"
                      value={editOrderNotes}
                      onChange={(e) => setEditOrderNotes(e.target.value)}
                      className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs"
                    />
                  </div>
                )}

                <div className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] space-y-1.5 tabular-nums">
                  {editingInspectOrder && !isSub ? (
                    <div className="flex justify-between">
                      <span className="text-slate-600">סה״כ מחושב חדש:</span>
                      <span className="font-extrabold text-slate-900">{formatILS(editedTotal)}</span>
                    </div>
                  ) : isSub ? (
                    <>
                      <div className="flex justify-between">
                        <span className="text-slate-600">סה״כ עלות:</span>
                        <span className="font-extrabold text-slate-900">{formatILS(dual.costTotal)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-600">שווי מכירה מוקדמת:</span>
                        <span className="font-extrabold text-amber-900">{formatILS(dual.preorderTotal)}</span>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="flex justify-between">
                        <span className="text-slate-600">סה״כ להזמנה:</span>
                        <span className="font-extrabold text-slate-900">{formatILS(inspectOrder.total_amount)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-slate-600">שולם:</span>
                        <span className="font-extrabold text-emerald-700">{formatILS(inspectOrder.paid_amount)}</span>
                      </div>
                    </>
                  )}
                  <div className="flex justify-between">
                    <span className="text-slate-600">סטטוס:</span>
                    <span className="font-extrabold text-slate-900">
                      {ORDER_STATUS_LABELS[inspectOrder.status]}
                    </span>
                  </div>
                </div>

                {!editingInspectOrder && inspectOrder.notes && (
                  <div className="p-3 rounded-2xl bg-white border border-[#E8D5BE] text-slate-700">
                    <div className="font-extrabold text-slate-500 mb-0.5">הערות:</div>
                    <div>{inspectOrder.notes}</div>
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-1">
                  {editingInspectOrder ? (
                    <>
                      <button
                        type="button"
                        onClick={() => setEditingInspectOrder(false)}
                        className="px-3.5 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs font-bold text-slate-700"
                      >
                        ביטול
                      </button>
                      <button
                        type="button"
                        disabled={savingEditOrder}
                        onClick={() => void handleSaveInspectOrderEdit()}
                        className="px-4 py-2 rounded-xl bg-[#1E242B] hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-extrabold"
                      >
                        {savingEditOrder ? 'שומר...' : 'שמור שינויים'}
                      </button>
                    </>
                  ) : (
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => startEditInspectOrder(inspectOrder)}
                        className="px-3.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] hover:bg-[#F3E9DC] text-slate-800 text-xs font-bold"
                      >
                        עריכה מהירה
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const target = inspectOrder;
                          setInspectOrder(null);
                          setEditingInspectOrder(false);
                          setFullEditOrder(target);
                        }}
                        className="px-4 py-2 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white text-xs font-extrabold"
                      >
                        עריכה מלאה (תאריך / תמחור / הכל)
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })()}
        </BottomSheet>

        {/* מודאל תיעוד תשלום עסקי (תאריך, שיוך, פיצול אמצעי תשלום וצ'ק דחוי) */}
        <BottomSheet
          open={payOpen}
          onClose={() => {
            setPayOpen(false);
            setPayError('');
          }}
          title={`תיעוד תשלום — ${selectedUser.name}`}
          maxWidthClass="md:max-w-lg"
        >
          <form onSubmit={handleRecordPayment} className="space-y-3.5">
            {payError && (
              <div className="px-3 py-2 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
                {payError}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">תאריך תשלום בפועל</label>
                <input
                  type="date"
                  dir="ltr"
                  value={payDate}
                  onChange={(e) => setPayDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-xs font-bold tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">הערה</label>
                <input
                  type="text"
                  value={payNotes}
                  onChange={(e) => setPayNotes(e.target.value)}
                  placeholder="אופציונלי"
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <label className="block text-xs font-bold text-slate-600">שיוך התשלום</label>
              <div className="grid grid-cols-3 gap-1.5">
                {(
                  [
                    ['general', 'כללי (סגירת יתרה)'],
                    ['friday', 'לפי תאריך שישי'],
                    ['order', 'הזמנה ספציפית'],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setPayAllocationType(k)}
                    className={`px-2 py-2 rounded-xl text-[11px] font-extrabold border transition-colors ${
                      payAllocationType === k
                        ? 'bg-[#1E242B] text-white border-[#1E242B]'
                        : 'bg-[#FDFBF7] text-slate-700 border-[#E8D5BE]'
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              {payAllocationType === 'friday' && (
                <input
                  type="date"
                  dir="ltr"
                  value={payFridayDate}
                  onChange={(e) => setPayFridayDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-left text-xs font-bold tabular-nums"
                />
              )}
              {payAllocationType === 'order' && (
                <select
                  value={payOrderId}
                  onChange={(e) => setPayOrderId(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs font-bold"
                >
                  <option value="">בחר הזמנה...</option>
                  {(profileLedger?.orders || [])
                    .filter((o) => o.status !== 'cancelled' && o.status !== 'deleted_by_vendor')
                    .map((o) => (
                      <option key={o.id} value={o.id}>
                        הזמנה #{o.id} · {o.friday_date} · {o.recipient_name} ({formatILS(o.total_amount)})
                      </option>
                    ))}
                </select>
              )}
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-slate-600">אמצעי תשלום וסכומים</label>
                <button
                  type="button"
                  onClick={() =>
                    setPaySplits((prev) => [
                      ...prev,
                      {
                        id: `s_${Date.now()}_${prev.length}`,
                        payment_method: 'cash',
                        amount: '',
                        reference: '',
                        due_date: '',
                      },
                    ])
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#FAF6F0] hover:bg-[#F3E9DC] border border-[#E8D5BE] text-[11px] font-extrabold text-slate-800"
                >
                  <Plus className="w-3 h-3" />
                  <span>הוסף אמצעי תשלום</span>
                </button>
              </div>

              {paySplits.map((row, idx) => (
                <div
                  key={row.id}
                  className="p-2.5 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] space-y-2"
                >
                  <div className="grid grid-cols-12 gap-2 items-center">
                    <div className="col-span-5">
                      <select
                        value={row.payment_method}
                        onChange={(e) =>
                          setPaySplits((prev) =>
                            prev.map((r) =>
                              r.id === row.id
                                ? { ...r, payment_method: e.target.value as PaymentMethod }
                                : r
                            )
                          )
                        }
                        className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs font-bold"
                      >
                        {Object.entries(PAYMENT_METHOD_LABELS).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className={paySplits.length > 1 ? 'col-span-5' : 'col-span-7'}>
                      <input
                        type="number"
                        required={idx === 0}
                        min="0.01"
                        step="any"
                        dir="ltr"
                        placeholder="סכום ₪"
                        value={row.amount}
                        onChange={(e) =>
                          setPaySplits((prev) =>
                            prev.map((r) => (r.id === row.id ? { ...r, amount: e.target.value } : r))
                          )
                        }
                        className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-white text-left text-sm font-extrabold tabular-nums"
                      />
                    </div>
                    {paySplits.length > 1 && (
                      <div className="col-span-2 flex justify-end">
                        <button
                          type="button"
                          onClick={() => setPaySplits((prev) => prev.filter((r) => r.id !== row.id))}
                          className="p-2 rounded-xl text-red-500 hover:bg-red-50"
                          title="הסר שורה"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  <div className={row.payment_method === 'check' ? 'grid grid-cols-2 gap-2' : ''}>
                    <input
                      type="text"
                      value={row.reference}
                      onChange={(e) =>
                        setPaySplits((prev) =>
                          prev.map((r) =>
                            r.id === row.id ? { ...r, reference: e.target.value } : r
                          )
                        )
                      }
                      placeholder={row.payment_method === 'check' ? 'מספר צ׳ק' : 'אסמכתא (אופציונלי)'}
                      className="w-full px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-white text-xs"
                    />
                    {row.payment_method === 'check' && (
                      <div>
                        <input
                          type="date"
                          dir="ltr"
                          value={row.due_date}
                          onChange={(e) =>
                            setPaySplits((prev) =>
                              prev.map((r) =>
                                r.id === row.id ? { ...r, due_date: e.target.value } : r
                              )
                            )
                          }
                          title="תאריך פירעון צ׳ק"
                          className="w-full px-2.5 py-1.5 rounded-xl border border-amber-300 bg-amber-50/60 text-left text-xs font-bold tabular-nums"
                        />
                        <div className="text-[10px] text-amber-800 mt-0.5">תאריך פירעון צ׳ק (דחוי אם עתידי)</div>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>

            {paySplits.some((s) => isDigitalPaymentMethod(s.payment_method)) && (
              <PaymentProofUpload
                compact
                proofImage={payProofImage}
                onChangeProofImage={setPayProofImage}
              />
            )}

            <div className="px-3.5 py-2.5 rounded-2xl bg-emerald-50 border border-emerald-200 flex items-center justify-between text-xs font-extrabold text-emerald-950 tabular-nums">
              <span>סה״כ תשלום לתיעוד ({paySplits.length} שורות)</span>
              <span className="text-base">{formatILS(paySplitsTotal)}</span>
            </div>

            <button
              type="submit"
              disabled={savingPay || paySplitsTotal <= 0}
              className="w-full py-2.5 rounded-xl bg-[#1E242B] hover:bg-slate-800 disabled:opacity-50 text-white text-sm font-extrabold"
            >
              {savingPay ? 'שומר...' : `שמור תשלום (${formatILS(paySplitsTotal)})`}
            </button>
          </form>
        </BottomSheet>

        {/* מודאל מקדמה / יתרת פתיחה בזכות */}
        <AdvanceOpeningCreditModal
          open={advanceCreditOpen}
          userId={selectedUser.id}
          userName={selectedUser.name}
          onClose={() => setAdvanceCreditOpen(false)}
          onSaved={async () => {
            await loadData();
            await loadSelectedProfile(selectedUser.id);
            showToast('הזכות נשמרה בכרטסת ✓');
          }}
        />

        {/* מודאל סימון תשלום כהוחזר */}
        <RefundTransactionModal
          tx={refundingTx}
          onClose={() => setRefundingTx(null)}
          onRefunded={async () => {
            await loadData();
            await loadSelectedProfile(selectedUser.id);
            showToast('התשלום סומן כהוחזר והיתרה עודכנה ✓');
          }}
        />

        {/* מודאל עריכת תשלום בדיעבד עם אזהרה ותיעוד היסטורי */}
        <BottomSheet
          open={Boolean(editingTx)}
          onClose={() => {
            setEditingTx(null);
            setEditTxError('');
          }}
          title="עריכת תשלום בדיעבד"
          subtitle={editingTx ? `תשלום #${editingTx.id} מתאריך ${editingTx.date}` : undefined}
          maxWidthClass="md:max-w-md"
        >
          <form onSubmit={handleSaveEditTx} className="space-y-3">
            <div className="p-3 rounded-2xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-bold leading-relaxed">
              ⚠️ שימו לב: מדובר בעריכת תשלום היסטורי שמשנה את יתרת הכרטסת. הערכים המקוריים יישמרו בתיעוד ההיסטורי של התשלום.
            </div>
            {editTxError && (
              <div className="px-3 py-2 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
                {editTxError}
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">תאריך תשלום</label>
                <input
                  type="date"
                  dir="ltr"
                  value={editTxDate}
                  onChange={(e) => setEditTxDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-xs font-bold tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">סכום חדש (₪)</label>
                <input
                  type="number"
                  required
                  min="0.01"
                  step="any"
                  dir="ltr"
                  value={editTxAmount}
                  onChange={(e) => setEditTxAmount(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm font-extrabold tabular-nums"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">אמצעי תשלום</label>
              <select
                value={editTxMethod}
                onChange={(e) => setEditTxMethod(e.target.value as PaymentMethod)}
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-bold"
              >
                {Object.entries(PAYMENT_METHOD_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className={editTxMethod === 'check' ? 'grid grid-cols-2 gap-2' : ''}>
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">
                  {editTxMethod === 'check' ? 'מספר צ׳ק' : 'אסמכתא'}
                </label>
                <input
                  type="text"
                  value={editTxRef}
                  onChange={(e) => setEditTxRef(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs"
                />
              </div>
              {editTxMethod === 'check' && (
                <div>
                  <label className="block text-xs font-bold text-amber-900 mb-1">תאריך פירעון</label>
                  <input
                    type="date"
                    dir="ltr"
                    value={editTxDueDate}
                    onChange={(e) => setEditTxDueDate(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-amber-300 bg-amber-50/60 text-left text-xs font-bold tabular-nums"
                  />
                </div>
              )}
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">הערה</label>
              <input
                type="text"
                value={editTxNotes}
                onChange={(e) => setEditTxNotes(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm"
              />
            </div>
            <button
              type="submit"
              disabled={savingEditTx}
              className="w-full py-2.5 rounded-xl bg-[#1E242B] hover:bg-slate-800 disabled:opacity-50 text-white text-sm font-extrabold"
            >
              {savingEditTx ? 'שומר...' : 'אשר ועדכן תשלום היסטורי'}
            </button>
          </form>
        </BottomSheet>

        {/* מודאל איחוד כרטיס כפול (user_id) */}
        <BottomSheet
          open={mergeModalOpen}
          onClose={() => {
            setMergeModalOpen(false);
            setMergeError('');
          }}
          title={`איחוד כרטיס כפול — ${selectedUser.name}`}
          maxWidthClass="md:max-w-md"
        >
          <div className="space-y-3">
            <div className="p-3 rounded-2xl bg-amber-50 border border-amber-300 text-xs text-amber-950 font-bold leading-relaxed">
              כל ההזמנות, התנועות והמחירון של <strong>{selectedUser.name}</strong> יועברו אל כרטיס היעד שתבחר, ורק הכרטיס הריק יימחק.
            </div>
            {mergeError && (
              <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-bold">
                {mergeError}
              </div>
            )}
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">בחר כרטיס יעד (הכרטיס שיישאר)</label>
              <select
                value={mergeTargetId}
                onChange={(e) => setMergeTargetId(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-bold"
              >
                <option value="">בחר איש קשר...</option>
                {users
                  .filter((u) => u.id !== selectedUser.id)
                  .map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name} {u.phone ? `(${u.phone})` : ''} · #{u.id}
                    </option>
                  ))}
              </select>
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => {
                  setMergeModalOpen(false);
                  setMergeConfirmStep(1);
                }}
                className="px-4 py-2 rounded-xl border border-[#E8D5BE] text-xs font-bold"
              >
                ביטול
              </button>
              {mergeConfirmStep === 1 ? (
                <button
                  type="button"
                  disabled={!mergeTargetId}
                  onClick={() => setMergeConfirmStep(2)}
                  className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-extrabold"
                >
                  המשך לאישור סופי
                </button>
              ) : (
                <button
                  type="button"
                  disabled={mergingBusy || !mergeTargetId}
                  onClick={() => void handleConfirmMergeUser()}
                  className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-extrabold"
                >
                  {mergingBusy ? 'מאחד...' : `אשר איחוד סופי של ${selectedUser.name}`}
                </button>
              )}
            </div>
          </div>
        </BottomSheet>

        {/* מודאל עריכה מלאה של הזמנה מתיק ספק/לקוח */}
        <UnifiedOrderFlow
          open={Boolean(fullEditOrder)}
          onClose={() => setFullEditOrder(null)}
          mode="edit"
          role="manager"
          initialOrder={fullEditOrder}
          onOrderSaved={() => {
            setFullEditOrder(null);
            void Promise.all([loadData(), loadSelectedProfile(selectedUser.id)]);
          }}
        />

        {/* מודאל אישור מחיקת תשלום היסטורי עם סיבת מחיקה חובה ותיעוד ביומן */}
        <LedgerDeleteConfirmModal
          open={Boolean(deletingTx)}
          onClose={() => {
            setDeletingTx(null);
            setDeleteTxError('');
          }}
          title="מחיקת תשלום היסטורי בכרטסת"
          targetLabel={deletingTx ? `תשלום #${deletingTx.id} — ${deletingTx.notes || deletingTx.category}` : ''}
          amount={deletingTx?.amount}
          busy={deletingTxBusy}
          error={deleteTxError}
          onConfirm={handleConfirmDeleteTx}
        />

        <OrderPaymentReconcileModal
        open={reconcileOpen}
        onClose={() => setReconcileOpen(false)}
        orders={profileLedger?.orders || []}
        transactions={profileLedger?.transactions || []}
        users={users}
        products={products}
        onReconciled={async () => {
          if (selectedUser) await loadSelectedProfile(selectedUser.id);
          await loadData();
        }}
      />

      <DeletionAuditLogModal
          open={deletionLogOpen}
          onClose={() => setDeletionLogOpen(false)}
          ledgerType="user"
          entityId={selectedUser.id}
          entityName={selectedUser.name}
          title={`יומן מחיקות — כרטסת ${selectedUser.name}`}
        />

        {/* מודאל הזמנה חדשה */}
        <UnifiedOrderFlow
          open={quickOrderOpen}
          onClose={() => setQuickOrderOpen(false)}
          mode="create"
          role="manager"
          initialCustomer={selectedUser}
          onOrderSaved={() => {
            setQuickOrderOpen(false);
            void Promise.all([loadData(), loadSelectedProfile(selectedUser.id)]);
          }}
        />

        {/* אישור מחיקת הזמנה / מארזים מהכרטסת */}
        <BottomSheet
          open={Boolean(deleteOrdersModal)}
          onClose={() => {
            setDeleteOrdersModal(null);
            setDeleteOrdersError('');
          }}
          title={deleteOrdersModal?.title || 'מחיקת הזמנה'}
          maxWidthClass="md:max-w-sm"
        >
          <div className="space-y-3">
            <div className="p-3 rounded-2xl bg-red-50 border border-red-200 text-xs text-red-900 font-bold leading-relaxed">
              האם למחוק {deleteOrdersModal?.orders.length || 0} הזמנות נבחרות של{' '}
              <strong>{selectedUser.name}</strong> מתאריך{' '}
              <strong>{deleteOrdersModal?.fridayDate || ''}</strong>? פעולה זו תעדכן מיד את הכרטסת והיתרה.
            </div>
            {deleteOrdersError && (
              <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-xs text-red-700 font-bold">
                {deleteOrdersError}
              </div>
            )}
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setDeleteOrdersModal(null);
                  setDeleteOrdersError('');
                }}
                className="px-4 py-2 rounded-xl border border-[#E8D5BE] text-xs font-bold"
              >
                ביטול
              </button>
              <button
                type="button"
                disabled={deletingOrdersBusy}
                onClick={() => void handleConfirmDeleteLedgerOrders()}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-extrabold"
              >
                {deletingOrdersBusy ? 'מוחק...' : 'מחק ועדכן יתרה'}
              </button>
            </div>
          </div>
        </BottomSheet>

        {/* אישור מחיקה דו-שלבי (מנהל ראשי בלבד) */}
        <BottomSheet
          open={deleteConfirmOpen}
          onClose={() => {
            setDeleteConfirmOpen(false);
            setDeleteConfirmStep(1);
          }}
          title="מחיקת איש קשר"
          maxWidthClass="md:max-w-sm"
        >
          <div className="space-y-4">
            <p className="text-xs text-slate-600 leading-relaxed">
              {deleteConfirmStep === 1 ? (
                <>
                  למחוק את <strong>{selectedUser.name}</strong> מספר הלקוחות?
                </>
              ) : (
                <>
                  <span className="font-extrabold text-red-700">אישור סופי:</span> כרטיס איש הקשר של{' '}
                  <strong>{selectedUser.name}</strong> יימחק לצמיתות. להמשיך?
                </>
              )}
            </p>
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setDeleteConfirmOpen(false);
                  setDeleteConfirmStep(1);
                }}
                className="px-4 py-2 rounded-xl border border-[#E8D5BE] text-xs font-bold"
              >
                ביטול
              </button>
              {deleteConfirmStep === 1 ? (
                <button
                  type="button"
                  onClick={() => setDeleteConfirmStep(2)}
                  className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-extrabold"
                >
                  המשך לאישור סופי
                </button>
              ) : (
                <button
                  type="button"
                  disabled={deleting}
                  onClick={() => void handleDeleteSelected()}
                  className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-extrabold"
                >
                  {deleting ? 'מוחק...' : `כן, מחק את ${selectedUser.name}`}
                </button>
              )}
            </div>
          </div>
        </BottomSheet>
      </div>
    );
  }

  // =========================================================================
  // רמה 1: רשימת בלוקים נקייה (מבט-על) — חיפוש + 3 לשוניות סינון בלבד
  // =========================================================================
  return (
    <div className="space-y-4">
      {showHeader && (
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="font-serif text-2xl sm:text-3xl font-bold text-slateink-800">
              לקוחות וספקים
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              לחץ על כל בלוק כדי לפתוח תיק מלא (הזמנות, כרטסת ותשלומים, הגדרות).
            </p>
          </div>
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white text-xs font-extrabold"
          >
            <Plus className="w-4 h-4" />
            <span>חדש</span>
          </button>
        </div>
      )}

      {toast && (
        <div className="px-4 py-2.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-bold">
          {toast}
        </div>
      )}
      {error && (
        <div className="px-4 py-2.5 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
          {error}
        </div>
      )}

      {/* שורת חיפוש + 3 לשוניות סינון בלבד */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
        <div className="relative flex-1 max-w-md">
          <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="חיפוש לפי שם או טלפון..."
            className="w-full pr-9 pl-3 py-2.5 rounded-2xl border border-[#E8D5BE] bg-white text-sm focus:border-[#C85A17] focus:outline-none"
          />
        </div>

        <div className="flex items-center gap-1.5 justify-between sm:justify-end">
          <div className="flex items-center bg-white p-1 rounded-2xl border border-[#E8D5BE] gap-0.5 flex-nowrap overflow-x-auto max-w-full">
            {(
              [
                ['all', `הכל (${counts.all})`],
                ['customers', `לקוחות (${counts.customers})`],
                ['suppliers_payers', `ספקים (${counts.suppliersPayers})`],
                ['bakery', 'מאפייה'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setDirTab(key)}
                className={`px-2.5 py-1.5 rounded-xl text-[11px] sm:text-xs font-extrabold whitespace-nowrap shrink-0 transition-colors ${
                  dirTab === key
                    ? key === 'bakery'
                      ? 'bg-amber-600 text-white'
                      : 'bg-[#1E242B] text-white'
                    : key === 'bakery'
                    ? 'text-amber-900 bg-amber-50/70 hover:bg-amber-100'
                    : 'text-slate-600 hover:bg-[#FAF6F0]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {!showHeader && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white text-xs font-extrabold shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>חדש</span>
            </button>
          )}
        </div>
      </div>

      {/* טאב מאפייה: הצגה מיידית של כרטסת המאפייה וההתחשבנות ישירות בתוך המסך */}
      {dirTab === 'bakery' ? (
        <BakeryLedgerModal
          open
          inline
          onClose={() => setDirTab('all')}
          onDataChanged={() => void loadData()}
        />
      ) : loading ? (
        <div className="py-12 text-center text-xs text-slate-400">טוען רשימה...</div>
      ) : filteredUsers.length === 0 ? (
        <div className="bg-white rounded-3xl border border-[#E8D5BE] py-10 px-4 text-center text-xs text-slate-400">
          לא נמצאו רשומות תואמות.
        </div>
      ) : (
        <div className="space-y-3">
          {/* סרגל "סמן הכל" + פס פעולות מרוכזות ללקוחות (למנהל ראשי בלבד, עם הגנה על ספקים/מנהל) */}
          {isPrimaryAdmin && (() => {
            const selectableUsers = filteredUsers.filter(isUserBulkSelectable);
            if (selectableUsers.length === 0) return null;
            const visibleSelected = selectableUsers.filter((u) => selectedUserIds.includes(u.id));
            const allVisibleSelected =
              selectableUsers.length > 0 && visibleSelected.length === selectableUsers.length;
            return (
              <div className="bg-white rounded-2xl border border-[#E8D5BE] p-2.5 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 min-h-[32px] px-2 rounded-lg bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] cursor-pointer font-extrabold text-slate-800 select-none">
                    <input
                      type="checkbox"
                      checked={allVisibleSelected}
                      onChange={() =>
                        setSelectedUserIds(
                          allVisibleSelected ? [] : selectableUsers.map((u) => u.id)
                        )
                      }
                      className="w-4 h-4 accent-[#C85A17] cursor-pointer"
                    />
                    <span>סמן הכל</span>
                  </label>
                  <span className="font-bold text-slate-600 tabular-nums">
                    נבחרו <strong className="text-slate-900">{visibleSelected.length}</strong> מתוך{' '}
                    <strong className="text-slate-900">{selectableUsers.length}</strong>
                  </span>
                </div>

                {visibleSelected.length > 0 && (
                  <div className="p-2 rounded-xl bg-[#231A14] text-white flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-extrabold tabular-nums px-1">
                      נבחרו {visibleSelected.length} לקוחות
                    </span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={bulkDeletingUsers}
                        onClick={() => setBulkDeleteUsersOpen(true)}
                        className="h-9 px-2.5 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-black shrink-0"
                      >
                        מחק נבחרים
                      </button>
                      <button
                        type="button"
                        disabled={bulkDeletingUsers}
                        onClick={() => setSelectedUserIds([])}
                        className="h-9 px-2 rounded-lg bg-white/15 hover:bg-white/25 text-white text-xs font-bold shrink-0"
                      >
                        בטל בחירה
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })()}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {filteredUsers.map((u) => {
              const sum = userSummaryMap.get(u.id) || {
                activeCount: 0,
                toPay: 0,
                paid: 0,
                orderTotal: 0,
                isPayer: false,
              };
              const balance = Number(u.balance) || 0;
              const canSelect = isUserBulkSelectable(u);
              const isChecked = canSelect && selectedUserIds.includes(u.id);

              return (
                <div
                  key={u.id}
                  className={`w-full bg-white rounded-2xl border transition-all flex items-stretch ${
                    isChecked
                      ? 'border-red-300 bg-red-50/30 shadow-sm'
                      : 'border-[#E8D5BE] hover:border-slate-400 hover:shadow-sm'
                  }`}
                >
                  {isPrimaryAdmin && (
                    <label
                      onClick={(e) => e.stopPropagation()}
                      title={
                        canSelect
                          ? `בחר את ${u.name}`
                          : 'חשבונות מערכת/ספק מוגנים ואינם ניתנים לבחירה מרוכזת'
                      }
                      className={`shrink-0 flex items-center justify-center px-3 border-l border-[#F6EFE6] ${
                        canSelect ? 'cursor-pointer' : 'cursor-not-allowed opacity-35'
                      }`}
                    >
                      <input
                        type="checkbox"
                        disabled={!canSelect}
                        checked={isChecked}
                        onChange={() => {
                          if (canSelect) toggleUserSelection(u.id);
                        }}
                        aria-label={`בחר את ${u.name}`}
                        className="w-4 h-4 accent-[#C85A17] cursor-pointer disabled:cursor-not-allowed"
                      />
                    </label>
                  )}

                  <button
                    type="button"
                    onClick={() => {
                      setSelectedUserId(u.id);
                      setProfileTab('orders');
                    }}
                    className="flex-1 min-w-0 text-right p-3.5 sm:p-4 space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="font-extrabold text-sm sm:text-base text-slate-900 truncate">
                          {u.name}
                        </span>
                        {sum.activeCount > 0 && (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-[11px] font-bold text-amber-900 shrink-0 tabular-nums">
                            <ShoppingBag className="w-3 h-3" />
                            <span>{sum.activeCount} פעילות</span>
                          </span>
                        )}
                      </div>

                      {sum.isPayer && (
                        <span
                          className={`text-xs font-extrabold tabular-nums shrink-0 ${
                            balance > 0
                              ? 'text-emerald-700'
                              : balance < 0
                              ? 'text-red-600'
                              : 'text-slate-400'
                          }`}
                        >
                          {balance > 0
                            ? `זכות ${formatILS(balance)}`
                            : balance < 0
                            ? `חובה ${formatILS(Math.abs(balance))}`
                            : 'מאוזן'}
                        </span>
                      )}
                    </div>

                    {/* שורת סכומים נקייה — ללא כפתורים דחוסים */}
                    <div className="flex items-center justify-between gap-3 text-xs text-slate-500 tabular-nums pt-1 border-t border-[#F6EFE6]">
                      {sum.isPayer ? (
                        <>
                          <span>
                            סכום הזמנות:{' '}
                            <strong className="text-slate-900">{formatILS(sum.orderTotal)}</strong>
                          </span>
                          <span>
                            {CUSTOMER_TYPE_LABELS[getEffectiveCustomerType(u, orderCountsByUser.get(u.id) || 0)]}
                          </span>
                        </>
                      ) : (
                        <>
                          <span>
                            לתשלום:{' '}
                            <strong className={sum.toPay > 0 ? 'text-red-600' : 'text-slate-900'}>
                              {formatILS(sum.toPay)}
                            </strong>
                          </span>
                          <span>
                            שולם: <strong className="text-emerald-700">{formatILS(sum.paid)}</strong>
                          </span>
                        </>
                      )}
                    </div>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* מודאל הוספת לקוח / ספק חדש */}
      <BottomSheet
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="הוספת לקוח / ספק חדש"
        maxWidthClass="md:max-w-md"
      >
        <form onSubmit={(e) => void handleSaveForm(e, null)} className="space-y-3">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">שם מלא *</label>
            <input
              type="text"
              required
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
              className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-bold"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">טלפון</label>
            <input
              type="tel"
              dir="ltr"
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              placeholder="050-0000000"
              className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm tabular-nums"
            />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">תפקיד</label>
              <select
                value={form.role}
                onChange={(e) => setForm({ ...form, role: e.target.value as UserRole })}
                className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm"
              >
                <option value="customer">לקוח</option>
                <option value="supplier">ספק</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">סוג לקוח</label>
              <select
                value={form.customer_type}
                onChange={(e) =>
                  setForm({ ...form, customer_type: e.target.value as '' | CustomerType })
                }
                className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm"
              >
                <option value="">אוטומטי (קבוע מהזמנה 2)</option>
                {CUSTOMER_TYPE_ORDER.map((ct) => (
                  <option key={ct} value={ct}>
                    {CUSTOMER_TYPE_LABELS[ct]}
                  </option>
                ))}
              </select>
            </div>
          </div>
          <button
            type="submit"
            disabled={savingUser}
            className="w-full py-2.5 rounded-xl bg-[#1E242B] hover:bg-slate-800 disabled:opacity-50 text-white text-sm font-extrabold"
          >
            {savingUser ? 'שומר...' : 'שמור'}
          </button>
        </form>
      </BottomSheet>
      <BottomSheet
        open={bulkDeleteUsersOpen}
        onClose={() => {
          if (!bulkDeletingUsers) setBulkDeleteUsersOpen(false);
        }}
        title="אישור מחיקה מרוכזת של לקוחות"
        maxWidthClass="md:max-w-md"
      >
        {(() => {
          const targets = filteredUsers.filter(
            (u) => selectedUserIds.includes(u.id) && isUserBulkSelectable(u)
          );
          const withOrdersCount = targets.filter((u) =>
            orders.some(
              (o) => Number(o.user_id) === Number(u.id) && o.status !== 'deleted_by_vendor'
            )
          ).length;
          const withTxCount = targets.filter((u) =>
            allTransactions.some((t) => Number(t.user_id) === Number(u.id))
          ).length;
          return (
            <div className="space-y-4 text-xs">
              <p className="text-sm font-extrabold text-slate-900">
                האם למחוק {targets.length} לקוחות שנבחרו?
              </p>
              {(withOrdersCount > 0 || withTxCount > 0) && (
                <div className="p-3 rounded-xl bg-amber-100 border-2 border-amber-400 text-amber-950 font-extrabold space-y-1 leading-relaxed">
                  <div>⚠️ שים לב — ללקוחות שנבחרו קיימים נתונים מקושרים:</div>
                  {withOrdersCount > 0 && (
                    <div>• ל-{withOrdersCount} לקוחות קיימות הזמנות מקושרות במערכת.</div>
                  )}
                  {withTxCount > 0 && (
                    <div>• ל-{withTxCount} לקוחות קיימות תנועות/תשלומים רשומים בכרטסת.</div>
                  )}
                  <div className="text-[11px] font-bold pt-0.5">
                    מחיקת לקוח תסיר גם את ההזמנות והתנועות המקושרות אליו (זהה למחיקת לקוח יחיד).
                  </div>
                </div>
              )}
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  disabled={bulkDeletingUsers}
                  onClick={() => setBulkDeleteUsersOpen(false)}
                  className="h-11 rounded-xl bg-white border border-[#E8D5BE] text-slate-700 font-extrabold"
                >
                  ביטול
                </button>
                <button
                  type="button"
                  disabled={bulkDeletingUsers || targets.length === 0}
                  onClick={() => void handleBulkDeleteUsersConfirm()}
                  className="h-11 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-black"
                >
                  {bulkDeletingUsers ? 'מוחק...' : `מחק ${targets.length} לקוחות`}
                </button>
              </div>
            </div>
          );
        })()}
      </BottomSheet>
      <BakeryLedgerModal
        open={bakeryLedgerOpen}
        onClose={() => setBakeryLedgerOpen(false)}
        onDataChanged={() => void loadData()}
      />
    </div>
  );
}
