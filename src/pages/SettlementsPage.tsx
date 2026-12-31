import React, { useEffect, useMemo, useState } from 'react';
import { getIsraelTodayISO } from '../lib/israelDate';
import { Plus, Pencil, Trash2, CheckCircle2, Wallet, HandCoins, Package } from 'lucide-react';
import { BottomSheet } from '../components/BottomSheet';
import { BakeryLedgerModal } from '../components/BakeryLedgerModal';
import { OrderPaymentReconcileModal } from '../components/OrderPaymentReconcileModal';
import { useContactDrawer } from '../context/ContactDrawerContext';
import { useFriday } from '../context/FridayContext';
import {
  computeAllCustomersCreditBalances,
  computeUserLedger,
  findUnlinkedOrderPayments,
} from '../lib/accountingEngine';
import { formatILS } from '../lib/format';
import { scheduleCloudPush } from '../lib/supabaseSync';
import { apiFetch } from '../lib/api';
import type { AdminProduct, Order, Transaction, User } from '../types';

const STORAGE_KEY = 'fsm_settlements_v1';
const SEED_FRIDAY = '2026-12-18';

type MovementCategory =
  | 'opening'
  | 'bakery'
  | 'handoff'
  | 'repayment'
  | 'previous-stock'
  | 'other';

interface SettlementMovement {
  id: string;
  date: string;
  payer: string;
  debtor: string;
  category: MovementCategory;
  description: string;
  amount: number;
  repaidAmount: number;
  affectsOperatingProfit: boolean;
}

interface WalletDeduction {
  fridayDate: string;
  amount: number;
  description: string;
}

interface WalletLedgerEntry {
  id: string;
  date: string;
  fridayDate?: string;
  orderId?: number;
  amount: number;
  description: string;
}

interface CustomerWallet {
  id: string;
  customerName: string;
  paidAt: string;
  amountPaid: number;
  weeklyDeduction: number;
  balance: number;
  costPriceCustomer: boolean;
  notes: string;
  deductions: WalletDeduction[];
  ledger: WalletLedgerEntry[];
}

interface StockNote {
  id: string;
  fridayDate: string;
  product: string;
  quantity: number;
  description: string;
}

interface SettlementsData {
  seeded: boolean;
  movements: SettlementMovement[];
  wallets: CustomerWallet[];
  stockNotes: StockNote[];
  bakeryOutstanding: number;
  bakeryOutstandingDate: string;
}

const CATEGORIES: Array<{ value: MovementCategory; label: string }> = [
  { value: 'opening', label: 'קופת פתיחה / השקעה' },
  { value: 'bakery', label: 'תשלום למאפייה' },
  { value: 'handoff', label: 'הוצאה חד-פעמית / חפיפה' },
  { value: 'repayment', label: 'החזר / קיזוז' },
  { value: 'previous-stock', label: 'משיכה ממלאי קודם' },
  { value: 'other', label: 'אחר' },
];

const emptyData = (): SettlementsData => ({
  seeded: false,
  movements: [],
  wallets: [],
  stockNotes: [],
  bakeryOutstanding: 0,
  bakeryOutstandingDate: SEED_FRIDAY,
});

function createSeed(): SettlementsData {
  return {
    seeded: true,
    movements: [
      {
        id: 'seed-opening-20261218',
        date: SEED_FRIDAY,
        payer: 'אליאב',
        debtor: 'אליה',
        category: 'opening',
        description: 'פתיחת קופה אליאב',
        amount: 423.6,
        repaidAmount: 0,
        affectsOperatingProfit: false,
      },
      {
        id: 'seed-bakery-20261218',
        date: SEED_FRIDAY,
        payer: 'אליאב',
        debtor: 'אליה',
        category: 'bakery',
        description: 'תשלום חלקי למאפייה ע"י אליאב',
        amount: 570,
        repaidAmount: 0,
        affectsOperatingProfit: false,
      },
      {
        id: 'seed-handoff-20261218',
        date: SEED_FRIDAY,
        payer: 'אליאב',
        debtor: 'אליה',
        category: 'handoff',
        description: 'חפיפה, נוכחות ונסיעה למאפייה',
        amount: 500,
        repaidAmount: 0,
        affectsOperatingProfit: false,
      },
    ],
    wallets: [
      {
        id: 'seed-wallet-nahama',
        customerName: 'נחמה גיאת',
        paidAt: SEED_FRIDAY,
        amountPaid: 800,
        weeklyDeduction: 200,
        balance: 600,
        costPriceCustomer: false,
        notes: '',
        deductions: [{ fridayDate: SEED_FRIDAY, amount: 200, description: 'ניכוי שבועי' }],
        ledger: [
          { id: 'seed-nahama-deposit', date: SEED_FRIDAY, amount: 800, description: 'הפקדה מראש' },
          { id: 'seed-nahama-charge', date: SEED_FRIDAY, fridayDate: SEED_FRIDAY, amount: -200, description: 'חיוב לשישי' },
        ],
      },
      {
        id: 'seed-wallet-yair',
        customerName: 'יאיר שרפי (כולל ומשפחות)',
        paidAt: SEED_FRIDAY,
        amountPaid: 1400,
        weeklyDeduction: 0,
        balance: 127,
        costPriceCustomer: true,
        notes: 'עלות הזמנה ל-18/12: ₪1,273',
        deductions: [{ fridayDate: SEED_FRIDAY, amount: 1273, description: 'חיוב עלות הזמנה 18/12' }],
        ledger: [
          { id: 'seed-yair-deposit', date: SEED_FRIDAY, amount: 1400, description: 'הפקדה מראש' },
          { id: 'seed-yair-charge', date: SEED_FRIDAY, fridayDate: SEED_FRIDAY, amount: -1273, description: 'חיוב עלות הזמנה 18/12' },
        ],
      },
    ],
    stockNotes: [],
    bakeryOutstanding: 147.7,
    bakeryOutstandingDate: SEED_FRIDAY,
  };
}

