import React, { useEffect, useState, useMemo, useCallback } from 'react';
import { getIsraelTodayISO, toIsraelDateISO } from '../lib/israelDate';
import {
  Plus,
  Trash2,
  Repeat,
  Download,
  CheckCircle2,
  Edit3,
  X,
  TrendingUp,
  TrendingDown,
  BarChart3,
  ShoppingBag,
  Users,
  Wallet,
  ChevronLeft,
  AlertTriangle,
  Clock,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatLedgerRow6Fields } from '../lib/ledgerFormat';
import { LedgerPaymentEditModal } from '../components/LedgerPaymentEditModal';
import { Pencil } from 'lucide-react';
import {
  formatFridayLabel,
  formatHebrewDate,
  formatILS,
  getFridayTimeframeStyle,
  getNextFridayISO,
  PAYMENT_METHOD_LABELS,
  toLocalISODate,
} from '../lib/format';
import { downloadCsv } from '../lib/csvExport';
import { CORE_PAYMENT_METHODS } from '../lib/paymentMethods';
import { ReportExportBar } from '../components/ReportExportBar';
import { BakeryLedgerModal } from '../components/BakeryLedgerModal';
import { ExpensesLedgerModal } from '../components/ExpensesLedgerModal';
import { PnLDrilldownModal, type PnLDrilldownTrack } from '../components/PnLDrilldownModal';
import { TransactionDedupModal } from '../components/TransactionDedupModal';
import { OrderPaymentReconcileModal } from '../components/OrderPaymentReconcileModal';
import { PaymentProofViewerButton } from '../components/PaymentProofUpload';
import { findDuplicateTransactionGroups } from '../lib/dedupTransactions';
import {
  PeriodSelector,
  createDefaultPeriodSelection,
  resolvePeriodSelection,
  shiftFridayIso,
  shiftMonthIso,
  type PeriodSelection,
} from '../components/PeriodSelector';
import { useFriday } from '../context/FridayContext';
import { useContactDrawer } from '../context/ContactDrawerContext';
import { loadAllCashRegisters } from '../lib/cashRegisterStore';
import {
  computeRecurringExpensesForRange,
  getDefaultWastePercentage,
  loadFridayOps,
  loadRecurringWeeklyExpenses,
  loadStallOpsState,
} from '../lib/stallOpsStore';
import {
  computeAllCustomersCreditBalances,
  computeFridayPnL,
  computeMonthOverheadInsight,
  findUnlinkedOrderPayments,
  isBakeryPaymentTransaction,
  resolveExpenseScope,
  getReversedTransactionRefs,
  isTransactionReversed,
} from '../lib/accountingEngine';
import type { AdminProduct, ExpenseScope, FixedExpense, Order, PaymentMethod, Transaction, User, WasteLogResponse } from '../types';

type FinancePeriodKey = 'this_friday' | 'this_month' | 'prev_month' | 'yearly';

const PERIOD_TABS: Array<{ key: FinancePeriodKey; label: string }> = [
  { key: 'this_friday', label: 'שישי הזה' },
  { key: 'this_month', label: 'חודש נוכחי' },
  { key: 'prev_month', label: 'חודש קודם' },
  { key: 'yearly', label: 'שנתי' },
];

const EXPENSE_PRESETS: Array<{ label: string; defaultMethod?: PaymentMethod }> = [
  { label: 'רכש מאפייה (מזומן)', defaultMethod: 'cash' },
  { label: 'שכר עובד יומי', defaultMethod: 'cash' },
  { label: 'דלק / נסיעות', defaultMethod: 'cash' },
  { label: 'כביש 6', defaultMethod: 'transfer' },
  { label: 'אריזות וכלים חד-פעמיים', defaultMethod: 'cash' },
  { label: 'חומרי גלם (סלסה, כבד קצוץ ותבלינים)', defaultMethod: 'cash' },
  { label: 'שכירות / דמי דוכן', defaultMethod: 'transfer' },
  { label: 'שיווק ופרסום', defaultMethod: 'transfer' },
];

const HEBREW_MONTHS = [
  'ינו׳',
  'פבר׳',
  'מרץ',
  'אפר׳',
  'מאי',
  'יוני',
  'יולי',
  'אוג׳',
  'ספט׳',
  'אוק׳',
  'נוב׳',
  'דצמ׳',
];

function shiftDays(isoDate: string, days: number): string {
  const d = new Date(`${isoDate}T12:00:00`);
  d.setDate(d.getDate() + days);
  return toIsraelDateISO(d);
}

function getMonthRange(year: number, month1to12: number): { from: string; to: string; ym: string } {
  const ym = `${year}-${String(month1to12).padStart(2, '0')}`;
  const lastDay = new Date(year, month1to12, 0).getDate();
  return {
    from: `${ym}-01`,
    to: `${ym}-${String(lastDay).padStart(2, '0')}`,
    ym,
  };
}

function calcPctChange(current: number, previous: number): { pct: number; dir: 'up' | 'down' | 'flat' } {
  if (Math.abs(previous) < 0.01) {
    if (current > 0) return { pct: 100, dir: 'up' };
    if (current < 0) return { pct: -100, dir: 'down' };
    return { pct: 0, dir: 'flat' };
  }
  const raw = Math.round(((current - previous) / Math.abs(previous)) * 100);
  return {
    pct: raw,
    dir: raw > 0 ? 'up' : raw < 0 ? 'down' : 'flat',
  };
}

export interface FinancePageProps {
  /** 'journal' = טאב יומן וקופה (תנועות והזנה בפועל בלבד) | 'analytics' = טאב דוחות P&L (קריאה וניתוח בלבד) */
  viewMode?: 'journal' | 'analytics';
}

