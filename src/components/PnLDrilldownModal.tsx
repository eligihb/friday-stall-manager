import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  Edit3,
  Plus,
  Trash2,
  Check,
  X,
  ExternalLink,
  Link2,
} from 'lucide-react';
import { BottomSheet } from './BottomSheet';
import { apiFetch } from '../lib/api';
import {
  computeFridayPnL,
  computeMonthOverheadInsight,
  computeOrderFinancials,
  computeUserLedger,
  isBakeryPaymentTransaction,
  resolveAccountingFriday,
  resolveExpenseScope,
} from '../lib/accountingEngine';
import {
  loadFridayOps,
  loadRecurringWeeklyExpenses,
  saveFridayOps,
  saveRecurringWeeklyExpenses,
  getDefaultWastePercentage,
  type FridayStallOpsRecord,
  type RecurringWeeklyExpense,
} from '../lib/stallOpsStore';
import {
  computeCountsTotal,
  loadFridayCashRegister,
  saveFridayCashRegister,
  type FridayCashRegisterEntry,
} from '../lib/cashRegisterStore';
import { pushLocalStateToCloud } from '../lib/supabaseSync';
import { formatFridayLabel, formatILS } from '../lib/format';
import type { AdminProduct, Order, PaymentMethod, Transaction, User } from '../types';

export type PnLDrilldownTrack = 'revenue' | 'expenses';

type RevenueSubView = 'cash' | 'bit' | 'other_digital' | 'preorder_receipts';
type ExpenseSubView = 'bakery_cogs' | 'waste' | 'fixed_expenses' | 'other_expenses';
type SubView = RevenueSubView | ExpenseSubView | null;

type DigitalField = 'digitalBit' | 'digitalPaybox' | 'digitalTransfer' | 'digitalOther';

interface DigitalEntry {
  id: string;
  label: string;
  amount: number;
}

type OpsWithEntries = FridayStallOpsRecord & {
  digitalEntries?: Partial<Record<DigitalField, DigitalEntry[]>>;
};

