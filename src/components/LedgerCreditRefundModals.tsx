import React, { useEffect, useState } from 'react';
import { RotateCcw, Wallet } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatILS, PAYMENT_METHOD_LABELS, toLocalISODate } from '../lib/format';
import { BottomSheet } from './BottomSheet';
import type { PaymentMethod, Transaction } from '../types';

export interface AdvanceOpeningCreditModalProps {
  open: boolean;
  userId: number | null;
  userName: string;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}

export function AdvanceOpeningCreditModal({
  open,
  userId,
  userName,
  onClose,
  onSaved,
}: AdvanceOpeningCreditModalProps) {
  const [kind, setKind] = useState<'advance' | 'opening'>('advance');
  const [amount, setAmount] = useState('');
  const [date, setDate] = useState(() => toLocalISODate(new Date()));
  const [method, setMethod] = useState<PaymentMethod>('paybox');
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (open) {
      setKind('advance');
      setAmount('');
      setDate(toLocalISODate(new Date()));
      setMethod('paybox');
      setReference('');
      setNotes('');
      setError('');
    }
  }, [open, userId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userId) return;
    const num = Number(amount);
    if (!Number.isFinite(num) || num <= 0) {
      setError('יש להזין סכום חיובי');
      return;
    }
    setSaving(true);
    setError('');
    try {
      await apiFetch(`/api/users/${userId}/pay`, {
        method: 'POST',
        body: JSON.stringify({
          date: date || toLocalISODate(new Date()),
          allocation_type: 'general',
          order_id: null,
          is_opening_balance: kind === 'opening',
          is_advance: kind === 'advance',
          amount: num,
          payment_method: kind === 'opening' ? 'other' : method,
          reference: reference.trim(),
          notes:
            notes.trim() ||
            (kind === 'opening' ? `יתרת פתיחה בזכות — ${userName}` : `מקדמה מאת ${userName}`),
        }),
      });
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת התנועה');
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title={`מקדמה / יתרת פתיחה — ${userName}`}
      subtitle="נרשמת בכרטסת הלקוח ומתקזזת אוטומטית ב-FIFO מול הזמנות"
      maxWidthClass="md:max-w-md"
    >
      <form onSubmit={handleSubmit} className="space-y-3.5">
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={() => setKind('advance')}
            className={`py-2.5 px-2 rounded-xl border text-xs font-extrabold transition-colors ${
              kind === 'advance'
                ? 'bg-[#1E242B] text-white border-[#1E242B]'
                : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
            }`}
          >
            מקדמה (נכנסת לתזרים)
          </button>
          <button
            type="button"
            onClick={() => setKind('opening')}
            className={`py-2.5 px-2 rounded-xl border text-xs font-extrabold transition-colors ${
              kind === 'opening'
                ? 'bg-purple-700 text-white border-purple-700'
                : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
            }`}
          >
            יתרת פתיחה בזכות (מחוץ לתזרים)
          </button>
        </div>

        <div className="grid grid-cols-2 gap-2.5">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">סכום (₪) *</label>
            <input
              type="number"
              min="0.01"
              step="any"
              required
              dir="ltr"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              placeholder="0.00"
              className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-left font-black text-sm tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">תאריך</label>
            <input
              type="date"
              dir="ltr"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-left font-bold text-xs tabular-nums"
            />
          </div>
        </div>

        {kind === 'advance' && (
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">אמצעי תשלום</label>
            <select
              value={method}
              onChange={(e) => setMethod(e.target.value as PaymentMethod)}
              className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-xs font-bold"
            >
              {Object.entries(PAYMENT_METHOD_LABELS).map(([k, lbl]) => (
                <option key={k} value={k}>
                  {lbl}
                </option>
              ))}
            </select>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <input
            type="text"
            value={reference}
            onChange={(e) => setReference(e.target.value)}
            placeholder="אסמכתא (אופציונלי)"
            className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-xs"
          />
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="הערה (אופציונלי)"
            className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-xs"
          />
        </div>

        {error && (
          <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
            {error}
          </div>
        )}

        <button
          type="submit"
          disabled={saving}
          className="w-full py-3 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-sm font-black inline-flex items-center justify-center gap-2"
        >
          <Wallet className="w-4 h-4" />
          <span>{saving ? 'שומר...' : kind === 'opening' ? 'שמור יתרת פתיחה בזכות' : 'שמור מקדמה'}</span>
        </button>
      </form>
    </BottomSheet>
  );
}

export interface RefundTransactionModalProps {
  tx: Transaction | null;
  onClose: () => void;
  onRefunded: () => Promise<void> | void;
}

export function RefundTransactionModal({ tx, onClose, onRefunded }: RefundTransactionModalProps) {
  const [refundDate, setRefundDate] = useState(() => toLocalISODate(new Date()));
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (tx) {
      setRefundDate(toLocalISODate(new Date()));
      setReason('');
      setError('');
    }
  }, [tx]);

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!tx) return;
    setSaving(true);
    setError('');
    try {
      await apiFetch(`/api/transactions/${tx.id}/refund`, {
        method: 'POST',
        body: JSON.stringify({
          refunded_at: refundDate || toLocalISODate(new Date()),
          refund_reason: reason.trim() || null,
        }),
      });
      await onRefunded();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בסימון כהוחזר');
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open={Boolean(tx)}
      onClose={onClose}
      title={tx ? `סימון תשלום כהוחזר — ${formatILS(tx.amount)}` : ''}
      subtitle={tx ? `תנועה #${tx.id} · ${tx.date}` : undefined}
      maxWidthClass="md:max-w-sm"
    >
      {tx && (
        <form onSubmit={handleConfirm} className="space-y-3.5">
          <p className="text-xs text-slate-600 leading-relaxed">
            השורה תישאר גלויה בהיסטוריית הכרטסת עם תגית <strong>הוחזר</strong>, אך תוחרג מיד מיתרת הזכות ומהכנסות בפועל
            {tx.order_id ? ` (ותעדכן מחדש את הזמנה #${tx.order_id})` : ''}.
          </p>

          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">תאריך החזר</label>
            <input
              type="date"
              dir="ltr"
              value={refundDate}
              onChange={(e) => setRefundDate(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-left text-xs font-bold tabular-nums"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">סיבת / הערת החזר (אופציונלי)</label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="למשל: הוחזר ללקוח בביט"
              className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-xs"
            />
          </div>

          {error && (
            <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
              {error}
            </div>
          )}

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={onClose}
              className="py-2.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-slate-700 text-xs font-extrabold"
            >
              ביטול
            </button>
            <button
              type="submit"
              disabled={saving}
              className="py-2.5 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white text-xs font-black inline-flex items-center justify-center gap-1.5"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>{saving ? 'מעדכן...' : 'אשר — סמן כהוחזר'}</span>
            </button>
          </div>
        </form>
      )}
    </BottomSheet>
  );
}
