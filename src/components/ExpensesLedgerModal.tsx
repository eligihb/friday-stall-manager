import React, { useEffect, useMemo, useState } from 'react';
import { Plus, Trash2, Filter, History } from 'lucide-react';
import { BottomSheet } from './BottomSheet';
import { PaymentProofUpload, PaymentProofViewerButton } from './PaymentProofUpload';
import { SaveButton } from './ui/SaveButton';
import { DeletionAuditLogModal, LedgerDeleteConfirmModal } from './LedgerDeleteConfirmModal';
import { appendDeletionAuditLog } from '../lib/deletionAuditLog';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { formatILS, PAYMENT_METHOD_LABELS, toLocalISODate } from '../lib/format';
import type { PaymentMethod, Transaction } from '../types';

interface ExpensesLedgerModalProps {
  open: boolean;
  onClose: () => void;
  transactions: Transaction[];
  defaultFridayDate?: string;
  onChanged: () => void | Promise<void>;
}

const EXPENSE_PAYMENT_METHODS: PaymentMethod[] = ['cash', 'bit', 'paybox', 'transfer', 'credit_card'];

export function ExpensesLedgerModal({
  open,
  onClose,
  transactions,
  defaultFridayDate,
  onChanged,
}: ExpensesLedgerModalProps) {
  const { user: currentUser } = useAuth();
  const [fromDate, setFromDate] = useState(defaultFridayDate || '');
  const [toDate, setToDate] = useState(defaultFridayDate || '');
  const [methodFilter, setMethodFilter] = useState<string>('all');
  const [showAddForm, setShowAddForm] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Transaction | null>(null);
  const [auditLogOpen, setAuditLogOpen] = useState(false);

  const [date, setDate] = useState(() => defaultFridayDate || toLocalISODate(new Date()));
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('transfer');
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
    if (defaultFridayDate) {
      setFromDate(defaultFridayDate);
      setToDate(defaultFridayDate);
      setDate(defaultFridayDate);
    } else {
      setFromDate('');
      setToDate('');
      setDate(toLocalISODate(new Date()));
    }
  }, [open, defaultFridayDate]);

  const isFilteredToSingleFriday = Boolean(fromDate && toDate && fromDate === toDate);
  const activeFridayDisplay =
    isFilteredToSingleFriday && fromDate.length >= 10
      ? `${fromDate.slice(8, 10)}/${fromDate.slice(5, 7)}/${fromDate.slice(0, 4)}`
      : '';

  const expenses = useMemo(() => {
    return transactions
      .filter((t) => t.type === 'expense')
      .filter((t) => {
        const effDate = t.friday_date || t.date;
        if (fromDate && effDate < fromDate) return false;
        if (toDate && effDate > toDate) return false;
        if (methodFilter !== 'all' && t.payment_method !== methodFilter) return false;
        return true;
      })
      .sort((a, b) => (b.friday_date || b.date).localeCompare(a.friday_date || a.date) || b.id - a.id);
  }, [transactions, fromDate, toDate, methodFilter]);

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
      await apiFetch('/api/finance/transactions', {
        method: 'POST',
        body: JSON.stringify({
          date,
          friday_date: isFilteredToSingleFriday ? fromDate : defaultFridayDate || date || null,
          type: 'expense',
          category: category.trim(),
          payment_method: paymentMethod,
          amount: amt,
          notes: notes.trim(),
          reference: reference.trim() || undefined,
          payment_proof_image: proofImage || undefined,
        }),
      });
      setSaved(true);
      setAmount('');
      setCategory('');
      setNotes('');
      setReference('');
      setProofImage(null);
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
          <div className="flex items-center gap-1.5">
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
              <span>{showAddForm ? 'סגור טופס' : '+ תעד הוצאה חדשה'}</span>
            </button>
          </div>
        </div>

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
          <div className="py-8 text-center text-slate-400 font-semibold">
            אין הוצאות מתועדות בסינון הנוכחי.
          </div>
        ) : (
          <div className="border border-[#E8D5BE] rounded-2xl divide-y divide-[#F1E6D8] overflow-hidden max-h-[50vh] overflow-y-auto">
            {expenses.map((t) => (
              <div
                key={t.id}
                className="px-3.5 py-2.5 bg-white hover:bg-[#FDFBF7] flex items-center justify-between gap-2 tabular-nums"
              >
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-extrabold text-slate-900">{t.category || 'הוצאה'}</span>
                    <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-bold">
                      {PAYMENT_METHOD_LABELS[t.payment_method] || t.payment_method}
                    </span>
                    <PaymentProofViewerButton proofImage={t.payment_proof_image} reference={t.reference} />
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1.5 flex-wrap">
                    <span>{t.date}</span>
                    {t.reference && <span>· אסמכתא: {t.reference}</span>}
                    {t.notes && <span>· {t.notes}</span>}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <span className="font-extrabold text-red-700 text-sm">-{formatILS(t.amount)}</span>
                  <button
                    type="button"
                    disabled={deletingId === t.id}
                    onClick={() => setDeleteTarget(t)}
                    className="p-1.5 rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600"
                    title="מחק הוצאה"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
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