function loadData(): SettlementsData {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return createSeed();
    const parsed = JSON.parse(raw) as Partial<SettlementsData>;
    if (!parsed.seeded) return createSeed();
    return {
      ...emptyData(),
      ...parsed,
      movements: Array.isArray(parsed.movements) ? parsed.movements : [],
      stockNotes: Array.isArray(parsed.stockNotes) ? parsed.stockNotes : [],
      bakeryOutstandingDate: parsed.bakeryOutstandingDate || SEED_FRIDAY,
      wallets: Array.isArray(parsed.wallets)
        ? parsed.wallets.map((wallet) => ({
            ...wallet,
            ledger: Array.isArray(wallet.ledger)
              ? wallet.ledger
              : [
                  ...(Number(wallet.amountPaid) > 0
                    ? [{ id: `${wallet.id}-opening`, date: wallet.paidAt, amount: Number(wallet.amountPaid), description: 'יתרת פתיחה / הפקדה מראש' }]
                    : []),
                  ...(Array.isArray(wallet.deductions)
                    ? wallet.deductions.map((deduction, index) => ({
                        id: `${wallet.id}-legacy-${index}`,
                        date: deduction.fridayDate,
                        fridayDate: deduction.fridayDate,
                        amount: -Number(deduction.amount),
                        description: deduction.description,
                      }))
                    : []),
                ],
          }))
        : [],
    };
  } catch {
    return createSeed();
  }
}

const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const todayISO = () => getIsraelTodayISO();
const inputClass = 'w-full rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] px-3 py-2 text-sm';

const statusLabel = (movement: SettlementMovement) => {
  if (movement.repaidAmount >= movement.amount) return 'הוחזר במלואו';
  if (movement.repaidAmount > 0) return 'הוחזר חלקית';
  return 'פתוח';
};