export interface PnLDrilldownModalProps {
  open: boolean;
  onClose: () => void;
  track: PnLDrilldownTrack;
  fridayDate: string;
  onNavigateStep?: (step: 1 | 2 | 3 | 4 | 5) => void;
  onOpenBakeryLedger?: () => void;
  onShowAllExpenses?: () => void;
  onDataChanged?: () => void | Promise<void>;
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

const DIGITAL_FIELD_LABELS: Record<DigitalField, { label: string; method: PaymentMethod }> = {
  digitalBit: { label: 'ביט (Bit)', method: 'bit' },
  digitalPaybox: { label: 'פייבוקס (PayBox)', method: 'paybox' },
  digitalTransfer: { label: 'העברה בנקאית', method: 'transfer' },
  digitalOther: { label: 'אחר', method: 'other' },
};

export function PnLDrilldownModal({
  open,
  onClose,
  track,
  fridayDate,
  onNavigateStep,
  onOpenBakeryLedger,
  onShowAllExpenses,
  onDataChanged,
}: PnLDrilldownModalProps) {
  const [subView, setSubView] = useState<SubView>(null);
  const [orderSegmentFilter, setOrderSegmentFilter] = useState<'all' | 'private' | 'wholesale'>('all');
  const [overheadExpanded, setOverheadExpanded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  const [orders, setOrders] = useState<Order[]>([]);
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [ops, setOps] = useState<OpsWithEntries>(() => loadFridayOps(fridayDate) as OpsWithEntries);
  const [register, setRegister] = useState<FridayCashRegisterEntry>(() =>
    loadFridayCashRegister(fridayDate)
  );
  const [recurringExpenses, setRecurringExpenses] = useState<RecurringWeeklyExpense[]>(() =>
    loadRecurringWeeklyExpenses()
  );

  // Cash outside pouch direct edit
  const [extraCashInput, setExtraCashInput] = useState('');

  // Digital entry add/edit
  const [digField, setDigField] = useState<DigitalField>('digitalBit');
  const [digLabel, setDigLabel] = useState('');
  const [digAmount, setDigAmount] = useState('');
  const [editingDigId, setEditingDigId] = useState<string | null>(null);
  const [assigningEntry, setAssigningEntry] = useState<{
    field: DigitalField;
    entry: DigitalEntry;
    orderId: string;
  } | null>(null);

  // Order payment quick edit
  const [payingOrder, setPayingOrder] = useState<Order | null>(null);
  const [payAmountInput, setPayAmountInput] = useState('');
  const [payMethodInput, setPayMethodInput] = useState<PaymentMethod>('bit');
  const [payNotesInput, setPayNotesInput] = useState('');

  // Recurring / Fixed expense add
  const [newFixedTitle, setNewFixedTitle] = useState('');
  const [newFixedAmount, setNewFixedAmount] = useState('');

  // Other expense add/edit
  const [showAddExpenseForm, setShowAddExpenseForm] = useState(false);
  const [editingExpenseTarget, setEditingExpenseTarget] = useState<
    { source: 'oneTime'; id: string } | { source: 'tx'; id: number } | null
  >(null);
  const [expName, setExpName] = useState('');
  const [expCategory, setExpCategory] = useState('תפעול דוכן');
  const [expAmount, setExpAmount] = useState('');
  const [expNotes, setExpNotes] = useState('');

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 2600);
  };

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [ordRes, prodRes, usrRes, txRes] = await Promise.all([
        apiFetch<{ orders: Order[] }>('/api/orders'),
        apiFetch<{ products: AdminProduct[] }>('/api/products'),
        apiFetch<{ users: User[] }>('/api/users').catch(() => ({ users: [] as User[] })),
        apiFetch<{ transactions: Transaction[] }>('/api/finance/transactions').catch(() => ({
          transactions: [] as Transaction[],
        })),
      ]);
      setOrders(ordRes.orders || []);
      setProducts(prodRes.products || []);
      setUsers(usrRes.users || []);
      setTransactions(txRes.transactions || []);
      const freshOps = loadFridayOps(fridayDate) as OpsWithEntries;
      const freshReg = loadFridayCashRegister(fridayDate);
      setOps(freshOps);
      setRegister(freshReg);
      setRecurringExpenses(loadRecurringWeeklyExpenses());
      const pouchBillsTotal = computeCountsTotal(
        freshReg.closingCounts || {},
        freshReg.coinPouchSlots
      );
      const outsideDiff =
        freshReg.closingManualTotal !== null
          ? round2(Math.max(0, freshReg.closingManualTotal - pouchBillsTotal))
          : 0;
      setExtraCashInput(outsideDiff > 0 ? String(outsideDiff) : '');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת נתוני פירוט');
    } finally {
      setLoading(false);
    }
  }, [fridayDate]);

  useEffect(() => {
    if (open) {
      setSubView(null);
      setPayingOrder(null);
      setAssigningEntry(null);
      setShowAddExpenseForm(false);
      setEditingExpenseTarget(null);
      void loadAll();
    }
  }, [open, track, fridayDate, loadAll]);

  const notifySync = async (msg: string) => {
    await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
    await loadAll();
    await onDataChanged?.();
    showToast(msg);
  };

  // --- מקור אמת יחיד: חישוב מלא דרך computeFridayPnL ---
  const computed = useMemo(() => {
    const activeRecurringTotal = round2(
      recurringExpenses
        .filter((e) => e.isActive)
        .reduce((s, e) => {
          const ov = ops.recurringExpenseOverrides?.[e.id];
          const hasOv = ov !== undefined && ov !== null && !Number.isNaN(Number(ov));
          return s + (hasOv ? Number(ov) : Number(e.amount) || 0);
        }, 0)
    );
    const oneTimeTotal = round2(
      (ops.oneTimeExpenses || []).reduce((s, e) => s + (Number(e.amount) || 0), 0)
    );

    const wasteByProduct: Record<number, number> = {};
    const wasteRows: Array<{
      product: AdminProduct;
      leftover: number;
      wastePct: number;
      wasteUnits: number;
      wasteCost: number;
    }> = [];
    for (const p of products) {
      const leftover = Math.max(0, Number(ops.leftoverQty?.[p.id]) || 0);
      if (leftover <= 0) continue;
      const wastePct = getDefaultWastePercentage(p.name);
      const wasteUnits = round2(leftover * (wastePct / 100));
      const wasteCost = round2(wasteUnits * (Number(p.cost_price) || 0));
      if (wasteUnits > 0) wasteByProduct[p.id] = wasteUnits;
      wasteRows.push({ product: p, leftover, wastePct, wasteUnits, wasteCost });
    }

    const inventoryEnteredByProduct: Record<number, number> = {};
    for (const [pidStr, qty] of Object.entries(ops.supplierOrderedQty || {})) {
      const n = Math.max(0, Number(qty) || 0);
      if (n > 0) inventoryEnteredByProduct[Number(pidStr)] = n;
    }

    const digitalBit = round2(Number(ops.digitalBit) || 0);
    const digitalPaybox = round2(Number(ops.digitalPaybox) || 0);
    const digitalTransfer = round2(Number(ops.digitalTransfer) || 0);
    const digitalOther = round2(Number(ops.digitalOther) || 0);
    const walkInDigital = round2(digitalBit + digitalPaybox + digitalTransfer + digitalOther);
    const otherDigitalTotal = round2(digitalPaybox + digitalTransfer + digitalOther);

    const pnl = computeFridayPnL({
      fridayDate,
      orders,
      products,
      users,
      transactions,
      registerNetCash: round2(register.netCashRevenue),
      walkInDigital,
      inventoryEnteredByProduct,
      leftoverByProduct: ops.leftoverQty || {},
      wasteByProduct,
      // מקור אמת יחיד: אפס נוסחאות "קבועות שבועיות" באוויר — רק תנועות אמיתיות מהכרטסת
      fixedExpenses: 0,
      oneTimeExpenses: 0,
    });

    const monthOverhead = computeMonthOverheadInsight({
      fridayDate,
      transactions,
      fridayOperatingProfit: pnl.netProfit,
    });

    const weekOrders = orders.filter((o) => {
      const eff = o.friday_date || (o.delivery_date ? resolveAccountingFriday(o.delivery_date) : '');
      return (
        eff === fridayDate &&
        o.status !== 'cancelled' &&
        o.status !== 'deleted_by_vendor' &&
        o.status !== 'awaiting_approval'
      );
    });

    // הקצאת תשלומים לכל הזמנה דרך computeUserLedger + computeOrderFinancials
    const paidByOrder: Record<number, number> = {};
    const ownerIds = new Set<number>();
    for (const o of weekOrders) {
      const owner = o.payer_id != null ? Number(o.payer_id) : o.user_id != null ? Number(o.user_id) : null;
      if (owner) ownerIds.add(owner);
    }
    for (const uid of ownerIds) {
      const ledger = computeUserLedger({
        userId: uid,
        users,
        orders,
        products,
        transactions,
      });
      for (const [oid, amt] of Object.entries(ledger.paidByOrderId)) {
        paidByOrder[Number(oid)] = amt;
      }
    }

    const userById = new Map(users.map((u) => [Number(u.id), u]));
    const isWholesaleOrder = (o: Order): boolean => {
      if (o.order_type === 'supplier') return true;
      if (o.payer_id != null) return true;
      const u = o.user_id != null ? userById.get(Number(o.user_id)) : undefined;
      if (!u) return false;
      return u.role === 'supplier' || u.customer_type === 'supplier' || u.default_pricing_mode === 'cost';
    };

    const weekOrderDetails = weekOrders.map((o) => {
      const fin = computeOrderFinancials({
        order: o,
        products,
        transactions,
        paidOverride: paidByOrder[o.id],
      });
      return { order: o, fin, segment: isWholesaleOrder(o) ? ('wholesale' as const) : ('private' as const) };
    });

    // פירוט מוצר-מוצר של עלות סחורה (תואם 100% ל-pnl.cogsSource)
    const cogsRows: Array<{ product: AdminProduct; qty: number; unitCost: number; lineTotal: number }> = [];
    if (pnl.cogsSource === 'inventory') {
      for (const p of products) {
        const entered = Math.max(0, Number(inventoryEnteredByProduct[p.id]) || 0);
        if (entered <= 0) continue;
        const leftover = Math.max(0, Number(ops.leftoverQty?.[p.id]) || 0);
        const waste = Math.max(0, Number(wasteByProduct[p.id]) || 0);
        const soldUnits = Math.max(0, entered - leftover - waste);
        if (soldUnits <= 0) continue;
        const unitCost = round2(Number(p.cost_price) || 0);
        cogsRows.push({
          product: p,
          qty: round2(soldUnits),
          unitCost,
          lineTotal: round2(soldUnits * unitCost),
        });
      }
    } else {
      const qtyByProd = new Map<number, number>();
      for (const o of weekOrders) {
        for (const it of o.items || []) {
          qtyByProd.set(it.product_id, (qtyByProd.get(it.product_id) || 0) + (Number(it.quantity) || 0));
        }
      }
      for (const p of products) {
        const qty = qtyByProd.get(p.id) || 0;
        if (qty <= 0) continue;
        const unitCost = round2(Number(p.cost_price) || 0);
        cogsRows.push({ product: p, qty, unitCost, lineTotal: round2(qty * unitCost) });
      }
    }

    const fridayExpenseTxs = transactions.filter(
      (t) =>
        t.type === 'expense' &&
        !isBakeryPaymentTransaction(t) &&
        resolveExpenseScope(t) === 'friday_direct' &&
        (t.friday_date || t.date) === fridayDate
    );

    const totalExpenses = pnl.totalExpenses;
    const directOperatingTotal = pnl.directOperatingTxExpenses;

    return {
      pnl,
      monthOverhead,
      digitalBit,
      digitalPaybox,
      digitalTransfer,
      digitalOther,
      otherDigitalTotal,
      weekOrderDetails,
      cogsRows,
      wasteRows,
      fridayExpenseTxs,
      totalExpenses,
      directOperatingTotal,
    };
  }, [fridayDate, orders, products, users, transactions, ops, register, recurringExpenses]);

  // --- פעולות עריכה ---
  const handleSaveOutsidePouchCash = async () => {
    setSaving(true);
    try {
      const pouchBillsTotal = computeCountsTotal(
        register.closingCounts || {},
        register.coinPouchSlots
      );
      const extraVal = round2(Math.max(0, Number(extraCashInput) || 0));
      const nextReg = saveFridayCashRegister({
        ...register,
        closingManualTotal: extraVal > 0 ? round2(pouchBillsTotal + extraVal) : null,
      });
      setRegister(nextReg);
      await notifySync('✓ סכום המזומן מחוץ לפאוץ׳ עודכן וסונכרן');
    } finally {
      setSaving(false);
    }
  };

  const getDigitalEntries = (field: DigitalField): DigitalEntry[] => {
    const raw = ops.digitalEntries?.[field];
    if (Array.isArray(raw) && raw.length > 0) return raw;
    const total = round2(Number(ops[field]) || 0);
    if (total > 0) {
      return [{ id: `legacy-${field}`, label: `${DIGITAL_FIELD_LABELS[field].label} (סה״כ)`, amount: total }];
    }
    return [];
  };

  const saveDigitalEntries = async (field: DigitalField, nextEntries: DigitalEntry[], msg: string) => {
    setSaving(true);
    try {
      const sum = round2(nextEntries.reduce((s, e) => s + (Number(e.amount) || 0), 0));
      const nextOps: OpsWithEntries = {
        ...ops,
        [field]: sum,
        digitalEntries: { ...(ops.digitalEntries || {}), [field]: nextEntries },
      };
      setOps(saveFridayOps(nextOps) as OpsWithEntries);
      await notifySync(msg);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveDigitalEntryForm = async () => {
    const amt = round2(Math.max(0, Number(digAmount) || 0));
    if (amt <= 0) return;
    const label = digLabel.trim() || DIGITAL_FIELD_LABELS[digField].label;
    const current = getDigitalEntries(digField);
    const next = editingDigId
      ? current.map((e) => (e.id === editingDigId ? { ...e, label, amount: amt } : e))
      : [...current, { id: `dig-${Date.now()}`, label, amount: amt }];
    setDigLabel('');
    setDigAmount('');
    setEditingDigId(null);
    await saveDigitalEntries(digField, next, '✓ התקבול הדיגיטלי נשמר וסונכרן');
  };

  const handleAssignDigitalToOrder = async () => {
    if (!assigningEntry || !assigningEntry.orderId) return;
    const targetOrder = orders.find((o) => Number(o.id) === Number(assigningEntry.orderId));
    if (!targetOrder) return;
    setSaving(true);
    try {
      const ownerId = targetOrder.payer_id ?? targetOrder.user_id ?? undefined;
      await apiFetch('/api/finance/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'income',
          category: 'תשלום הזמנה',
          amount: assigningEntry.entry.amount,
          date: fridayDate,
          friday_date: fridayDate,
          payment_method: DIGITAL_FIELD_LABELS[assigningEntry.field].method,
          user_id: ownerId,
          order_id: targetOrder.id,
          notes: `שויך מ${DIGITAL_FIELD_LABELS[assigningEntry.field].label}: ${assigningEntry.entry.label}`,
        }),
      });
      // הסר מרשימת תקבולי הדוכן החופשי כדי למנוע ספירה כפולה!
      const remaining = getDigitalEntries(assigningEntry.field).filter(
        (e) => e.id !== assigningEntry.entry.id
      );
      const sum = round2(remaining.reduce((s, e) => s + (Number(e.amount) || 0), 0));
      const nextOps: OpsWithEntries = {
        ...ops,
        [assigningEntry.field]: sum,
        digitalEntries: { ...(ops.digitalEntries || {}), [assigningEntry.field]: remaining },
      };
      setOps(saveFridayOps(nextOps) as OpsWithEntries);
      setAssigningEntry(null);
      await notifySync(`✓ שויך להזמנה #${targetOrder.id} ללא כפילות`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשיוך להזמנה');
    } finally {
      setSaving(false);
    }
  };

  const handleRecordOrderPayment = async () => {
    if (!payingOrder) return;
    const amt = round2(Math.max(0, Number(payAmountInput) || 0));
    if (amt <= 0) return;
    setSaving(true);
    try {
      const ownerId = payingOrder.payer_id ?? payingOrder.user_id ?? undefined;
      await apiFetch('/api/finance/transactions', {
        method: 'POST',
        body: JSON.stringify({
          type: 'income',
          category: 'תשלום הזמנה',
          amount: amt,
          date: fridayDate,
          friday_date: fridayDate,
          payment_method: payMethodInput,
          user_id: ownerId,
          order_id: payingOrder.id,
          notes: payNotesInput.trim() || `תשלום להזמנה #${payingOrder.id}`,
        }),
      });
      setPayingOrder(null);
      setPayAmountInput('');
      setPayNotesInput('');
      await notifySync(`✓ תועד תשלום ${formatILS(amt)} להזמנה #${payingOrder.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בתיעוד תשלום');
    } finally {
      setSaving(false);
    }
  };

  const handleUpdateWasteLeftover = async (productId: number, nextLeftover: number) => {
    const safe = Math.max(0, Math.round(nextLeftover));
    const nextOps = saveFridayOps({
      ...ops,
      leftoverQty: { ...(ops.leftoverQty || {}), [productId]: safe },
    }) as OpsWithEntries;
    setOps(nextOps);
    await notifySync('✓ כמות הפחת עודכנה וסונכרנה');
  };

  const handleToggleFixedExpense = async (id: string) => {
    const next = recurringExpenses.map((e) => (e.id === id ? { ...e, isActive: !e.isActive } : e));
    saveRecurringWeeklyExpenses(next);
    setRecurringExpenses(next);
    await notifySync('✓ הוצאה קבועה עודכנה');
  };

  const handleOverrideFixedExpense = async (id: string, amountVal: number) => {
    const safe = round2(Math.max(0, amountVal));
    const nextOps = saveFridayOps({
      ...ops,
      recurringExpenseOverrides: { ...(ops.recurringExpenseOverrides || {}), [id]: safe },
    }) as OpsWithEntries;
    setOps(nextOps);
    await notifySync('✓ סכום ההוצאה לשישי זה עודכן');
  };

  const handleAddFixedExpense = async () => {
    const title = newFixedTitle.trim();
    const amt = round2(Math.max(0, Number(newFixedAmount) || 0));
    if (!title || amt <= 0) return;
    const next: RecurringWeeklyExpense[] = [
      ...recurringExpenses,
      { id: `rec-${Date.now()}`, title, amount: amt, isRecurring: true, isActive: true },
    ];
    saveRecurringWeeklyExpenses(next);
    setRecurringExpenses(next);
    setNewFixedTitle('');
    setNewFixedAmount('');
    await notifySync(`✓ הוצאה קבועה "${title}" נוספה`);
  };

  const handleDeleteFixedExpense = async (id: string) => {
    const next = recurringExpenses.filter((e) => e.id !== id);
    saveRecurringWeeklyExpenses(next);
    setRecurringExpenses(next);
    await notifySync('✓ הוצאה קבועה נמחקה');
  };

  const handleSaveOtherExpense = async () => {
    const title = expName.trim();
    const amt = round2(Math.max(0, Number(expAmount) || 0));
    if (!title || amt <= 0) return;
    setSaving(true);
    try {
      if (editingExpenseTarget?.source === 'oneTime') {
        const nextList = (ops.oneTimeExpenses || []).map((e) =>
          e.id === editingExpenseTarget.id ? { ...e, title, amount: amt } : e
        );
        setOps(saveFridayOps({ ...ops, oneTimeExpenses: nextList }) as OpsWithEntries);
      } else if (editingExpenseTarget?.source === 'tx') {
        await apiFetch(`/api/transactions/${editingExpenseTarget.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            category: expCategory.trim() || title,
            amount: amt,
            notes: expNotes.trim() || title,
          }),
        });
      } else {
        // הוספת הוצאה ישירה חדשה ישירות לכרטסת ההוצאות (מקור אמת יחיד)
        await apiFetch('/api/finance/transactions', {
          method: 'POST',
          body: JSON.stringify({
            date: fridayDate,
            friday_date: fridayDate,
            type: 'expense',
            category: title,
            payment_method: 'cash',
            amount: amt,
            notes: expNotes.trim() || expCategory.trim() || '',
            expense_scope: 'friday_direct',
            is_paid: true,
          }),
        });
      }
      setShowAddExpenseForm(false);
      setEditingExpenseTarget(null);
      setExpName('');
      setExpAmount('');
      setExpNotes('');
      await notifySync('✓ ההוצאה נשמרה וסונכרנה');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת הוצאה');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteOneTimeExpense = async (id: string) => {
    const nextList = (ops.oneTimeExpenses || []).filter((e) => e.id !== id);
    setOps(saveFridayOps({ ...ops, oneTimeExpenses: nextList }) as OpsWithEntries);
    await notifySync('✓ ההוצאה נמחקה וסונכרנה');
  };

  const handleDeleteExpenseTx = async (txId: number) => {
    setSaving(true);
    try {
      await apiFetch(`/api/transactions/${txId}`, { method: 'DELETE' });
      await notifySync('✓ תנועת ההוצאה נמחקה וסונכרנה');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה במחיקת תנועה');
    } finally {
      setSaving(false);
    }
  };

  const subViewTitle: Record<Exclude<SubView, null>, string> = {
    cash: 'מזומן נטו דוכן',
    bit: 'ביט דוכן חופשי (נטו)',
    other_digital: 'פייבוקס / העברה / אחר',
    preorder_receipts: 'תקבולים מהזמנות מראש',
    bakery_cogs: 'רכש מאפייה (עלות סחורה)',
    waste: 'פחת (עלות סחורה)',
    fixed_expenses: 'הוצאות קבועות ותפעוליות',
    other_expenses: 'הוצאות נוספות / אחרות',
  };

  const mainTitle = track === 'revenue' ? 'פירוט תקבולים (פדיון)' : 'פירוט הוצאות';
  const headerSubtitle = `תקופה: ${formatFridayLabel(fridayDate)}`;

  const pouchBillsTotal = computeCountsTotal(register.closingCounts || {}, register.coinPouchSlots);
  const outsidePouchAmount =
    register.closingManualTotal !== null
      ? round2(Math.max(0, register.closingManualTotal - pouchBillsTotal))
      : 0;

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={subView ? subViewTitle[subView] : mainTitle}
      subtitle={headerSubtitle}
      maxWidthClass="md:max-w-2xl"
    >
      <div dir="rtl" className="space-y-3 text-xs">
        {/* תגית תאריך שישי פעיל (ירושת תאריך אוטומטית) + כפתור הצג הכל */}
        {!subView && (
          <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-between gap-2">
            <span className="font-extrabold text-amber-950">
              📅 שישי{' '}
              {fridayDate.length >= 10
                ? `${fridayDate.slice(8, 10)}/${fridayDate.slice(5, 7)}/${fridayDate.slice(0, 4)}`
                : fridayDate}
            </span>
            {track === 'expenses' && onShowAllExpenses && (
              <button
                type="button"
                onClick={onShowAllExpenses}
                className="px-2.5 py-1 rounded-lg bg-white hover:bg-amber-100 border border-amber-300 text-amber-900 font-extrabold text-[11px]"
              >
                הצג הכל
              </button>
            )}
          </div>
        )}

        {/* Breadcrumb + כפתור חזרה ברמה 2 */}
        {subView && (
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#E8D5BE]">
            <button
              type="button"
              onClick={() => {
                setSubView(null);
                setPayingOrder(null);
                setAssigningEntry(null);
                setShowAddExpenseForm(false);
                setEditingExpenseTarget(null);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] font-extrabold text-slate-800"
            >
              <ChevronRight className="w-4 h-4 text-[#C85A17]" />
              <span>חזרה ל{mainTitle}</span>
            </button>
            <span className="text-[11px] font-bold text-slate-500">
              {mainTitle} › {subViewTitle[subView]}
            </span>
          </div>
        )}

        {toast && (
          <div className="px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 font-extrabold">
            {toast}
          </div>
        )}
        {error && (
          <div className="px-3 py-2 rounded-xl bg-red-50 border border-red-200 text-red-800 font-bold">
            {error}
          </div>
        )}

        {loading && !orders.length ? (
          <div className="py-8 text-center text-slate-400 font-bold">טוען נתונים...</div>
        ) : !subView ? (
          /* ===================== רמה 1 ===================== */
          track === 'revenue' ? (
            <div className="space-y-2.5 tabular-nums">
              <div className="rounded-2xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 flex items-center justify-between">
                <span className="font-extrabold text-emerald-950">סה״כ הכנסות השישי</span>
                <span className="text-base font-black text-emerald-800">
                  {formatILS(computed.pnl.totalRevenue)}
                </span>
              </div>

              {/* 1. הזמנות לקוחות פרטיים */}
              <button
                type="button"
                onClick={() => {
                  setOrderSegmentFilter('private');
                  setSubView('preorder_receipts');
                }}
                className="w-full text-right px-3.5 py-3 rounded-2xl bg-white hover:bg-[#FFFBF5] border border-[#E8D5BE] flex items-center justify-between gap-2 transition-colors"
              >
                <div className="min-w-0">
                  <div className="font-extrabold text-sm text-slate-900">
                    1. הזמנות לקוחות פרטיים (שסופקו בשישי זה)
                  </div>
                  <div className="text-[11px] text-slate-600 mt-1 flex items-center gap-2 flex-wrap">
                    <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 font-bold">
                      שולם: {formatILS(computed.pnl.privateOrdersPaid)}
                    </span>
                    <span className="text-slate-300">|</span>
                    <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-900 font-bold">
                      לגבייה: {formatILS(computed.pnl.privateOrdersOpen)}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="font-black text-sm text-emerald-700">
                    {formatILS(computed.pnl.privateOrdersRevenue)}
                  </span>
                  <ChevronLeft className="w-4 h-4 text-slate-400" />
                </div>
              </button>

              {/* 2. קונים מזדמנים (דוכן חופשי) */}
              <div className="rounded-2xl bg-white border border-[#E8D5BE] p-3.5 space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-extrabold text-sm text-slate-900">
                      2. קונים מזדמנים (דוכן חופשי)
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      סגירת דוכן: {formatILS(computed.pnl.walkInGrossRevenue)}
                      {computed.pnl.includedInClosingOffset > 0 && (
                        <span className="text-amber-800 font-bold">
                          {' '}− קיזוז הזמנות שנספרו בקופה: {formatILS(computed.pnl.includedInClosingOffset)}
                        </span>
                      )}
                    </div>
                  </div>
                  <span className="font-black text-sm text-emerald-700 shrink-0">
                    {formatILS(computed.pnl.walkInNetRevenue)}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-1.5 pt-1 border-t border-[#F3EAE0]">
                  <button
                    type="button"
                    onClick={() => setSubView('cash')}
                    className="px-2 py-1.5 rounded-xl bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] text-right"
                  >
                    <div className="text-[10px] font-bold text-slate-500">מזומן דוכן</div>
                    <div className="font-extrabold text-slate-900">{formatILS(register.netCashRevenue)}</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDigField('digitalBit');
                      setSubView('bit');
                    }}
                    className="px-2 py-1.5 rounded-xl bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] text-right"
                  >
                    <div className="text-[10px] font-bold text-slate-500">ביט דוכן</div>
                    <div className="font-extrabold text-slate-900">{formatILS(computed.digitalBit)}</div>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDigField('digitalPaybox');
                      setSubView('other_digital');
                    }}
                    className="px-2 py-1.5 rounded-xl bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] text-right"
                  >
                    <div className="text-[10px] font-bold text-slate-500">פייבוקס/העברה</div>
                    <div className="font-extrabold text-slate-900">{formatILS(computed.otherDigitalTotal)}</div>
                  </button>
                </div>
              </div>

              {/* 3. סיטונאים ומשלמים מרוכזים */}
              <button
                type="button"
                onClick={() => {
                  setOrderSegmentFilter('wholesale');
                  setSubView('preorder_receipts');
                }}
                className="w-full text-right px-3.5 py-3 rounded-2xl bg-white hover:bg-[#FFFBF5] border border-[#E8D5BE] flex items-center justify-between gap-2 transition-colors"
              >
                <div className="min-w-0">
                  <div className="font-extrabold text-sm text-slate-900">
                    3. סיטונאים ומשלמים מרוכזים
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    שווי הזמנות שסופקו בשישי זה בלבד · ללא מקדמות/העברות מרוכזות
                  </div>
                </div>
                <div className="flex items-center gap-1.5 shrink-0">
                  <span className="font-black text-sm text-emerald-700">
                    {formatILS(computed.pnl.wholesaleOrdersRevenue)}
                  </span>
                  <ChevronLeft className="w-4 h-4 text-slate-400" />
                </div>
              </button>

              <div className="px-3 py-2 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-600">
                גביית חובות משבועות קודמים ומקדמות/יתרות זכות בכרטסת אינן נכללות בהכנסות השישי (מופיעות בכרטסת ובתזרים בלבד).
              </div>

              <div className="rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] px-3.5 py-2 flex items-center justify-between text-xs font-extrabold">
                <span className="text-slate-700">רווח נקי לשישי (הכנסות − הוצאות)</span>
                <span className={computed.pnl.netProfit >= 0 ? 'text-emerald-800' : 'text-red-700'}>
                  {formatILS(computed.pnl.netProfit)}
                </span>
              </div>
            </div>
          ) : (
            <div className="space-y-2.5 tabular-nums">
              <div className="rounded-2xl bg-red-50 border border-red-200 px-3.5 py-2.5 flex items-center justify-between gap-2">
                <span className="font-extrabold text-red-950">סה״כ הוצאות השישי</span>
                <div className="flex items-center gap-2">
                  <span className="text-base font-black text-red-700">
                    -{formatILS(computed.totalExpenses)}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setSubView('other_expenses');
                      setShowAddExpenseForm(true);
                      setEditingExpenseTarget(null);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white text-[11px] font-extrabold"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    <span>+ תעד הוצאה חדשה</span>
                  </button>
                </div>
              </div>

              {/* 1. עלות משיכת מאפייה של שישי זה */}
              <div className="rounded-2xl bg-white border border-[#E8D5BE] p-3.5 space-y-2">
                <button
                  type="button"
                  onClick={() => setSubView('bakery_cogs')}
                  className="w-full text-right flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="font-extrabold text-sm text-slate-900">
                      1. עלות משיכת מאפייה של שישי זה
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5">
                      {computed.cogsRows.length} מוצרים · לפי משיכת השישי ({computed.pnl.cogsSource === 'inventory' ? 'מלאי נכנס' : 'הזמנות השישי'}) ולא לפי מועד התשלום
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="font-black text-sm text-red-700">
                      -{formatILS(computed.pnl.bakeryPickupCost)}
                    </span>
                    <ChevronLeft className="w-4 h-4 text-slate-400" />
                  </div>
                </button>
                {computed.pnl.wasteCogs > 0 && (
                  <div className="pt-1.5 border-t border-[#F3EAE0] flex items-center justify-between text-[11px]">
                    <span className="text-slate-600">
                      מתוכם סחורה שנמכרה: <strong>{formatILS(computed.pnl.soldCogs)}</strong> · פחת: <strong>{formatILS(computed.pnl.wasteCogs)}</strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => setSubView('waste')}
                      className="text-[#C85A17] font-extrabold hover:underline"
                    >
                      פירוט פחת ‹
                    </button>
                  </div>
                )}
              </div>

              {/* 2. הוצאות תפעול ישירות של שישי זה (פירוט שורה-אחר-שורה מהכרטסת) */}
              <div className="rounded-2xl bg-white border border-[#E8D5BE] p-3.5 space-y-2.5">
                <button
                  type="button"
                  onClick={() => setSubView('other_expenses')}
                  className="w-full text-right flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="font-extrabold text-sm text-slate-900">
                      2. הוצאות תפעול ישירות של שישי זה (מהכרטסת)
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-2 flex-wrap">
                      <span>עובד, דלק, תפעול שישי ({computed.fridayExpenseTxs.length} תנועות)</span>
                      <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-800 font-bold">
                        שולם בפועל: {formatILS(computed.pnl.directOperatingPaid)}
                      </span>
                      <span className="px-1.5 py-0.5 rounded bg-orange-50 text-orange-800 font-bold">
                        חובה פתוחה: {formatILS(computed.pnl.directOperatingUnpaid)}
                      </span>
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <span className="font-black text-sm text-red-700">
                      -{formatILS(computed.directOperatingTotal)}
                    </span>
                    <ChevronLeft className="w-4 h-4 text-slate-400" />
                  </div>
                </button>

                {computed.fridayExpenseTxs.length === 0 ? (
                  <div className="pt-2 border-t border-[#F3EAE0] text-[11px] text-slate-400 font-semibold text-center">
                    אין הוצאות תפעול ישירות מתועדות בכרטסת לשישי זה.
                  </div>
                ) : (
                  <div className="pt-2 border-t border-[#F3EAE0] space-y-1.5">
                    {computed.fridayExpenseTxs.map((tx) => {
                      const isRec = Boolean(tx.recurring_expense_template_id || tx.recurring_key);
                      const isPaid = tx.status !== 'unpaid' && tx.is_paid !== false;
                      const timeTag =
                        tx.occurred_at && tx.occurred_at.length >= 16
                          ? tx.occurred_at.slice(11, 16)
                          : '';
                      return (
                        <div
                          key={tx.id}
                          className="px-2.5 py-1.5 rounded-xl bg-[#FDFBF7] border border-[#F1E6D8] flex items-center justify-between gap-2 text-[11px]"
                        >
                          <div className="min-w-0 flex-1 flex items-center gap-1.5 flex-wrap">
                            <span className="font-extrabold text-slate-900 truncate">
                              {tx.category || 'הוצאה'}
                            </span>
                            {timeTag && (
                              <span className="text-[10px] text-slate-400 tabular-nums" dir="ltr">
                                {timeTag}
                              </span>
                            )}
                            {tx.notes && !tx.notes.includes('הוצאה מתחדשת אוטומטית') && (
                              <span className="text-[10px] text-slate-500 truncate">· {tx.notes}</span>
                            )}
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold ${
                                isRec
                                  ? 'bg-purple-100 text-purple-900'
                                  : 'bg-amber-50 text-amber-900 border border-amber-200'
                              }`}
                            >
                              {isRec ? '🔄 קבועה' : 'ישירה'}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${
                                isPaid
                                  ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                  : 'bg-orange-50 text-orange-800 border border-orange-200'
                              }`}
                            >
                              {isPaid ? 'שולם ✓' : 'חובה (לא שולם)'}
                            </span>
                          </div>
                          <span className="font-extrabold text-red-700 shrink-0 tabular-nums">
                            -{formatILS(tx.amount)}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] px-3.5 py-2 flex items-center justify-between text-xs font-extrabold">
                <span className="text-slate-700">רווח תפעולי לשישי (הכנסות − הוצאות ישירות)</span>
                <span className={computed.pnl.netProfit >= 0 ? 'text-emerald-800' : 'text-red-700'}>
                  {formatILS(computed.pnl.netProfit)}
                </span>
              </div>

              {/* שורה נפתחת אינפורמטיבית להוצאות כלליות/תקופתיות החודש (סגורה כברירת מחדל) */}
              {computed.monthOverhead.monthTotal > 0 && (
                <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => setOverheadExpanded((v) => !v)}
                    className="w-full px-3 py-2 flex items-center justify-between gap-2 text-[11px] font-extrabold text-indigo-950 hover:bg-indigo-50/80 transition-colors"
                  >
                    <span>
                      ⓘ הוצאות כלליות החודש: {formatILS(computed.monthOverhead.monthTotal)} {overheadExpanded ? '▴' : '▾'}
                    </span>
                    <span className="text-[10px] text-indigo-700">
                      {overheadExpanded ? 'סגור' : 'לתובנה ופירוט'}
                    </span>
                  </button>
                  {overheadExpanded && (
                    <div className="px-3 pb-3 pt-1.5 border-t border-indigo-200/70 space-y-2 text-[11px] text-slate-700">
                      <div className="p-2 rounded-lg bg-white border border-indigo-100 space-y-1 font-bold">
                        <div>
                          {formatILS(computed.monthOverhead.monthTotal)} בחודש ÷ {computed.monthOverhead.fridaysInMonth} ימי שישי ={' '}
                          <strong className="text-indigo-900">{formatILS(computed.monthOverhead.perFridayShare)} לשישי</strong> → נטו מוערך לשישי:{' '}
                          <strong className={computed.monthOverhead.estimatedFridayNetAfterOverhead >= 0 ? 'text-emerald-700' : 'text-red-600'}>
                            {formatILS(computed.monthOverhead.estimatedFridayNetAfterOverhead)}
                          </strong>
                        </div>
                        {computed.monthOverhead.hasLargeExpense && (
                          <div className="text-[10px] text-slate-600">
                            בפריסה ל-3 חודשים: <strong>{formatILS(computed.monthOverhead.spread3Months)}</strong> לחודש | לחצי שנה:{' '}
                            <strong>{formatILS(computed.monthOverhead.spread6Months)}</strong> לחודש
                          </div>
                        )}
                      </div>
                      <div className="space-y-1 max-h-36 overflow-y-auto">
                        {computed.monthOverhead.transactions.map((tx) => (
                          <div key={tx.id} className="flex items-center justify-between gap-2 bg-white/80 px-2 py-1 rounded-lg border border-indigo-100">
                            <span className="truncate font-bold text-slate-800">
                              {tx.recurring_expense_template_id ? '🔄 ' : ''}{tx.category}
                              <span className="text-[10px] text-slate-400 font-normal"> · {tx.date}</span>
                            </span>
                            <span className="font-extrabold text-red-700 shrink-0">{formatILS(tx.amount)}</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        ) : subView === 'cash' ? (
          /* ===================== רמה 2: מזומן נטו דוכן ===================== */
          <div className="space-y-3 tabular-nums">
            <div className="rounded-2xl border border-[#E8D5BE] bg-[#FAF6F0] divide-y divide-[#E8D5BE]">
              <div className="px-3.5 py-2.5 flex justify-between">
                <span className="text-slate-600 font-bold">פתיחת קופה (יתרת התחלה)</span>
                <span className="font-extrabold text-slate-900">{formatILS(register.openingTotal)}</span>
              </div>
              <div className="px-3.5 py-2.5 flex justify-between">
                <span className="text-slate-600 font-bold">ספירת סגירה (פאוץ׳ + שטרות)</span>
                <span className="font-extrabold text-slate-900">{formatILS(pouchBillsTotal)}</span>
              </div>
              <div className="px-3.5 py-2.5 flex justify-between">
                <span className="text-slate-600 font-bold">מזומן מחוץ לפאוץ׳</span>
                <span className="font-extrabold text-amber-800">{formatILS(outsidePouchAmount)}</span>
              </div>
              <div className="px-3.5 py-2.5 flex justify-between bg-emerald-50/70">
                <span className="font-extrabold text-emerald-950">מזומן נטו דוכן</span>
                <span className="font-black text-sm text-emerald-800">
                  {formatILS(register.netCashRevenue)}
                </span>
              </div>
            </div>

            <div className="rounded-2xl border border-[#E8D5BE] bg-white p-3 space-y-2">
              <div className="font-extrabold text-slate-800">עריכה ישירה של מזומן מחוץ לפאוץ׳ (₪)</div>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="1"
                  dir="ltr"
                  value={extraCashInput}
                  onChange={(e) => setExtraCashInput(e.target.value)}
                  placeholder="0"
                  className="flex-1 px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] font-extrabold text-center"
                />
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveOutsidePouchCash()}
                  className="px-4 py-2 rounded-xl bg-[#1E242B] hover:bg-slate-800 disabled:opacity-50 text-white font-extrabold"
                >
                  שמור ועדכן
                </button>
              </div>
            </div>

            {onNavigateStep && (
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => onNavigateStep(2)}
                  className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 font-extrabold inline-flex items-center gap-1"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>ערוך בשלב 2 (פתיחה)</span>
                </button>
                <button
                  type="button"
                  onClick={() => onNavigateStep(3)}
                  className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 font-extrabold inline-flex items-center gap-1"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>ערוך בשלב 3 (סגירה)</span>
                </button>
              </div>
            )}
          </div>
        ) : subView === 'bit' || subView === 'other_digital' ? (
          /* ===================== רמה 2: ביט / פייבוקס / העברה / אחר ===================== */
          <div className="space-y-3 tabular-nums">
            {subView === 'other_digital' && (
              <div className="grid grid-cols-3 gap-1.5">
                {(['digitalPaybox', 'digitalTransfer', 'digitalOther'] as DigitalField[]).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => {
                      setDigField(f);
                      setEditingDigId(null);
                    }}
                    className={`py-2 px-2 rounded-xl border font-extrabold text-[11px] ${
                      digField === f
                        ? 'bg-[#1E242B] text-white border-[#1E242B]'
                        : 'bg-white text-slate-700 border-[#E8D5BE]'
                    }`}
                  >
                    {DIGITAL_FIELD_LABELS[f].label}
                    <div className="text-[10px] opacity-80">{formatILS(Number(ops[f]) || 0)}</div>
                  </button>
                ))}
              </div>
            )}

            {/* רשימת שורות */}
            <div className="rounded-2xl border border-[#E8D5BE] bg-white divide-y divide-[#F1E6D8]">
              {getDigitalEntries(digField).length === 0 ? (
                <div className="p-4 text-center text-slate-400">אין עדיין שורות ב-{DIGITAL_FIELD_LABELS[digField].label}.</div>
              ) : (
                getDigitalEntries(digField).map((entry) => (
                  <div key={entry.id} className="px-3 py-2.5 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-bold text-slate-900 truncate">{entry.label}</div>
                      <div className="text-[11px] font-extrabold text-emerald-700">
                        {formatILS(entry.amount)}
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() =>
                          setAssigningEntry({ field: digField, entry, orderId: '' })
                        }
                        className="px-2 py-1 rounded-lg bg-indigo-50 border border-indigo-200 text-indigo-800 text-[10px] font-extrabold inline-flex items-center gap-1"
                        title="שייך להזמנה"
                      >
                        <Link2 className="w-3 h-3" />
                        <span>שייך להזמנה</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingDigId(entry.id);
                          setDigLabel(entry.label);
                          setDigAmount(String(entry.amount));
                        }}
                        className="p-1.5 rounded-lg border border-[#E8D5BE] text-slate-600 hover:bg-[#FAF6F0]"
                        title="ערוך"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const next = getDigitalEntries(digField).filter((e) => e.id !== entry.id);
                          void saveDigitalEntries(digField, next, '✓ השורה הוסרה');
                        }}
                        className="p-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50"
                        title="מחק"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {assigningEntry && (
              <div className="rounded-2xl border-2 border-indigo-300 bg-indigo-50 p-3 space-y-2">
                <div className="font-extrabold text-indigo-950">
                  שיוך {formatILS(assigningEntry.entry.amount)} ({assigningEntry.entry.label}) להזמנה:
                </div>
                <select
                  value={assigningEntry.orderId}
                  onChange={(e) =>
                    setAssigningEntry({ ...assigningEntry, orderId: e.target.value })
                  }
                  className="w-full px-3 py-2 rounded-xl border border-indigo-200 bg-white font-bold"
                >
                  <option value="">-- בחר הזמנה משישי זה --</option>
                  {computed.weekOrderDetails.map(({ order, fin }) => (
                    <option key={order.id} value={String(order.id)}>
                      #{order.id} {order.recipient_name} — לתשלום {formatILS(fin.openBalance)}
                    </option>
                  ))}
                </select>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!assigningEntry.orderId || saving}
                    onClick={() => void handleAssignDigitalToOrder()}
                    className="px-3 py-1.5 rounded-xl bg-indigo-700 text-white font-extrabold disabled:opacity-50"
                  >
                    אשר שיוך
                  </button>
                  <button
                    type="button"
                    onClick={() => setAssigningEntry(null)}
                    className="px-3 py-1.5 rounded-xl bg-white border border-indigo-200 text-slate-700 font-bold"
                  >
                    ביטול
                  </button>
                </div>
              </div>
            )}

            {/* טופס הוספה / עריכה */}
            <div className="rounded-2xl border border-[#E8D5BE] bg-[#FAF6F0] p-3 space-y-2">
              <div className="font-extrabold text-slate-800">
                {editingDigId ? 'עריכת שורה' : `+ הוסף תקבול ל-${DIGITAL_FIELD_LABELS[digField].label}`}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  value={digLabel}
                  onChange={(e) => setDigLabel(e.target.value)}
                  placeholder="תיאור / שם משלם"
                  className="sm:col-span-2 px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white font-bold"
                />
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step="0.5"
                  dir="ltr"
                  value={digAmount}
                  onChange={(e) => setDigAmount(e.target.value)}
                  placeholder="סכום (₪)"
                  className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white font-extrabold text-center"
                />
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={saving || Number(digAmount) <= 0}
                  onClick={() => void handleSaveDigitalEntryForm()}
                  className="px-4 py-2 rounded-xl bg-[#C85A17] hover:bg-[#b24d12] disabled:opacity-50 text-white font-extrabold inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{editingDigId ? 'שמור שינוי' : 'הוסף'}</span>
                </button>
                {editingDigId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingDigId(null);
                      setDigLabel('');
                      setDigAmount('');
                    }}
                    className="px-3 py-2 rounded-xl bg-white border border-[#E8D5BE] font-bold text-slate-600"
                  >
                    ביטול
                  </button>
                )}
              </div>
            </div>
          </div>
        ) : subView === 'preorder_receipts' ? (
          /* ===================== רמה 2: תקבולים מהזמנות מראש ===================== */
          <div className="space-y-2.5 tabular-nums">
            <div className="flex items-center gap-1.5">
              {(
                [
                  { key: 'all', label: 'הכל' },
                  { key: 'private', label: 'לקוחות פרטיים' },
                  { key: 'wholesale', label: 'סיטונאים ומרוכזים' },
                ] as const
              ).map((seg) => (
                <button
                  key={seg.key}
                  type="button"
                  onClick={() => setOrderSegmentFilter(seg.key)}
                  className={`px-2.5 py-1 rounded-xl text-[11px] font-extrabold border transition-colors ${
                    orderSegmentFilter === seg.key
                      ? 'bg-[#1E242B] text-white border-[#1E242B]'
                      : 'bg-white text-slate-700 border-[#E8D5BE] hover:bg-[#FAF6F0]'
                  }`}
                >
                  {seg.label}
                </button>
              ))}
            </div>
            <div className="rounded-2xl border border-[#E8D5BE] bg-white divide-y divide-[#F1E6D8] max-h-[50vh] overflow-y-auto">
              {computed.weekOrderDetails.filter(
                (item) => orderSegmentFilter === 'all' || item.segment === orderSegmentFilter
              ).length === 0 ? (
                <div className="p-4 text-center text-slate-400">אין הזמנות בקטגוריה זו לשישי זה.</div>
              ) : (
                computed.weekOrderDetails
                  .filter((item) => orderSegmentFilter === 'all' || item.segment === orderSegmentFilter)
                  .map(({ order, fin }) => (
                  <div
                    key={order.id}
                    className="px-3.5 py-2.5 flex items-center justify-between gap-2 hover:bg-[#FFFBF5]"
                  >
                    <div className="min-w-0">
                      <div className="font-extrabold text-slate-900 truncate">
                        #{order.id} {order.recipient_name}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        חיוב: {formatILS(fin.billedAmount)} · שולם:{' '}
                        <span className="text-emerald-700 font-bold">{formatILS(fin.paidAmount)}</span>
                        {fin.openBalance > 0 && (
                          <span className="text-red-600 font-bold">
                            {' '}· יתרה: {formatILS(fin.openBalance)}
                          </span>
                        )}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setPayingOrder(order);
                        setPayAmountInput(
                          fin.openBalance > 0 ? String(round2(fin.openBalance)) : ''
                        );
                        setPayMethodInput('bit');
                        setPayNotesInput('');
                      }}
                      className="px-2.5 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 hover:bg-emerald-100 text-emerald-900 text-[11px] font-extrabold shrink-0"
                    >
                      תעד תשלום
                    </button>
                  </div>
                ))
              )}
            </div>

            {payingOrder && (
              <div className="rounded-2xl border-2 border-emerald-300 bg-emerald-50/70 p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-extrabold text-emerald-950">
                    תשלום להזמנה #{payingOrder.id} ({payingOrder.recipient_name})
                  </span>
                  <button
                    type="button"
                    onClick={() => setPayingOrder(null)}
                    className="text-slate-500 p-1"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    step="0.5"
                    dir="ltr"
                    value={payAmountInput}
                    onChange={(e) => setPayAmountInput(e.target.value)}
                    placeholder="סכום (₪)"
                    className="px-3 py-2 rounded-xl border border-emerald-200 bg-white font-extrabold text-center"
                  />
                  <select
                    value={payMethodInput}
                    onChange={(e) => setPayMethodInput(e.target.value as PaymentMethod)}
                    className="px-3 py-2 rounded-xl border border-emerald-200 bg-white font-bold"
                  >
                    <option value="bit">ביט</option>
                    <option value="paybox">פייבוקס</option>
                    <option value="transfer">העברה בנקאית</option>
                    <option value="cash">מזומן</option>
                  </select>
                </div>
                <input
                  type="text"
                  value={payNotesInput}
                  onChange={(e) => setPayNotesInput(e.target.value)}
                  placeholder="הערה (אופציונלי)"
                  className="w-full px-3 py-2 rounded-xl border border-emerald-200 bg-white font-bold"
                />
                <button
                  type="button"
                  disabled={saving || Number(payAmountInput) <= 0}
                  onClick={() => void handleRecordOrderPayment()}
                  className="w-full py-2 rounded-xl bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white font-extrabold inline-flex items-center justify-center gap-1"
                >
                  <Check className="w-4 h-4" />
                  <span>שמור תשלום ועדכן כרטסת</span>
                </button>
              </div>
            )}
          </div>
        ) : subView === 'bakery_cogs' ? (
          /* ===================== רמה 2: רכש מאפייה (עלות סחורה) ===================== */
          <div className="space-y-3 tabular-nums">
            <div className="rounded-2xl border border-[#E8D5BE] bg-white divide-y divide-[#F1E6D8] max-h-[50vh] overflow-y-auto">
              {computed.cogsRows.length === 0 ? (
                <div className="p-4 text-center text-slate-400">אין נתוני עלות סחורה לשישי זה.</div>
              ) : (
                computed.cogsRows.map((r) => (
                  <div key={r.product.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-extrabold text-slate-900">{r.product.name}</div>
                      <div className="text-[11px] text-slate-500">
                        {r.qty} יח׳ × {formatILS(r.unitCost)}
                      </div>
                    </div>
                    <span className="font-black text-slate-900">{formatILS(r.lineTotal)}</span>
                  </div>
                ))
              )}
              <div className="px-3.5 py-2.5 bg-[#FAF6F0] flex items-center justify-between font-black">
                <span>סה״כ עלות סחורה</span>
                <span className="text-red-700">-{formatILS(computed.pnl.soldCogs)}</span>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              {onNavigateStep && (
                <button
                  type="button"
                  onClick={() => onNavigateStep(1)}
                  className="px-3 py-2 rounded-xl bg-[#1E242B] text-white font-extrabold inline-flex items-center gap-1"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>עבור לשלב 1 (הזמנה)</span>
                </button>
              )}
              {onOpenBakeryLedger && (
                <button
                  type="button"
                  onClick={onOpenBakeryLedger}
                  className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 font-extrabold inline-flex items-center gap-1"
                >
                  <span>🥖 פתח כרטסת מאפייה</span>
                </button>
              )}
            </div>
          </div>
        ) : subView === 'waste' ? (
          /* ===================== רמה 2: פחת ===================== */
          <div className="space-y-3 tabular-nums">
            <div className="rounded-2xl border border-[#E8D5BE] bg-white divide-y divide-[#F1E6D8] max-h-[50vh] overflow-y-auto">
              {computed.wasteRows.length === 0 ? (
                <div className="p-4 text-center text-slate-400">לא נרשם פחת/שארית לשישי זה.</div>
              ) : (
                computed.wasteRows.map((w) => (
                  <div key={w.product.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-extrabold text-slate-900">{w.product.name}</div>
                      <div className="text-[11px] text-slate-500">
                        פחת משוקלל: {w.wasteUnits} יח׳ ({w.wastePct}%) · עלות: {formatILS(w.wasteCost)}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-[10px] text-slate-500 font-bold">שארית:</span>
                      <input
                        type="number"
                        inputMode="numeric"
                        min="0"
                        dir="ltr"
                        defaultValue={w.leftover}
                        onBlur={(e) => {
                          const nextVal = Math.max(0, Math.round(Number(e.target.value) || 0));
                          if (nextVal !== w.leftover) {
                            void handleUpdateWasteLeftover(w.product.id, nextVal);
                          }
                        }}
                        className="w-14 px-2 py-1 rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] text-center font-extrabold"
                      />
                    </div>
                  </div>
                ))
              )}
              <div className="px-3.5 py-2.5 bg-red-50/60 flex items-center justify-between font-black">
                <span>סה״כ עלות פחת</span>
                <span className="text-red-700">-{formatILS(computed.pnl.wasteCogs)}</span>
              </div>
            </div>

            {onNavigateStep && (
              <button
                type="button"
                onClick={() => onNavigateStep(4)}
                className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 font-extrabold inline-flex items-center gap-1"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                <span>עבור לשלב 4 (פחת)</span>
              </button>
            )}
          </div>
        ) : subView === 'fixed_expenses' ? (
          /* ===================== רמה 2: הוצאות קבועות ותפעוליות ===================== */
          <div className="space-y-3 tabular-nums">
            <div className="rounded-2xl border border-[#E8D5BE] bg-white divide-y divide-[#F1E6D8]">
              {recurringExpenses.length === 0 ? (
                <div className="p-4 text-center text-slate-400">אין עדיין הוצאות קבועות.</div>
              ) : (
                recurringExpenses.map((exp) => {
                  const ov = ops.recurringExpenseOverrides?.[exp.id];
                  const effectiveVal =
                    ov !== undefined && ov !== null && !Number.isNaN(Number(ov))
                      ? Number(ov)
                      : exp.amount;
                  return (
                    <div key={exp.id} className="px-3 py-2.5 flex items-center justify-between gap-2">
                      <label className="inline-flex items-center gap-2 min-w-0 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={exp.isActive}
                          onChange={() => void handleToggleFixedExpense(exp.id)}
                          className="w-4 h-4 accent-[#C85A17]"
                        />
                        <span
                          className={`font-bold truncate ${
                            exp.isActive ? 'text-slate-900' : 'text-slate-400 line-through'
                          }`}
                        >
                          {exp.title}
                        </span>
                      </label>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <input
                          type="number"
                          inputMode="decimal"
                          min="0"
                          dir="ltr"
                          defaultValue={effectiveVal}
                          onBlur={(e) => {
                            const val = round2(Math.max(0, Number(e.target.value) || 0));
                            if (val !== effectiveVal) {
                              void handleOverrideFixedExpense(exp.id, val);
                            }
                          }}
                          className="w-20 px-2 py-1 rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] text-center font-extrabold"
                        />
                        <button
                          type="button"
                          onClick={() => void handleDeleteFixedExpense(exp.id)}
                          className="p-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50"
                          title="מחק"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>

            <div className="rounded-2xl border border-[#E8D5BE] bg-[#FAF6F0] p-3 space-y-2">
              <div className="font-extrabold text-slate-800">+ הוסף הוצאה קבועה / תפעולית</div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="text"
                  value={newFixedTitle}
                  onChange={(e) => setNewFixedTitle(e.target.value)}
                  placeholder="שם הוצאה (שכירות/ציוד/משלוח)"
                  className="sm:col-span-2 px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white font-bold"
                />
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  dir="ltr"
                  value={newFixedAmount}
                  onChange={(e) => setNewFixedAmount(e.target.value)}
                  placeholder="סכום (₪)"
                  className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white font-extrabold text-center"
                />
              </div>
              <button
                type="button"
                disabled={!newFixedTitle.trim() || Number(newFixedAmount) <= 0}
                onClick={() => void handleAddFixedExpense()}
                className="px-4 py-2 rounded-xl bg-[#C85A17] hover:bg-[#b24d12] disabled:opacity-50 text-white font-extrabold inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>הוסף הוצאה</span>
              </button>
            </div>
          </div>
        ) : (
          /* ===================== רמה 2: הוצאות נוספות / אחרות ===================== */
          <div className="space-y-3 tabular-nums">
            <div className="flex items-center justify-between">
              <span className="font-extrabold text-slate-700">
                הוצאות לשישי זה ({(ops.oneTimeExpenses || []).length + computed.fridayExpenseTxs.length})
              </span>
              <button
                type="button"
                onClick={() => {
                  setEditingExpenseTarget(null);
                  setExpName('');
                  setExpCategory('תפעול דוכן');
                  setExpAmount('');
                  setExpNotes('');
                  setShowAddExpenseForm((v) => !v);
                }}
                className="px-3 py-1.5 rounded-xl bg-[#C85A17] hover:bg-[#b24d12] text-white font-extrabold inline-flex items-center gap-1"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>הוסף הוצאה</span>
              </button>
            </div>

            {showAddExpenseForm && (
              <div className="rounded-2xl border-2 border-amber-300 bg-amber-50/70 p-3 space-y-2">
                <div className="font-extrabold text-amber-950">
                  {editingExpenseTarget ? 'עריכת הוצאה' : 'הוספת הוצאה חדשה'}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="text"
                    value={expName}
                    onChange={(e) => setExpName(e.target.value)}
                    placeholder="שם הוצאה"
                    className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white font-bold"
                  />
                  <input
                    type="text"
                    value={expCategory}
                    onChange={(e) => setExpCategory(e.target.value)}
                    placeholder="קטגוריה (ציוד/משלוח/אחר)"
                    className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white font-bold"
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <input
                    type="number"
                    inputMode="decimal"
                    min="0"
                    dir="ltr"
                    value={expAmount}
                    onChange={(e) => setExpAmount(e.target.value)}
                    placeholder="סכום (₪)"
                    className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white font-extrabold text-center"
                  />
                  <input
                    type="text"
                    value={expNotes}
                    onChange={(e) => setExpNotes(e.target.value)}
                    placeholder="הערה (אופציונלי)"
                    className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white font-bold"
                  />
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={saving || !expName.trim() || Number(expAmount) <= 0}
                    onClick={() => void handleSaveOtherExpense()}
                    className="px-4 py-2 rounded-xl bg-[#1E242B] text-white font-extrabold disabled:opacity-50"
                  >
                    שמור הוצאה
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowAddExpenseForm(false);
                      setEditingExpenseTarget(null);
                    }}
                    className="px-3 py-2 rounded-xl bg-white border border-[#E8D5BE] font-bold text-slate-600"
                  >
                    ביטול
                  </button>
                </div>
              </div>
            )}

            <div className="rounded-2xl border border-[#E8D5BE] bg-white divide-y divide-[#F1E6D8]">
              {(ops.oneTimeExpenses || []).length === 0 && computed.fridayExpenseTxs.length === 0 ? (
                <div className="p-4 text-center text-slate-400">אין הוצאות נוספות לשישי זה.</div>
              ) : (
                <>
                  {(ops.oneTimeExpenses || []).map((e) => (
                    <div key={e.id} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-bold text-slate-900 truncate">{e.title}</div>
                        <div className="text-[11px] font-extrabold text-red-700">
                          -{formatILS(e.amount)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingExpenseTarget({ source: 'oneTime', id: e.id });
                            setExpName(e.title);
                            setExpCategory('');
                            setExpAmount(String(e.amount));
                            setExpNotes('');
                            setShowAddExpenseForm(true);
                          }}
                          className="p-1.5 rounded-lg border border-[#E8D5BE] text-slate-600 hover:bg-[#FAF6F0]"
                          title="ערוך"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteOneTimeExpense(e.id)}
                          className="p-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50"
                          title="מחק"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                  {computed.fridayExpenseTxs.map((tx) => (
                    <div key={`tx-${tx.id}`} className="px-3.5 py-2.5 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-bold text-slate-900 truncate">
                          {tx.category} {tx.notes ? `· ${tx.notes}` : ''}
                        </div>
                        <div className="text-[11px] font-extrabold text-red-700">
                          -{formatILS(tx.amount)}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingExpenseTarget({ source: 'tx', id: tx.id });
                            setExpName(tx.category || '');
                            setExpCategory(tx.category || '');
                            setExpAmount(String(tx.amount));
                            setExpNotes(tx.notes || '');
                            setShowAddExpenseForm(true);
                          }}
                          className="p-1.5 rounded-lg border border-[#E8D5BE] text-slate-600 hover:bg-[#FAF6F0]"
                          title="ערוך"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleDeleteExpenseTx(tx.id)}
                          className="p-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50"
                          title="מחק"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>
        )}
      </div>
    </BottomSheet>
  );
}
