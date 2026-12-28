import React, { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2, Filter, History, Repeat, Check, Edit3, X } from 'lucide-react';
import { BottomSheet } from './BottomSheet';
import { PaymentProofUpload, PaymentProofViewerButton } from './PaymentProofUpload';
import { SaveButton } from './ui/SaveButton';
import { DeletionAuditLogModal, LedgerDeleteConfirmModal } from './LedgerDeleteConfirmModal';
import { appendDeletionAuditLog } from '../lib/deletionAuditLog';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { resolveExpenseScope } from '../lib/accountingEngine';
import { formatILS, PAYMENT_METHOD_LABELS, toLocalISODate } from '../lib/format';
import type { ExpenseScope, FixedExpense, PaymentMethod, Transaction } from '../types';

interface ExpensesLedgerModalProps {
  open: boolean;
  onClose: () => void;
  transactions: Transaction[];
  fixedExpenses?: FixedExpense[];
  defaultFridayDate?: string;
  initialScopeFilter?: 'all' | ExpenseScope;
  onChanged: () => void | Promise<void>;
}

const EXPENSE_PAYMENT_METHODS: PaymentMethod[] = ['cash', 'bit', 'paybox', 'transfer', 'credit_card'];

export function ExpensesLedgerModal({
  open,
  onClose,
  transactions,
  fixedExpenses = [],
  defaultFridayDate,
  initialScopeFilter = 'all',
  onChanged,
}: ExpensesLedgerModalProps) {
  const { user: currentUser } = useAuth();
  const [fromDate, setFromDate] = useState(defaultFridayDate || '');
  const [toDate, setToDate] = useState(defaultFridayDate || '');
  const [methodFilter, setMethodFilter] = useState<string>('all');
  const [scopeFilter, setScopeFilter] = useState<'all' | ExpenseScope>(initialScopeFilter);
  const [categoryFilter, setCategoryFilter] = useState<string>('all');
  const [showAddForm, setShowAddForm] = useState(false);
  const [showTemplatesPanel, setShowTemplatesPanel] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Transaction | null>(null);
  const [auditLogOpen, setAuditLogOpen] = useState(false);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [editAmt, setEditAmt] = useState('');
  const [editMethod, setEditMethod] = useState<PaymentMethod>('cash');
  const [editScope, setEditScope] = useState<ExpenseScope>('friday_direct');
  const [payingRecTx, setPayingRecTx] = useState<Transaction | null>(null);
  const [payRecAmt, setPayRecAmt] = useState('');
  const [payRecMethod, setPayRecMethod] = useState<PaymentMethod>('cash');
  const [payRecDate, setPayRecDate] = useState(() => toLocalISODate(new Date()));
  const [busyTxId, setBusyTxId] = useState<number | null>(null);

  const [date, setDate] = useState(() => defaultFridayDate || toLocalISODate(new Date()));
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('transfer');
  const [expenseScope, setExpenseScope] = useState<ExpenseScope>('friday_direct');
  const [isRecurring, setIsRecurring] = useState(false);
  const [recInterval, setRecInterval] = useState('1');
  const [recFrequency, setRecFrequency] = useState<'weekly' | 'monthly'>('weekly');
  const [recStartDate, setRecStartDate] = useState(() => defaultFridayDate || toLocalISODate(new Date()));
  const [amount, setAmount] = useState('');
  const [category, setCategory] = useState('');
  const [notes, setNotes] = useState('');
  const [reference, setReference] = useState('');
  const [proofImage, setProofImage] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState('');

  // ירושת תאריך אוטומטית (Active Friday Context) בכל פתיחה של המודאל
  useEffect(() => {
    if (!open) return;
    setScopeFilter(initialScopeFilter);
    setEditingTx(null);
    if (defaultFridayDate) {
      setFromDate(defaultFridayDate);
      setToDate(defaultFridayDate);
      setDate(defaultFridayDate);
      setRecStartDate(defaultFridayDate);
    } else {
      setFromDate('');
      setToDate('');
      const today = toLocalISODate(new Date());
      setDate(today);
      setRecStartDate(today);
    }
  }, [open, defaultFridayDate, initialScopeFilter]);

  const isFilteredToSingleFriday = Boolean(fromDate && toDate && fromDate === toDate);
  const activeFridayDisplay =
    isFilteredToSingleFriday && fromDate.length >= 10
      ? `${fromDate.slice(8, 10)}/${fromDate.slice(5, 7)}/${fromDate.slice(0, 4)}`
      : '';

  const matchesCategoryPill = (t: Transaction, catKey: string): boolean => {
    if (catKey === 'all') return true;
    const text = `${t.category || ''} ${t.notes || ''}`;
    if (catKey === 'bakery') return /מאפייה|מאפיה/.test(text);
    if (catKey === 'worker') return /עובד|שכר|משכורת/.test(text);
    if (catKey === 'fuel') return /דלק|כביש 6|נסיע/.test(text);
    if (catKey === 'packaging') return /אריז|שקיות|קופס/.test(text);
    if (catKey === 'recurring') return Boolean(t.recurring_expense_template_id || t.recurring_key);
    if (catKey === 'other') {
      return (
        !/מאפייה|מאפיה|עובד|שכר|משכורת|דלק|כביש 6|נסיע|אריז|שקיות|קופס/.test(text) &&
        !t.recurring_expense_template_id &&
        !t.recurring_key
      );
    }
    return true;
  };

  const expenses = useMemo(() => {
    return transactions
      .filter((t) => t.type === 'expense')
      .filter((t) => {
        const effDate = t.friday_date || t.date;
        if (fromDate && effDate < fromDate) return false;
        if (toDate && effDate > toDate) return false;
        if (methodFilter !== 'all' && t.payment_method !== methodFilter) return false;
        if (scopeFilter !== 'all' && resolveExpenseScope(t) !== scopeFilter) return false;
        if (!matchesCategoryPill(t, categoryFilter)) return false;
        return true;
      })
      .sort((a, b) => (b.friday_date || b.date).localeCompare(a.friday_date || a.date) || b.id - a.id);
  }, [transactions, fromDate, toDate, methodFilter, scopeFilter, categoryFilter]);

  // מעקב והיסטוריה לכל תבנית הוצאה מתחדשת מתוך התנועות הפיזיות בכרטסת (כולל סטטוס תשלום לכל תאריך)
  const templateStats = useMemo(() => {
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
      if (t.date) {
        cur.entries.push({ date: t.date, paid: t.is_paid !== false, amount: Number(t.amount) || 0 });
      }
      map.set(tid, cur);
    }
    for (const v of map.values()) {
      v.entries.sort((a, b) => b.date.localeCompare(a.date));
    }
    return map;
  }, [transactions]);

  const totalSum = useMemo(
    () => Math.round(expenses.reduce((s, t) => s + (Number(t.amount) || 0), 0) * 100) / 100,
    [expenses]
  );

  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(amount);
    if (!Number.isFinite(amt) || amt <= 0) {
      setError('יש להזין סכום חיובי');
      return;
    }
    if (!category.trim()) {
      setError('יש להזין קטגוריה / למי שולם');
      return;
    }
    setSaving(true);
    setError('');
    try {
      if (isRecurring) {
        await apiFetch('/api/finance/fixed-expenses', {
          method: 'POST',
          body: JSON.stringify({
            name: category.trim(),
            amount: amt,
            frequency: recFrequency,
            interval_count: Math.max(1, Math.floor(Number(recInterval) || 1)),
            start_date: recStartDate || date,
            scope: expenseScope,
            payment_method: paymentMethod,
          }),
        });
      } else {
        await apiFetch('/api/finance/transactions', {
          method: 'POST',
          body: JSON.stringify({
            date,
            friday_date:
              expenseScope === 'friday_direct'
                ? isFilteredToSingleFriday
                  ? fromDate
                  : defaultFridayDate || date || null
                : null,
            type: 'expense',
            category: category.trim(),
            payment_method: paymentMethod,
            amount: amt,
            notes: notes.trim(),
            reference: reference.trim() || undefined,
            payment_proof_image: proofImage || undefined,
            expense_scope: expenseScope,
            is_paid: true,
          }),
        });
      }
      setSaved(true);
      setAmount('');
      setCategory('');
      setNotes('');
      setReference('');
      setProofImage(null);
      setIsRecurring(false);
      await onChanged();
      window.setTimeout(() => {
        setSaved(false);
        setShowAddForm(false);
      }, 900);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת ההוצאה');
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmMarkPaid = async () => {
    if (!payingRecTx) return;
    const amt = Number(payRecAmt);
    if (!Number.isFinite(amt) || amt <= 0) {
      setError('יש להזין סכום תשלום חיובי');
      return;
    }
    setBusyTxId(payingRecTx.id);
    setError('');
    try {
      await apiFetch(`/api/transactions/${payingRecTx.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          amount: amt,
          payment_method: payRecMethod,
          date: payRecDate || payingRecTx.date,
          is_paid: true,
        }),
      });
      setPayingRecTx(null);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בסימון ההוצאה כשולמה');
    } finally {
      setBusyTxId(null);
    }
  };

  const handleSaveInlineEdit = async () => {
    if (!editingTx) return;
    const amt = Number(editAmt);
    if (!Number.isFinite(amt) || amt <= 0) return;
    setBusyTxId(editingTx.id);
    setError('');
    try {
      await apiFetch(`/api/transactions/${editingTx.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          amount: amt,
          payment_method: editMethod,
          expense_scope: editScope,
        }),
      });
      setEditingTx(null);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בעדכון ההוצאה');
    } finally {
      setBusyTxId(null);
    }
  };

  const handleConfirmDelete = async (reason: string) => {
    if (!deleteTarget) return;
    setDeletingId(deleteTarget.id);
    try {
      await apiFetch(`/api/transactions/${deleteTarget.id}`, { method: 'DELETE' });
      appendDeletionAuditLog({
        ledgerType: 'expenses',
        targetLabel: deleteTarget.category || deleteTarget.notes || `הוצאה #${deleteTarget.id}`,
        amount: deleteTarget.amount,
        deletedBy: currentUser?.name || 'מנהל',
        reason,
      });
      setDeleteTarget(null);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה במחיקת ההוצאה');
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="כרטסת הוצאות ויומן תנועות"
      subtitle="תיעוד כרונולוגי מלא של כל ההוצאות — משוקף אוטומטית ב-P&L"
      maxWidthClass="md:max-w-2xl"
    >
      <div dir="rtl" className="space-y-4 text-xs">
        {/* תגית תאריך שישי פעיל + כפתור הצג הכל */}
        {isFilteredToSingleFriday && (
          <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-between gap-2">
            <span className="font-extrabold text-amber-950">
              📅 שישי {activeFridayDisplay}
            </span>
            <button
              type="button"
              onClick={() => {
                setFromDate('');
                setToDate('');
              }}
              className="px-2.5 py-1 rounded-lg bg-white hover:bg-amber-100 border border-amber-300 text-amber-900 font-extrabold text-[11px]"
            >
              הצג הכל
            </button>
          </div>
        )}

        {error && (
          <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 font-bold">
            {error}
          </div>
        )}

        {/* סיכום מצטבר + כפתור הוספת הוצאה */}
        <div className="p-3.5 rounded-2xl bg-red-50/70 border border-red-200 flex items-center justify-between gap-2 flex-wrap tabular-nums">
          <div>
            <div className="text-[11px] font-bold text-red-800">סה״כ הוצאות מסוננות ({expenses.length})</div>
            <div className="text-xl font-extrabold text-red-700">{formatILS(totalSum)}</div>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {fixedExpenses.length > 0 && (
              <button
                type="button"
                onClick={() => setShowTemplatesPanel((v) => !v)}
                className={`inline-flex items-center gap-1 px-2.5 py-2 rounded-xl border font-extrabold ${
                  showTemplatesPanel
                    ? 'bg-purple-100 border-purple-300 text-purple-900'
                    : 'bg-white hover:bg-purple-50 border-purple-200 text-purple-800'
                }`}
              >
                <Repeat className="w-3.5 h-3.5" />
                <span>מתחדשות ({fixedExpenses.length})</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setAuditLogOpen(true)}
              className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl bg-white hover:bg-[#FAF6F0] border border-red-200 text-slate-700 font-extrabold"
            >
              <History className="w-3.5 h-3.5 text-[#C85A17]" />
              <span>יומן מחיקות</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setShowAddForm((v) => {
                  const next = !v;
                  if (next && (isFilteredToSingleFriday || defaultFridayDate)) {
                    setDate(isFilteredToSingleFriday ? fromDate : (defaultFridayDate || toLocalISODate(new Date())));
                  }
                  return next;
                });
                setSaved(false);
              }}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white font-extrabold"
            >
              <Plus className="w-4 h-4" />
              <span>{showAddForm ? 'סגור טופס' : 'הוצאה חדשה'}</span>
            </button>
          </div>
        </div>

        {/* פאנל תבניות הוצאות מתחדשות + מעקב והיסטוריה */}
        {showTemplatesPanel && fixedExpenses.length > 0 && (
          <div className="p-3 rounded-2xl bg-purple-50/50 border border-purple-200 space-y-2">
            <div className="font-extrabold text-purple-950 flex items-center gap-1.5">
              <Repeat className="w-3.5 h-3.5 text-purple-600" />
              <span>תבניות הוצאות מתחדשות אוטומטיות (יוצרות שורות פיזיות בכרטסת)</span>
            </div>
            <div className="space-y-1.5 max-h-56 overflow-y-auto">
              {fixedExpenses.map((fx) => {
                const st = templateStats.get(fx.id) || { count: 0, total: 0, entries: [] };
                const interval = Math.max(1, Number(fx.interval_count) || 1);
                const freqLabel =
                  fx.frequency === 'monthly'
                    ? interval === 1
                      ? 'כל חודש'
                      : `כל ${interval} חודשים`
                    : interval === 1
                    ? 'כל שבוע'
                    : `כל ${interval} שבועות`;
                return (
                  <div
                    key={fx.id}
                    className={`p-2.5 rounded-xl border bg-white space-y-1 ${
                      fx.is_active ? 'border-purple-200' : 'border-slate-200 opacity-60'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-extrabold text-slate-900 flex items-center gap-1.5 flex-wrap">
                          <span>🔄 {fx.name}</span>
                          <span className="px-1.5 py-0.5 rounded bg-purple-100 text-purple-900 text-[10px]">
                            {freqLabel}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px]">
                            {(fx.scope || (fx.frequency === 'monthly' ? 'period_overhead' : 'friday_direct')) === 'friday_direct'
                              ? 'ישירה לשישי'
                              : 'כללית לתקופה'}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-600 mt-0.5">
                          מתאריך: <strong>{fx.start_date || 'לא הוגדר'}</strong> · נרשמה בפועל:{' '}
                          <strong className="text-purple-900">{st.count} פעמים</strong> ({formatILS(st.total)})
                        </div>
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0 tabular-nums">
                        <span className="font-black text-red-700">{formatILS(fx.amount)}</span>
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch(`/api/finance/fixed-expenses/${fx.id}/toggle`, { method: 'PATCH' });
                            await onChanged();
                          }}
                          className="px-2 py-1 rounded-lg border border-slate-200 text-[10px] font-bold hover:bg-slate-50"
                        >
                          {fx.is_active ? 'השהה' : 'הפעל'}
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await apiFetch(`/api/finance/fixed-expenses/${fx.id}`, { method: 'DELETE' });
                            await onChanged();
                          }}
                          className="p-1 rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600"
                          title="מחק תבנית"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                    {st.entries.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-1 border-t border-slate-100">
                        {st.entries.slice(0, 8).map((en, idx) => (
                          <span
                            key={`${en.date}-${idx}`}
                            className={`px-1.5 py-0.5 rounded border text-[10px] tabular-nums font-bold ${
                              en.paid
                                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                                : 'bg-orange-50 border-orange-200 text-orange-800'
                            }`}
                          >
                            {en.date} · {en.paid ? 'שולם ✓' : 'ממתין'}
                          </span>
                        ))}
                        {st.entries.length > 8 && (
                          <span className="text-[10px] text-slate-400 font-bold">+{st.entries.length - 8} נוספים</span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* טופס הוספת הוצאה חדשה */}
        {showAddForm && (
          <form onSubmit={handleAddExpense} className="p-3.5 rounded-2xl bg-[#FDFBF7] border-2 border-[#E8D5BE] space-y-3">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-0.5">תאריך</label>
                <input
                  type="date"
                  value={date}
                  onChange={(e) => {
                    setDate(e.target.value);
                    setSaved(false);
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-white font-bold"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-0.5">סוג תשלום</label>
                <select
                  value={paymentMethod}
                  onChange={(e) => {
                    setPaymentMethod(e.target.value as PaymentMethod);
                    setSaved(false);
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-white font-bold"
                >
                  {EXPENSE_PAYMENT_METHODS.map((pm) => (
                    <option key={pm} value={pm}>
                      {PAYMENT_METHOD_LABELS[pm]}
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-span-2 sm:col-span-1">
                <label className="block text-[11px] font-bold text-slate-600 mb-0.5">סכום (₪)</label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  dir="ltr"
                  required
                  placeholder="0.00"
                  value={amount}
                  onChange={(e) => {
                    setAmount(e.target.value);
                    setSaved(false);
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-white text-left font-extrabold tabular-nums"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-0.5">קטגוריה / למי שולם</label>
                <input
                  type="text"
                  required
                  placeholder="למשל: מאפייה, אריזות, דלק, פרסום..."
                  value={category}
                  onChange={(e) => {
                    setCategory(e.target.value);
                    setSaved(false);
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-white font-bold"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-0.5">הערה</label>
                <input
                  type="text"
                  placeholder="פרטים נוספים (אופציונלי)"
                  value={notes}
                  onChange={(e) => {
                    setNotes(e.target.value);
                    setSaved(false);
                  }}
                  className="w-full px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-white"
                />
              </div>
            </div>

            {/* סיווג שכבת הוצאה + מתג הוצאה מתחדשת אוטומטית */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              <div className="p-2 rounded-xl bg-white border border-[#E8D5BE] space-y-1">
                <div className="text-[10px] font-bold text-slate-500">שכבת הוצאה</div>
                <div className="grid grid-cols-2 gap-1">
                  <button
                    type="button"
                    onClick={() => setExpenseScope('friday_direct')}
                    className={`py-1.5 px-2 rounded-lg text-[11px] font-extrabold border transition-colors ${
                      expenseScope === 'friday_direct'
                        ? 'bg-[#1E242B] text-white border-[#1E242B]'
                        : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
                    }`}
                  >
                    ישירה לשישי
                  </button>
                  <button
                    type="button"
                    onClick={() => setExpenseScope('period_overhead')}
                    className={`py-1.5 px-2 rounded-lg text-[11px] font-extrabold border transition-colors ${
                      expenseScope === 'period_overhead'
                        ? 'bg-indigo-700 text-white border-indigo-700'
                        : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
                    }`}
                  >
                    כללית / תקופתית
                  </button>
                </div>
              </div>

              <div className="p-2 rounded-xl bg-white border border-[#E8D5BE] flex items-center justify-between gap-2">
                <label className="flex items-center gap-2 cursor-pointer font-extrabold text-slate-800">
                  <input
                    type="checkbox"
                    checked={isRecurring}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setIsRecurring(next);
                      if (next && !recStartDate) setRecStartDate(date);
                    }}
                    className="w-4 h-4 accent-purple-600 cursor-pointer"
                  />
                  <span>🔄 הוצאה מתחדשת אוטומטית</span>
                </label>
              </div>
            </div>

            {isRecurring && (
              <div className="p-2.5 rounded-xl bg-purple-50 border border-purple-200 grid grid-cols-3 gap-2">
                <div>
                  <label className="block text-[10px] font-bold text-purple-900 mb-0.5">כל כמה</label>
                  <input
                    type="number"
                    min="1"
                    max="24"
                    dir="ltr"
                    value={recInterval}
                    onChange={(e) => setRecInterval(e.target.value)}
                    className="w-full px-2 py-1 rounded-lg border border-purple-300 bg-white font-extrabold text-center tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-purple-900 mb-0.5">יחידת זמן</label>
                  <select
                    value={recFrequency}
                    onChange={(e) => {
                      const f = e.target.value as 'weekly' | 'monthly';
                      setRecFrequency(f);
                      setExpenseScope(f === 'monthly' ? 'period_overhead' : 'friday_direct');
                    }}
                    className="w-full px-2 py-1 rounded-lg border border-purple-300 bg-white font-bold"
                  >
                    <option value="weekly">שבועות</option>
                    <option value="monthly">חודשים</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] font-bold text-purple-900 mb-0.5">מתאריך</label>
                  <input
                    type="date"
                    value={recStartDate}
                    onChange={(e) => setRecStartDate(e.target.value)}
                    className="w-full px-2 py-1 rounded-lg border border-purple-300 bg-white font-bold"
                  />
                </div>
              </div>
            )}

            <PaymentProofUpload
              compact
              proofImage={proofImage}
              onChangeProofImage={(img) => {
                setProofImage(img);
                setSaved(false);
              }}
              reference={reference}
              onChangeReference={(r) => {
                setReference(r);
                setSaved(false);
              }}
            />

            <div className="flex justify-end">
              <SaveButton saving={saving} saved={saved} label="שמור הוצאה" />
            </div>
          </form>
        )}

        {/* סינון שכבת הוצאה + תאריך וסוג תשלום */}
        <div className="flex items-center gap-1.5 flex-wrap">
          {(
            [
              { key: 'all', label: 'כל ההוצאות' },
              { key: 'friday_direct', label: 'ישירות לשישי' },
              { key: 'period_overhead', label: 'כלליות / תקופתיות' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setScopeFilter(tab.key)}
              className={`px-2.5 py-1 rounded-xl text-[11px] font-extrabold border transition-colors ${
                scopeFilter === tab.key
                  ? 'bg-[#1E242B] text-white border-[#1E242B]'
                  : 'bg-white text-slate-700 border-[#E8D5BE] hover:bg-[#FAF6F0]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* סינון מהיר לפי קטגוריה */}
        <div className="flex items-center gap-1 flex-wrap">
          {(
            [
              { key: 'all', label: 'הכל' },
              { key: 'bakery', label: 'מאפייה' },
              { key: 'worker', label: 'עובד' },
              { key: 'fuel', label: 'דלק' },
              { key: 'packaging', label: 'אריזות' },
              { key: 'recurring', label: '🔄 קבועות' },
              { key: 'other', label: 'אחר' },
            ] as const
          ).map((cat) => (
            <button
              key={cat.key}
              type="button"
              onClick={() => setCategoryFilter(cat.key)}
              className={`px-2 py-1 rounded-lg text-[10px] font-extrabold border transition-colors ${
                categoryFilter === cat.key
                  ? 'bg-[#C85A17] text-white border-[#C85A17]'
                  : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE] hover:bg-amber-50'
              }`}
            >
              {cat.label}
            </button>
          ))}
        </div>

        {/* סינון לפי תאריך וסוג תשלום */}
        <div className="p-2.5 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] flex flex-wrap items-center gap-2">
          <Filter className="w-3.5 h-3.5 text-slate-500 shrink-0" />
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="px-2 py-1 rounded-lg border border-[#E8D5BE] bg-white text-[11px] font-bold"
            title="מתאריך"
          />
          <span className="text-slate-400">עד</span>
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="px-2 py-1 rounded-lg border border-[#E8D5BE] bg-white text-[11px] font-bold"
            title="עד תאריך"
          />
          <select
            value={methodFilter}
            onChange={(e) => setMethodFilter(e.target.value)}
            className="px-2 py-1 rounded-lg border border-[#E8D5BE] bg-white text-[11px] font-bold"
          >
            <option value="all">כל אמצעי התשלום</option>
            {EXPENSE_PAYMENT_METHODS.map((pm) => (
              <option key={pm} value={pm}>
                {PAYMENT_METHOD_LABELS[pm]}
              </option>
            ))}
          </select>
          {(fromDate || toDate || methodFilter !== 'all') && (
            <button
              type="button"
              onClick={() => {
                setFromDate('');
                setToDate('');
                setMethodFilter('all');
              }}
              className="text-[11px] font-bold text-[#C85A17] underline"
            >
              נקה
            </button>
          )}
        </div>

        {/* יומן הוצאות כרונולוגי */}
        {expenses.length === 0 ? (
          <div className="py-8 text-center space-y-2.5">
            <div className="text-slate-500 font-bold">
              {isFilteredToSingleFriday
                ? 'אין תנועות הוצאה לתאריך זה'
                : 'אין הוצאות מתועדות בסינון הנוכחי.'}
            </div>
            <button
              type="button"
              onClick={() => {
                setShowAddForm(true);
                if (isFilteredToSingleFriday) setDate(fromDate);
              }}
              className="inline-flex items-center gap-1 px-3.5 py-2 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white font-extrabold text-xs"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>הוצאה חדשה</span>
            </button>
          </div>
        ) : (
          <div className="border border-[#E8D5BE] rounded-2xl divide-y divide-[#F1E6D8] overflow-hidden max-h-[50vh] overflow-y-auto">
            {expenses.map((t) => {
              const scope = resolveExpenseScope(t);
              const isRecRow = Boolean(t.recurring_expense_template_id || t.recurring_key);
              const isEditingThis = editingTx?.id === t.id;
              return (
                <div
                  key={t.id}
                  className="px-3.5 py-2.5 bg-white hover:bg-[#FDFBF7] space-y-2 tabular-nums"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {isRecRow && (
                          <span className="px-1.5 py-0.5 rounded bg-purple-100 text-purple-900 text-[10px] font-extrabold">
                            🔄 מתחדשת
                          </span>
                        )}
                        <span className="font-extrabold text-slate-900">{t.category || 'הוצאה'}</span>
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                            scope === 'period_overhead'
                              ? 'bg-indigo-50 text-indigo-800 border border-indigo-200'
                              : 'bg-amber-50 text-amber-900 border border-amber-200'
                          }`}
                        >
                          {scope === 'period_overhead' ? 'כללית לתקופה' : 'ישירה לשישי'}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-bold">
                          {PAYMENT_METHOD_LABELS[t.payment_method] || t.payment_method}
                        </span>
                        {isRecRow && t.is_paid === false && (
                          <button
                            type="button"
                            disabled={busyTxId === t.id}
                            onClick={() => {
                              setPayingRecTx(t);
                              setPayRecAmt(String(t.amount));
                              setPayRecMethod(t.payment_method);
                              setPayRecDate(toLocalISODate(new Date()));
                            }}
                            className="inline-flex items-center gap-0.5 px-2 py-0.5 rounded-full bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-extrabold"
                          >
                            <Check className="w-3 h-3" />
                            <span>סמן שולם</span>
                          </button>
                        )}
                        {isRecRow && t.is_paid === true && (
                          <span className="px-1.5 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-extrabold">
                            שולם ✓
                          </span>
                        )}
                        <PaymentProofViewerButton proofImage={t.payment_proof_image} reference={t.reference} />
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1.5 flex-wrap">
                        <span>{t.date}</span>
                        {t.reference && <span>· אסמכתא: {t.reference}</span>}
                        {t.notes && <span>· {t.notes}</span>}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="font-extrabold text-red-700 text-sm">-{formatILS(t.amount)}</span>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingTx(t);
                          setEditAmt(String(t.amount));
                          setEditMethod(t.payment_method);
                          setEditScope(scope);
                        }}
                        className="p-1.5 rounded-lg text-slate-400 hover:bg-amber-50 hover:text-amber-700"
                        title="ערוך שורה"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={deletingId === t.id}
                        onClick={() => setDeleteTarget(t)}
                        className="p-1.5 rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600"
                        title={isRecRow ? 'מחק / דלג לתאריך זה בלבד' : 'מחק הוצאה'}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  {payingRecTx?.id === t.id && (
                    <div className="p-2 rounded-xl bg-emerald-50 border border-emerald-200 flex flex-wrap items-center gap-2">
                      <span className="text-[10px] font-extrabold text-emerald-900">אישור תשלום בפועל:</span>
                      <input
                        type="number"
                        min="0"
                        step="any"
                        dir="ltr"
                        value={payRecAmt}
                        onChange={(e) => setPayRecAmt(e.target.value)}
                        className="w-20 px-2 py-1 rounded-lg border border-emerald-300 bg-white font-extrabold text-left"
                        title="סכום ששולם בפועל"
                      />
                      <select
                        value={payRecMethod}
                        onChange={(e) => setPayRecMethod(e.target.value as PaymentMethod)}
                        className="px-2 py-1 rounded-lg border border-emerald-300 bg-white font-bold"
                      >
                        {EXPENSE_PAYMENT_METHODS.map((pm) => (
                          <option key={pm} value={pm}>
                            {PAYMENT_METHOD_LABELS[pm]}
                          </option>
                        ))}
                      </select>
                      <input
                        type="date"
                        value={payRecDate}
                        onChange={(e) => setPayRecDate(e.target.value)}
                        className="px-2 py-1 rounded-lg border border-emerald-300 bg-white font-bold"
                        title="תאריך תשלום בפועל"
                      />
                      <button
                        type="button"
                        disabled={busyTxId === t.id}
                        onClick={() => void handleConfirmMarkPaid()}
                        className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold"
                      >
                        ✓ אשר תשלום
                      </button>
                      <button
                        type="button"
                        onClick={() => setPayingRecTx(null)}
                        className="p-1 rounded-lg text-slate-500 hover:bg-emerald-100"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                  {isEditingThis && (
                    <div className="p-2 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] flex flex-wrap items-center gap-2">
                      <input
                        type="number"
                        min="0"
                        step="any"
                        dir="ltr"
                        value={editAmt}
                        onChange={(e) => setEditAmt(e.target.value)}
                        className="w-24 px-2 py-1 rounded-lg border border-[#E8D5BE] bg-white font-extrabold text-left"
                      />
                      <select
                        value={editMethod}
                        onChange={(e) => setEditMethod(e.target.value as PaymentMethod)}
                        className="px-2 py-1 rounded-lg border border-[#E8D5BE] bg-white font-bold"
                      >
                        {EXPENSE_PAYMENT_METHODS.map((pm) => (
                          <option key={pm} value={pm}>
                            {PAYMENT_METHOD_LABELS[pm]}
                          </option>
                        ))}
                      </select>
                      <select
                        value={editScope}
                        onChange={(e) => setEditScope(e.target.value as ExpenseScope)}
                        className="px-2 py-1 rounded-lg border border-[#E8D5BE] bg-white font-bold"
                      >
                        <option value="friday_direct">ישירה לשישי</option>
                        <option value="period_overhead">כללית לתקופה</option>
                      </select>
                      <button
                        type="button"
                        disabled={busyTxId === t.id}
                        onClick={() => void handleSaveInlineEdit()}
                        className="px-2.5 py-1 rounded-lg bg-[#1E242B] text-white font-extrabold"
                      >
                        שמור
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingTx(null)}
                        className="p-1 rounded-lg text-slate-500 hover:bg-slate-200"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <LedgerDeleteConfirmModal
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="מחיקת הוצאה מהכרטסת"
        targetLabel={deleteTarget ? deleteTarget.category || deleteTarget.notes || `הוצאה #${deleteTarget.id}` : ''}
        amount={deleteTarget?.amount}
        busy={deletingId !== null}
        onConfirm={handleConfirmDelete}
      />

      <DeletionAuditLogModal
        open={auditLogOpen}
        onClose={() => setAuditLogOpen(false)}
        ledgerType="expenses"
        title="יומן מחיקות — כרטסת הוצאות"
      />
    </BottomSheet>
  );
}
