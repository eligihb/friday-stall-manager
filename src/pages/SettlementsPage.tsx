import React, { useEffect, useMemo, useState } from 'react';
import { Plus, Pencil, Trash2, CheckCircle2, Wallet, HandCoins, Package } from 'lucide-react';
import { BottomSheet } from '../components/BottomSheet';
import { useFriday } from '../context/FridayContext';
import { formatILS } from '../lib/format';
import { scheduleCloudPush } from '../lib/supabaseSync';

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
      wallets: Array.isArray(parsed.wallets) ? parsed.wallets : [],
      stockNotes: Array.isArray(parsed.stockNotes) ? parsed.stockNotes : [],
      bakeryOutstandingDate: parsed.bakeryOutstandingDate || SEED_FRIDAY,
    };
  } catch {
    return createSeed();
  }
}

const newId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const todayISO = () => new Date().toISOString().slice(0, 10);
const inputClass = 'w-full rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] px-3 py-2 text-sm';

const statusLabel = (movement: SettlementMovement) => {
  if (movement.repaidAmount >= movement.amount) return 'הוחזר במלואו';
  if (movement.repaidAmount > 0) return 'הוחזר חלקית';
  return 'פתוח';
};

export function SettlementsPage() {
  const { fridayDate } = useFriday();
  const [data, setData] = useState<SettlementsData>(loadData);
  const [movementEditorOpen, setMovementEditorOpen] = useState(false);
  const [walletEditorOpen, setWalletEditorOpen] = useState(false);
  const [stockEditorOpen, setStockEditorOpen] = useState(false);
  const [editingMovementId, setEditingMovementId] = useState<string | null>(null);
  const [editingWalletId, setEditingWalletId] = useState<string | null>(null);
  const [editingStockId, setEditingStockId] = useState<string | null>(null);
  const [extraDeductions, setExtraDeductions] = useState<Record<string, string>>({});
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
    const saved = {
      ...walletForm,
      id: editingWalletId || newId(),
      amountPaid,
      weeklyDeduction: Math.max(0, Number(walletForm.weeklyDeduction) || 0),
      balance: Math.max(0, Number(walletForm.balance) || 0),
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
    });
    setWalletEditorOpen(true);
  };

  const deductWallet = (wallet: CustomerWallet, amount: number, description: string) => {
    if (wallet.deductions.some((deduction) => deduction.fridayDate === fridayDate && deduction.description === description)) {
      notify('כבר נרשם ניכוי מסוג זה ליום שישי הנבחר');
      return;
    }
    const safeAmount = Math.min(Math.max(0, amount), wallet.balance);
    if (safeAmount <= 0) {
      notify('אין יתרה לניכוי בארנק זה');
      return;
    }
    setData((current) => ({
      ...current,
      wallets: current.wallets.map((item) => item.id === wallet.id
        ? {
            ...item,
            balance: Math.max(0, item.balance - safeAmount),
            deductions: [...item.deductions, { fridayDate, amount: safeAmount, description }],
          }
        : item),
    }));
    setExtraDeductions((current) => ({ ...current, [wallet.id]: '' }));
    notify(`נוכה ${formatILS(safeAmount)} ליום שישי ${fridayDate}`);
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
      <header className="rounded-2xl border border-[#E8D5BE] bg-white p-4 sm:p-5">
        <h1 className="text-2xl font-extrabold text-slate-900">התחשבנות והחזרים</h1>
        <p className="mt-1 text-sm text-slate-600">
          רישום נפרד להלוואות, החזרים ומקדמות — אינו משנה את חישובי הרווח השבועי של הדוכן.
        </p>
        {toast && <div role="status" className="mt-3 rounded-xl bg-emerald-50 px-3 py-2 text-sm font-bold text-emerald-800">{toast}</div>}
      </header>

      <section aria-label="סיכום" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          { title: 'מומן אישית (אליאב)', amount: summary.personallyFunded, icon: HandCoins, color: 'text-amber-700' },
          { title: 'החזרים מאליה', amount: summary.reimbursements, icon: CheckCircle2, color: 'text-emerald-700' },
          { title: 'נותר לתשלום מאליה', amount: summary.remaining, icon: Wallet, color: 'text-red-700' },
          { title: 'יתרות זכות פתוחות ללקוחות', amount: summary.openCredits, icon: Wallet, color: 'text-blue-700' },
        ].map((kpi) => {
          const Icon = kpi.icon;
          return (
            <article key={kpi.title} className="rounded-2xl border border-[#E8D5BE] bg-white p-4 shadow-sm">
              <div className="flex items-center justify-between gap-2 text-xs font-bold text-slate-500">
                <span>{kpi.title}</span><Icon className={`h-4 w-4 ${kpi.color}`} />
              </div>
              <div className={`mt-2 text-xl font-black tabular-nums ${kpi.color}`}>{formatILS(kpi.amount)}</div>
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
                  <div className="text-lg font-black text-blue-800">{formatILS(wallet.balance)}</div>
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