export function FinancePage({ viewMode = 'journal' }: FinancePageProps) {
  const { fridayDate: globalFriday } = useFriday();
  const { openContactById } = useContactDrawer();

  const [periodSel, setPeriodSel] = useState<PeriodSelection>(() =>
    createDefaultPeriodSelection(globalFriday || getNextFridayISO())
  );
  const [orders, setOrders] = useState<Order[]>([]);
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [fixedExpenses, setFixedExpenses] = useState<FixedExpense[]>([]);
  const [wasteByFriday, setWasteByFriday] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');
  const [selectedChartIndex, setSelectedChartIndex] = useState<number | null>(null);

  // מודאל קופץ להזנת הוצאה שבועית / חודשית
  const [expenseModalMode, setExpenseModalMode] = useState<'weekly' | 'monthly' | null>(null);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [expForm, setExpForm] = useState({
    date: getIsraelTodayISO(),
    friday_date: globalFriday || getNextFridayISO(),
    category: EXPENSE_PRESETS[0].label,
    payment_method: 'cash' as PaymentMethod,
    amount: '',
    notes: '',
    saveAsFixed: false,
  });

  // מודאל הוצאה קבועה / מתחדשת
  const [showFixedModal, setShowFixedModal] = useState(false);
  const [editingFixed, setEditingFixed] = useState<FixedExpense | null>(null);
  const [fixedForm, setFixedForm] = useState({
    name: '',
    amount: '',
    frequency: 'weekly' as 'weekly' | 'monthly',
    interval_count: '1',
    start_date: '',
    scheduled_time: '06:00',
    scope: 'friday_direct' as ExpenseScope,
    category: 'אחר',
    payment_method: 'transfer' as PaymentMethod,
  });

  // מתג פנימי ב-'יומן וקופה' (כרטסת תנועות | הוצאות) + מסננים + כלי דה-דופ + התאמת הזמנות + מודאל סמן שולם
  const [journalSubTab, setJournalSubTab] = useState<'ledger' | 'expenses'>('ledger');
  const [ledgerFilter, setLedgerFilter] = useState<'all' | 'income' | 'expense' | 'unpaid' | 'paid' | 'credits'>('all');
  const [dedupModalOpen, setDedupModalOpen] = useState(false);
  const [reconcileModalOpen, setReconcileModalOpen] = useState(false);
  const [deletedTxMeta, setDeletedTxMeta] = useState<{ ids: number[]; uids: string[] }>({ ids: [], uids: [] });
  const [markPaidTx, setMarkPaidTx] = useState<Transaction | null>(null);
  const [markPaidMode, setMarkPaidMode] = useState<'auto' | 'manual'>('auto');
  const [markPaidDatetime, setMarkPaidDatetime] = useState('');
  const [markPaidAmount, setMarkPaidAmount] = useState('');
  const [markPaidMethod, setMarkPaidMethod] = useState<PaymentMethod>('cash');
  const [markPaidNotes, setMarkPaidNotes] = useState('');
  const [markPaidBusy, setMarkPaidBusy] = useState(false);

  // אישור מחיקת תנועה / הוצאה קבועה ללא window.confirm
  const [deleteTxId, setDeleteTxId] = useState<number | null>(null);
  const [editingPaymentTx, setEditingPaymentTx] = useState<Transaction | null>(null);
  const [deleteFixedId, setDeleteFixedId] = useState<number | null>(null);
  const [bakeryLedgerOpen, setBakeryLedgerOpen] = useState(false);
  const [expensesLedgerOpen, setExpensesLedgerOpen] = useState(false);
  const [expensesLedgerFriday, setExpensesLedgerFriday] = useState<string | undefined>(undefined);
  const [expensesLedgerScope, setExpensesLedgerScope] = useState<'all' | ExpenseScope>('all');
  const [pnlDrilldownTrack, setPnlDrilldownTrack] = useState<PnLDrilldownTrack | null>(null);
  const [drilldownFriday, setDrilldownFriday] = useState<string>(globalFriday || getNextFridayISO());
  const [fridayOverheadOpen, setFridayOverheadOpen] = useState(false);

  const activeFridayDate =
    periodSel.mode === 'friday' ? periodSel.fridayDate : globalFriday || getNextFridayISO();

  const openFridayDrilldown = (track: PnLDrilldownTrack, targetFriday?: string) => {
    setDrilldownFriday(targetFriday || activeFridayDate);
    setPnlDrilldownTrack(track);
  };

  const openExpensesLedger = (targetFriday?: string, scope: 'all' | ExpenseScope = 'all') => {
    setExpensesLedgerFriday(targetFriday);
    setExpensesLedgerScope(scope);
    setExpensesLedgerOpen(true);
  };

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 2600);
  };

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [ordRes, txRes, fixRes, prodRes, usrRes, wasteRes] = await Promise.all([
        apiFetch<{ orders: Order[] }>('/api/orders'),
        apiFetch<{
          transactions: Transaction[];
          deleted_transaction_ids?: number[];
          deleted_uids?: string[];
        }>('/api/finance/transactions'),
        apiFetch<{ fixed_expenses: FixedExpense[] }>('/api/finance/fixed-expenses'),
        apiFetch<{ products: AdminProduct[] }>('/api/products').catch(() => ({ products: [] as AdminProduct[] })),
        apiFetch<{ users: User[] }>('/api/users').catch(() => ({ users: [] as User[] })),
        apiFetch<WasteLogResponse>(`/api/finance/waste?friday_date=${globalFriday}`).catch(() => ({
          friday_date: globalFriday,
          items: [],
          total_waste_units: 0,
          total_waste_cost: 0,
        })),
      ]);
      setOrders(ordRes.orders || []);
      setTransactions(txRes.transactions || []);
      setDeletedTxMeta({
        ids: txRes.deleted_transaction_ids || [],
        uids: txRes.deleted_uids || [],
      });
      setFixedExpenses(fixRes.fixed_expenses || []);
      setProducts(prodRes.products || []);
      setUsers(usrRes.users || []);
      setWasteByFriday((prev) => ({
        ...prev,
        [globalFriday]: wasteRes.total_waste_cost || 0,
      }));
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת נתוני כספים');
    } finally {
      setLoading(false);
    }
  }, [globalFriday]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const availableFridays = useMemo(() => {
    const set = new Set<string>();
    for (const o of orders) {
      if (o.friday_date) set.add(o.friday_date);
    }
    Object.keys(loadStallOpsState().byFriday || {}).forEach((d) => set.add(d));
    Object.keys(loadAllCashRegisters() || {}).forEach((d) => set.add(d));
    return Array.from(set).sort();
  }, [orders]);

  // חישוב טווחי תאריכים לתקופה הנוכחית ולתקופה הקודמת להשוואה מתוך PeriodSelector האחיד
  const periodBounds = useMemo(() => {
    const resolved = resolvePeriodSelection(periodSel, availableFridays);
    if (periodSel.mode === 'friday') {
      const curFri = periodSel.fridayDate;
      const prevFri = shiftFridayIso(curFri, -1);
      return {
        current: { from: curFri, to: curFri, label: resolved.label, weeks: 1, months: 1 / 4.33 },
        previous: { from: prevFri, to: prevFri, label: formatFridayLabel(prevFri), weeks: 1, months: 1 / 4.33 },
      };
    }
    if (periodSel.mode === '3months' || periodSel.mode === '6months') {
      const span = periodSel.mode === '3months' ? 3 : 6;
      const prevEndMonth = shiftMonthIso(periodSel.month, -span);
      const prevStartMonth = shiftMonthIso(prevEndMonth, -(span - 1));
      const [pey, pem] = prevEndMonth.split('-').map(Number);
      const prevLastDay = new Date(pey, pem, 0).getDate();
      return {
        current: {
          from: resolved.fromDate || `${periodSel.month}-01`,
          to: resolved.toDate || `${periodSel.month}-31`,
          label: resolved.label,
          weeks: Math.max(1, resolved.fridays.length),
          months: span,
        },
        previous: {
          from: `${prevStartMonth}-01`,
          to: `${prevEndMonth}-${String(prevLastDay).padStart(2, '0')}`,
          label: `${span} חודשים קודמים`,
          weeks: Math.round(span * 4.33),
          months: span,
        },
      };
    }
    if (periodSel.mode === 'month') {
      const prevYm = shiftMonthIso(periodSel.month, -1);
      const [py, pm] = prevYm.split('-').map(Number);
      const prevM = getMonthRange(py, pm);
      return {
        current: {
          from: resolved.fromDate || `${periodSel.month}-01`,
          to: resolved.toDate || `${periodSel.month}-31`,
          label: resolved.label,
          weeks: Math.max(1, resolved.fridays.length),
          months: 1,
        },
        previous: { from: prevM.from, to: prevM.to, label: `חודש ${prevM.ym}`, weeks: 4.33, months: 1 },
      };
    }
    if (periodSel.mode === 'weeks') {
      const from = resolved.fromDate || globalFriday;
      const to = resolved.toDate || globalFriday;
      const wks = Math.max(1, resolved.fridays.length);
      return {
        current: { from, to, label: resolved.label, weeks: wks, months: wks / 4.33 },
        previous: {
          from: shiftDays(from, -wks * 7),
          to: shiftDays(to, -wks * 7),
          label: 'תקופה קודמת',
          weeks: wks,
          months: wks / 4.33,
        },
      };
    }
    // all
    const from = resolved.fromDate || '2020-01-01';
    const to = resolved.toDate || '2099-12-31';
    const wks = Math.max(1, resolved.fridays.length);
    return {
      current: { from, to, label: resolved.label, weeks: wks, months: wks / 4.33 },
      previous: { from: '2019-01-01', to: '2019-01-01', label: 'ללא השוואה', weeks: 1, months: 1 },
    };
  }, [periodSel, availableFridays, globalFriday]);

  // פונקציית חישוב מדדים לכל טווח תאריכים
  const computeRangeMetrics = useCallback(
    (from: string, to: string, weeksFactor: number, monthsFactor: number) => {
      const inRange = (d: string) => Boolean(d && d >= from && d <= to);
      const cashRegisters = loadAllCashRegisters();

      // הזמנות תקפות בטווח (ללא מבוטלות וללא ממתינות לאישור)
      const validOrders = orders.filter(
        (o) =>
          inRange(o.friday_date) &&
          o.status !== 'cancelled' &&
          o.status !== 'awaiting_approval'
      );

      const isSingleFriday = from === to;

      // איחוד כל תאריכי השישי בטווח והרצת מנוע computeFridayPnL היחיד לכל שישי (מקור אמת יחיד: כרטסת ההוצאות בלבד, אפס נוסחאות באוויר)
      const fridaySet = new Set<string>();
      if (isSingleFriday && from) fridaySet.add(from);
      for (const o of validOrders) if (o.friday_date) fridaySet.add(o.friday_date);
      for (const fDate of Object.keys(cashRegisters)) if (inRange(fDate)) fridaySet.add(fDate);
      const rangeTx = transactions.filter((t) => inRange(t.friday_date || t.date));
      for (const t of rangeTx) if (t.friday_date && inRange(t.friday_date)) fridaySet.add(t.friday_date);

      let revenueAcc = 0;
      let fridayExpensesAcc = 0;

      for (const fDate of fridaySet) {
        const reg = cashRegisters[fDate];
        const ops = loadFridayOps(fDate);
        const walkInDigital =
          (Number(ops.digitalBit) || 0) +
          (Number(ops.digitalPaybox) || 0) +
          (Number(ops.digitalTransfer) || 0) +
          (Number(ops.digitalOther) || 0);
        const invEntered: Record<number, number> = {};
        for (const [pid, qty] of Object.entries(ops.supplierOrderedQty || {})) {
          const n = Math.max(0, Number(qty) || 0);
          if (n > 0) invEntered[Number(pid)] = n;
        }
        const wasteByProduct: Record<number, number> = {};
        for (const p of products) {
          const leftover = Math.max(0, Number(ops.leftoverQty?.[p.id]) || 0);
          if (leftover <= 0) continue;
          const wUnits = Math.round(leftover * (getDefaultWastePercentage(p.name) / 100) * 100) / 100;
          if (wUnits > 0) wasteByProduct[p.id] = wUnits;
        }
        const dayPnl = computeFridayPnL({
          fridayDate: fDate,
          orders,
          products,
          users,
          transactions,
          registerNetCash: Math.max(0, Number(reg?.netCashRevenue) || 0),
          walkInDigital,
          inventoryEnteredByProduct: invEntered,
          leftoverByProduct: ops.leftoverQty || {},
          wasteByProduct,
          fixedExpenses: 0,
          oneTimeExpenses: 0,
        });
        revenueAcc += dayPnl.totalRevenue;
        fridayExpensesAcc += dayPnl.totalExpenses;
      }

      const revenue = Math.round(revenueAcc * 100) / 100;
      const operatingExpenses = Math.round(fridayExpensesAcc * 100) / 100;
      const operatingProfitFromFridays = Math.round((revenue - operatingExpenses) * 100) / 100;

      // בשישי בודד: הוצאות כלליות/תקופתיות (period_overhead) לא נכנסות לרווח השישי (מוצגות בשורה הנפתחת בלבד)
      if (isSingleFriday) {
        const unitsOrdered = validOrders.reduce(
          (s, o) => s + (o.items || []).reduce((isum, it) => isum + it.quantity, 0),
          0
        );
        const uniqueCustomers = new Set(
          validOrders.map((o) => (o.user_id ? `u_${o.user_id}` : `n_${o.recipient_name.trim()}`))
        ).size;
        return {
          revenue,
          expenses: operatingExpenses,
          netProfit: operatingProfitFromFridays,
          operatingProfitFromFridays,
          periodOverheadExpenses: 0,
          unitsOrdered,
          uniqueCustomers,
        };
      }

      // בתצוגה תקופתית: סוכמים אך ורק תנועות הוצאה כלליות/תקופתיות אמיתיות מהכרטסת (period_overhead)
      const periodOverheadExpenses =
        Math.round(
          transactions
            .filter((t) => {
              if (t.type !== 'expense' || isBakeryPaymentTransaction(t)) return false;
              if (resolveExpenseScope(t) !== 'period_overhead') return false;
              return inRange(t.date || t.friday_date || '');
            })
            .reduce((s, t) => s + (Number(t.amount) || 0), 0) * 100
        ) / 100;

      const expenses = Math.round((operatingExpenses + periodOverheadExpenses) * 100) / 100;
      const netProfit = Math.round((operatingProfitFromFridays - periodOverheadExpenses) * 100) / 100;

      // 4. כמות מוצרים שהוזמנו
      const unitsOrdered = validOrders.reduce(
        (s, o) => s + (o.items || []).reduce((isum, it) => isum + it.quantity, 0),
        0
      );

      // 5. כמות לקוחות שהזמינו
      const uniqueCustomers = new Set(
        validOrders.map((o) => (o.user_id ? `u_${o.user_id}` : `n_${o.recipient_name.trim()}`))
      ).size;

      return {
        revenue,
        expenses,
        netProfit,
        operatingProfitFromFridays,
        periodOverheadExpenses,
        unitsOrdered,
        uniqueCustomers,
      };
    },
    [orders, products, users, transactions]
  );

  const currentMetrics = useMemo(
    () =>
      computeRangeMetrics(
        periodBounds.current.from,
        periodBounds.current.to,
        periodBounds.current.weeks,
        periodBounds.current.months
      ),
    [computeRangeMetrics, periodBounds]
  );

  const duplicateGroups = useMemo(
    () => findDuplicateTransactionGroups(transactions),
    [transactions]
  );

  const unlinkedOrderPayments = useMemo(
    () =>
      findUnlinkedOrderPayments({
        orders,
        transactions,
        users,
        deletedTransactionIds: deletedTxMeta.ids,
        deletedUids: deletedTxMeta.uids,
      }),
    [orders, transactions, users, deletedTxMeta]
  );

  // מקור אמת יחיד (2א): יתרות זכות לקוחות מתוך computeUserLedger (זהה 1:1 למסך התחשבנות)
  const customerCreditsSummary = useMemo(
    () => computeAllCustomersCreditBalances({ users, orders, products, transactions }),
    [users, orders, products, transactions]
  );

  // סינון תנועות מדויק לפי התקופה הנבחרת (מתקן את פער 0 מול 15!) + סיכום מפריד בין תזרים לחובות פתוחים
  const periodTransactionsAll = useMemo(() => {
    const from = periodBounds.current.from;
    const to = periodBounds.current.to;
    return transactions
      .filter((t) => {
        const eff = t.friday_date || t.date;
        return Boolean(eff && eff >= from && eff <= to);
      })
      .sort((a, b) => (b.friday_date || b.date).localeCompare(a.friday_date || a.date) || b.id - a.id);
  }, [transactions, periodBounds]);

  const periodFilteredTransactions = useMemo(() => {
    return periodTransactionsAll.filter((t) => {
      if (ledgerFilter === 'income') return t.type === 'income';
      if (ledgerFilter === 'expense') return t.type === 'expense';
      if (ledgerFilter === 'unpaid') return t.type === 'expense' && (t.status === 'unpaid' || t.is_paid === false);
      if (ledgerFilter === 'paid') return t.type === 'expense' && t.status !== 'unpaid' && t.is_paid !== false;
      return true;
    });
  }, [periodTransactionsAll, ledgerFilter]);

  const periodCashflowSummary = useMemo(() => {
    const reversedRefs = getReversedTransactionRefs(transactions);
    let actualIncome = 0;
    let openingBalancesTotal = 0;
    let paidExpenses = 0;
    let openDebts = 0;
    for (const t of periodTransactionsAll) {
      const amt = Number(t.amount) || 0;
      if (t.type === 'income') {
        if (t.status === 'pending' || t.status === 'refunded' || isTransactionReversed(t, reversedRefs)) continue;
        if (t.is_opening_balance) {
          openingBalancesTotal += amt;
        } else {
          actualIncome += amt;
        }
      } else if (t.status === 'unpaid' || t.is_paid === false) {
        openDebts += amt;
      } else {
        paidExpenses += amt;
      }
    }
    return {
      actualIncome: Math.round(actualIncome * 100) / 100,
      openingBalancesTotal: Math.round(openingBalancesTotal * 100) / 100,
      paidExpenses: Math.round(paidExpenses * 100) / 100,
      openDebts: Math.round(openDebts * 100) / 100,
    };
  }, [periodTransactionsAll, transactions]);

  const templateHistoryMap = useMemo(() => {
    const map = new Map<
      number,
      { count: number; total: number; entries: Array<{ date: string; paid: boolean; amount: number }> }
    >();
    for (const t of transactions) {
      if (t.type !== 'expense' || !t.recurring_expense_template_id) continue;
      const tid = Number(t.recurring_expense_template_id);
      const cur = map.get(tid) || { count: 0, total: 0, entries: [] };
      cur.count += 1;
      cur.total = Math.round((cur.total + (Number(t.amount) || 0)) * 100) / 100;
      cur.entries.push({
        date: t.date,
        paid: t.status !== 'unpaid' && t.is_paid !== false,
        amount: Number(t.amount) || 0,
      });
      map.set(tid, cur);
    }
    for (const v of map.values()) {
      v.entries.sort((a, b) => b.date.localeCompare(a.date));
    }
    return map;
  }, [transactions]);

  const activePeriodExpensesSummary = useMemo(() => {
    const list = periodTransactionsAll.filter((t) => t.type === 'expense');
    const sum = Math.round(list.reduce((s, t) => s + (Number(t.amount) || 0), 0) * 100) / 100;
    return { count: list.length, sum };
  }, [periodTransactionsAll]);

  const openMarkPaidModal = (tx: Transaction) => {
    const now = new Date();
    const localDt = `${toLocalISODate(now)}T${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    setMarkPaidTx(tx);
    setMarkPaidMode('auto');
    setMarkPaidDatetime(localDt);
    setMarkPaidAmount(String(tx.amount));
    setMarkPaidMethod(tx.payment_method || 'cash');
    setMarkPaidNotes(tx.notes || '');
  };

  const handleSubmitMarkPaid = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!markPaidTx) return;
    const amt = Number(markPaidAmount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setError('יש להזין סכום תשלום חיובי');
      return;
    }
    setMarkPaidBusy(true);
    setError('');
    try {
      const paidAtIso =
        markPaidMode === 'manual' && markPaidDatetime
          ? new Date(markPaidDatetime).toISOString()
          : new Date().toISOString();
      await apiFetch(`/api/transactions/${markPaidTx.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          amount: amt,
          payment_method: markPaidMethod,
          notes: markPaidNotes.trim(),
          status: 'paid',
          is_paid: true,
          paid_at: paidAtIso,
          paid_time_mode: markPaidMode,
        }),
      });
      setMarkPaidTx(null);
      showToast('✓ ההוצאה סומנה כשולמה בפועל (עודכנה על אותה שורה)');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בעדכון התשלום');
    } finally {
      setMarkPaidBusy(false);
    }
  };

  const singleFridayOverheadInsight = useMemo(() => {
    if (periodSel.mode !== 'friday') return null;
    return computeMonthOverheadInsight({
      fridayDate: periodSel.fridayDate,
      transactions,
      fridayOperatingProfit: currentMetrics.netProfit,
    });
  }, [periodSel.mode, periodSel.fridayDate, transactions, currentMetrics.netProfit]);

  const prevMetrics = useMemo(
    () =>
      computeRangeMetrics(
        periodBounds.previous.from,
        periodBounds.previous.to,
        periodBounds.previous.weeks,
        periodBounds.previous.months
      ),
    [computeRangeMetrics, periodBounds]
  );

  // נתוני הגרף האינטראקטיבי (לפי ימי שישי או לפי חודשים בשנת הבסיס)
  const chartSeries = useMemo(() => {
    const baseDate = new Date(`${periodSel.fridayDate || getNextFridayISO()}T12:00:00`);
    const y = baseDate.getFullYear();

    if (periodSel.mode === 'all') {
      return HEBREW_MONTHS.map((mLabel, idx) => {
        const mRange = getMonthRange(y, idx + 1);
        const mMetrics = computeRangeMetrics(mRange.from, mRange.to, 4.33, 1);
        return {
          label: mLabel,
          fullLabel: `${mLabel} ${y}`,
          fridayIso: undefined as string | undefined,
          ...mMetrics,
        };
      });
    }

    const curFri = periodSel.fridayDate || getNextFridayISO();
    const resolved = resolvePeriodSelection(periodSel, availableFridays);
    let fridaysList: string[] = [];
    if (periodSel.mode === 'friday') {
      for (let i = -5; i <= 0; i++) {
        fridaysList.push(shiftDays(curFri, i * 7));
      }
    } else {
      fridaysList = resolved.fridays;
    }

    return fridaysList.map((fIso) => {
      const m = computeRangeMetrics(fIso, fIso, 1, 1 / 4.33);
      const [, mm, dd] = fIso.split('-');
      return {
        label: `${dd}/${mm}`,
        fullLabel: formatFridayLabel(fIso),
        fridayIso: fIso,
        ...m,
      };
    });
  }, [periodSel, availableFridays, computeRangeMetrics]);

  const maxChartVal = useMemo(() => {
    let max = 100;
    for (const pt of chartSeries) {
      max = Math.max(max, pt.revenue, Math.abs(pt.netProfit), pt.expenses);
    }
    return max;
  }, [chartSeries]);

  const openExpenseModal = (mode: 'weekly' | 'monthly', txToEdit?: Transaction) => {
    setExpenseModalMode(mode);
    if (txToEdit) {
      setEditingTx(txToEdit);
      setExpForm({
        date: txToEdit.date,
        friday_date: txToEdit.friday_date || globalFriday || getNextFridayISO(),
        category: txToEdit.category,
        payment_method: txToEdit.payment_method,
        amount: String(txToEdit.amount),
        notes: txToEdit.notes || '',
        saveAsFixed: false,
      });
    } else {
      setEditingTx(null);
      setExpForm({
        date: getIsraelTodayISO(),
        friday_date: globalFriday || getNextFridayISO(),
        category: mode === 'monthly' ? 'שכירות / דמי דוכן' : EXPENSE_PRESETS[0].label,
        payment_method: mode === 'monthly' ? 'transfer' : 'cash',
        amount: '',
        notes: '',
        saveAsFixed: false,
      });
    }
  };

  const handleSaveExpenseModal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!expenseModalMode) return;
    try {
      if (editingTx) {
        await apiFetch(`/api/finance/transactions/${editingTx.id}`, { method: 'DELETE' });
      }
      const prefix =
        expenseModalMode === 'monthly' ? '[הוצאה חודשית]' : '[הוצאה שבועית]';
      const cleanNotes = expForm.notes.trim();
      const combinedNotes = cleanNotes.startsWith('[הוצאה')
        ? cleanNotes
        : [prefix, cleanNotes].filter(Boolean).join(' ');

      await apiFetch('/api/finance/transactions', {
        method: 'POST',
        body: JSON.stringify({
          date: expForm.date,
          friday_date: expenseModalMode === 'weekly' ? expForm.friday_date : expForm.date,
          type: 'expense',
          category: expForm.category.trim(),
          payment_method: expForm.payment_method,
          amount: Number(expForm.amount),
          notes: combinedNotes,
        }),
      });

      if (expForm.saveAsFixed && !editingTx) {
        await apiFetch('/api/finance/fixed-expenses', {
          method: 'POST',
          body: JSON.stringify({
            name: expForm.category.trim(),
            amount: Number(expForm.amount),
            frequency: expenseModalMode,
            payment_method: expForm.payment_method,
          }),
        });
      }

      setExpenseModalMode(null);
      setEditingTx(null);
      showToast(editingTx ? 'ההוצאה עודכנה בהצלחה ✓' : 'ההוצאה נשמרה בהצלחה ✓');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת ההוצאה');
    }
  };

  const handleConfirmDeleteTx = async (id: number) => {
    setDeleteTxId(null);
    setError('');
    try {
      await apiFetch(`/api/transactions/${id}`, { method: 'DELETE' });
      showToast('✓ התנועה נמחקה והיתרה עודכנה');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה במחיקת התנועה');
    }
  };

  const handleSaveFixed = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const payload = {
        name: fixedForm.name.trim(),
        amount: Number(fixedForm.amount),
        frequency: fixedForm.frequency,
        interval_count: Math.max(1, Math.floor(Number(fixedForm.interval_count) || 1)),
        start_date: fixedForm.start_date || undefined,
        scheduled_time: fixedForm.scheduled_time || '06:00',
        scope: fixedForm.scope,
        category: fixedForm.category || 'אחר',
        payment_method: fixedForm.payment_method,
      };
      if (editingFixed) {
        await apiFetch(`/api/finance/fixed-expenses/${editingFixed.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
      } else {
        await apiFetch('/api/finance/fixed-expenses', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setShowFixedModal(false);
      showToast('ההוצאה המתחדשת נשמרה ✓');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת הוצאה קבועה');
    }
  };

  const toggleFixed = async (id: number) => {
    setError('');
    try {
      await apiFetch(`/api/finance/fixed-expenses/${id}/toggle`, { method: 'PATCH' });
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בעדכון ההוצאה הקבועה');
    }
  };

  const handleConfirmDeleteFixed = async (id: number) => {
    setDeleteFixedId(null);
    setError('');
    try {
      await apiFetch(`/api/finance/fixed-expenses/${id}`, { method: 'DELETE' });
      showToast('ההוצאה הקבועה נמחקה');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה במחיקת ההוצאה הקבועה');
    }
  };

  const exportTransactionsCsv = () => {
    downloadCsv(
      `דוח-כספים-${getIsraelTodayISO()}.csv`,
      ['תאריך', 'יום שישי', 'סוג', 'קטגוריה', 'אמצעי תשלום', 'סכום (₪)', 'לקוח/ספק', 'הערות'],
      transactions.map((t) => [
        t.date,
        t.friday_date || '',
        t.is_reversal ? 'ביטול הכנסה (היפוך)' : t.type === 'income' ? 'הכנסה' : 'הוצאה',
        t.category,
        PAYMENT_METHOD_LABELS[t.payment_method],
        t.type === 'income' ? t.amount : -t.amount,
        t.user_name || '',
        t.notes,
      ])
    );
  };

  const renderComparisonBadge = (currentVal: number, prevVal: number, invertColors = false) => {
    const cmp = calcPctChange(currentVal, prevVal);
    const isGood = invertColors ? cmp.dir === 'down' : cmp.dir === 'up';
    const isBad = invertColors ? cmp.dir === 'up' : cmp.dir === 'down';
    return (
      <span
        className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full text-[10px] font-extrabold tabular-nums ${
          isGood
            ? 'bg-emerald-100 text-emerald-800'
            : isBad
            ? 'bg-red-100 text-red-700'
            : 'bg-slate-100 text-slate-600'
        }`}
        title={`בהשוואה ל${periodBounds.previous.label} (${prevVal})`}
      >
        {cmp.dir === 'up' ? (
          <>
            <TrendingUp className="w-3 h-3" />
            <span dir="ltr">+{cmp.pct}% ▲</span>
          </>
        ) : cmp.dir === 'down' ? (
          <>
            <TrendingDown className="w-3 h-3" />
            <span dir="ltr">{cmp.pct}% ▼</span>
          </>
        ) : (
          <span>0%</span>
        )}
      </span>
    );
  };

  const activeChartPoint =
    selectedChartIndex !== null && chartSeries[selectedChartIndex]
      ? chartSeries[selectedChartIndex]
      : chartSeries[chartSeries.length - 1] || null;

  const timeframeStyle = useMemo(
    () =>
      periodSel.mode === 'friday'
        ? getFridayTimeframeStyle(periodSel.fridayDate)
        : { kind: 'current' as const, containerCls: '', bannerCls: '', bannerText: '' },
    [periodSel.mode, periodSel.fridayDate]
  );

  return (
    <div className={`space-y-6 pb-16 transition-colors ${timeframeStyle.containerCls}`}>
      {timeframeStyle.bannerText && (
        <div className={`px-3.5 py-2 rounded-2xl border text-xs font-extrabold ${timeframeStyle.bannerCls}`}>
          📅 {timeframeStyle.bannerText}
        </div>
      )}
      {/* כותרת עליונה — הפרדת תפקידים חדה בין 'יומן וקופה' (הזנה) ל-'דוחות P&L' (קריאה וניתוח) */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
        <div>
          <h2 className="font-serif text-3xl font-bold text-slateink-800">
            {viewMode === 'journal' ? 'יומן וקופה' : 'כספים וביצועים (P&L)'}
          </h2>
          <p className="text-sm text-slate-600 mt-0.5">
            {viewMode === 'journal'
              ? 'תיעוד תנועות בפועל, הוצאות ישירות וכלליות, הוצאות מתחדשות ויומן כרטסת.'
              : `סיכום הכנסות, הוצאות, רווח תפעולי ורווח נקי סופי (${periodBounds.current.label} מול ${periodBounds.previous.label}).`}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {viewMode === 'analytics' && (
            <ReportExportBar
              title="דוח כספים וביצועים"
              periodLabel={`תקופה: ${periodBounds.current.label}`}
              filename={`finance-${periodBounds.current.from}_${periodBounds.current.to}.csv`}
              headers={['מדד', 'סכום / כמות']}
              rows={[
                ['הכנסות', currentMetrics.revenue],
                [periodSel.mode === 'friday' ? 'הוצאות ישירות לשישי' : 'הוצאות תקופה', currentMetrics.expenses],
                ['יחידות שהוזמנו', currentMetrics.unitsOrdered],
                ['לקוחות פעילים', currentMetrics.uniqueCustomers],
              ]}
              summaryRow={[periodSel.mode === 'friday' ? 'רווח תפעולי' : 'רווח נקי סופי', currentMetrics.netProfit]}
            />
          )}
        </div>
      </div>

      {/* מתג פנימי נקי ב-'יומן וקופה': כרטסת תנועות | הוצאות */}
      {viewMode === 'journal' && (
        <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] max-w-md mx-auto">
          <button
            type="button"
            onClick={() => setJournalSubTab('ledger')}
            className={`py-2 px-3 rounded-xl text-xs font-extrabold transition-colors ${
              journalSubTab === 'ledger'
                ? 'bg-[#1E242B] text-white shadow-sm'
                : 'text-slate-600 hover:bg-white'
            }`}
          >
            כרטסת תנועות ({periodFilteredTransactions.length})
          </button>
          <button
            type="button"
            onClick={() => setJournalSubTab('expenses')}
            className={`py-2 px-3 rounded-xl text-xs font-extrabold transition-colors ${
              journalSubTab === 'expenses'
                ? 'bg-[#1E242B] text-white shadow-sm'
                : 'text-slate-600 hover:bg-white'
            }`}
          >
            הוצאות ({activePeriodExpensesSummary.count + fixedExpenses.length})
          </button>
        </div>
      )}

      {/* באנר ניקוי כפילויות למנהל (לא מוחק אוטומטית — פותח תצוגה מקדימה + גיבוי JSON) */}
      {viewMode === 'journal' && duplicateGroups.length > 0 && (
        <div className="px-3.5 py-2.5 rounded-2xl bg-amber-50 border border-amber-300 flex items-center justify-between gap-2 flex-wrap text-xs">
          <div className="flex items-center gap-2 font-extrabold text-amber-950">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
            <span>
              זוהו {duplicateGroups.length} קבוצות כפילויות לבדיקה (מוגנות הגנתית בחישובים עד לניקוי ידני)
            </span>
          </div>
          <button
            type="button"
            onClick={() => setDedupModalOpen(true)}
            className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-extrabold text-[11px] shrink-0"
          >
            בדוק ונקה כפילויות ›
          </button>
        </div>
      )}

      {/* באנר התאמת הזמנות עם paid_amount לא מקושר לכרטסת (ללא שינוי אוטומטי) */}
      {viewMode === 'journal' && unlinkedOrderPayments.length > 0 && (
        <div className="px-3.5 py-2.5 rounded-2xl bg-amber-50 border border-amber-300 flex items-center justify-between gap-2 flex-wrap text-xs">
          <div className="flex items-center gap-2 font-extrabold text-amber-950">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
            <span>
              זוהו {unlinkedOrderPayments.length} הזמנות עם תשלום לא מקושר לכרטסת (נדרש אישור מנהל)
            </span>
          </div>
          <button
            type="button"
            onClick={() => setReconcileModalOpen(true)}
            className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-extrabold text-[11px] shrink-0"
          >
            בדוק והתאם לכרטסת ›
          </button>
        </div>
      )}

      {/* תגית תקופה ברורה + מונה תואם 1:1 לרשימה */}
      <div className="px-3.5 py-2.5 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] text-xs font-extrabold text-slate-700 flex items-center justify-between gap-2 flex-wrap tabular-nums">
        <div className="flex items-center gap-2">
          <span>תקופה: {periodBounds.current.label}</span>
          <span className="text-[11px] text-slate-500" dir="ltr">
            ({periodBounds.current.from} → {periodBounds.current.to})
          </span>
        </div>
        <button
          type="button"
          onClick={() => openExpensesLedger(periodSel.mode === 'friday' ? periodSel.fridayDate : undefined)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-red-800 font-extrabold text-xs cursor-pointer transition-colors"
        >
          <Wallet className="w-3.5 h-3.5" />
          <span>
            כרטסת הוצאות ({activePeriodExpensesSummary.count} הוצאות · {formatILS(activePeriodExpensesSummary.sum)})
          </span>
          <ChevronLeft className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* בורר תקופה אחיד: שישי בודד | חודש | 3 חודשים | חצי שנה | בחירת שבועות | הכל */}
      <PeriodSelector
        value={periodSel}
        onChange={(next) => {
          setPeriodSel(next);
          setSelectedChartIndex(null);
        }}
        availableFridays={availableFridays}
      />

      {toast && (
        <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-bold flex items-center gap-2">
          <CheckCircle2 className="w-5 h-5 shrink-0" />
          <span>{toast}</span>
        </div>
      )}
      {error && (
        <div className="p-3.5 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-sm font-bold">
          {error}
        </div>
      )}

      {/* 5 כרטיסי סיכום + שכבת הוצאות 2 + גרף — מוצגים ב-'דוחות P&L' בלבד */}
      {viewMode === 'analytics' && (
        <>
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 tabular-nums">
        {/* 1. הכנסות (פדיון מכירות) — לחיץ לפירוט */}
        <button
          type="button"
          onClick={() => openFridayDrilldown('revenue')}
          className="text-right bg-white rounded-2xl border border-[#E8D5BE] hover:border-emerald-400 hover:bg-emerald-50/30 p-4 shadow-soft space-y-2 transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between gap-1">
            <span className="text-xs font-extrabold text-slate-600">הכנסות</span>
            {renderComparisonBadge(currentMetrics.revenue, prevMetrics.revenue)}
          </div>
          <div className="text-2xl font-extrabold text-emerald-700">
            {formatILS(currentMetrics.revenue)}
          </div>
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-400">קודם: {formatILS(prevMetrics.revenue)}</span>
            <span className="font-bold text-emerald-700">לפירוט ‹</span>
          </div>
        </button>

        {/* 2. הוצאות ישירות לשישי / הוצאות תקופה — לחיץ לפירוט */}
        <button
          type="button"
          onClick={() => openFridayDrilldown('expenses')}
          className="text-right bg-white rounded-2xl border border-[#E8D5BE] hover:border-red-400 hover:bg-red-50/30 p-4 shadow-soft space-y-2 transition-colors cursor-pointer"
        >
          <div className="flex items-center justify-between gap-1">
            <span className="text-xs font-extrabold text-slate-600">
              {periodSel.mode === 'friday' ? 'הוצאות ישירות לשישי' : 'הוצאות ישירות וכלליות'}
            </span>
            {renderComparisonBadge(currentMetrics.expenses, prevMetrics.expenses, true)}
          </div>
          <div className="text-2xl font-extrabold text-red-600">
            {formatILS(currentMetrics.expenses)}
          </div>
          <div className="flex items-center justify-between text-[11px]">
            <span className="text-slate-400">קודם: {formatILS(prevMetrics.expenses)}</span>
            <span className="font-bold text-red-700">לפירוט ‹</span>
          </div>
        </button>

        {/* 3. רווח תפעולי (שישי) / רווח נקי סופי (תקופה) — לחיץ לפירוט */}
        <button
          type="button"
          onClick={() => openFridayDrilldown('revenue')}
          className={`text-right rounded-2xl border-2 p-4 shadow-soft space-y-2 cursor-pointer transition-colors ${
            currentMetrics.netProfit >= 0
              ? 'bg-emerald-50/50 border-emerald-300 hover:border-emerald-500'
              : 'bg-red-50/50 border-red-300 hover:border-red-500'
          }`}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="text-xs font-extrabold text-slate-800">
              {periodSel.mode === 'friday' ? 'רווח תפעולי' : 'רווח נקי סופי'}
            </span>
            {renderComparisonBadge(currentMetrics.netProfit, prevMetrics.netProfit)}
          </div>
          <div
            className={`text-2xl font-extrabold ${
              currentMetrics.netProfit >= 0 ? 'text-emerald-800' : 'text-red-700'
            }`}
          >
            {formatILS(currentMetrics.netProfit)}
          </div>
          <div className="flex items-center justify-between text-[11px] text-slate-500">
            <span>קודם: {formatILS(prevMetrics.netProfit)}</span>
            <span className="font-bold text-slate-700">לפירוט ‹</span>
          </div>
        </button>

        {/* 4. כמות מוצרים שהוזמנו */}
        <div className="bg-white rounded-2xl border border-[#E8D5BE] p-4 shadow-soft space-y-2">
          <div className="flex items-center justify-between gap-1">
            <span className="text-xs font-extrabold text-slate-600 flex items-center gap-1">
              <ShoppingBag className="w-3.5 h-3.5 text-[#C85A17]" />
              <span>מוצרים שהוזמנו</span>
            </span>
            {renderComparisonBadge(currentMetrics.unitsOrdered, prevMetrics.unitsOrdered)}
          </div>
          <div className="text-2xl font-extrabold text-slate-900">
            {currentMetrics.unitsOrdered.toLocaleString('he-IL')} יח׳
          </div>
          <div className="text-[11px] text-slate-400">
            קודם: {prevMetrics.unitsOrdered.toLocaleString('he-IL')} יח׳
          </div>
        </div>

        {/* 5. כמות לקוחות שהזמינו */}
        <div className="col-span-2 lg:col-span-1 bg-white rounded-2xl border border-[#E8D5BE] p-4 shadow-soft space-y-2">
          <div className="flex items-center justify-between gap-1">
            <span className="text-xs font-extrabold text-slate-600 flex items-center gap-1">
              <Users className="w-3.5 h-3.5 text-[#C85A17]" />
              <span>לקוחות שהזמינו</span>
            </span>
            {renderComparisonBadge(currentMetrics.uniqueCustomers, prevMetrics.uniqueCustomers)}
          </div>
          <div className="text-2xl font-extrabold text-slate-900">
            {currentMetrics.uniqueCustomers} לקוחות
          </div>
          <div className="text-[11px] text-slate-400">
            קודם: {prevMetrics.uniqueCustomers} לקוחות
          </div>
        </div>
      </div>

      {/* שכבת הוצאות 2: תובנה נפתחת לשישי בודד OR סיכום 3 שורות לתקופה */}
      {periodSel.mode === 'friday' && singleFridayOverheadInsight && singleFridayOverheadInsight.monthTotal > 0 ? (
        <div className="rounded-2xl border border-indigo-200 bg-indigo-50/40 overflow-hidden text-xs tabular-nums">
          <button
            type="button"
            onClick={() => setFridayOverheadOpen((v) => !v)}
            className="w-full px-4 py-2.5 flex items-center justify-between gap-2 font-extrabold text-indigo-950 hover:bg-indigo-50/80 transition-colors"
          >
            <span>
              ⓘ הוצאות כלליות החודש: {formatILS(singleFridayOverheadInsight.monthTotal)} {fridayOverheadOpen ? '▴' : '▾'}
            </span>
            <span className="text-[11px] text-indigo-700">
              {fridayOverheadOpen ? 'סגור' : 'לתובנה ופירוט מהכרטסת'}
            </span>
          </button>
          {fridayOverheadOpen && (
            <div className="px-4 pb-3.5 pt-2 border-t border-indigo-200/70 space-y-2.5 text-slate-700">
              <div className="p-2.5 rounded-xl bg-white border border-indigo-100 space-y-1 font-bold">
                <div>
                  {formatILS(singleFridayOverheadInsight.monthTotal)} בחודש ÷ {singleFridayOverheadInsight.fridaysInMonth} ימי שישי ={' '}
                  <strong className="text-indigo-900">{formatILS(singleFridayOverheadInsight.perFridayShare)} לשישי</strong> → נטו מוערך לשישי:{' '}
                  <strong className={singleFridayOverheadInsight.estimatedFridayNetAfterOverhead >= 0 ? 'text-emerald-700' : 'text-red-600'}>
                    {formatILS(singleFridayOverheadInsight.estimatedFridayNetAfterOverhead)}
                  </strong>
                </div>
                {singleFridayOverheadInsight.hasLargeExpense && (
                  <div className="text-[11px] text-slate-600">
                    בפריסה ל-3 חודשים: <strong>{formatILS(singleFridayOverheadInsight.spread3Months)}</strong> לחודש | לחצי שנה:{' '}
                    <strong>{formatILS(singleFridayOverheadInsight.spread6Months)}</strong> לחודש
                  </div>
                )}
              </div>
              <div className="space-y-1">
                {singleFridayOverheadInsight.transactions.map((tx) => (
                  <div key={tx.id} className="flex items-center justify-between gap-2 bg-white/90 px-3 py-1.5 rounded-xl border border-indigo-100">
                    <span className="font-bold text-slate-800 truncate">
                      {tx.recurring_expense_template_id ? '🔄 ' : ''}{tx.category}
                      <span className="text-[11px] text-slate-400 font-normal"> · {tx.date}</span>
                    </span>
                    <span className="font-extrabold text-red-700 shrink-0">{formatILS(tx.amount)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      ) : periodSel.mode !== 'friday' ? (
        <div className="rounded-2xl border border-[#E8D5BE] bg-white shadow-soft divide-y divide-[#F1E6D8] text-xs tabular-nums overflow-hidden">
          <div className="px-4 py-2.5 flex items-center justify-between">
            <span className="font-bold text-slate-700">1. רווח תפעולי מימי שישי בתקופה</span>
            <span className="font-extrabold text-slate-900">{formatILS(currentMetrics.operatingProfitFromFridays)}</span>
          </div>
          <button
            type="button"
            onClick={() => openExpensesLedger(undefined, 'period_overhead')}
            className="w-full px-4 py-2.5 flex items-center justify-between hover:bg-indigo-50/40 transition-colors text-right"
          >
            <span className="font-bold text-indigo-900 flex items-center gap-1">
              <span>2. פחות: הוצאות כלליות / גדולות בתקופה</span>
              <ChevronLeft className="w-3.5 h-3.5 text-indigo-500" />
            </span>
            <span className="font-extrabold text-red-600">-{formatILS(currentMetrics.periodOverheadExpenses)}</span>
          </button>
          <div className="px-4 py-2.5 bg-[#FAF6F0] flex items-center justify-between">
            <span className="font-extrabold text-slate-900">3. רווח נקי סופי לתקופה</span>
            <span className={`font-black text-sm ${currentMetrics.netProfit >= 0 ? 'text-emerald-700' : 'text-red-600'}`}>
              {formatILS(currentMetrics.netProfit)}
            </span>
          </div>
        </div>
      ) : null}

      {/* גרף אינטראקטיבי של מכירות ורווחים לפי ימי שישי או חודשים */}
      <section className="bg-white rounded-3xl border border-[#E8D5BE] shadow-soft p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="font-serif text-xl font-bold text-slate-900 flex items-center gap-2">
              <BarChart3 className="w-5 h-5 text-[#C85A17]" />
              <span>
                גרף מכירות ורווח נקי ({periodSel.mode === 'all' ? 'לפי חודשים' : 'לפי ימי שישי'})
              </span>
            </h3>
            <p className="text-xs text-slate-500">
              לחץ על כל עמודה להצגת פירוט מלא של הכנסות, הוצאות, רווח נקי וכמות הזמנות.
            </p>
          </div>
          <div className="flex items-center gap-4 text-xs font-bold">
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-sm bg-[#C85A17]" />
              <span>הכנסות (מכירות)</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-sm bg-emerald-600" />
              <span>רווח נקי</span>
            </span>
          </div>
        </div>

        {/* פירוט העמודה הנבחרת — כל מדד לחיץ לפירוט המקור */}
        {activeChartPoint && (
          <div className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] flex flex-wrap items-center justify-between gap-2 text-xs tabular-nums">
            <span className="font-extrabold text-slate-900">{activeChartPoint.fullLabel}</span>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => openFridayDrilldown('revenue', activeChartPoint.fridayIso)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white hover:bg-[#FFF7ED] border border-[#E8D5BE] cursor-pointer transition-colors"
              >
                <span>הכנסות:</span>
                <strong className="text-[#C85A17]">{formatILS(activeChartPoint.revenue)}</strong>
                <ChevronLeft className="w-3 h-3 text-slate-400" />
              </button>
              <button
                type="button"
                onClick={() => openFridayDrilldown('expenses', activeChartPoint.fridayIso)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white hover:bg-red-50 border border-red-200 cursor-pointer transition-colors"
              >
                <span>הוצאות:</span>
                <strong className="text-red-600">{formatILS(activeChartPoint.expenses)}</strong>
                <ChevronLeft className="w-3 h-3 text-red-400" />
              </button>
              <button
                type="button"
                onClick={() => openFridayDrilldown('revenue', activeChartPoint.fridayIso)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white hover:bg-emerald-50 border border-emerald-200 cursor-pointer transition-colors"
              >
                <span>רווח נקי:</span>
                <strong
                  className={
                    activeChartPoint.netProfit >= 0 ? 'text-emerald-700' : 'text-red-600'
                  }
                >
                  {formatILS(activeChartPoint.netProfit)}
                </strong>
                <ChevronLeft className="w-3 h-3 text-slate-400" />
              </button>
              <button
                type="button"
                onClick={() => openFridayDrilldown('revenue', activeChartPoint.fridayIso)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-white hover:bg-slate-50 border border-[#E8D5BE] cursor-pointer transition-colors"
              >
                <span>מוצרים:</span>
                <strong>{activeChartPoint.unitsOrdered} יח׳</strong>
                <span className="text-slate-500">({activeChartPoint.uniqueCustomers} לקוחות)</span>
                <ChevronLeft className="w-3 h-3 text-slate-400" />
              </button>
            </div>
          </div>
        )}

        {/* עמודות הגרף */}
        <div className="h-52 pt-4 pb-2 px-2 flex items-end justify-between gap-2 border-b border-[#E8D5BE]">
          {chartSeries.map((pt, idx) => {
            const revHeightPct = Math.max(6, Math.round((pt.revenue / maxChartVal) * 100));
            const profitHeightPct = Math.max(
              6,
              Math.round((Math.max(0, pt.netProfit) / maxChartVal) * 100)
            );
            const isSelected =
              selectedChartIndex === idx ||
              (selectedChartIndex === null && idx === chartSeries.length - 1);

            return (
              <button
                key={pt.label + idx}
                type="button"
                onClick={() => setSelectedChartIndex(idx)}
                className={`flex-1 h-full flex flex-col justify-end items-center gap-1.5 rounded-xl p-1 transition-colors ${
                  isSelected ? 'bg-[#FFF7ED] ring-1 ring-[#C85A17]' : 'hover:bg-[#FAF6F0]'
                }`}
              >
                <div className="w-full flex-1 flex items-end justify-center gap-1 px-1">
                  <div
                    style={{ height: `${revHeightPct}%` }}
                    className="w-3 sm:w-4 rounded-t-md bg-[#C85A17] transition-all"
                    title={`הכנסות: ${formatILS(pt.revenue)}`}
                  />
                  <div
                    style={{ height: `${profitHeightPct}%` }}
                    className={`w-3 sm:w-4 rounded-t-md transition-all ${
                      pt.netProfit >= 0 ? 'bg-emerald-600' : 'bg-red-500'
                    }`}
                    title={`רווח נקי: ${formatILS(pt.netProfit)}`}
                  />
                </div>
                <span className="text-[10px] font-extrabold text-slate-700 tabular-nums truncate max-w-full">
                  {pt.label}
                </span>
              </button>
            );
          })}
        </div>
      </section>
        </>
      )}

      {/* תת-מסך 1 ב-'יומן וקופה': כרטסת תנועות מאוחדת (מסוננת בדיוק לפי periodBounds + סוג/סטטוס) */}
      {viewMode === 'journal' && journalSubTab === 'ledger' && (
        <div className="space-y-4">
          {/* פס סיכום מפריד נקי (4 כרטיסים רספונסיביים): הכנסות בפועל | הוצאות ששולמו | הוצאות לתשלום | יתרות זכות לקוחות */}
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2.5 tabular-nums">
            <div className="p-3 rounded-2xl bg-emerald-50/70 border border-emerald-200">
              <div className="text-[11px] font-bold text-emerald-800">הכנסות בפועל</div>
              <div className="text-base sm:text-lg font-black text-emerald-700 mt-0.5">
                {formatILS(periodCashflowSummary.actualIncome)}
              </div>
              {periodCashflowSummary.openingBalancesTotal > 0 && (
                <div className="text-[10px] font-bold text-slate-500 mt-0.5">
                  יתרות פתיחה (מחוץ לתזרים): {formatILS(periodCashflowSummary.openingBalancesTotal)}
                </div>
              )}
            </div>
            <div className="p-3 rounded-2xl bg-red-50/70 border border-red-200">
              <div className="text-[11px] font-bold text-red-800">הוצאות ששולמו</div>
              <div className="text-base sm:text-lg font-black text-red-700 mt-0.5">
                {formatILS(periodCashflowSummary.paidExpenses)}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setLedgerFilter('unpaid')}
              className="text-right p-3 rounded-2xl bg-orange-50/80 hover:bg-orange-100/70 border border-orange-200 transition-colors cursor-pointer"
            >
              <div className="text-[11px] font-bold text-orange-900">הוצאות לתשלום (טרם שולם)</div>
              <div className="text-base sm:text-lg font-black text-orange-800 mt-0.5">
                {formatILS(periodCashflowSummary.openDebts)}
              </div>
            </button>
            <button
              type="button"
              onClick={() => setLedgerFilter('credits')}
              className="text-right p-3 rounded-2xl bg-sky-50/80 hover:bg-sky-100/70 border border-sky-200 transition-colors cursor-pointer"
            >
              <div className="text-[11px] font-bold text-sky-900 flex items-center justify-between gap-1">
                <span>יתרות זכות לקוחות</span>
                <span className="text-[10px] text-sky-700">({customerCreditsSummary.customers.length})</span>
              </div>
              <div className="text-base sm:text-lg font-black text-sky-800 mt-0.5">
                {formatILS(customerCreditsSummary.total)}
              </div>
            </button>
          </div>

          <section className="bg-white rounded-3xl border border-[#E8D5BE] shadow-soft p-4 sm:p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 className="font-serif text-xl font-bold text-slate-900 flex items-center gap-2">
                <Wallet className="w-5 h-5 text-[#C85A17]" />
                <span>
                  {ledgerFilter === 'credits'
                    ? `יתרות זכות לקוחות (${customerCreditsSummary.customers.length})`
                    : `כרטסת תנועות (${periodFilteredTransactions.length})`}
                </span>
              </h3>
              <div className="flex items-center gap-1 flex-wrap">
                {(
                  [
                    { key: 'all', label: 'הכל' },
                    { key: 'income', label: 'הכנסות' },
                    { key: 'expense', label: 'הוצאות' },
                    { key: 'unpaid', label: 'הוצאות לתשלום' },
                    { key: 'paid', label: 'שולם בפועל' },
                    { key: 'credits', label: `יתרות זכות (${customerCreditsSummary.customers.length})` },
                  ] as const
                ).map((flt) => (
                  <button
                    key={flt.key}
                    type="button"
                    onClick={() => setLedgerFilter(flt.key)}
                    className={`px-2.5 py-1 rounded-xl text-[11px] font-extrabold border transition-colors ${
                      ledgerFilter === flt.key
                        ? 'bg-[#1E242B] text-white border-[#1E242B]'
                        : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE] hover:bg-amber-50'
                    }`}
                  >
                    {flt.label}
                  </button>
                ))}
              </div>
            </div>

            {ledgerFilter === 'credits' ? (
              customerCreditsSummary.customers.length === 0 ? (
                <div className="py-8 text-center text-sm font-bold text-slate-500">
                  אין כרגע לקוחות או סיטונאים ביתרת זכות.
                </div>
              ) : (
                <div className="divide-y divide-[#F3E9DC]">
                  {customerCreditsSummary.customers.map(({ user: u, balance }) => (
                    <div key={u.id} className="py-3 flex items-center justify-between gap-3 text-xs tabular-nums">
                      <div className="min-w-0">
                        <div className="font-extrabold text-sm text-slate-900">{u.name}</div>
                        <div className="text-[11px] text-slate-500">
                          {u.role === 'supplier' ? 'ספק / סיטונאי' : 'לקוח'} · זכות פתוחה בכרטסת
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <span className="font-black text-sm text-emerald-700">
                          זכות {formatILS(balance)}
                        </span>
                        <button
                          type="button"
                          onClick={() => openContactById(u.id)}
                          className="px-3 py-1.5 rounded-xl bg-sky-50 hover:bg-sky-100 border border-sky-200 text-sky-900 font-extrabold text-[11px]"
                        >
                          פתח כרטסת ›
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )
            ) : loading ? (
              <div className="py-8 text-center text-sm text-slate-400">טוען כרטסת תנועות...</div>
            ) : periodFilteredTransactions.length === 0 ? (
              <div className="py-8 text-center space-y-2">
                <div className="text-sm font-bold text-slate-500">
                  אין תנועות בתאריך/סינון זה ({periodBounds.current.label}).
                </div>
              </div>
            ) : (() => {
              const usersById = new Map(users.map((u) => [Number(u.id), u]));
              const ordersById = new Map(orders.map((o) => [Number(o.id), o]));
              return (
                <>
                  {/* תצוגת דסקטופ (md+): טבלת 6 עמודות מיושרת */}
                  <div className="hidden md:block overflow-x-auto">
                    <table className="w-full text-right text-xs border-collapse">
                      <thead>
                        <tr className="border-b border-[#E8D5BE] text-[11px] font-extrabold text-slate-500">
                          <th className="py-2 px-2">מזהה לקוח</th>
                          <th className="py-2 px-2">סוג תנועה</th>
                          <th className="py-2 px-2">סכום</th>
                          <th className="py-2 px-2">זכות / חובה</th>
                          <th className="py-2 px-2">תאריך תשלום</th>
                          <th className="py-2 px-2">שיוך להזמנה / מקדמה</th>
                          <th className="py-2 px-2 text-left">פעולות</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#F3E9DC]">
                        {periodFilteredTransactions.map((t) => {
                          const row = formatLedgerRow6Fields(t, { usersById, ordersById });
                          const isUnpaidExpense =
                            t.type === 'expense' && (t.status === 'unpaid' || t.is_paid === false);
                          const isPendingIncome = t.type === 'income' && t.status === 'pending';
                          return (
                            <tr key={t.id} className="hover:bg-[#FFFBF7]">
                              <td className="py-2.5 px-2 whitespace-nowrap">
                                <div className="font-black text-slate-900 tabular-nums">{row.customerNumberLabel}</div>
                                {row.customerName && t.user_id && (
                                  <button
                                    type="button"
                                    onClick={() => openContactById(t.user_id!)}
                                    className="text-[11px] font-bold text-[#C85A17] hover:underline block truncate max-w-[120px]"
                                  >
                                    {row.customerName}
                                  </button>
                                )}
                              </td>
                              <td className="py-2.5 px-2">
                                <div className="flex items-center gap-1 flex-wrap">
                                  <span className="font-extrabold text-slate-900">{row.txTypeLabel}</span>
                                  {row.paymentMethodLabel && (
                                    <span className="px-1.5 py-0.5 rounded-full bg-[#FAF6F0] border border-[#E8D5BE] text-[10px] font-bold text-slate-600">
                                      {row.paymentMethodLabel}
                                    </span>
                                  )}
                                  {isPendingIncome && (
                                    <span className="px-1.5 py-0.5 rounded-full bg-sky-100 text-sky-900 text-[10px] font-extrabold">
                                      ממתין לאישור
                                    </span>
                                  )}
                                  {isUnpaidExpense && (
                                    <span className="px-1.5 py-0.5 rounded-full bg-orange-100 text-orange-900 text-[10px] font-extrabold">
                                      לא שולם
                                    </span>
                                  )}
                                  <PaymentProofViewerButton proofImage={t.payment_proof_image} reference={t.reference} />
                                </div>
                              </td>
                              <td className="py-2.5 px-2 whitespace-nowrap tabular-nums">
                                <span
                                  dir="ltr"
                                  className={`inline-block font-black text-sm ${
                                    row.side === 'credit' ? 'text-emerald-700' : 'text-red-600'
                                  }`}
                                >
                                  {row.signedAmountText}
                                </span>
                              </td>
                              <td className="py-2.5 px-2 whitespace-nowrap">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                                    row.side === 'credit'
                                      ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                      : 'bg-red-50 text-red-700 border border-red-200'
                                  }`}
                                >
                                  {row.sideLabel}
                                </span>
                              </td>
                              <td className="py-2.5 px-2 whitespace-nowrap text-slate-700 font-bold tabular-nums">
                                <span dir="ltr" className="inline-block">{row.paymentDateDisplay}</span>
                              </td>
                              <td className="py-2.5 px-2 text-slate-700 font-semibold">
                                {row.isEditableCustomerPayment ? (
                                  <button
                                    type="button"
                                    onClick={() => setEditingPaymentTx(t)}
                                    className={`px-2 py-1 rounded-lg border text-[11px] font-extrabold text-right transition-colors ${
                                      row.allocationKind === 'order'
                                        ? 'bg-indigo-50 hover:bg-indigo-100 border-indigo-200 text-indigo-900'
                                        : 'bg-amber-50 hover:bg-amber-100 border-amber-300 text-amber-950'
                                    }`}
                                  >
                                    {row.allocationStripLabel}
                                  </button>
                                ) : (
                                  <span className="px-2 py-1 rounded-lg bg-slate-50 border border-slate-200 text-[11px] font-bold text-slate-700 inline-block">
                                    {row.allocationStripLabel}
                                  </span>
                                )}
                              </td>
                              <td className="py-2.5 px-2 whitespace-nowrap">
                                <div className="flex items-center justify-end gap-1">
                                  {isPendingIncome && (
                                    <>
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          await apiFetch(`/api/transactions/${t.id}/approve`, { method: 'POST' });
                                          await loadAll();
                                        }}
                                        className="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-extrabold"
                                      >
                                        ✓ אשר
                                      </button>
                                      <button
                                        type="button"
                                        onClick={async () => {
                                          if (!window.confirm('לדחות ולמחוק את דיווח התשלום הממתין?')) return;
                                          await apiFetch(`/api/transactions/${t.id}/reject`, { method: 'POST' });
                                          await loadAll();
                                        }}
                                        className="px-2 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[10px] font-extrabold"
                                      >
                                        דחה
                                      </button>
                                    </>
                                  )}
                                  {isUnpaidExpense && (
                                    <button
                                      type="button"
                                      onClick={() => openMarkPaidModal(t)}
                                      className="px-2 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-extrabold"
                                    >
                                      ✓ שולם
                                    </button>
                                  )}
                                  {row.isEditableCustomerPayment && (
                                    <button
                                      type="button"
                                      aria-label="ערוך תשלום ושיוך להזמנה"
                                      title="ערוך תשלום ושיוך להזמנה"
                                      onClick={() => setEditingPaymentTx(t)}
                                      className="min-w-[32px] min-h-[32px] rounded-lg hover:bg-indigo-50 text-indigo-700 inline-flex items-center justify-center"
                                    >
                                      <Pencil className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                  {t.type === 'expense' && (
                                    <button
                                      type="button"
                                      onClick={() => openExpenseModal('weekly', t)}
                                      className="min-w-[32px] min-h-[32px] rounded-lg hover:bg-slate-100 text-slate-500 inline-flex items-center justify-center"
                                      title="ערוך"
                                    >
                                      <Edit3 className="w-3.5 h-3.5" />
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => setDeleteTxId(t.id)}
                                    className="min-w-[32px] min-h-[32px] rounded-lg hover:bg-red-50 text-slate-400 hover:text-red-600 inline-flex items-center justify-center"
                                    title="מחק"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  {/* תצוגת מובייל (360px): כרטיס קומפקטי מסודר של 2–3 שורות עם 6 השדות */}
                  <div className="md:hidden divide-y divide-[#F3E9DC]">
                    {periodFilteredTransactions.map((t) => {
                      const row = formatLedgerRow6Fields(t, { usersById, ordersById });
                      const isUnpaidExpense =
                        t.type === 'expense' && (t.status === 'unpaid' || t.is_paid === false);
                      const isPendingIncome = t.type === 'income' && t.status === 'pending';
                      return (
                        <div key={t.id} className="py-2.5 space-y-1.5 text-xs">
                          {/* שורה 1: מזהה לקוח + שם + סוג תנועה + אמצעי תשלום | סכום (dir="ltr") + תגית זכות/חובה */}
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0 flex items-center gap-1.5 flex-wrap">
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-800 text-[10px] font-black tabular-nums">
                                #{row.customerNumberLabel}
                              </span>
                              {row.customerName && t.user_id && (
                                <button
                                  type="button"
                                  onClick={() => openContactById(t.user_id!)}
                                  className="text-[#C85A17] font-extrabold truncate max-w-[110px]"
                                >
                                  {row.customerName}
                                </button>
                              )}
                              <span className="font-extrabold text-slate-900">{row.txTypeLabel}</span>
                              {row.paymentMethodLabel && (
                                <span className="px-1.5 py-0.5 rounded-full bg-[#FAF6F0] border border-[#E8D5BE] text-[10px] font-bold text-slate-600">
                                  {row.paymentMethodLabel}
                                </span>
                              )}
                            </div>
                            <div className="flex items-center gap-1.5 shrink-0 tabular-nums">
                              <span
                                dir="ltr"
                                className={`inline-block font-black text-sm ${
                                  row.side === 'credit' ? 'text-emerald-700' : 'text-red-600'
                                }`}
                              >
                                {row.signedAmountText}
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${
                                  row.side === 'credit'
                                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                    : 'bg-red-50 text-red-700 border border-red-200'
                                }`}
                              >
                                {row.sideLabel}
                              </span>
                            </div>
                          </div>

                          {/* שורה 2: תאריך תשלום בפועל בלבד (נקי — ללא תאריך השישי של ההזמנה) + אייקוני עריכה ומחיקה */}
                          <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600">
                            <div className="min-w-0 flex items-center gap-1.5">
                              <span>
                                תאריך תשלום:{' '}
                                <strong dir="ltr" className="inline-block text-slate-800 tabular-nums">
                                  {row.paymentDateDisplay}
                                </strong>
                              </span>
                              <PaymentProofViewerButton proofImage={t.payment_proof_image} reference={t.reference} />
                            </div>
                            <div className="flex items-center gap-1 shrink-0">
                              {isPendingIncome && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    await apiFetch(`/api/transactions/${t.id}/approve`, { method: 'POST' });
                                    await loadAll();
                                  }}
                                  className="px-2 py-0.5 rounded-lg bg-emerald-600 text-white text-[10px] font-extrabold"
                                >
                                  ✓ אשר
                                </button>
                              )}
                              {isUnpaidExpense && (
                                <button
                                  type="button"
                                  onClick={() => openMarkPaidModal(t)}
                                  className="px-2 py-0.5 rounded-lg bg-emerald-600 text-white text-[10px] font-extrabold"
                                >
                                  ✓ שולם
                                </button>
                              )}
                              {row.isEditableCustomerPayment && (
                                <button
                                  type="button"
                                  aria-label="ערוך תשלום ושיוך להזמנה"
                                  title="ערוך תשלום ושיוך להזמנה"
                                  onClick={() => setEditingPaymentTx(t)}
                                  className="min-w-[32px] min-h-[32px] rounded-lg hover:bg-indigo-50 text-indigo-700 inline-flex items-center justify-center"
                                >
                                  <Pencil className="w-3.5 h-3.5" />
                                </button>
                              )}
                              {t.type === 'expense' && (
                                <button
                                  type="button"
                                  onClick={() => openExpenseModal('weekly', t)}
                                  className="min-w-[32px] min-h-[32px] rounded-lg hover:bg-slate-100 text-slate-500 inline-flex items-center justify-center"
                                  title="ערוך"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => setDeleteTxId(t.id)}
                                className="min-w-[32px] min-h-[32px] rounded-lg hover:bg-red-50 text-slate-400 hover:text-red-600 inline-flex items-center justify-center"
                                title="מחק"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </div>

                          {/* שורה 3: רצועה צבעונית נפרדת לשיוך להזמנה / מקדמה / תיאור הוצאה */}
                          {row.isEditableCustomerPayment ? (
                            <button
                              type="button"
                              onClick={() => setEditingPaymentTx(t)}
                              className={`w-full text-right px-2.5 py-1.5 rounded-xl border text-[11px] font-extrabold transition-colors ${
                                row.allocationKind === 'order'
                                  ? 'bg-indigo-50 hover:bg-indigo-100 border-indigo-200 text-indigo-900'
                                  : 'bg-amber-50 hover:bg-amber-100 border-amber-300 text-amber-950'
                              }`}
                            >
                              {row.allocationStripLabel}
                            </button>
                          ) : (
                            <div className="px-2.5 py-1.5 rounded-xl bg-slate-50 border border-slate-200 text-[11px] font-bold text-slate-700">
                              {row.allocationStripLabel}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              );
            })()}
          </section>
        </div>
      )}

      {/* תת-מסך 2 ב-'יומן וקופה': הוצאות (כפתור אחד ממורכז + הזן הוצאה + תבניות מתחדשות + הוצאות בתקופה) */}
      {viewMode === 'journal' && journalSubTab === 'expenses' && (
        <div className="space-y-4">
          <div className="flex justify-center">
            <button
              type="button"
              onClick={() => openExpensesLedger(periodSel.mode === 'friday' ? periodSel.fridayDate : undefined, 'all')}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-2xl bg-[#1E242B] hover:bg-slate-800 text-white font-extrabold text-xs shadow-sm"
            >
              <Plus className="w-4 h-4" />
              <span>הזן הוצאה</span>
            </button>
          </div>

          {/* תבניות הוצאות קבועות / מתחדשות */}
          <section className="bg-white rounded-3xl border border-[#E8D5BE] shadow-soft p-4 sm:p-5 space-y-3.5">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <Repeat className="w-5 h-5 text-purple-600" />
                <div>
                  <h3 className="font-serif text-lg font-bold text-slate-900">
                    הוצאות מתחדשות אוטומטיות ({fixedExpenses.length})
                  </h3>
                  <p className="text-xs text-slate-500">
                    נרשמות אוטומטית בכרטסת התנועות בכל שישי ב-06:00 כחובה עד לסימון תשלום בפועל.
                  </p>
                </div>
              </div>
            </div>

            {fixedExpenses.length === 0 ? (
              <div className="py-4 text-center text-xs text-slate-400">
                אין עדיין הוצאות מתחדשות מוגדרות.
              </div>
            ) : (
              <div className="space-y-2">
                {fixedExpenses.map((f) => {
                  const hist = templateHistoryMap.get(f.id) || { count: 0, total: 0, entries: [] };
                  const interval = Math.max(1, Number(f.interval_count) || 1);
                  const freqText =
                    f.frequency === 'monthly'
                      ? interval === 1
                        ? 'כל חודש'
                        : `כל ${interval} חודשים`
                      : interval === 1
                      ? 'כל שבוע'
                      : `כל ${interval} שבועות`;
                  const scopeVal = f.scope || (f.frequency === 'monthly' ? 'period_overhead' : 'friday_direct');
                  const missingStart = !f.start_date;
                  return (
                    <div
                      key={f.id}
                      className={`p-3 rounded-2xl border space-y-2 ${
                        f.is_active ? 'bg-[#FAF6F0] border-[#E8D5BE]' : 'bg-slate-50 border-slate-200 opacity-60'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-extrabold text-xs text-slate-900">🔄 {f.name}</span>
                            <span className="px-1.5 py-0.5 rounded bg-purple-100 text-purple-900 text-[10px] font-bold">
                              {freqText} · {f.scheduled_time || '06:00'}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                scopeVal === 'period_overhead'
                                  ? 'bg-indigo-50 text-indigo-800 border border-indigo-200'
                                  : 'bg-amber-50 text-amber-900 border border-amber-200'
                              }`}
                            >
                              {scopeVal === 'period_overhead' ? 'כללית' : 'שישי'}
                            </span>
                            {missingStart && (
                              <span className="px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-950 text-[10px] font-extrabold">
                                ⚠ חסר תאריך התחלה — השלם בעריכה
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-600 tabular-nums">
                            {f.start_date && <span>מתאריך {f.start_date} · </span>}
                            נרשמה בפועל: <strong>{hist.count} פעמים</strong> ({formatILS(hist.total)})
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0 tabular-nums">
                          <span className="font-black text-sm text-red-700">{formatILS(f.amount)}</span>
                          <button
                            type="button"
                            onClick={() => toggleFixed(f.id)}
                            className={`px-2 py-0.5 rounded-lg text-[10px] font-extrabold ${
                              f.is_active ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-600'
                            }`}
                          >
                            {f.is_active ? 'פעיל' : 'מושהה'}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingFixed(f);
                              setFixedForm({
                                name: f.name,
                                amount: String(f.amount),
                                frequency: f.frequency,
                                interval_count: String(f.interval_count || 1),
                                start_date: f.start_date || '',
                                scheduled_time: f.scheduled_time || '06:00',
                                scope: f.scope || (f.frequency === 'monthly' ? 'period_overhead' : 'friday_direct'),
                                category: f.category || 'אחר',
                                payment_method: f.payment_method,
                              });
                              setShowFixedModal(true);
                            }}
                            className="p-1.5 text-slate-600 hover:text-slate-900 bg-white rounded-lg border border-[#E8D5BE]"
                            title="עריכה"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => setDeleteFixedId(f.id)}
                            className="p-1.5 text-slate-400 hover:text-red-600"
                            title="מחק"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      {hist.entries.length > 0 && (
                        <div className="flex flex-wrap gap-1 pt-1.5 border-t border-[#E8D5BE]/70">
                          {hist.entries.slice(0, 8).map((en, idx) => (
                            <span
                              key={`${en.date}-${idx}`}
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold tabular-nums border ${
                                en.paid
                                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                  : 'bg-orange-50 border-orange-200 text-orange-800'
                              }`}
                            >
                              {en.date} · {en.paid ? 'שולם ✓' : 'חובה'}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* רשימת הוצאות בתקופה הנבחרת */}
          <section className="bg-white rounded-3xl border border-[#E8D5BE] shadow-soft p-4 sm:p-5 space-y-3">
            <h3 className="font-serif text-lg font-bold text-slate-900">
              הוצאות בתקופה ({activePeriodExpensesSummary.count} · {formatILS(activePeriodExpensesSummary.sum)})
            </h3>
            {periodTransactionsAll.filter((t) => t.type === 'expense').length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-400 font-semibold">
                אין הוצאות מתועדות לתקופה זו ({periodBounds.current.label}).
              </div>
            ) : (
              <div className="divide-y divide-[#F3E9DC]">
                {periodTransactionsAll
                  .filter((t) => t.type === 'expense')
                  .map((t) => {
                    const isUnpaid = t.status === 'unpaid' || t.is_paid === false;
                    const isRec = Boolean(t.recurring_expense_template_id || t.recurring_key);
                    const scope = resolveExpenseScope(t);
                    return (
                      <div key={t.id} className="py-2.5 flex items-center justify-between gap-2 text-xs tabular-nums">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {isRec && <span className="text-purple-700 font-extrabold">🔄</span>}
                            <span className="font-extrabold text-slate-900">{t.category}</span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                scope === 'period_overhead'
                                  ? 'bg-indigo-50 text-indigo-800 border border-indigo-200'
                                  : 'bg-amber-50 text-amber-900 border border-amber-200'
                              }`}
                            >
                              {scope === 'period_overhead' ? 'כללית' : 'שישי'}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold ${
                                isUnpaid
                                  ? 'bg-orange-100 text-orange-900 border border-orange-300'
                                  : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                              }`}
                            >
                              {isUnpaid ? 'חובה (לא שולם)' : 'שולם ✓'}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            {formatHebrewDate(t.friday_date || t.date)}
                            {t.occurred_at && t.occurred_at.length >= 16 ? ` · ${t.occurred_at.slice(11, 16)}` : ''}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          {isUnpaid && (
                            <button
                              type="button"
                              onClick={() => openMarkPaidModal(t)}
                              className="px-2.5 py-1 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-extrabold"
                            >
                              ✓ סמן שולם
                            </button>
                          )}
                          <span className="font-extrabold text-red-700 text-sm">-{formatILS(t.amount)}</span>
                          <button
                            type="button"
                            onClick={() => openExpenseModal('weekly', t)}
                            className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500"
                            title="עריכה"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* =====================================================================
          חלונית קופצת (Modal) ממורכזת ונקייה להזנת הוצאה שבועית / חודשית
      ===================================================================== */}
      {expenseModalMode && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setExpenseModalMode(null)}
        >
          <div
            className="max-w-md w-full bg-white rounded-3xl border border-[#E8D5BE] shadow-card p-5 sm:p-6 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#F3E9DC]">
              <div>
                <h3 className="font-serif text-xl font-extrabold text-slate-900">
                  {editingTx
                    ? 'עריכת הוצאה'
                    : expenseModalMode === 'weekly'
                    ? 'הזנת הוצאה שבועית'
                    : 'הזנת הוצאה חודשית'}
                </h3>
                <p className="text-xs text-slate-500">
                  ההוצאה תתווסף מיד לחישוב הרווח וההפסד.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setExpenseModalMode(null)}
                className="w-8 h-8 rounded-xl bg-[#FAF6F0] hover:bg-slate-200 flex items-center justify-center text-slate-600"
                title="סגור"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveExpenseModal} className="space-y-3.5">
              {/* צ'יפים מהירים לקטגוריות */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  בחר קטגוריה מהירה או הקלד:
                </label>
                <div className="flex flex-wrap gap-1.5 mb-2">
                  {EXPENSE_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      onClick={() =>
                        setExpForm((f) => ({
                          ...f,
                          category: preset.label,
                          payment_method: preset.defaultMethod || f.payment_method,
                        }))
                      }
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors ${
                        expForm.category === preset.label
                          ? 'bg-[#C85A17] text-white'
                          : 'bg-[#FAF6F0] text-slate-700 hover:bg-[#F3E9DC]'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  required
                  value={expForm.category}
                  onChange={(e) => setExpForm({ ...expForm, category: e.target.value })}
                  placeholder="שם הקטגוריה *"
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-bold"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">סכום (₪) *</label>
                  <input
                    type="number"
                    inputMode="decimal"
                    required
                    min="0.01"
                    step="0.01"
                    dir="ltr"
                    placeholder="0.00"
                    value={expForm.amount}
                    onChange={(e) => setExpForm({ ...expForm, amount: e.target.value })}
                    className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left font-extrabold text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">אמצעי תשלום</label>
                  <select
                    value={expForm.payment_method}
                    onChange={(e) =>
                      setExpForm({ ...expForm, payment_method: e.target.value as PaymentMethod })
                    }
                    className="w-full px-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-semibold"
                  >
                    {CORE_PAYMENT_METHODS.map((pm) => (
                      <option key={pm} value={pm}>
                        {PAYMENT_METHOD_LABELS[pm]}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">
                    {expenseModalMode === 'weekly' ? 'שיוך ליום שישי' : 'תאריך הוצאה'}
                  </label>
                  <input
                    type="date"
                    required
                    value={expenseModalMode === 'weekly' ? expForm.friday_date : expForm.date}
                    onChange={(e) =>
                      setExpForm(
                        expenseModalMode === 'weekly'
                          ? { ...expForm, friday_date: e.target.value }
                          : { ...expForm, date: e.target.value }
                      )
                    }
                    className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-semibold"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">תיאור / הערה</label>
                  <input
                    type="text"
                    value={expForm.notes}
                    onChange={(e) => setExpForm({ ...expForm, notes: e.target.value })}
                    placeholder="פירוט אופציונלי..."
                    className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs"
                  />
                </div>
              </div>

              {!editingTx && (
                <label className="flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={expForm.saveAsFixed}
                    onChange={(e) => setExpForm({ ...expForm, saveAsFixed: e.target.checked })}
                    className="rounded border-[#E8D5BE] text-[#C85A17]"
                  />
                  <span>
                    שמור גם כהוצאה קבועה ({expenseModalMode === 'weekly' ? 'שבועית' : 'חודשית'})
                  </span>
                </label>
              )}

              <div className="grid grid-cols-2 gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setExpenseModalMode(null)}
                  className="py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-slate-700 font-bold text-xs"
                >
                  ביטול
                </button>
                <button
                  type="submit"
                  className="py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white font-extrabold text-xs shadow-sm"
                >
                  שמור הוצאה
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* חלונית קופצת להוצאה קבועה */}
      {showFixedModal && (
        <div
          className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setShowFixedModal(false)}
        >
          <div
            className="max-w-sm w-full bg-white rounded-3xl border border-[#E8D5BE] shadow-card p-5 space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2 border-b border-[#F3E9DC]">
              <h3 className="font-serif text-lg font-extrabold text-slate-900">
                {editingFixed ? 'עריכת הוצאה קבועה' : 'הוצאה קבועה חדשה'}
              </h3>
              <button
                type="button"
                onClick={() => setShowFixedModal(false)}
                className="w-8 h-8 rounded-xl bg-[#FAF6F0] flex items-center justify-center text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <form onSubmit={handleSaveFixed} className="space-y-3">
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1">שם ההוצאה *</label>
                <input
                  type="text"
                  required
                  value={fixedForm.name}
                  onChange={(e) => setFixedForm({ ...fixedForm, name: e.target.value })}
                  placeholder="לדוגמה: שכירות דוכן / רואה חשבון"
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-bold"
                />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">סכום (₪) *</label>
                  <input
                    type="number"
                    required
                    min="1"
                    step="0.5"
                    dir="ltr"
                    value={fixedForm.amount}
                    onChange={(e) => setFixedForm({ ...fixedForm, amount: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left font-bold text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-700 mb-1">יחידת תדירות</label>
                  <select
                    value={fixedForm.frequency}
                    onChange={(e) => {
                      const f = e.target.value as 'weekly' | 'monthly';
                      setFixedForm({
                        ...fixedForm,
                        frequency: f,
                        scope: f === 'monthly' ? 'period_overhead' : 'friday_direct',
                      });
                    }}
                    className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-semibold"
                  >
                    <option value="weekly">שבועות</option>
                    <option value="monthly">חודשים</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">כל כמה</label>
                  <input
                    type="number"
                    min="1"
                    max="24"
                    dir="ltr"
                    value={fixedForm.interval_count}
                    onChange={(e) => setFixedForm({ ...fixedForm, interval_count: e.target.value })}
                    className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-center font-bold text-xs tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">תאריך התחלה *</label>
                  <input
                    type="date"
                    required
                    value={fixedForm.start_date}
                    onChange={(e) => setFixedForm({ ...fixedForm, start_date: e.target.value })}
                    className="w-full px-2 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">שעת רישום</label>
                  <input
                    type="time"
                    dir="ltr"
                    value={fixedForm.scheduled_time}
                    onChange={(e) => setFixedForm({ ...fixedForm, scheduled_time: e.target.value })}
                    className="w-full px-2 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold text-center"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">שכבת הוצאה</label>
                  <select
                    value={fixedForm.scope}
                    onChange={(e) => setFixedForm({ ...fixedForm, scope: e.target.value as ExpenseScope })}
                    className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold"
                  >
                    <option value="friday_direct">ישירה לשישי</option>
                    <option value="period_overhead">כללית / תקופתית</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">קטגוריה</label>
                  <select
                    value={fixedForm.category}
                    onChange={(e) => setFixedForm({ ...fixedForm, category: e.target.value })}
                    className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold"
                  >
                    <option value="מאפייה">מאפייה</option>
                    <option value="עובד">עובד</option>
                    <option value="דלק">דלק</option>
                    <option value="אריזות">אריזות</option>
                    <option value="ציוד">ציוד</option>
                    <option value="אחר">אחר</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowFixedModal(false)}
                  className="py-2.5 rounded-xl border border-[#E8D5BE] text-xs font-bold text-slate-600"
                >
                  ביטול
                </button>
                <button
                  type="submit"
                  className="py-2.5 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-xs font-extrabold"
                >
                  שמור
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* מודאל אישור מחיקת תנועה */}
      {deleteTxId !== null && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => setDeleteTxId(null)}
        >
          <div
            className="max-w-xs w-full bg-white rounded-3xl border border-[#E8D5BE] shadow-card p-5 text-center space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-serif text-lg font-extrabold text-slate-900">
              למחוק תנועה זו מהיומן?
            </h3>
            <p className="text-xs text-slate-600">הרווח וההפסד יתעדכנו מיידית.</p>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setDeleteTxId(null)}
                className="py-2 rounded-xl border border-[#E8D5BE] text-xs font-bold text-slate-600"
              >
                ביטול
              </button>
              <button
                type="button"
                onClick={() => handleConfirmDeleteTx(deleteTxId)}
                className="py-2 rounded-xl bg-red-600 text-white text-xs font-extrabold"
              >
                מחק
              </button>
            </div>
          </div>
        </div>
      )}

      {/* מודאל אישור מחיקת הוצאה קבועה */}
      {deleteFixedId !== null && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => setDeleteFixedId(null)}
        >
          <div
            className="max-w-xs w-full bg-white rounded-3xl border border-[#E8D5BE] shadow-card p-5 text-center space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="font-serif text-lg font-extrabold text-slate-900">
              למחוק הוצאה קבועה זו?
            </h3>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setDeleteFixedId(null)}
                className="py-2 rounded-xl border border-[#E8D5BE] text-xs font-bold text-slate-600"
              >
                ביטול
              </button>
              <button
                type="button"
                onClick={() => handleConfirmDeleteFixed(deleteFixedId)}
                className="py-2 rounded-xl bg-red-600 text-white text-xs font-extrabold"
              >
                מחק
              </button>
            </div>
          </div>
        </div>
      )}
      <BakeryLedgerModal
        open={bakeryLedgerOpen}
        onClose={() => setBakeryLedgerOpen(false)}
        onDataChanged={() => void loadAll()}
      />
      <PnLDrilldownModal
        open={pnlDrilldownTrack !== null}
        onClose={() => setPnlDrilldownTrack(null)}
        track={pnlDrilldownTrack || 'revenue'}
        fridayDate={drilldownFriday}
        onOpenBakeryLedger={() => {
          setPnlDrilldownTrack(null);
          setBakeryLedgerOpen(true);
        }}
        onShowAllExpenses={() => {
          setPnlDrilldownTrack(null);
          openExpensesLedger(undefined);
        }}
        onDataChanged={() => void loadAll()}
      />
      {/* מודאל סמן שולם עם שעה ותאריך (אוטומטי עכשיו או ידני) — מעדכן אותה שורה במקום */}
      {markPaidTx && (
        <div
          className="fixed inset-0 z-[105] bg-black/50 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setMarkPaidTx(null)}
        >
          <div
            dir="rtl"
            onClick={(e) => e.stopPropagation()}
            className="max-w-sm w-full bg-white rounded-3xl border border-[#E8D5BE] shadow-card p-5 space-y-4 text-xs"
          >
            <div className="flex items-center justify-between pb-2 border-b border-[#F3E9DC]">
              <h3 className="font-serif text-lg font-extrabold text-slate-900 flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-emerald-600" />
                <span>סימון תשלום בפועל</span>
              </h3>
              <button
                type="button"
                onClick={() => setMarkPaidTx(null)}
                className="p-1.5 rounded-xl bg-[#FAF6F0] text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="px-3 py-2 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] font-bold text-slate-800">
              {markPaidTx.category} · {markPaidTx.date}
            </div>
            <form onSubmit={handleSubmitMarkPaid} className="space-y-3">
              <div className="space-y-1.5">
                <label className="block font-bold text-slate-700">מועד תשלום בפועל:</label>
                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => setMarkPaidMode('auto')}
                    className={`py-2 px-2 rounded-xl border font-extrabold text-[11px] ${
                      markPaidMode === 'auto'
                        ? 'bg-[#1E242B] text-white border-[#1E242B]'
                        : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
                    }`}
                  >
                    אוטומטי (עכשיו)
                  </button>
                  <button
                    type="button"
                    onClick={() => setMarkPaidMode('manual')}
                    className={`py-2 px-2 rounded-xl border font-extrabold text-[11px] ${
                      markPaidMode === 'manual'
                        ? 'bg-[#1E242B] text-white border-[#1E242B]'
                        : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
                    }`}
                  >
                    ידני (תאריך ושעה)
                  </button>
                </div>
                {markPaidMode === 'manual' && (
                  <input
                    type="datetime-local"
                    dir="ltr"
                    required
                    value={markPaidDatetime}
                    onChange={(e) => setMarkPaidDatetime(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] font-bold text-left"
                  />
                )}
              </div>

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">סכום בפועל (₪)</label>
                  <input
                    type="number"
                    min="0.01"
                    step="any"
                    dir="ltr"
                    required
                    value={markPaidAmount}
                    onChange={(e) => setMarkPaidAmount(e.target.value)}
                    className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] font-extrabold text-left tabular-nums"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">אמצעי תשלום</label>
                  <select
                    value={markPaidMethod}
                    onChange={(e) => setMarkPaidMethod(e.target.value as PaymentMethod)}
                    className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] font-bold"
                  >
                    <option value="cash">מזומן</option>
                    <option value="bit">ביט</option>
                    <option value="paybox">פייבוקס</option>
                    <option value="transfer">העברה בנקאית</option>
                    <option value="other">אחר</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block font-bold text-slate-700 mb-1">הערה (אופציונלי)</label>
                <input
                  type="text"
                  value={markPaidNotes}
                  onChange={(e) => setMarkPaidNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7]"
                />
              </div>

              <div className="grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setMarkPaidTx(null)}
                  className="py-2.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-slate-700 font-extrabold"
                >
                  ביטול
                </button>
                <button
                  type="submit"
                  disabled={markPaidBusy}
                  className="py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white font-extrabold"
                >
                  {markPaidBusy ? 'מעדכן...' : '✓ אשר תשלום'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      <OrderPaymentReconcileModal
        open={reconcileModalOpen}
        onClose={() => setReconcileModalOpen(false)}
        orders={orders}
        transactions={transactions}
        users={users}
        products={products}
        deletedTransactionIds={deletedTxMeta.ids}
        deletedUids={deletedTxMeta.uids}
        onReconciled={() => void loadAll()}
      />

      <LedgerPaymentEditModal
        tx={editingPaymentTx}
        users={users}
        orders={orders}
        transactions={transactions}
        onClose={() => setEditingPaymentTx(null)}
        onSaved={loadAll}
      />

      <TransactionDedupModal
        open={dedupModalOpen}
        onClose={() => setDedupModalOpen(false)}
        transactions={transactions}
        onCleaned={() => void loadAll()}
      />

      <ExpensesLedgerModal
        open={expensesLedgerOpen}
        onClose={() => setExpensesLedgerOpen(false)}
        transactions={transactions}
        fixedExpenses={fixedExpenses}
        defaultFridayDate={expensesLedgerFriday}
        initialScopeFilter={expensesLedgerScope}
        onChanged={() => void loadAll()}
      />
    </div>
  );
}
