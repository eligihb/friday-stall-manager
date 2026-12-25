import React, { useEffect, useState, useMemo, useCallback } from 'react';
import {
  Store,
  Plus,
  Minus,
  CreditCard,
  RotateCcw,
  Copy,
  Check,
  Edit3,
  Trash2,
  Share2,
  Search,
  FileText,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { downloadCsv } from '../lib/csvExport';
import { TableExportActions } from '../components/TableExportActions';
import { isProductActiveForPricingMode } from '../lib/storefrontConfig';
import { computeOrderCostAndPreorder } from '../lib/pricing';
import { matchProductFromText } from '../lib/freeTextSubsidizedParser';
import {
  formatPackageContentsText,
  loadRecurringTemplates,
  parsePackageContentsText,
  saveRecurringTemplates,
} from '../lib/subsidizedRecurring';
import { pushLocalStateToCloud } from '../lib/supabaseSync';
import { filterUsersByNameOrPhone, getPhoneLast4 } from '../lib/whatsappParser';
import {
  formatFridayLabel,
  formatHebrewDate,
  formatILS,
  getNextFridayISO,
  ORDER_STATUS_LABELS,
  PAYMENT_METHOD_LABELS,
} from '../lib/format';
import { buildWhatsAppShareUrl, formatSupplierLedgerWhatsApp } from '../lib/whatsappFormat';
import { useFriday } from '../context/FridayContext';
import { useAuth } from '../context/AuthContext';
import { BottomSheet } from '../components/BottomSheet';
import { SupplierInvoiceSheet, getPaymentVisualState } from '../components/SupplierInvoiceSheet';
import { SupplierPortal } from './SupplierPortal';
import type {
  AdminProduct,
  BusinessSettings,
  Order,
  OrderStatus,
  PaymentMethod,
  SupplierPaymentReport,
  Transaction,
  User,
} from '../types';

const NEXT_STATUS: Record<OrderStatus, OrderStatus> = {
  awaiting_approval: 'received',
  pending: 'received',
  received: 'ready',
  ready: 'delivered',
  delivered: 'pending',
  cancel_requested: 'cancelled',
  cancelled: 'cancelled',
  deleted_by_vendor: 'deleted_by_vendor',
};

export function SupplierOrdersPage() {
  const { user: currentUser } = useAuth();
  const canApprovePayments =
    currentUser?.role === 'admin' || currentUser?.roleLabel === 'מנהל';
  const { fridayDate: globalFriday, refreshTick } = useFriday();
  const [suppliers, setSuppliers] = useState<User[]>([]);
  const [recentSupplierOrders, setRecentSupplierOrders] = useState<Order[]>([]);
  const [allOrders, setAllOrders] = useState<Order[]>([]);
  const [allProducts, setAllProducts] = useState<AdminProduct[]>([]);
  const [bizSettings, setBizSettings] = useState<BusinessSettings | undefined>(undefined);
  const [quickLinkOpen, setQuickLinkOpen] = useState(false);
  const [selectedLinkIds, setSelectedLinkIds] = useState<Record<number, boolean>>({});
  const [linkingOrders, setLinkingOrders] = useState(false);
  const [bulkPkgText, setBulkPkgText] = useState('5 סאלוף, 5 לחוח');
  const [applyingBulkPkg, setApplyingBulkPkg] = useState(false);
  const [actionToast, setActionToast] = useState('');
  const [invoiceOrder, setInvoiceOrder] = useState<Order | null>(null);
  const [vendorPortalModalOpen, setVendorPortalModalOpen] = useState(false);
  const [approvingReportId, setApprovingReportId] = useState<number | null>(null);
  const [supplierSearch, setSupplierSearch] = useState('');
  const [selectedSupplierId, setSelectedSupplierId] = useState<number | null>(null);
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [ledger, setLedger] = useState<{
    user: User;
    orders: Order[];
    transactions: Transaction[];
    paymentReports?: SupplierPaymentReport[];
  } | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copiedLedger, setCopiedLedger] = useState(false);

  // חלונית הזמנת ספק (יצירה / עריכה)
  const [orderModalOpen, setOrderModalOpen] = useState(false);
  const [editingOrder, setEditingOrder] = useState<Order | null>(null);
  const [orderFriday, setOrderFriday] = useState(getNextFridayISO());
  const [orderDeliveryFee, setOrderDeliveryFee] = useState('0');
  const [orderDiscountMode, setOrderDiscountMode] = useState<'fixed' | 'percent'>('fixed');
  const [orderCredit, setOrderCredit] = useState('0');
  const [orderIncludeVat, setOrderIncludeVat] = useState(false);
  const [orderUnpaidLocked, setOrderUnpaidLocked] = useState(true);
  const [orderPaid, setOrderPaid] = useState('0');
  const [orderPayMethod, setOrderPayMethod] = useState<PaymentMethod>('transfer');
  const [orderNotes, setOrderNotes] = useState('');
  const [quantities, setQuantities] = useState<Record<number, number>>({});
  const [savingOrder, setSavingOrder] = useState(false);

  // חלונית תשלום ספק
  const [payModalOpen, setPayModalOpen] = useState(false);
  const [payAmount, setPayAmount] = useState('');
  const [payMethod, setPayMethod] = useState<PaymentMethod>('transfer');
  const [payNotes, setPayNotes] = useState('');

  // חלונית זכות / החזרה
  const [creditModalOpen, setCreditModalOpen] = useState(false);
  const [creditOrderId, setCreditOrderId] = useState<string>('');
  const [creditAmount, setCreditAmount] = useState('');
  const [creditNotes, setCreditNotes] = useState('');

  const showActionToast = (msg: string) => {
    setActionToast(msg);
    window.setTimeout(() => setActionToast(''), 3500);
  };

  const loadSuppliers = useCallback(async () => {
    setLoading(true);
    try {
      const [usrRes, prodRes, ordRes, allOrdRes, setRes] = await Promise.all([
        apiFetch<{ users: User[] }>('/api/users'),
        apiFetch<{ products: AdminProduct[] }>('/api/products'),
        apiFetch<{ orders: Order[] }>('/api/orders?order_type=supplier'),
        apiFetch<{ orders: Order[] }>('/api/orders'),
        apiFetch<{ settings: BusinessSettings }>('/api/settings'),
      ]);
      const sups = usrRes.users.filter(
        (u) =>
          u.role === 'supplier' ||
          u.customer_type === 'vip_regular' ||
          /יאיר\s*שרפי|שרפי\s*יאיר/.test(u.name || '')
      );
      setSuppliers(sups);
      setRecentSupplierOrders(ordRes.orders);
      setAllOrders(allOrdRes.orders || []);
      setAllProducts(prodRes.products || []);
      setProducts(prodRes.products.filter((p) => isProductActiveForPricingMode(p)));
      setBizSettings(setRes.settings);
      setSelectedSupplierId((cur) => cur ?? (sups[0]?.id ?? null));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת הספקים');
    } finally {
      setLoading(false);
    }
  }, []);

  const loadLedger = useCallback(async (supId: number) => {
    try {
      const res = await apiFetch<{
        user: User;
        orders: Order[];
        transactions: Transaction[];
        paymentReports?: SupplierPaymentReport[];
      }>(`/api/users/${supId}/ledger`);
      setLedger(res);
      setSuppliers((prev) => prev.map((s) => (s.id === supId ? { ...s, balance: res.user.balance } : s)));
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת כרטסת הספק');
    }
  }, []);

  const handleApproveCashReport = async (reportId: number) => {
    if (!canApprovePayments || !selectedSupplierId) return;
    setApprovingReportId(reportId);
    setError('');
    try {
      await apiFetch(`/api/supplier/payment-reports/${reportId}/approve`, {
        method: 'POST',
      });
      await loadLedger(selectedSupplierId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה באישור התשלום');
    } finally {
      setApprovingReportId(null);
    }
  };

  useEffect(() => {
    loadSuppliers();
  }, [loadSuppliers]);

  useEffect(() => {
    if (selectedSupplierId) {
      loadLedger(selectedSupplierId);
    }
  }, [selectedSupplierId, loadLedger, refreshTick]);

  const ledgerRowsWithRunning = useMemo(() => {
    if (!ledger) return [];
    const chronological = [...ledger.orders].sort(
      (a, b) => a.friday_date.localeCompare(b.friday_date) || a.id - b.id
    );
    let runningDebt = 0;
    const computed = chronological.map((o) => {
      const { costTotal, preorderTotal } = computeOrderCostAndPreorder(o.items || [], allProducts);
      const effectiveCharge = o.order_type === 'charity' ? costTotal : o.total_amount;
      if (o.status !== 'cancelled' && o.status !== 'deleted_by_vendor') {
        runningDebt += effectiveCharge - o.paid_amount;
      }
      return { ...o, costTotal, preorderTotal, effectiveCharge, runningDebt };
    });
    return computed.reverse();
  }, [ledger, allProducts]);

  const ledgerDualTotals = useMemo(() => {
    let totalCost = 0;
    let totalPreorder = 0;
    let activeCount = 0;
    for (const r of ledgerRowsWithRunning) {
      if (r.status === 'cancelled' || r.status === 'deleted_by_vendor') continue;
      totalCost += r.costTotal;
      totalPreorder += r.preorderTotal;
      activeCount += 1;
    }
    return {
      totalCost: Math.round(totalCost * 100) / 100,
      totalPreorder: Math.round(totalPreorder * 100) / 100,
      activeCount,
    };
  }, [ledgerRowsWithRunning]);

  // הזמנות קיימות שטרם קושרו ל-payer_id של המשלם הנבחר (למשל #17–#24) — לשיוך מהיר בלחיצה אחת
  const unlinkedCandidateOrders = useMemo(() => {
    if (!ledger) return [];
    const uid = ledger.user.id;
    const activeFri = globalFriday || getNextFridayISO();
    return allOrders
      .filter((o) => {
        if (o.status === 'cancelled' || o.status === 'deleted_by_vendor') return false;
        if (o.payer_id === uid || o.user_id === uid) return false;
        return o.order_type === 'charity' || o.friday_date === activeFri;
      })
      .sort((a, b) => (b.order_type === 'charity' ? 1 : 0) - (a.order_type === 'charity' ? 1 : 0) || b.id - a.id);
  }, [ledger, allOrders, globalFriday]);

  // אתחול טקסט המארז מתבניות המשלם בעת החלפת ספק/משלם
  useEffect(() => {
    if (!ledger) return;
    const tpls = loadRecurringTemplates().filter(
      (t) => t.payerName.trim() === ledger.user.name.trim() && t.defaultItems.length > 0
    );
    if (tpls[0]) {
      setBulkPkgText(formatPackageContentsText(tpls[0].defaultItems));
    }
  }, [ledger?.user.id]);

  const bulkPkgPreview = useMemo(() => {
    const parsed = parsePackageContentsText(bulkPkgText);
    const resolved = parsed
      .map((it) => {
        const p = matchProductFromText(it.productName, allProducts);
        return p ? { product_id: p.id, product_name: p.name, quantity: it.quantity } : null;
      })
      .filter((x): x is { product_id: number; product_name: string; quantity: number } => Boolean(x));
    return {
      parsed,
      resolved,
      ...computeOrderCostAndPreorder(resolved, allProducts),
    };
  }, [bulkPkgText, allProducts]);

  const handleQuickLinkOrders = async () => {
    if (!ledger) return;
    const ids = Object.entries(selectedLinkIds)
      .filter(([, checked]) => checked)
      .map(([id]) => Number(id));
    if (ids.length === 0) {
      setError('יש לסמן לפחות הזמנה אחת לשיוך');
      return;
    }
    setLinkingOrders(true);
    setError('');
    try {
      for (const oid of ids) {
        await apiFetch(`/api/orders/${oid}`, {
          method: 'PUT',
          body: JSON.stringify({
            payer_id: ledger.user.id,
            payer_name: ledger.user.name,
          }),
        });
      }
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      setSelectedLinkIds({});
      setQuickLinkOpen(false);
      await Promise.all([loadLedger(ledger.user.id), loadSuppliers()]);
      showActionToast(`✓ שויכו ${ids.length} הזמנות אל ${ledger.user.name} בלי למחוק או ליצור מחדש`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשיוך ההזמנות');
    } finally {
      setLinkingOrders(false);
    }
  };

  const handleApplyBulkPackage = async (includeCurrentFriday: boolean) => {
    if (!ledger) return;
    if (bulkPkgPreview.resolved.length === 0) {
      setError('לא זוהו מוצרים תקינים בתבנית המארז (לדוגמה: 3 סאלוף, 2 לחוח, 2 פרנה)');
      return;
    }
    setApplyingBulkPkg(true);
    setError('');
    try {
      const payerName = ledger.user.name.trim();
      const targetFriday = globalFriday || getNextFridayISO();

      // 1. עדכון תבנית קדימה (לשבועות הבאים)
      const allTpls = loadRecurringTemplates();
      const updatedTpls = allTpls.map((t) =>
        t.payerName.trim() === payerName && t.group === 'kollel'
          ? { ...t, defaultItems: bulkPkgPreview.parsed }
          : t
      );
      saveRecurringTemplates(updatedTpls);

      // 2. אם נבחר "החל גם לשישי הזה וגם קדימה" — עדכון גורף של כל ההזמנות הפעילות של המשלם לשישי הנוכחי
      let updatedCount = 0;
      if (includeCurrentFriday) {
        const fridayActive = ledger.orders.filter(
          (o) =>
            o.friday_date === targetFriday &&
            o.status !== 'cancelled' &&
            o.status !== 'deleted_by_vendor'
        );
        for (const ord of fridayActive) {
          await apiFetch(`/api/orders/${ord.id}`, {
            method: 'PUT',
            body: JSON.stringify({
              payer_id: ledger.user.id,
              payer_name: payerName,
              items: bulkPkgPreview.resolved.map((r) => ({
                product_id: r.product_id,
                quantity: r.quantity,
              })),
            }),
          });
          updatedCount += 1;
        }
        await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
        await Promise.all([loadLedger(ledger.user.id), loadSuppliers()]);
      }

      showActionToast(
        includeCurrentFriday
          ? `✓ תבנית המארז עודכנה קדימה והוחלה במכה אחת על ${updatedCount} הזמנות ל-${formatFridayLabel(targetFriday)}`
          : `✓ תבנית המארז נשמרה קדימה לשבועות הבאים (הזמנות השבוע לא שונו)`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בעדכון המארז הגורף');
    } finally {
      setApplyingBulkPkg(false);
    }
  };

  const recentSuppliers = useMemo(() => {
    const rank = new Map<number, number>();
    recentSupplierOrders.forEach((o, idx) => {
      if (o.user_id && !rank.has(o.user_id)) rank.set(o.user_id, idx);
    });
    return [...suppliers].sort((a, b) => {
      const ra = rank.has(a.id) ? rank.get(a.id)! : 999999;
      const rb = rank.has(b.id) ? rank.get(b.id)! : 999999;
      if (ra !== rb) return ra - rb;
      return b.id - a.id;
    });
  }, [suppliers, recentSupplierOrders]);

  const filteredSuppliers = useMemo(
    () => filterUsersByNameOrPhone(supplierSearch, recentSuppliers),
    [supplierSearch, recentSuppliers]
  );

  const selectedSupplier = useMemo(
    () => suppliers.find((s) => s.id === selectedSupplierId) || null,
    [suppliers, selectedSupplierId]
  );

  const quickStartSupplierOrder = (sup: User) => {
    setSelectedSupplierId(sup.id);
    setEditingOrder(null);
    setOrderFriday(globalFriday || getNextFridayISO());
    setOrderDeliveryFee('0');
    if ((sup.discount_percent ?? 0) > 0) {
      setOrderDiscountMode('percent');
      setOrderCredit(String(sup.discount_percent));
    } else {
      setOrderDiscountMode('fixed');
      setOrderCredit('0');
    }
    setOrderIncludeVat(false);
    setOrderUnpaidLocked(true);
    setOrderPaid('0');
    setOrderPayMethod('transfer');
    setOrderNotes('');
    setQuantities({});
    setOrderModalOpen(true);
  };

  const getSupplierUnitPrice = (p: AdminProduct) => {
    const ov = selectedSupplier?.custom_prices?.[p.id];
    return ov !== undefined && !Number.isNaN(Number(ov)) && Number(ov) >= 0 ? Number(ov) : p.supplier_price;
  };

  const draftTotals = useMemo(() => {
    let sub = 0;
    for (const p of products) {
      const q = quantities[p.id] || 0;
      if (q > 0) sub += q * getSupplierUnitPrice(p);
    }
    const dv = Math.max(0, Number(orderCredit) || 0);
    const discILS =
      orderDiscountMode === 'percent' ? Math.round(((sub * Math.min(100, dv)) / 100) * 100) / 100 : dv;
    const preVat = Math.max(0, Math.round((sub + (Number(orderDeliveryFee) || 0) - discILS) * 100) / 100);
    const vat = orderIncludeVat ? Math.round(preVat * 0.18 * 100) / 100 : 0;
    return { total: Math.round((preVat + vat) * 100) / 100, vat, discILS };
  }, [products, quantities, orderCredit, orderDiscountMode, orderDeliveryFee, orderIncludeVat, selectedSupplier]);

  const openNewSupplierOrder = () => {
    setEditingOrder(null);
    setOrderFriday(globalFriday || getNextFridayISO());
    setOrderDeliveryFee('0');
    if ((selectedSupplier?.discount_percent ?? 0) > 0) {
      setOrderDiscountMode('percent');
      setOrderCredit(String(selectedSupplier?.discount_percent));
    } else {
      setOrderDiscountMode('fixed');
      setOrderCredit('0');
    }
    setOrderIncludeVat(false);
    setOrderUnpaidLocked(true);
    setOrderPaid('0');
    setOrderPayMethod('transfer');
    setOrderNotes('');
    setQuantities({});
    setOrderModalOpen(true);
  };

  const openEditSupplierOrder = (o: Order) => {
    setEditingOrder(o);
    setOrderFriday(o.friday_date);
    setOrderDeliveryFee(String(o.delivery_fee || 0));
    if ((o.discount_percent ?? 0) > 0) {
      setOrderDiscountMode('percent');
      setOrderCredit(String(o.discount_percent));
    } else {
      setOrderDiscountMode('fixed');
      setOrderCredit(String(o.credit_discount));
    }
    setOrderIncludeVat(Boolean(o.include_vat));
    setOrderUnpaidLocked((Number(o.paid_amount) || 0) <= 0);
    setOrderPaid(String(o.paid_amount));
    setOrderNotes(o.notes);
    const qMap: Record<number, number> = {};
    for (const it of o.items) {
      qMap[it.product_id] = it.quantity;
    }
    setQuantities(qMap);
    setOrderModalOpen(true);
  };

  const handleSaveSupplierOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSupplierId || !ledger) return;
    const items = Object.entries(quantities)
      .filter(([, q]) => q > 0)
      .map(([product_id, quantity]) => ({ product_id: Number(product_id), quantity }));
    if (items.length === 0) {
      setError('יש לבחור לפחות מוצר אחד');
      return;
    }

    setSavingOrder(true);
    try {
      const dv = Math.max(0, Number(orderCredit) || 0);
      const pricingExtras = {
        delivery_fee: Number(orderDeliveryFee) || 0,
        credit_discount: orderDiscountMode === 'fixed' ? dv : 0,
        discount_percent: orderDiscountMode === 'percent' ? Math.min(100, dv) : 0,
        include_vat: orderIncludeVat,
      };
      const effectivePaid = orderUnpaidLocked ? 0 : Math.max(0, Number(orderPaid) || 0);
      if (editingOrder) {
        await apiFetch(`/api/orders/${editingOrder.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            friday_date: orderFriday,
            recipient_name: ledger.user.name,
            ...pricingExtras,
            paid_amount: effectivePaid,
            payment_method: orderPayMethod,
            notes: orderNotes.trim(),
            items,
          }),
        });
      } else {
        await apiFetch('/api/orders', {
          method: 'POST',
          body: JSON.stringify({
            friday_date: orderFriday,
            order_type: 'supplier',
            user_id: selectedSupplierId,
            recipient_name: ledger.user.name,
            ...pricingExtras,
            paid_amount: effectivePaid,
            payment_method: orderPayMethod,
            notes: orderNotes.trim(),
            items,
          }),
        });
      }
      setOrderModalOpen(false);
      await loadLedger(selectedSupplierId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת הזמנת הספק');
    } finally {
      setSavingOrder(false);
    }
  };

  const handleCycleStatus = async (order: Order) => {
    const next = NEXT_STATUS[order.status];
    await apiFetch(`/api/orders/${order.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: next }),
    });
    if (selectedSupplierId) await loadLedger(selectedSupplierId);
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSupplierId) return;
    try {
      await apiFetch(`/api/users/${selectedSupplierId}/payment`, {
        method: 'POST',
        body: JSON.stringify({
          amount: Number(payAmount),
          payment_method: payMethod,
          notes: payNotes.trim(),
        }),
      });
      setPayModalOpen(false);
      setPayAmount('');
      setPayNotes('');
      await loadLedger(selectedSupplierId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה ברישום התשלום');
    }
  };

  const handleRecordCredit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSupplierId) return;
    try {
      await apiFetch(`/api/users/${selectedSupplierId}/credit`, {
        method: 'POST',
        body: JSON.stringify({
          amount: Number(creditAmount),
          order_id: creditOrderId ? Number(creditOrderId) : null,
          notes: creditNotes.trim(),
        }),
      });
      setCreditModalOpen(false);
      setCreditAmount('');
      setCreditOrderId('');
      setCreditNotes('');
      await loadLedger(selectedSupplierId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה ברישום הזכות/החזרה');
    }
  };

  const handleDeleteOrder = async (id: number) => {
    if (!selectedSupplierId) return;
    await apiFetch(`/api/orders/${id}`, { method: 'DELETE' });
    await loadLedger(selectedSupplierId);
  };

  const ledgerWaText = ledger ? formatSupplierLedgerWhatsApp(ledger.user, ledger.orders) : '';

  const copyLedgerWhatsApp = async () => {
    if (!ledgerWaText) return;
    await navigator.clipboard.writeText(ledgerWaText);
    setCopiedLedger(true);
    setTimeout(() => setCopiedLedger(false), 1800);
  };

  return (
    <div className="space-y-5">
      <div className="hidden md:flex md:items-start md:justify-between gap-3">
        <div>
          <h2 className="font-serif text-3xl font-bold text-slateink-800">הזמנות ספקים וכרטסת חובות</h2>
          <p className="text-sm text-slate-600 mt-1">
            מעקב סיטונאי לכל ספק לפי תאריכי שישי: הזמנות, זכויות והחזרות, תשלומים וחוב מצטבר.
          </p>
        </div>
        <TableExportActions
          onExportExcel={() =>
            downloadCsv(
              `ספקים-יתרות-${new Date().toISOString().slice(0, 10)}.csv`,
              ['שם ספק', 'טלפון', 'יתרה', 'הערות'],
              suppliers.map((s) => [s.name, s.phone || '', s.balance, s.notes || ''])
            )
          }
        />
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm font-bold">
          {error}
        </div>
      )}

      {loading ? (
        <div className="bg-white rounded-2xl p-8 text-center text-slate-400 border border-[#E8D5BE]">
          טוען רשימת ספקים...
        </div>
      ) : suppliers.length === 0 ? (
        <div className="bg-white rounded-2xl p-8 text-center text-slate-500 border border-[#E8D5BE]">
          אין ספקים מוגדרים עדיין. הוסף ספק במסך ההגדרות.
        </div>
      ) : (
        <>
          {/* סרגל ספקים אחרונים (תמיד מוצג בשתי שורות קבועות להוספה מהירה בלחיצה) */}
          <div className="bg-white rounded-2xl p-3.5 sm:p-4 border border-[#E8D5BE] shadow-soft space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-700">
                <Store className="w-4 h-4 text-[#C85A17]" />
                <span>ספקים אחרונים שעבדתי איתם (לחיצה לפתיחת כרטסת או ״+״ להזמנה מיידית)</span>
              </div>
              <div className="relative sm:w-64">
                <Search className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={supplierSearch}
                  onChange={(e) => setSupplierSearch(e.target.value)}
                  placeholder="חיפוש ספק לפי תחילת שם או 4 ספרות..."
                  className="w-full pr-9 pl-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs"
                />
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
              {filteredSuppliers.slice(0, 8).map((sup) => {
                const selected = sup.id === selectedSupplierId;
                const isDebt = sup.balance < 0;
                return (
                  <div
                    key={sup.id}
                    className={`rounded-2xl border transition-all flex items-stretch overflow-hidden ${
                      selected
                        ? 'bg-[#1E242B] text-white border-[#1E242B] shadow-card'
                        : 'bg-[#FAF6F0] border-[#E8D5BE] hover:border-[#C85A17] text-slate-900'
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => setSelectedSupplierId(sup.id)}
                      className="flex-1 min-w-0 text-right p-2.5 flex flex-col justify-between gap-1"
                    >
                      <div className="font-bold text-xs sm:text-sm truncate">{sup.name}</div>
                      <div
                        className={`text-[10px] font-extrabold tabular-nums ${
                          isDebt
                            ? selected
                              ? 'text-red-300'
                              : 'text-red-700'
                            : selected
                            ? 'text-emerald-300'
                            : 'text-emerald-700'
                        }`}
                      >
                        {isDebt
                          ? `חוב ${formatILS(Math.abs(sup.balance))}`
                          : sup.balance > 0
                          ? `זכות ${formatILS(sup.balance)}`
                          : 'מאוזן'}
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => quickStartSupplierOrder(sup)}
                      className={`px-3 min-w-[44px] flex items-center justify-center border-r transition-colors ${
                        selected
                          ? 'bg-[#C85A17] hover:bg-[#A9440F] border-white/10 text-white'
                          : 'bg-[#FFF7ED] hover:bg-[#C85A17] text-[#C85A17] hover:text-white border-[#E8D5BE]'
                      }`}
                      title={`הזמנה חדשה ל-${sup.name}`}
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>
                );
              })}
            </div>
          </div>

          {ledger && (
            <div className="space-y-4">
              {/* כרטיס יתרת הספק + פעולות */}
              <div className="bg-white rounded-3xl border border-[#E8D5BE] shadow-soft p-4 sm:p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-xs font-bold text-slate-500">כרטסת ספק פעילה</div>
                    <h3 className="font-serif text-2xl font-bold text-slate-900">{ledger.user.name}</h3>
                  </div>
                  <div className="text-left tabular-nums">
                    <div className="text-[11px] text-slate-500">מצב חשבון</div>
                    <div
                      className={`font-extrabold text-xl ${
                        ledger.user.balance < 0
                          ? 'text-red-600'
                          : ledger.user.balance > 0
                          ? 'text-emerald-700'
                          : 'text-slate-900'
                      }`}
                    >
                      {ledger.user.balance < 0
                        ? `חוב ${formatILS(Math.abs(ledger.user.balance))}`
                        : ledger.user.balance > 0
                        ? `זכות ${formatILS(ledger.user.balance)}`
                        : 'מאוזן'}
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:flex sm:flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setVendorPortalModalOpen(true)}
                    className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3.5 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-amber-300 text-xs font-extrabold shadow-sm"
                  >
                    <Store className="w-4 h-4" />
                    <span>טופס פורטל ספק + וואטסאפ</span>
                  </button>
                  <button
                    type="button"
                    onClick={openNewSupplierOrder}
                    className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3.5 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-xs font-bold shadow-sm"
                  >
                    <Plus className="w-4 h-4" />
                    <span>הזמנה מפורטת</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPayAmount(ledger.user.balance < 0 ? Math.abs(ledger.user.balance).toFixed(2) : '');
                      setPayModalOpen(true);
                    }}
                    className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm"
                  >
                    <CreditCard className="w-4 h-4" />
                    <span>תשלום ששולם</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setCreditModalOpen(true)}
                    className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs font-bold"
                  >
                    <RotateCcw className="w-4 h-4" />
                    <span>זכות / החזרה</span>
                  </button>
                  <a
                    href={buildWhatsAppShareUrl(ledgerWaText, ledger.user.phone)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="min-h-[44px] inline-flex items-center justify-center gap-1.5 px-3.5 rounded-xl bg-[#25D366]/15 border border-[#25D366]/40 text-emerald-900 text-xs font-bold"
                  >
                    <Share2 className="w-4 h-4 text-[#128C7E]" />
                    <span>שלח בוואטסאפ</span>
                  </a>
                  <button
                    type="button"
                    onClick={copyLedgerWhatsApp}
                    className="hidden sm:inline-flex min-h-[44px] items-center gap-1.5 px-3.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-slate-700 text-xs font-bold"
                  >
                    {copiedLedger ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
                    <span>{copiedLedger ? 'הועתק!' : 'העתק כרטסת'}</span>
                  </button>
                </div>
              </div>

              {/* דיווחי תשלום במזומן מהספק הממתינים לאישור המנהל */}
              {(ledger.paymentReports || []).some((r) => r.status === 'pending') && (
                <div className="bg-amber-50 rounded-2xl border border-amber-300 p-4 space-y-2.5">
                  <div className="text-xs font-extrabold text-amber-950">
                    תשלומים במזומן שדווחו ע״י {ledger.user.name} וממתינים לאישור:
                  </div>
                  <div className="divide-y divide-amber-200/80">
                    {(ledger.paymentReports || [])
                      .filter((r) => r.status === 'pending')
                      .map((rep) => (
                        <div
                          key={rep.id}
                          className="py-2 flex items-center justify-between gap-2 text-xs tabular-nums"
                        >
                          <div>
                            <span className="font-extrabold text-sm text-slate-900">
                              {formatILS(rep.amount)}
                            </span>
                            <span className="mx-2 px-2 py-0.5 rounded-full bg-amber-200/80 text-amber-950 text-[10px] font-extrabold">
                              ממתין לאישור
                            </span>
                            <span className="text-slate-600">
                              {formatHebrewDate(rep.created_at.slice(0, 10))}
                              {rep.notes ? ` · ${rep.notes}` : ''}
                            </span>
                          </div>
                          {canApprovePayments && (
                            <button
                              type="button"
                              disabled={approvingReportId === rep.id}
                              onClick={() => void handleApproveCashReport(rep.id)}
                              className="px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-extrabold shrink-0"
                            >
                              {approvingReportId === rep.id ? 'מאשר...' : '✓ אשר תשלום'}
                            </button>
                          )}
                        </div>
                      ))}
                  </div>
                </div>
              )}

              {/* סיכום כפול (עלות מול הזמנה מוקדמת) + שיוך מהיר להזמנות קיימות + עדכון מארז גורף */}
              <div className="bg-white rounded-3xl border border-[#E8D5BE] shadow-soft p-4 space-y-3">
                {actionToast && (
                  <div className="px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-900 text-xs font-extrabold">
                    {actionToast}
                  </div>
                )}

                {/* תצוגת סכומים כפולה: עלות מול הזמנה מוקדמת */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 tabular-nums">
                  <div className="p-3 rounded-2xl bg-purple-50/80 border border-purple-200">
                    <div className="text-[11px] font-extrabold text-purple-900">
                      סה״כ לפי מחיר עלות ({ledgerDualTotals.activeCount} הזמנות פעילות)
                    </div>
                    <div className="text-xl font-extrabold text-purple-950 mt-0.5">
                      {formatILS(ledgerDualTotals.totalCost)}
                    </div>
                    <div className="text-[10px] text-purple-800">
                      הוצאת סחורה בפועל / חיוב המשלם לפי מחירון העלות
                    </div>
                  </div>
                  <div className="p-3 rounded-2xl bg-amber-50/80 border border-amber-200">
                    <div className="text-[11px] font-extrabold text-amber-950">
                      סה״כ לפי מחיר הזמנה מוקדמת (שווי לקוח רגיל)
                    </div>
                    <div className="text-xl font-extrabold text-amber-900 mt-0.5">
                      {formatILS(ledgerDualTotals.totalPreorder)}
                    </div>
                    <div className="text-[10px] text-amber-800">
                      כמה לקוח רגיל היה משלם על אותה תכולה בדיוק
                    </div>
                  </div>
                </div>

                {/* עדכון מארז אחד לכל ההזמנות (ולא אחד אחד) */}
                <div className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-extrabold text-slate-900">
                      עדכון מארז גורף לכל ההזמנות של {ledger.user.name} (הגדרה פעם אחת בלבד)
                    </span>
                    <span className="text-[11px] font-bold text-slate-600 tabular-nums">
                      עלות למארז: <strong className="text-purple-900">{formatILS(bulkPkgPreview.costTotal)}</strong> ·
                      מוקדמת למארז: <strong className="text-amber-900">{formatILS(bulkPkgPreview.preorderTotal)}</strong>
                    </span>
                  </div>
                  <input
                    type="text"
                    value={bulkPkgText}
                    onChange={(e) => setBulkPkgText(e.target.value)}
                    placeholder="לדוגמה: 3 סאלוף, 2 לחוח, 2 פרנה"
                    className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs font-bold"
                  />
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      disabled={applyingBulkPkg}
                      onClick={() => void handleApplyBulkPackage(false)}
                      className="px-3.5 py-2 rounded-xl border border-purple-300 bg-white hover:bg-purple-50 disabled:opacity-50 text-purple-950 text-xs font-extrabold"
                    >
                      החל רק קדימה (תבנית לשבועות הבאים)
                    </button>
                    <button
                      type="button"
                      disabled={applyingBulkPkg}
                      onClick={() => void handleApplyBulkPackage(true)}
                      className="px-3.5 py-2 rounded-xl bg-purple-700 hover:bg-purple-800 disabled:opacity-50 text-white text-xs font-extrabold"
                    >
                      {applyingBulkPkg ? 'מעדכן...' : 'החל גם לשישי הזה וגם קדימה'}
                    </button>
                  </div>
                </div>

                {/* שיוך מהיר להזמנות קיימות (#17–#24 וכו') שטרם קושרו למשלם */}
                {unlinkedCandidateOrders.length > 0 && (
                  <div className="rounded-2xl border border-sky-200 bg-sky-50/70 p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-extrabold text-sky-950">
                        שיוך מהיר: נמצאו {unlinkedCandidateOrders.length} הזמנות קיימות שטרם שויכו ל-{ledger.user.name}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          if (!quickLinkOpen) {
                            const pre: Record<number, boolean> = {};
                            for (const o of unlinkedCandidateOrders) {
                              if (o.order_type === 'charity') pre[o.id] = true;
                            }
                            setSelectedLinkIds(pre);
                          }
                          setQuickLinkOpen((v) => !v);
                        }}
                        className="px-3 py-1.5 rounded-xl bg-sky-700 hover:bg-sky-800 text-white text-xs font-extrabold"
                      >
                        {quickLinkOpen ? 'סגור רשימת שיוך' : 'שייך הזמנות קיימות בלחיצה'}
                      </button>
                    </div>
                    {quickLinkOpen && (
                      <div className="space-y-2 pt-2 border-t border-sky-200">
                        <div className="max-h-48 overflow-y-auto divide-y divide-sky-100 rounded-xl bg-white border border-sky-200">
                          {unlinkedCandidateOrders.map((o) => {
                            const dual = computeOrderCostAndPreorder(o.items || [], allProducts);
                            return (
                              <label
                                key={o.id}
                                className="px-3 py-2 flex items-center justify-between gap-2 text-xs cursor-pointer hover:bg-sky-50/50"
                              >
                                <span className="flex items-center gap-2 min-w-0">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(selectedLinkIds[o.id])}
                                    onChange={(e) =>
                                      setSelectedLinkIds((prev) => ({ ...prev, [o.id]: e.target.checked }))
                                    }
                                    className="w-4 h-4 accent-sky-700"
                                  />
                                  <span className="font-extrabold text-slate-900">#{o.id} {o.recipient_name}</span>
                                  <span className="text-slate-500">({formatFridayLabel(o.friday_date)})</span>
                                </span>
                                <span className="tabular-nums font-bold text-slate-700 shrink-0">
                                  עלות {formatILS(dual.costTotal)} · מוקדמת {formatILS(dual.preorderTotal)}
                                </span>
                              </label>
                            );
                          })}
                        </div>
                        <div className="flex justify-end">
                          <button
                            type="button"
                            disabled={linkingOrders}
                            onClick={() => void handleQuickLinkOrders()}
                            className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-extrabold"
                          >
                            {linkingOrders
                              ? 'משייך...'
                              : `שייך הנבחרות ל-${ledger.user.name} (בלי למחוק או ליצור מחדש)`}
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* כרטיסיות למובייל (< md) במקום טבלה רחבה */}
              <div className="md:hidden space-y-3">
                {ledgerRowsWithRunning.length === 0 ? (
                  <div className="bg-white rounded-2xl border border-[#E8D5BE] p-8 text-center text-slate-400 text-sm">
                    אין עדיין הזמנות לספק זה.
                  </div>
                ) : (
                  ledgerRowsWithRunning.map((o) => {
                    const payState = getPaymentVisualState(o);
                    return (
                    <div
                      key={o.id}
                      className="bg-white rounded-2xl border border-[#E8D5BE] shadow-soft p-4 space-y-3"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="font-bold text-slate-900">
                            {formatFridayLabel(o.friday_date)}
                            {o.recipient_name && o.recipient_name !== ledger.user.name && (
                              <span className="mr-1.5 text-purple-800">· {o.recipient_name}</span>
                            )}
                          </div>
                          <div className="text-xs text-slate-400 tabular-nums flex items-center gap-1.5 mt-0.5">
                            <span>הזמנה #{o.id}</span>
                            <span
                              className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold border ${
                                o.source === 'auto'
                                  ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                                  : 'bg-slate-100 text-slate-700 border-slate-300'
                              }`}
                            >
                              {o.source === 'auto' ? 'אוטומטי' : 'ידני'}
                            </span>
                          </div>
                        </div>
                        <div className="text-left tabular-nums space-y-1">
                          <div className="font-extrabold text-sm text-purple-950">
                            עלות: {formatILS(o.costTotal)}
                          </div>
                          <div className="text-[11px] font-bold text-amber-800">
                            מוקדמת: {formatILS(o.preorderTotal)}
                          </div>
                          {o.order_type !== 'charity' && (
                            <span className={`inline-block px-2 py-0.5 rounded-full text-[11px] font-extrabold border ${payState.badgeCls}`}>
                              {payState.label}
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {o.items.map((it) => (
                          <span
                            key={it.id}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#FAF6F0] border border-[#E8D5BE] text-xs font-bold text-slate-800 tabular-nums"
                          >
                            <span className="text-[#C85A17] font-extrabold">{it.quantity}</span>
                            <span>{it.product_name}</span>
                            <span className="text-slate-400 font-normal">({formatILS(it.unit_price_snapshot)})</span>
                          </span>
                        ))}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums pt-2 border-t border-[#F3E9DC]">
                        <div className="flex flex-wrap gap-2.5">
                          <span className="text-emerald-700 font-bold">שולם: {formatILS(o.paid_amount)}</span>
                          {o.credit_discount > 0 && (
                            <span className="text-amber-700 font-bold">
                              זכות: {formatILS(o.credit_discount)}
                            </span>
                          )}
                          <span className="text-red-600 font-bold">
                            חוב מצטבר: {formatILS(o.runningDebt)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 w-full sm:w-auto justify-end">
                          <button
                            type="button"
                            onClick={() => setInvoiceOrder(o)}
                            className="min-h-[44px] px-3 rounded-xl bg-[#1E242B] text-white font-bold inline-flex items-center gap-1.5"
                            title="חשבונית, הדפסה ושליחה"
                          >
                            <FileText className="w-4 h-4" />
                            <span>חשבונית</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => handleCycleStatus(o)}
                            className="min-h-[44px] px-3 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] font-bold text-slate-800"
                          >
                            {ORDER_STATUS_LABELS[o.status]}
                          </button>
                          <button
                            type="button"
                            onClick={() => openEditSupplierOrder(o)}
                            className="min-w-[44px] min-h-[44px] rounded-xl text-slate-500 hover:bg-slate-100 flex items-center justify-center"
                          >
                            <Edit3 className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteOrder(o.id)}
                            className="min-w-[44px] min-h-[44px] rounded-xl text-slate-400 hover:text-red-600 flex items-center justify-center"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                  })
                )}
              </div>

              {/* טבלת מטריצה לדסקטופ (>= md) */}
              <div className="hidden md:block bg-white rounded-3xl border border-[#E8D5BE] shadow-soft overflow-hidden">
                <div className="px-5 py-4 border-b border-[#F3E9DC] flex items-center justify-between">
                  <h4 className="font-bold text-base text-slate-900">פירוט הזמנות לפי תאריך שישי</h4>
                  <span className="text-xs text-slate-500 tabular-nums">{ledger.orders.length} הזמנות</span>
                </div>
                {ledgerRowsWithRunning.length === 0 ? (
                  <div className="p-8 text-center text-slate-400 text-sm">אין עדיין הזמנות לספק זה.</div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead>
                        <tr className="bg-[#F3E9DC]/70 text-slate-700 border-b border-[#E8D5BE]">
                          <th className="text-right py-3 px-4 font-bold">תאריך שישי / מקבל</th>
                          <th className="text-right py-3 px-4 font-bold">פריטים</th>
                          <th className="text-left py-3 px-3 font-bold">עלות (חיוב משלם)</th>
                          <th className="text-left py-3 px-3 font-bold">מחיר מוקדמת</th>
                          <th className="text-left py-3 px-3 font-bold">זכות / החזרה</th>
                          <th className="text-left py-3 px-3 font-bold">שולם בהזמנה</th>
                          <th className="text-left py-3 px-3 font-bold">חוב מצטבר</th>
                          <th className="text-center py-3 px-3 font-bold">סטטוס</th>
                          <th className="text-center py-3 px-3 font-bold">פעולות</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F3E9DC] tabular-nums">
                        {ledgerRowsWithRunning.map((o) => {
                          const payState = getPaymentVisualState(o);
                          return (
                          <tr key={o.id} className="hover:bg-[#FDFBF7]">
                            <td className="py-3 px-4 font-bold text-slate-900 whitespace-nowrap">
                              <div>{formatFridayLabel(o.friday_date)}</div>
                              {o.recipient_name && o.recipient_name !== ledger.user.name && (
                                <div className="text-xs font-extrabold text-purple-900 mt-0.5">
                                  {o.recipient_name}
                                </div>
                              )}
                              <div className="text-[11px] text-slate-400 flex items-center gap-1.5 mt-0.5">
                                <span>#{o.id}</span>
                                <span
                                  className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold border ${
                                    o.source === 'auto'
                                      ? 'bg-indigo-50 text-indigo-800 border-indigo-200'
                                      : 'bg-slate-100 text-slate-700 border-slate-300'
                                  }`}
                                >
                                  {o.source === 'auto' ? 'אוטומטי' : 'ידני'}
                                </span>
                              </div>
                            </td>
                            <td className="py-3 px-4 text-xs text-slate-700 max-w-xs">
                              {o.items.map((it) => `${it.quantity} ${it.product_name}`).join(' · ')}
                            </td>
                            <td className="py-3 px-3 text-left font-extrabold text-purple-950">
                              <div>{formatILS(o.order_type === 'charity' ? o.costTotal : o.total_amount)}</div>
                              {o.order_type !== 'charity' ? (
                                <span className={`inline-block mt-0.5 px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${payState.badgeCls}`}>
                                  {payState.label}
                                </span>
                              ) : (
                                <span className="inline-block mt-0.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-100 text-purple-900">
                                  מסובסד (עלות)
                                </span>
                              )}
                            </td>
                            <td className="py-3 px-3 text-left font-extrabold text-amber-900">
                              {formatILS(o.preorderTotal)}
                            </td>
                            <td className="py-3 px-3 text-left font-bold text-amber-700">
                              {o.credit_discount > 0 ? formatILS(o.credit_discount) : '—'}
                            </td>
                            <td className="py-3 px-3 text-left font-bold text-emerald-700">
                              {formatILS(o.paid_amount)}
                            </td>
                            <td className="py-3 px-3 text-left font-extrabold text-red-700">
                              {formatILS(o.runningDebt)}
                            </td>
                            <td className="py-3 px-3 text-center">
                              <button
                                type="button"
                                onClick={() => handleCycleStatus(o)}
                                className="px-2.5 py-1 rounded-full text-xs font-bold bg-[#FAF6F0] border border-[#E8D5BE] hover:border-[#C85A17]"
                              >
                                {ORDER_STATUS_LABELS[o.status]}
                              </button>
                            </td>
                            <td className="py-3 px-3 text-center whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => setInvoiceOrder(o)}
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#1E242B] hover:bg-slate-800 text-white text-xs font-bold ml-1"
                                title="חשבונית, הדפסה ושליחה"
                              >
                                <FileText className="w-3.5 h-3.5" />
                                <span>חשבונית</span>
                              </button>
                              <button
                                type="button"
                                onClick={() => openEditSupplierOrder(o)}
                                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
                              >
                                <Edit3 className="w-4 h-4" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteOrder(o.id)}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-red-600"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </td>
                          </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {/* תשלומים שתועדו */}
              <div className="bg-white rounded-3xl border border-[#E8D5BE] shadow-soft p-4 sm:p-5">
                <h4 className="font-bold text-base text-slate-900 mb-3">
                  תשלומים שהתקבלו ({ledger.transactions.length})
                </h4>
                {ledger.transactions.length === 0 ? (
                  <p className="text-xs text-slate-400">טרם תועדו תשלומים עבור ספק זה.</p>
                ) : (
                  <div className="divide-y divide-[#F3E9DC]">
                    {ledger.transactions.map((t) => (
                      <div key={t.id} className="py-2.5 flex items-center justify-between text-xs tabular-nums">
                        <div>
                          <span className="font-bold text-slate-800">{t.category}</span> ·{' '}
                          {formatHebrewDate(t.date)} · {PAYMENT_METHOD_LABELS[t.payment_method]}
                        </div>
                        <span className="font-extrabold text-emerald-700 text-sm">
                          +{formatILS(t.amount)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </>
      )}

      {/* חלונית Bottom Sheet הזמנת ספק */}
      <BottomSheet
        open={orderModalOpen && Boolean(ledger)}
        onClose={() => setOrderModalOpen(false)}
        title={
          editingOrder
            ? `עריכת הזמנת ספק #${editingOrder.id}`
            : `הזמנת ספק חדשה — ${ledger?.user.name || ''}`
        }
        subtitle="תמחור אוטומטי לפי מחיר ספק (supplier_price)"
        maxWidthClass="md:max-w-2xl"
      >
        <form onSubmit={handleSaveSupplierOrder} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">תאריך שישי</label>
              <input
                type="date"
                required
                value={orderFriday}
                onChange={(e) => setOrderFriday(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">משלוח (₪)</label>
              <input
                type="number"
                inputMode="decimal"
                min="0"
                step="0.5"
                dir="ltr"
                value={orderDeliveryFee}
                onChange={(e) => setOrderDeliveryFee(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-[#E8D5BE] text-left tabular-nums font-bold"
              />
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="text-xs font-semibold text-slate-600">הנחה / זיכוי</label>
                <button
                  type="button"
                  onClick={() => setOrderDiscountMode((m) => (m === 'fixed' ? 'percent' : 'fixed'))}
                  className="text-[10px] font-extrabold px-1.5 py-0.5 rounded bg-amber-100 text-amber-900"
                >
                  {orderDiscountMode === 'fixed' ? '₪' : '%'}
                </button>
              </div>
              <input
                type="number"
                inputMode="decimal"
                min="0"
                step="0.5"
                dir="ltr"
                value={orderCredit}
                onChange={(e) => setOrderCredit(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-[#E8D5BE] text-left tabular-nums font-bold"
              />
            </div>
          </div>

          <label className="inline-flex items-center gap-2.5 px-3 py-2 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] cursor-pointer select-none">
            <input
              type="checkbox"
              checked={orderIncludeVat}
              onChange={(e) => setOrderIncludeVat(e.target.checked)}
              className="w-4 h-4 rounded accent-[#C85A17]"
            />
            <span className="text-xs font-bold text-slate-800">+ מע״מ 18%</span>
            {orderIncludeVat && (
              <span className="text-xs font-extrabold text-[#C85A17] tabular-nums">
                ({formatILS(draftTotals.vat)})
              </span>
            )}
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
                    <div className="text-xs text-[#8A330B] font-semibold tabular-nums">
                      {formatILS(getSupplierUnitPrice(p))}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() =>
                        setQuantities((prev) => ({
                          ...prev,
                          [p.id]: Math.max(0, (prev[p.id] || 0) - 5),
                        }))
                      }
                      className="w-9 h-10 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-xs font-bold"
                    >
                      -5
                    </button>
                    <input
                      type="number"
                      inputMode="numeric"
                      min="0"
                      value={q}
                      onChange={(e) =>
                        setQuantities((prev) => ({
                          ...prev,
                          [p.id]: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                        }))
                      }
                      className="w-16 h-10 text-center rounded-xl border border-[#E8D5BE] tabular-nums font-bold"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setQuantities((prev) => ({ ...prev, [p.id]: (prev[p.id] || 0) + 5 }))
                      }
                      className="w-9 h-10 rounded-xl bg-[#C85A17] text-white text-xs font-bold"
                    >
                      +5
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-extrabold text-slate-700">מצב תשלום בהזמנה</span>
              <div className="inline-flex p-0.5 rounded-xl bg-white border border-[#E8D5BE] text-xs font-extrabold">
                <button
                  type="button"
                  onClick={() => {
                    setOrderUnpaidLocked(true);
                    setOrderPaid('0');
                  }}
                  className={`px-3.5 py-1 rounded-lg transition-colors ${
                    orderUnpaidLocked
                      ? 'bg-[#1E242B] text-white'
                      : 'text-slate-600 hover:bg-[#FAF6F0]'
                  }`}
                >
                  לא שולם
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setOrderUnpaidLocked(false);
                    if (Number(orderPaid) <= 0 && draftTotals.total > 0) {
                      setOrderPaid(String(draftTotals.total));
                    }
                  }}
                  className={`px-3.5 py-1 rounded-lg transition-colors ${
                    !orderUnpaidLocked
                      ? 'bg-emerald-700 text-white'
                      : 'text-slate-600 hover:bg-[#FAF6F0]'
                  }`}
                >
                  שולם / חלקי
                </button>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">שולם במעמד ההזמנה (₪)</label>
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.5"
                  dir="ltr"
                  disabled={orderUnpaidLocked}
                  value={orderUnpaidLocked ? '0' : orderPaid}
                  onChange={(e) => setOrderPaid(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-white disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed text-left tabular-nums font-bold"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">אמצעי תשלום</label>
                <select
                  disabled={orderUnpaidLocked}
                  value={orderPayMethod}
                  onChange={(e) => setOrderPayMethod(e.target.value as PaymentMethod)}
                  className="w-full px-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-white disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed"
                >
                  {(['transfer', 'cash', 'paybox'] as const).map((pm) => (
                    <option key={pm} value={pm}>
                      {PAYMENT_METHOD_LABELS[pm]}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <input
            type="text"
            value={orderNotes}
            onChange={(e) => setOrderNotes(e.target.value)}
            placeholder="הערות להזמנה"
            className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE]"
          />

          <div className="bg-[#FAF6F0] rounded-2xl p-4 border border-[#E8D5BE] flex items-center justify-between">
            <span className="font-bold text-slate-700">סה״כ לחיוב ספק:</span>
            <span className="font-extrabold text-2xl text-[#C85A17] tabular-nums">
              {formatILS(draftTotals.total)}
            </span>
          </div>

          <button
            type="submit"
            disabled={savingOrder}
            className="w-full min-h-[50px] rounded-2xl bg-[#C85A17] hover:bg-[#A9440F] text-white font-extrabold text-base"
          >
            {savingOrder ? 'שומר...' : editingOrder ? 'עדכן הזמנה' : 'שמור הזמנה'}
          </button>
        </form>
      </BottomSheet>

      {/* חלונית תשלום ספק */}
      <BottomSheet
        open={payModalOpen && Boolean(ledger)}
        onClose={() => setPayModalOpen(false)}
        title={`תשלום ששולם — ${ledger?.user.name || ''}`}
        subtitle="מעדכן אוטומטית את היתרה ונרשם כהכנסה ביומן התנועות"
        maxWidthClass="md:max-w-md"
      >
        <form onSubmit={handleRecordPayment} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1.5">סכום שהתקבל (₪)</label>
            <input
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0.01"
              required
              dir="ltr"
              value={payAmount}
              onChange={(e) => setPayAmount(e.target.value)}
              className="w-full px-4 py-3 rounded-2xl border border-[#E8D5BE] text-left tabular-nums font-extrabold text-xl"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1.5">אמצעי תשלום</label>
            <div className="grid grid-cols-3 gap-2">
              {(['transfer', 'paybox', 'cash'] as const).map((pm) => (
                <button
                  key={pm}
                  type="button"
                  onClick={() => setPayMethod(pm)}
                  className={`min-h-[48px] rounded-xl border-2 text-xs font-bold ${
                    payMethod === pm
                      ? 'border-[#C85A17] bg-[#FFF7ED] text-[#8A330B]'
                      : 'border-[#E8D5BE] bg-[#FDFBF7] text-slate-600'
                  }`}
                >
                  {PAYMENT_METHOD_LABELS[pm]}
                </button>
              ))}
            </div>
          </div>
          <input
            type="text"
            value={payNotes}
            onChange={(e) => setPayNotes(e.target.value)}
            placeholder="אסמכתא / הערה"
            className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE]"
          />
          <button
            type="submit"
            className="w-full min-h-[50px] rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-base"
          >
            אשר ורשום תשלום
          </button>
        </form>
      </BottomSheet>

      {/* חלונית זכות / החזרה */}
      <BottomSheet
        open={creditModalOpen && Boolean(ledger)}
        onClose={() => setCreditModalOpen(false)}
        title={`זכות / החזרה — ${ledger?.user.name || ''}`}
        subtitle="מפחית את החוב הפתוח ללא רישום הכנסה בקופה"
        maxWidthClass="md:max-w-md"
      >
        <form onSubmit={handleRecordCredit} className="space-y-4">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">סכום הזיכוי (₪)</label>
            <input
              type="number"
              inputMode="decimal"
              step="0.01"
              min="0.01"
              required
              dir="ltr"
              value={creditAmount}
              onChange={(e) => setCreditAmount(e.target.value)}
              className="w-full px-4 py-3 rounded-2xl border border-[#E8D5BE] text-left tabular-nums font-extrabold text-xl"
            />
          </div>
          {ledger && (
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">שיוך להזמנה (אופציונלי)</label>
              <select
                value={creditOrderId}
                onChange={(e) => setCreditOrderId(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-[#E8D5BE]"
              >
                <option value="">זיכוי כללי לחשבון הספק</option>
                {ledger.orders.map((o) => (
                  <option key={o.id} value={o.id}>
                    #{o.id} — {o.friday_date} ({formatILS(o.total_amount)})
                  </option>
                ))}
              </select>
            </div>
          )}
          <input
            type="text"
            required
            value={creditNotes}
            onChange={(e) => setCreditNotes(e.target.value)}
            placeholder="סיבת ההחזרה / זיכוי"
            className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE]"
          />
          <button
            type="submit"
            className="w-full min-h-[50px] rounded-2xl bg-amber-600 hover:bg-amber-700 text-white font-extrabold text-base"
          >
            רשום זיכוי
          </button>
        </form>
      </BottomSheet>

      {/* תצוגת חשבונית ספק להדפסה / וואטסאפ / מייל */}
      <SupplierInvoiceSheet
        order={invoiceOrder}
        supplier={ledger?.user || selectedSupplier}
        bizSettings={bizSettings}
        onClose={() => setInvoiceOrder(null)}
      />

      {/* אותו מסך פורטל ספק בדיוק עבור המנהל (הזנה ידנית + שליחת סיכום בוואטסאפ + אישור תשלומים) */}
      <BottomSheet
        open={vendorPortalModalOpen && Boolean(selectedSupplierId)}
        onClose={() => setVendorPortalModalOpen(false)}
        title={selectedSupplier ? `פורטל ספק — ${selectedSupplier.name}` : 'פורטל ספק'}
        subtitle="הזנה מהירה לפי מחירון ספק, שליחה בוואטסאפ ואישור תשלומי מזומן"
        maxWidthClass="md:max-w-xl"
      >
        {selectedSupplierId && (
          <SupplierPortal
            adminTargetSupplierId={selectedSupplierId}
            onAdminActionDone={() => {
              void loadSuppliers();
              void loadLedger(selectedSupplierId);
            }}
          />
        )}
      </BottomSheet>
    </div>
  );
}
