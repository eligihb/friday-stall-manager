import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, Check, Link2 } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { getOrderPaymentSummary } from '../lib/accountingEngine';
import { formatILS } from '../lib/format';
import { getIsraelTodayISO } from '../lib/ledgerFormat';
import { BottomSheet } from './BottomSheet';
import type { Order, PaymentMethod, Transaction, User } from '../types';

interface LedgerPaymentEditModalProps {
  tx: Transaction | null;
  users: User[];
  orders: Order[];
  transactions: Transaction[];
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}

function formatDDMMYY(iso?: string | null): string {
  const s = String(iso || '').trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return s || '—';
  return `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(2, 4)}`;
}

const METHOD_OPTIONS: Array<{ key: PaymentMethod; label: string }> = [
  { key: 'bit', label: 'ביט' },
  { key: 'paybox', label: 'פייבוקס' },
  { key: 'cash', label: 'מזומן' },
  { key: 'transfer', label: 'העברה בנקאית' },
  { key: 'other', label: 'אחר' },
];

export function LedgerPaymentEditModal({
  tx,
  users,
  orders,
  transactions,
  onClose,
  onSaved,
}: LedgerPaymentEditModalProps) {
  const [amountInput, setAmountInput] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('bit');
  const [paymentDate, setPaymentDate] = useState(() => getIsraelTodayISO());
  const [selectedOrderId, setSelectedOrderId] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!tx) return;
    setAmountInput(String(Number(tx.amount) || 0));
    setMethod(tx.payment_method || 'bit');
    const rawDate = (tx.paymentDate || tx.date || '').slice(0, 10);
    setPaymentDate(/^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : getIsraelTodayISO());
    const explicitOid = tx.order_id != null ? Number(tx.order_id) : null;
    const noteMatch = explicitOid == null ? String(tx.notes || '').match(/#(\d+)/) : null;
    const currentOid = explicitOid ?? (noteMatch ? Number(noteMatch[1]) : null);
    setSelectedOrderId(currentOid != null ? String(currentOid) : '');
    setError('');
  }, [tx]);

  const ownerUser = useMemo(() => {
    if (!tx || tx.user_id == null) return null;
    return users.find((u) => Number(u.id) === Number(tx.user_id)) || null;
  }, [tx, users]);

  const txsExcludingCurrent = useMemo(() => {
    if (!tx) return transactions;
    return transactions.filter((t) => Number(t.id) !== Number(tx.id));
  }, [tx, transactions]);

  const customerOrderOptions = useMemo(() => {
    if (!tx || tx.user_id == null) return [];
    const uid = Number(tx.user_id);
    const currentOid =
      tx.order_id != null
        ? Number(tx.order_id)
        : (() => {
            const m = String(tx.notes || '').match(/#(\d+)/);
            return m ? Number(m[1]) : null;
          })();

    const list = orders
      .filter(
        (o) =>
          (Number(o.user_id) === uid || Number(o.payer_id) === uid) &&
          o.status !== 'cancelled' &&
          o.status !== 'deleted_by_vendor' &&
          !o.is_test_order &&
          o.order_type !== 'charity'
      )
      .map((o) => {
        const sumWithCurrent = getOrderPaymentSummary(o, transactions);
        const sumWithoutCurrent = getOrderPaymentSummary(o, txsExcludingCurrent);
        const isCurrent = currentOid != null && Number(o.id) === currentOid;
        return {
          order: o,
          total: sumWithCurrent.orderTotal,
          remainingNow: sumWithCurrent.remainingAmount,
          maxAllowedForThisTx: sumWithoutCurrent.remainingAmount,
          isCurrent,
        };
      })
      .filter((entry) => entry.remainingNow > 0.005 || entry.isCurrent)
      .sort((a, b) => {
        if (a.remainingNow > 0.005 && b.remainingNow <= 0.005) return -1;
        if (b.remainingNow > 0.005 && a.remainingNow <= 0.005) return 1;
        return String(b.order.friday_date || '').localeCompare(String(a.order.friday_date || ''));
      });

    return list;
  }, [tx, orders, transactions, txsExcludingCurrent]);

  const selectedOrderOption = useMemo(() => {
    if (!selectedOrderId) return null;
    return customerOrderOptions.find((e) => String(e.order.id) === selectedOrderId) || null;
  }, [selectedOrderId, customerOrderOptions]);

  const parsedAmount = Number(amountInput);
  const invalidAmount = !Number.isFinite(parsedAmount) || parsedAmount <= 0;
  const exceedsOpenDebt = Boolean(
    selectedOrderOption &&
      !invalidAmount &&
      parsedAmount > selectedOrderOption.maxAllowedForThisTx + 0.005
  );

  const handleSave = async () => {
    if (!tx) return;
    if (invalidAmount) {
      setError('יש להזין סכום חיובי תקין');
      return;
    }
    if (exceedsOpenDebt && selectedOrderOption) {
      setError(
        `לא ניתן לשייך סכום (${formatILS(parsedAmount)}) שגבוה מיתרת החובה הפתוחה של הזמנה #${selectedOrderOption.order.id} (${formatILS(selectedOrderOption.maxAllowedForThisTx)})`
      );
      return;
    }

    setSaving(true);
    setError('');
    try {
      const nextOid = selectedOrderId ? Number(selectedOrderId) : null;
      await apiFetch(`/api/transactions/${tx.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          amount: Math.round(parsedAmount * 100) / 100,
          payment_method: method,
          paymentDate: paymentDate || getIsraelTodayISO(),
          order_id: nextOid,
          allocation_type: nextOid ? 'order' : 'general',
        }),
      });
      await onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת התשלום');
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open={Boolean(tx)}
      onClose={() => !saving && onClose()}
      title="עריכת תשלום ושיוך להזמנה"
      subtitle={
        ownerUser
          ? `לקוח #${ownerUser.customerNumber ?? 1000 + ownerUser.id} · ${ownerUser.name}`
          : tx?.user_name || undefined
      }
      maxWidthClass="md:max-w-md"
    >
      {tx && (
        <div className="space-y-3.5 text-xs">
          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block font-extrabold text-slate-700 mb-1">סכום (₪)</label>
              <input
                type="number"
                inputMode="decimal"
                step="0.5"
                min="0.5"
                dir="ltr"
                value={amountInput}
                onChange={(e) => {
                  setAmountInput(e.target.value);
                  setError('');
                }}
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left tabular-nums font-black text-sm"
              />
            </div>
            <div>
              <label className="block font-extrabold text-slate-700 mb-1">תאריך תשלום בפועל</label>
              <input
                type="date"
                dir="ltr"
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left tabular-nums font-bold text-xs"
              />
            </div>
          </div>

          <div>
            <label className="block font-extrabold text-slate-700 mb-1.5">אמצעי תשלום</label>
            <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5">
              {METHOD_OPTIONS.map((opt) => (
                <button
                  key={opt.key}
                  type="button"
                  onClick={() => setMethod(opt.key)}
                  className={`py-2 px-1.5 rounded-xl border text-[11px] font-extrabold transition-colors ${
                    method === opt.key
                      ? 'bg-[#FFF7ED] border-[#C85A17] text-[#9A3412]'
                      : 'bg-[#FAF6F0] border-[#E8D5BE] text-slate-700'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="block font-extrabold text-slate-700 mb-1 inline-flex items-center gap-1">
              <Link2 className="w-3.5 h-3.5 text-indigo-600" />
              <span>שיוך להזמנת יתרת חובה / מקדמה</span>
            </label>
            <select
              value={selectedOrderId}
              onChange={(e) => {
                setSelectedOrderId(e.target.value);
                setError('');
              }}
              className="w-full px-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-white text-xs font-bold text-slate-900"
            >
              <option value="">ללא שיוך (מקדמה / יתרת זכות)</option>
              {customerOrderOptions.map((opt) => (
                <option key={opt.order.id} value={String(opt.order.id)}>
                  {`הזמנה #${opt.order.id} (שישי ${formatDDMMYY(opt.order.friday_date)}) · סה"כ ${formatILS(opt.total)} · יתרת חובה ${formatILS(opt.remainingNow)}`}
                </option>
              ))}
            </select>
          </div>

          {(exceedsOpenDebt || error) && (
            <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-extrabold flex items-start gap-1.5">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>
                {error ||
                  `הסכום (${formatILS(parsedAmount)}) גבוה מיתרת החובה הפתוחה של ההזמנה (${formatILS(selectedOrderOption?.maxAllowedForThisTx || 0)}). הקטן את הסכום או השאר כמקדמה.`}
              </span>
            </div>
          )}

          <div className="grid grid-cols-2 gap-2 pt-1">
            <button
              type="button"
              disabled={saving}
              onClick={onClose}
              className="h-11 rounded-xl bg-white border border-[#E8D5BE] text-slate-700 font-extrabold"
            >
              ביטול
            </button>
            <button
              type="button"
              disabled={saving || invalidAmount || exceedsOpenDebt}
              onClick={() => void handleSave()}
              className="h-11 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-45 text-white font-black inline-flex items-center justify-center gap-1"
            >
              <Check className="w-4 h-4" />
              <span>{saving ? 'שומר...' : 'שמור שינויים'}</span>
            </button>
          </div>
        </div>
      )}
    </BottomSheet>
  );
}