export function SettlementsPage() {
  const { openContactById } = useContactDrawer();
  const [bakeryLedgerOpen, setBakeryLedgerOpen] = useState(false);
  const [reconcileOpen, setReconcileOpen] = useState(false);
  const [allUsers, setAllUsers] = useState<User[]>([]);
  const [allOrders, setAllOrders] = useState<Order[]>([]);
  const [allProducts, setAllProducts] = useState<AdminProduct[]>([]);
  const [allTransactions, setAllTransactions] = useState<Transaction[]>([]);
  const [deletedTxMeta, setDeletedTxMeta] = useState<{ ids: number[]; uids: string[] }>({
    ids: [],
    uids: [],
  });

  const loadLedgerContext = async () => {
    try {
      const [uRes, oRes, pRes, tRes] = await Promise.all([
        apiFetch<{ users: User[] }>('/api/users').catch(() => ({ users: [] as User[] })),
        apiFetch<{ orders: Order[] }>('/api/orders').catch(() => ({ orders: [] as Order[] })),
        apiFetch<{ products: AdminProduct[] }>('/api/products').catch(() => ({ products: [] as AdminProduct[] })),
        apiFetch<{
          transactions: Transaction[];
          deleted_transaction_ids?: number[];
          deleted_uids?: string[];
        }>('/api/finance/transactions').catch(() => ({ transactions: [] as Transaction[], deleted_transaction_ids: [], deleted_uids: [] })),
      ]);
      setAllUsers(uRes.users || []);
      setAllOrders(oRes.orders || []);
      setAllProducts(pRes.products || []);
      setAllTransactions(tRes.transactions || []);
      setDeletedTxMeta({
        ids: tRes.deleted_transaction_ids || [],
        uids: tRes.deleted_uids || [],
      });
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    void loadLedgerContext();
  }, []);

  // מקור אמת יחיד (2א): זהה 1:1 לחישוב יתרות זכות לקוחות ב-כספים -> כרטסת תנועות
  const ledgerCredits = useMemo(
    () =>
      computeAllCustomersCreditBalances({
        users: allUsers,
        orders: allOrders,
        products: allProducts,
        transactions: allTransactions,
      }),
    [allUsers, allOrders, allProducts, allTransactions]
  );

  const keyAccounts = useMemo(() => {
    return allUsers
      .filter((u) => u.role !== 'admin' && u.role !== 'staff')
      .map((u) => {
        const l = computeUserLedger({
          userId: u.id,
          users: allUsers,
          orders: allOrders,
          products: allProducts,
          transactions: allTransactions,
        });
        return { user: u, balance: l.balance };
      })
      .filter(
        ({ user: u, balance }) =>
          u.role === 'supplier' ||
          u.default_pricing_mode === 'cost' ||
          Math.abs(balance) >= 0.01
      );
  }, [allUsers, allOrders, allProducts, allTransactions]);

  const unlinkedOrders = useMemo(
    () =>
      findUnlinkedOrderPayments({
        orders: allOrders,
        transactions: allTransactions,
        users: allUsers,
        deletedTransactionIds: deletedTxMeta.ids,
        deletedUids: deletedTxMeta.uids,
      }),
    [allOrders, allTransactions, allUsers, deletedTxMeta]
  );
  const { fridayDate } = useFriday();
  const [data, setData] = useState<SettlementsData>(loadData);
  const [movementEditorOpen, setMovementEditorOpen] = useState(false);
  const [walletEditorOpen, setWalletEditorOpen] = useState(false);
  const [stockEditorOpen, setStockEditorOpen] = useState(false);
  const [editingMovementId, setEditingMovementId] = useState<string | null>(null);
  const [editingWalletId, setEditingWalletId] = useState<string | null>(null);
  const [editingStockId, setEditingStockId] = useState<string | null>(null);
  const [extraDeductions, setExtraDeductions] = useState<Record<string, string>>({});
  const [extraDeposits, setExtraDeposits] = useState<Record<string, string>>({});
  const [toast, setToast] = useState('');
  const [movementForm, setMovementForm] = useState<SettlementMovement>({
    id: '',
    date: fridayDate || todayISO(),
    payer: 'אליאב',
    debtor: 'אליה',
    category: 'opening',
    description: '',
    amount: 0,
    repaidAmount: 0,
    affectsOperatingProfit: false,
  });
  const [walletForm, setWalletForm] = useState<CustomerWallet>({
    id: '',
    customerName: '',
    paidAt: todayISO(),
    amountPaid: 0,
    weeklyDeduction: 0,
    balance: 0,
    costPriceCustomer: false,
    notes: '',
    deductions: [],
    ledger: [],
  });
  const [stockForm, setStockForm] = useState<StockNote>({
    id: '',
    fridayDate: fridayDate || todayISO(),
    product: '',
    quantity: 1,
    description: '',
  });

  useEffect(() => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
    scheduleCloudPush();
  }, [data]);

  const notify = (message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(''), 3000);
  };

  useEffect(() => {
    let cancelled = false;
    const runWeeklyBilling = async () => {
      try {
        const [orderResponse, productResponse] = await Promise.all([
          apiFetch<{ orders: Order[] }>(`/api/orders?friday_date=${encodeURIComponent(fridayDate)}`),
          apiFetch<{ products: AdminProduct[] }>('/api/products'),
        ]);
        if (cancelled) return;
        const costs = new Map(productResponse.products.map((product) => [product.id, product.cost_price]));
        setData((current) => {
          let changed = false;
          const wallets = current.wallets.map((wallet) => {
            if (wallet.ledger.some((entry) => entry.fridayDate === fridayDate && entry.amount < 0)) return wallet;
            const matchingOrders = orderResponse.orders.filter((order) => {
              if (order.status === 'cancelled' || order.status === 'deleted_by_vendor') return false;
              const name = order.recipient_name.trim().toLocaleLowerCase();
              const customer = wallet.customerName.trim().toLocaleLowerCase();
              if (!customer) return false;
              if (wallet.costPriceCustomer && customer.includes('יאיר שרפי') && order.order_type === 'charity') return true;
              return name.includes(customer) || customer.includes(name);
            });
            const charge = matchingOrders.reduce(
              (sum, order) =>
                sum +
                order.items.reduce(
                  (itemSum, item) =>
                    itemSum +
                    item.quantity *
                      (Number(item.cost_price_snapshot) > 0
                        ? Number(item.cost_price_snapshot)
                        : Number(costs.get(item.product_id)) || 0),
                  0
                ),
              0
            );
            if (charge <= 0) return wallet;
            changed = true;
            const amount = Math.round(charge * 100) / 100;
            return {
              ...wallet,
              balance: Math.round((wallet.balance - amount) * 100) / 100,
              deductions: [...wallet.deductions, { fridayDate, amount, description: 'חיוב עלות הזמנה בפועל' }],
              ledger: [
                ...wallet.ledger,
                {
                  id: `friday-${fridayDate}-${wallet.id}`,
                  date: fridayDate,
                  fridayDate,
                  amount: -amount,
                  description: 'חיוב אוטומטי לפי עלות הזמנה בפועל',
                },
              ],
            };
          });
          return changed ? { ...current, wallets } : current;
        });
      } catch (error) {
        if (!cancelled) {
          setToast(error instanceof Error ? `שגיאה בחיוב מקדמות: ${error.message}` : 'שגיאה בחיוב מקדמות');
        }
      }
    };
    void runWeeklyBilling();
    return () => {
      cancelled = true;
    };
  }, [fridayDate]);

  const summary = useMemo(() => {
    const personallyFunded = data.movements
      .filter((movement) =>
        movement.payer === 'אליאב' &&
        movement.debtor === 'אליה' &&
        movement.category !== 'repayment' &&
        movement.category !== 'previous-stock'
      )
      .reduce((sum, movement) => sum + movement.amount, 0);
    const reimbursements = data.movements
      .filter((movement) => movement.category === 'repayment' && movement.payer === 'אליה')
      .reduce((sum, movement) => sum + movement.amount, 0);
    const remaining = data.movements.reduce((sum, movement) => {
      if (movement.payer === 'אליאב' && movement.debtor === 'אליה' && movement.category !== 'repayment') {
        return sum + Math.max(0, movement.amount - movement.repaidAmount);
      }
      if (movement.category === 'repayment' && movement.payer === 'אליה' && movement.debtor === 'אליאב') {
        return sum - movement.amount;
      }
      return sum;
    }, 0);
    return {
      personallyFunded,
      reimbursements,
      remaining: Math.max(0, remaining),
      openCredits: data.wallets.reduce((sum, wallet) => sum + Math.max(0, wallet.balance), 0),
    };
  }, [data]);

  const openNewMovement = () => {
    setEditingMovementId(null);
    setMovementForm({
      id: '',
      date: fridayDate || todayISO(),
      payer: 'אליאב',
      debtor: 'אליה',
      category: 'opening',
      description: '',
      amount: 0,
      repaidAmount: 0,
      affectsOperatingProfit: false,
    });
    setMovementEditorOpen(true);
  };

  const saveMovement = (event: React.FormEvent) => {
    event.preventDefault();
    const amount = Math.max(0, Number(movementForm.amount) || 0);
    const saved = {
      ...movementForm,
      id: editingMovementId || newId(),
      amount,
      repaidAmount: movementForm.category === 'repayment'
        ? amount
        : Math.min(Math.max(0, Number(movementForm.repaidAmount) || 0), amount),
    };
    setData((current) => ({
      ...current,
      movements: editingMovementId
        ? current.movements.map((item) => item.id === editingMovementId ? saved : item)
        : [saved, ...current.movements],
    }));
    setMovementEditorOpen(false);
  };

  const openEditMovement = (movement: SettlementMovement) => {
    setEditingMovementId(movement.id);
    setMovementForm({ ...movement });
    setMovementEditorOpen(true);
  };

  const saveWallet = (event: React.FormEvent) => {
    event.preventDefault();
    const amountPaid = Math.max(0, Number(walletForm.amountPaid) || 0);
    const walletId = editingWalletId || newId();
    const currentWallet = data.wallets.find((wallet) => wallet.id === editingWalletId);
    const ledger = currentWallet?.ledger || (amountPaid > 0
      ? [{ id: `${walletId}-opening`, date: walletForm.paidAt, amount: amountPaid, description: 'הפקדה מראש' }]
      : []);
    const ledgerBalance = ledger.reduce((sum, entry) => sum + entry.amount, 0);
    const requestedBalance = Number(walletForm.balance) || 0;
    const difference = Math.round((requestedBalance - ledgerBalance) * 100) / 100;
    const saved = {
      ...walletForm,
      id: walletId,
      amountPaid,
      weeklyDeduction: Math.max(0, Number(walletForm.weeklyDeduction) || 0),
      balance: requestedBalance,
      ledger: difference === 0
        ? ledger
        : [...ledger, { id: newId(), date: todayISO(), amount: difference, description: 'עדכון יתרה ידני' }],
    };
    setData((current) => ({
      ...current,
      wallets: editingWalletId
        ? current.wallets.map((wallet) => wallet.id === editingWalletId ? saved : wallet)
        : [saved, ...current.wallets],
    }));
    setWalletEditorOpen(false);
  };

  const openNewWallet = () => {
    setEditingWalletId(null);
    setWalletForm({
      id: '',
      customerName: '',
      paidAt: todayISO(),
      amountPaid: 0,
      weeklyDeduction: 0,
      balance: 0,
      costPriceCustomer: false,
      notes: '',
      deductions: [],
      ledger: [],
    });
    setWalletEditorOpen(true);
  };

  const deductWallet = (wallet: CustomerWallet, amount: number, description: string) => {
    if (wallet.deductions.some((deduction) => deduction.fridayDate === fridayDate && deduction.description === description)) {
      notify('כבר נרשם ניכוי מסוג זה ליום שישי הנבחר');
      return;
    }
    const safeAmount = Math.max(0, amount);
    if (safeAmount <= 0) {
      notify('אין יתרה לניכוי בארנק זה');
      return;
    }
    setData((current) => ({
      ...current,
      wallets: current.wallets.map((item) => item.id === wallet.id
        ? {
            ...item,
            balance: Math.round((item.balance - safeAmount) * 100) / 100,
            deductions: [...item.deductions, { fridayDate, amount: safeAmount, description }],
            ledger: [
              ...item.ledger,
              { id: newId(), date: fridayDate, fridayDate, amount: -safeAmount, description },
            ],
          }
        : item),
    }));
    setExtraDeductions((current) => ({ ...current, [wallet.id]: '' }));
    notify(`נוכה ${formatILS(safeAmount)} ליום שישי ${fridayDate}`);
  };

  const depositWallet = (wallet: CustomerWallet) => {
    const amount = Math.max(0, Number(extraDeposits[wallet.id]) || 0);
    if (amount <= 0) {
      notify('יש להזין סכום הפקדה');
      return;
    }
    setData((current) => ({
      ...current,
      wallets: current.wallets.map((item) => item.id === wallet.id
        ? {
            ...item,
            amountPaid: item.amountPaid + amount,
            balance: Math.round((item.balance + amount) * 100) / 100,
            ledger: [...item.ledger, { id: newId(), date: todayISO(), amount, description: 'הפקדה / תשלום מראש' }],
          }
        : item),
    }));
    setExtraDeposits((current) => ({ ...current, [wallet.id]: '' }));
    notify(`נרשמה הפקדה של ${formatILS(amount)}`);
  };

  const editWalletLedgerEntry = (wallet: CustomerWallet, entry: WalletLedgerEntry) => {
    const raw = window.prompt('סכום תנועה (זכות חיובית, חובה שלילית)', String(entry.amount));
    if (raw === null) return;
    const amount = Number(raw);
    if (!Number.isFinite(amount)) {
      notify('סכום התנועה אינו תקין');
      return;
    }
    const difference = Math.round((amount - entry.amount) * 100) / 100;
    setData((current) => ({
      ...current,
      wallets: current.wallets.map((item) => item.id === wallet.id
        ? {
            ...item,
            balance: Math.round((item.balance + difference) * 100) / 100,
            ledger: item.ledger.map((row) => row.id === entry.id ? { ...row, amount } : row),
            deductions: entry.fridayDate
              ? item.deductions.map((deduction) =>
                  deduction.fridayDate === entry.fridayDate && Math.abs(deduction.amount) === Math.abs(entry.amount)
                    ? { ...deduction, amount: Math.abs(amount) }
                    : deduction
                )
              : item.deductions,
          }
        : item),
    }));
  };

  const deleteWalletLedgerEntry = (wallet: CustomerWallet, entry: WalletLedgerEntry) => {
    if (!window.confirm('למחוק את תנועת הכרטסת?')) return;
    setData((current) => ({
      ...current,
      wallets: current.wallets.map((item) => item.id === wallet.id
        ? {
            ...item,
            balance: Math.round((item.balance - entry.amount) * 100) / 100,
            ledger: item.ledger.filter((row) => row.id !== entry.id),
            deductions: entry.fridayDate
              ? item.deductions.filter(
                  (deduction) =>
                    deduction.fridayDate !== entry.fridayDate ||
                    Math.abs(deduction.amount) !== Math.abs(entry.amount)
                )
              : item.deductions,
          }
        : item),
    }));
  };

  const saveStockNote = (event: React.FormEvent) => {
    event.preventDefault();
    const saved = { ...stockForm, id: editingStockId || newId(), quantity: Math.max(0, Number(stockForm.quantity) || 0) };
    setData((current) => ({
      ...current,
      stockNotes: editingStockId
        ? current.stockNotes.map((note) => note.id === editingStockId ? saved : note)
        : [saved, ...current.stockNotes],
    }));
    setStockEditorOpen(false);
  };

  const deleteById = (key: 'movements' | 'wallets' | 'stockNotes', id: string) => {
    if (!window.confirm('למחוק את הרשומה לצמיתות?')) return;
    setData((current) => ({ ...current, [key]: current[key].filter((item) => item.id !== id) }));
  };

  return (
    <div dir="rtl" className="mx-auto max-w-6xl space-y-5 pb-8">
      <header className="rounded-2xl border border-[#E8D5BE] bg-white p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h1 className="text-2xl font-extrabold text-slate-900">התחשבנות ויתרות פתוחות</h1>
            <p className="mt-1 text-sm text-slate-600">
              כרטסת מאפייה, כרטסות לקוחות וסיטונאים, והחזרים — נפרד מדוחות הרווח וההפסד.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setBakeryLedgerOpen(true)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 font-extrabold text-xs shadow-sm"
          >
            <span>🥖 כרטסת מאפייה והתחשבנות</span>
          </button>
        </div>

        {keyAccounts.length > 0 && (
          <div className="pt-2 border-t border-[#F1E6D8] flex flex-wrap items-center gap-1.5 text-xs tabular-nums">
            <span className="font-bold text-slate-500">כרטסות פעילות:</span>
            {keyAccounts.slice(0, 8).map(({ user: u, balance }) => (
              <button
                key={u.id}
                type="button"
                onClick={() => openContactById(u.id)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] font-extrabold text-slate-800 transition-colors"
              >
                <span>{u.name}</span>
                {Math.abs(balance) >= 0.01 && (
                  <span className={balance > 0 ? 'text-emerald-700' : 'text-red-600'}>
                    {balance > 0 ? `זכות ${formatILS(balance)}` : `חוב ${formatILS(Math.abs(balance))}`}
                  </span>
                )}
              </button>
            ))}
          </div>
        )}
        {unlinkedOrders.length > 0 && (
          <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 flex items-center justify-between gap-2 flex-wrap text-xs">
            <span className="font-extrabold text-amber-950">
              ⚠ זוהו {unlinkedOrders.length} הזמנות עם תשלום לא מקושר לכרטסת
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
        {toast && <div role="status" className="mt-3 rounded-xl bg-emerald-50 px-3 py-2 text-sm font-bold text-emerald-800">{toast}</div>}
      </header>

      <BakeryLedgerModal
        open={bakeryLedgerOpen}
        onClose={() => setBakeryLedgerOpen(false)}
      />

      <OrderPaymentReconcileModal
        open={reconcileOpen}
        onClose={() => setReconcileOpen(false)}
        orders={allOrders}
        transactions={allTransactions}
        users={allUsers}
        products={allProducts}
        deletedTransactionIds={deletedTxMeta.ids}
        deletedUids={deletedTxMeta.uids}
        onReconciled={() => void loadLedgerContext()}
      />

      <section aria-label="סיכום" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { title: 'מומן אישית (אליאב)', amount: summary.personallyFunded, icon: HandCoins, color: 'text-amber-700', note: '' },
          { title: 'החזרים מאליה', amount: summary.reimbursements, icon: CheckCircle2, color: 'text-emerald-700', note: '' },
          { title: 'נותר לתשלום מאליה', amount: summary.remaining, icon: Wallet, color: 'text-red-700', note: '' },
          {
            title: 'יתרות זכות פתוחות ללקוחות',
            amount: ledgerCredits.total,
            icon: Wallet,
            color: 'text-blue-700',
            note:
              Math.abs(ledgerCredits.total - summary.openCredits) >= 0.01
                ? `ארנקי מקדמות ישנים (fsm_settlements_v1): ${formatILS(summary.openCredits)}`
                : '',
          },
        ].map((kpi) => {
          const Icon = kpi.icon;
          return (
            <article key={kpi.title} className="rounded-2xl border border-[#E8D5BE] bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between gap-2 text-xs font-bold text-slate-500">
                <span>{kpi.title}</span><Icon className={`h-4 w-4 ${kpi.color}`} />
              </div>
              <div className={`mt-2 text-xl font-black tabular-nums ${kpi.color}`}>{formatILS(kpi.amount)}</div>
              {kpi.note && (
                <div className="mt-1 text-[10px] text-slate-500 font-semibold">{kpi.note}</div>
              )}
            </article>
          );
        })}
      </section>

      <section className="rounded-2xl border border-[#E8D5BE] bg-white p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-extrabold">מאזן השקעות והחזרים</h2>
            <p className="text-xs text-slate-500">התנועות האישיות נפרדות מדוחות הרווח וההפסד.</p>
          </div>
          <button type="button" onClick={openNewMovement} className="inline-flex items-center gap-1 rounded-xl bg-[#C85A17] px-3 py-2 text-xs font-extrabold text-white">
            <Plus className="h-4 w-4" /> תנועה חדשה
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[850px] text-right text-sm">
            <thead className="bg-[#FAF6F0] text-xs text-slate-600">
              <tr>{['תאריך', 'משלם → חייב', 'קטגוריה ותיאור', 'סכום', 'סטטוס', 'משפיע על רווח', 'פעולות'].map((title) => <th key={title} className="p-2.5">{title}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-[#F1E6D8]">
              {data.movements.map((movement) => (
                <tr key={movement.id}>
                  <td className="p-2.5 whitespace-nowrap">{movement.date.split('-').reverse().join('/')}</td>
                  <td className="p-2.5">{movement.payer} → {movement.debtor}</td>
                  <td className="p-2.5"><div className="font-bold">{CATEGORIES.find((category) => category.value === movement.category)?.label}</div><div className="text-xs text-slate-500">{movement.description}</div></td>
                  <td className="p-2.5 font-bold tabular-nums">{formatILS(movement.amount)}</td>
                  <td className="p-2.5">
                    <span className="block text-xs font-bold">{statusLabel(movement)}</span>
                    {movement.repaidAmount > 0 && movement.repaidAmount < movement.amount && <span className="text-[11px] text-slate-500">הוחזרו {formatILS(movement.repaidAmount)}</span>}
                  </td>
                  <td className="p-2.5">{movement.affectsOperatingProfit ? 'כן' : 'לא'}</td>
                  <td className="p-2.5">
                    <div className="flex items-center gap-1">
                      {movement.repaidAmount < movement.amount && <button type="button" title="סמן כהוחזר" onClick={() => setData((current) => ({ ...current, movements: current.movements.map((item) => item.id === movement.id ? { ...item, repaidAmount: item.amount } : item) }))} className="rounded-lg p-2 text-emerald-700"><CheckCircle2 className="h-4 w-4" /></button>}
                      <button type="button" title="עריכה" onClick={() => openEditMovement(movement)} className="rounded-lg p-2 text-slate-600"><Pencil className="h-4 w-4" /></button>
                      <button type="button" title="מחיקה" onClick={() => deleteById('movements', movement.id)} className="rounded-lg p-2 text-red-600"><Trash2 className="h-4 w-4" /></button>
                    </div>
                  </td>
                </tr>
              ))}
              {data.movements.length === 0 && <tr><td colSpan={7} className="p-5 text-center text-slate-500">אין תנועות רשומות עדיין</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="rounded-2xl border border-[#E8D5BE] bg-white p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-lg font-extrabold">ארנק מקדמות ותשלומים מראש</h2>
            <p className="text-xs text-slate-500">יתרה נפרדת לכל לקוח, עם ניכוי מתועד לפי יום שישי.</p>
          </div>
          <button type="button" onClick={openNewWallet} className="inline-flex items-center gap-1 rounded-xl bg-[#C85A17] px-3 py-2 text-xs font-extrabold text-white"><Plus className="h-4 w-4" /> מקדמה ללקוח</button>
        </div>
        <div className="grid gap-3 lg:grid-cols-2">
          {data.wallets.map((wallet) => (
            <article key={wallet.id} className="rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] p-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h3 className="font-extrabold">{wallet.customerName}</h3>
                  <div className="mt-1 text-xs text-slate-500">שולם {wallet.paidAt.split('-').reverse().join('/')} · מקדמה {formatILS(wallet.amountPaid)}</div>
                  {wallet.costPriceCustomer && <span className="mt-2 inline-flex rounded-full bg-purple-100 px-2 py-1 text-[11px] font-bold text-purple-900">מכירה בעלות — ללא רווח/הפסד</span>}
                  {wallet.notes && <p className="mt-1 text-xs text-slate-600">{wallet.notes}</p>}
                </div>
                <div className="text-left">
                  <div className="text-[11px] text-slate-500">יתרה נוכחית</div>
                  <div className={`text-lg font-black ${wallet.balance >= 0 ? 'text-blue-800' : 'text-red-700'}`}>{formatILS(wallet.balance)}</div>
                  <span className={`mt-1 inline-flex rounded-full px-2 py-1 text-[10px] font-bold ${wallet.balance > 0 ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'}`}>
                    {wallet.balance > 0 ? 'שולם על החשבון' : 'יתרה שלילית / חוב פתוח'}
                  </span>
                </div>
              </div>
              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-[1fr_auto_auto]">
                <button type="button" disabled={wallet.weeklyDeduction <= 0 || wallet.balance <= 0} onClick={() => deductWallet(wallet, wallet.weeklyDeduction, 'ניכוי שבועי')} className="rounded-lg bg-blue-700 px-3 py-2 text-xs font-bold text-white disabled:opacity-40">
                  הפחת שבוע ({formatILS(wallet.weeklyDeduction)})
                </button>
                <input aria-label={`סכום ניכוי נוסף ${wallet.customerName}`} type="number" min="0" inputMode="decimal" value={extraDeductions[wallet.id] || ''} placeholder="ניכוי ₪" onChange={(event) => setExtraDeductions((current) => ({ ...current, [wallet.id]: event.target.value }))} className="min-w-0 rounded-lg border border-[#E8D5BE] px-2 text-sm" />
                <button type="button" onClick={() => deductWallet(wallet, Number(extraDeductions[wallet.id]), 'ניכוי נוסף')} className="rounded-lg border border-blue-300 px-3 py-2 text-xs font-bold text-blue-800">הוסף ניכוי</button>
              </div>
              <div className="mt-2 flex items-center justify-between text-[11px] text-slate-500">
                <span>ניכויים מתועדים: {wallet.deductions.length}</span>
                <div className="flex gap-1">
                  <button type="button" onClick={() => { setEditingWalletId(wallet.id); setWalletForm({ ...wallet }); setWalletEditorOpen(true); }} className="rounded-lg p-1.5 text-slate-600" aria-label={`עריכת מקדמת ${wallet.customerName}`}><Pencil className="h-4 w-4" /></button>
                  <button type="button" onClick={() => deleteById('wallets', wallet.id)} className="rounded-lg p-1.5 text-red-600" aria-label={`מחיקת מקדמת ${wallet.customerName}`}><Trash2 className="h-4 w-4" /></button>
                </div>
              </div>
              {wallet.deductions.length > 0 && (
                <ul className="mt-1 space-y-1 border-t border-[#E8D5BE] pt-2 text-xs text-slate-600">
                  {wallet.deductions.map((deduction, index) => <li key={`${wallet.id}-${deduction.fridayDate}-${index}`}>{deduction.fridayDate.split('-').reverse().join('/')} · {deduction.description}: {formatILS(deduction.amount)}</li>)}
                </ul>
              )}
              <div className="mt-3 grid grid-cols-[1fr_auto] gap-2">
                <input
                  aria-label={`סכום הפקדה ${wallet.customerName}`}
                  type="number"
                  min="0"
                  step="0.01"
                  inputMode="decimal"
                  value={extraDeposits[wallet.id] || ''}
                  placeholder="הפקדה / תשלום מראש ₪"
                  onChange={(event) => setExtraDeposits((current) => ({ ...current, [wallet.id]: event.target.value }))}
                  className="min-w-0 rounded-lg border border-[#E8D5BE] px-2 text-sm"
                />
                <button type="button" onClick={() => depositWallet(wallet)} className="rounded-lg border border-emerald-300 px-3 py-2 text-xs font-bold text-emerald-800">הוסף הפקדה</button>
              </div>
              {wallet.ledger.length > 0 && (
                <ul className="mt-2 space-y-1 border-t border-[#E8D5BE] pt-2 text-xs text-slate-600">
                  {wallet.ledger.map((entry) => (
                    <li key={entry.id} className="flex items-center justify-between gap-2">
                      <span>{entry.date.split('-').reverse().join('/')} · {entry.description}</span>
                      <span className="flex items-center gap-1">
                        <strong className={entry.amount >= 0 ? 'text-emerald-700' : 'text-red-700'}>
                          {entry.amount > 0 ? '+' : ''}{formatILS(entry.amount)}
                        </strong>
                        <button type="button" onClick={() => editWalletLedgerEntry(wallet, entry)} aria-label="עריכת תנועת כרטסת" className="rounded p-1 text-slate-500"><Pencil className="h-3 w-3" /></button>
                        <button type="button" onClick={() => deleteWalletLedgerEntry(wallet, entry)} aria-label="מחיקת תנועת כרטסת" className="rounded p-1 text-red-600"><Trash2 className="h-3 w-3" /></button>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </article>
          ))}
          {data.wallets.length === 0 && <p className="p-4 text-sm text-slate-500">אין מקדמות פתוחות. אפשר לפתוח ארנק חדש לכל לקוח.</p>}
        </div>
      </section>

      <section className="rounded-2xl border border-[#E8D5BE] bg-white p-4">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="flex items-center gap-2 text-lg font-extrabold"><Package className="h-5 w-5 text-amber-700" />הערות מלאי והפרדות מיוחדות</h2>
            <p className="text-xs text-slate-500">שיוך ליום שישי לצורכי מעקב בלבד; אינו מגדיל את חיוב המאפייה.</p>
          </div>
          <button type="button" onClick={() => { setEditingStockId(null); setStockForm({ id: '', fridayDate: fridayDate || todayISO(), product: '', quantity: 1, description: '' }); setStockEditorOpen(true); }} className="inline-flex items-center gap-1 rounded-xl bg-[#C85A17] px-3 py-2 text-xs font-extrabold text-white"><Plus className="h-4 w-4" /> הערת מלאי</button>
        </div>
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-amber-50 p-3 text-sm">
          <span className="font-bold text-amber-950">יתרת חוב עסקי למאפייה (מידע בלבד)</span>
          <div className="flex items-center gap-2">
            <input
              type="date"
              aria-label="תאריך יתרת החוב למאפייה"
              value={data.bakeryOutstandingDate}
              onChange={(event) => setData((current) => ({ ...current, bakeryOutstandingDate: event.target.value }))}
              className="rounded-lg border border-amber-200 bg-white px-2 py-1 text-xs"
            />
            <input
              type="number"
              min="0"
              step="0.01"
              aria-label="יתרת חוב למאפייה"
              value={data.bakeryOutstanding}
              onChange={(event) => setData((current) => ({ ...current, bakeryOutstanding: Math.max(0, Number(event.target.value) || 0) }))}
              className="w-28 rounded-lg border border-amber-200 bg-white px-2 py-1 text-left font-bold tabular-nums"
            />
          </div>
        </div>
        <div className="space-y-2">
          {data.stockNotes.map((note) => (
            <div key={note.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#E8D5BE] p-3 text-sm">
              <div><strong>{note.product} × {note.quantity}</strong><div className="text-xs text-slate-500">{note.fridayDate.split('-').reverse().join('/')} · {note.description}</div></div>
              <div className="flex gap-1">
                <button type="button" onClick={() => { setEditingStockId(note.id); setStockForm({ ...note }); setStockEditorOpen(true); }} aria-label="עריכת הערת מלאי" className="rounded-lg p-2 text-slate-600"><Pencil className="h-4 w-4" /></button>
                <button type="button" onClick={() => deleteById('stockNotes', note.id)} aria-label="מחיקת הערת מלאי" className="rounded-lg p-2 text-red-600"><Trash2 className="h-4 w-4" /></button>
              </div>
            </div>
          ))}
          {data.stockNotes.length === 0 && <p className="text-sm text-slate-500">אין הערות מלאי עדיין.</p>}
        </div>
      </section>

      <BottomSheet open={movementEditorOpen} onClose={() => setMovementEditorOpen(false)} title={editingMovementId ? 'עריכת תנועה' : 'תנועה חדשה'} maxWidthClass="md:max-w-xl">
        <form onSubmit={saveMovement} className="space-y-3">
          <label className="block text-xs font-bold">תאריך<input required type="date" value={movementForm.date} onChange={(event) => setMovementForm({ ...movementForm, date: event.target.value })} className={`${inputClass} mt-1`} /></label>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs font-bold">צד משלם<input required value={movementForm.payer} onChange={(event) => setMovementForm({ ...movementForm, payer: event.target.value })} className={`${inputClass} mt-1`} /></label>
            <label className="text-xs font-bold">צד חייב<input required value={movementForm.debtor} onChange={(event) => setMovementForm({ ...movementForm, debtor: event.target.value })} className={`${inputClass} mt-1`} /></label>
          </div>
          <label className="block text-xs font-bold">קטגוריה<select value={movementForm.category} onChange={(event) => {
            const category = event.target.value as MovementCategory;
            setMovementForm({
              ...movementForm,
              category,
              ...(category === 'repayment' ? { payer: 'אליה', debtor: 'אליאב' } : {}),
            });
          }} className={`${inputClass} mt-1`}>{CATEGORIES.map((category) => <option key={category.value} value={category.value}>{category.label}</option>)}</select></label>
          <label className="block text-xs font-bold">תיאור<input value={movementForm.description} onChange={(event) => setMovementForm({ ...movementForm, description: event.target.value })} className={`${inputClass} mt-1`} /></label>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs font-bold">סכום<input required type="number" min="0" step="0.01" value={movementForm.amount || ''} onChange={(event) => setMovementForm({ ...movementForm, amount: Number(event.target.value) })} className={`${inputClass} mt-1`} /></label>
            <label className="text-xs font-bold">סכום שהוחזר<input type="number" min="0" step="0.01" value={movementForm.repaidAmount || ''} onChange={(event) => setMovementForm({ ...movementForm, repaidAmount: Number(event.target.value) })} className={`${inputClass} mt-1`} /></label>
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={movementForm.affectsOperatingProfit} onChange={(event) => setMovementForm({ ...movementForm, affectsOperatingProfit: event.target.checked })} />משפיע על רווח תפעולי</label>
          <button type="submit" className="w-full rounded-xl bg-emerald-700 py-3 font-extrabold text-white">שמור תנועה</button>
        </form>
      </BottomSheet>

      <BottomSheet open={walletEditorOpen} onClose={() => setWalletEditorOpen(false)} title={editingWalletId ? 'עריכת ארנק לקוח' : 'מקדמה חדשה ללקוח'} maxWidthClass="md:max-w-xl">
        <form onSubmit={saveWallet} className="space-y-3">
          <label className="block text-xs font-bold">שם לקוח<input required value={walletForm.customerName} onChange={(event) => setWalletForm({ ...walletForm, customerName: event.target.value })} className={`${inputClass} mt-1`} /></label>
          <label className="block text-xs font-bold">תאריך תשלום<input required type="date" value={walletForm.paidAt} onChange={(event) => setWalletForm({ ...walletForm, paidAt: event.target.value })} className={`${inputClass} mt-1`} /></label>
          <div className="grid grid-cols-3 gap-2">
            <label className="text-xs font-bold">שולם<input required type="number" min="0" step="0.01" value={walletForm.amountPaid || ''} onChange={(event) => setWalletForm({ ...walletForm, amountPaid: Number(event.target.value) })} className={`${inputClass} mt-1`} /></label>
            <label className="text-xs font-bold">ניכוי שבועי<input type="number" min="0" step="0.01" value={walletForm.weeklyDeduction || ''} onChange={(event) => setWalletForm({ ...walletForm, weeklyDeduction: Number(event.target.value) })} className={`${inputClass} mt-1`} /></label>
            <label className="text-xs font-bold">יתרה<input required type="number" min="0" step="0.01" value={walletForm.balance} onChange={(event) => setWalletForm({ ...walletForm, balance: Number(event.target.value) })} className={`${inputClass} mt-1`} /></label>
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={walletForm.costPriceCustomer} onChange={(event) => setWalletForm({ ...walletForm, costPriceCustomer: event.target.checked })} />מכירה בעלות (ללא רווח והפסד)</label>
          <label className="block text-xs font-bold">הערות<textarea rows={2} value={walletForm.notes} onChange={(event) => setWalletForm({ ...walletForm, notes: event.target.value })} className={`${inputClass} mt-1`} /></label>
          <button type="submit" className="w-full rounded-xl bg-emerald-700 py-3 font-extrabold text-white">שמור ארנק</button>
        </form>
      </BottomSheet>

      <BottomSheet open={stockEditorOpen} onClose={() => setStockEditorOpen(false)} title={editingStockId ? 'עריכת הערת מלאי' : 'הערת מלאי קודם'} maxWidthClass="md:max-w-xl">
        <form onSubmit={saveStockNote} className="space-y-3">
          <label className="block text-xs font-bold">יום שישי<input required type="date" value={stockForm.fridayDate} onChange={(event) => setStockForm({ ...stockForm, fridayDate: event.target.value })} className={`${inputClass} mt-1`} /></label>
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs font-bold">פריט<input required value={stockForm.product} onChange={(event) => setStockForm({ ...stockForm, product: event.target.value })} placeholder="למשל: קובנה" className={`${inputClass} mt-1`} /></label>
            <label className="text-xs font-bold">כמות<input required type="number" min="0" value={stockForm.quantity} onChange={(event) => setStockForm({ ...stockForm, quantity: Number(event.target.value) })} className={`${inputClass} mt-1`} /></label>
          </div>
          <label className="block text-xs font-bold">תיאור<input value={stockForm.description} onChange={(event) => setStockForm({ ...stockForm, description: event.target.value })} placeholder="נמשך ממלאי אישי קודם" className={`${inputClass} mt-1`} /></label>
          <button type="submit" className="w-full rounded-xl bg-emerald-700 py-3 font-extrabold text-white">שמור הערה</button>
        </form>
      </BottomSheet>
    </div>
  );
}
