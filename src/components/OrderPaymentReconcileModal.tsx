import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, ShieldCheck, Wrench } from 'lucide-react';
import { BottomSheet } from './BottomSheet';
import { apiFetch } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import {
  computeAllCustomersCreditBalances,
  findUnlinkedOrderPayments,
  type UnlinkedOrderPaymentItem,
} from '../lib/accountingEngine';
import { formatILS } from '../lib/format';
import type { AdminProduct, Order, Transaction, User } from '../types';

interface OrderPaymentReconcileModalProps {
  open: boolean;
  onClose: () => void;
  orders: Order[];
  transactions: Transaction[];
  users: User[];
  products: AdminProduct[];
  deletedTransactionIds?: number[];
  deletedUids?: string[];
  onReconciled: () => void | Promise<void>;
}

function readLegacySettlementsOpenCredits(): number {
  try {
    const raw = localStorage.getItem('fsm_settlements_v1');
    if (!raw) return 0;
    const parsed = JSON.parse(raw) as { wallets?: Array<{ balance?: number }> };
    if (!Array.isArray(parsed?.wallets)) return 0;
    return (
      Math.round(
        parsed.wallets.reduce((s, w) => s + Math.max(0, Number(w.balance) || 0), 0) * 100
      ) / 100
    );
  } catch {
    return 0;
  }
}

export function OrderPaymentReconcileModal({
  open,
  onClose,
  orders,
  transactions,
  users,
  products,
  deletedTransactionIds = [],
  deletedUids = [],
  onReconciled,
}: OrderPaymentReconcileModalProps) {
  const { user: currentUser } = useAuth();
  const items: UnlinkedOrderPaymentItem[] = useMemo(
    () =>
      findUnlinkedOrderPayments({
        orders,
        transactions,
        users,
        deletedTransactionIds,
        deletedUids,
      }),
    [orders, transactions, users, deletedTransactionIds, deletedUids]
  );

  const ledgerCredits = useMemo(
    () => computeAllCustomersCreditBalances({ users, orders, products, transactions }),
    [users, orders, products, transactions]
  );
  const settlementsWalletCredits = useMemo(
    () => (open ? readLegacySettlementsOpenCredits() : 0),
    [open]
  );

  const [choiceByOrderId, setChoiceByOrderId] = useState<
    Record<number, 'reset_paid' | 'convert_to_tx'>
  >({});
  const [busy, setBusy] = useState(false);
  const [backupKey, setBackupKey] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    const init: Record<number, 'reset_paid' | 'convert_to_tx'> = {};
    for (const it of items) {
      init[it.order.id] = it.recommendedAction;
    }
    setChoiceByOrderId(init);
    setBackupKey(null);
    setError('');
  }, [open, items]);

  if (!currentUser || (currentUser.role !== 'admin' && currentUser.role !== 'staff')) {
    return null;
  }

  const createBackup = () => {
    const ts = Date.now();
    const key = `fsm_backup_pre_single_source_${ts}`;
    const payload = {
      created_at: new Date(ts).toISOString(),
      created_by: currentUser.name,
      planned_actions: items.map((it) => ({
        orderId: it.order.id,
        action: choiceByOrderId[it.order.id] || it.recommendedAction,
        orderPaidAmount: it.orderPaidAmount,
        activeLinkedTxSum: it.activeLinkedTxSum,
      })),
      orders,
      transactions,
    };
    try {
      localStorage.setItem(key, JSON.stringify(payload));
    } catch {
      // ignore quota
    }
    return { key, payload };
  };

  const handleDownloadJson = () => {
    const { key, payload } = createBackup();
    setBackupKey(key);
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${key}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleExecute = async () => {
    if (items.length === 0) return;
    setBusy(true);
    setError('');
    try {
      const { key } = createBackup();
      setBackupKey(key);
      await apiFetch('/api/finance/orders/reconcile-payments', {
        method: 'POST',
        body: JSON.stringify({
          actions: items.map((it) => ({
            orderId: it.order.id,
            action: choiceByOrderId[it.order.id] || it.recommendedAction,
          })),
        }),
      });
      await onReconciled();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בביצוע ההתאמה');
    } finally {
      setBusy(false);
    }
  };

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="התאמת תשלומי הזמנות לכרטסת (מקור אמת יחיד)"
      subtitle="למנהל בלבד · תצוגה מקדימה + גיבוי JSON אוטומטי לפני כל שינוי"
      maxWidthClass="md:max-w-2xl"
    >
      <div dir="rtl" className="space-y-4 text-xs">
        {error && (
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 font-bold">
            {error}
          </div>
        )}

        {/* בלוק השוואה בקריאה בלבד מול ארנקי fsm_settlements_v1 */}
        <div className="p-3 rounded-2xl bg-sky-50/70 border border-sky-200 space-y-1 tabular-nums">
          <div className="font-extrabold text-sky-950">השוואת יתרות זכות לקוחות (קריאה בלבד)</div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-sky-900">
            <span>
              כרטסות (`computeUserLedger`, `balance &gt; 0`):{' '}
              <strong>{formatILS(ledgerCredits.total)}</strong> ({ledgerCredits.customers.length} לקוחות)
            </span>
            <span>
              ארנקי `fsm_settlements_v1` (לא משתנים אוטומטית):{' '}
              <strong>{formatILS(settlementsWalletCredits)}</strong>
            </span>
          </div>
        </div>

        {items.length === 0 ? (
          <div className="py-8 text-center space-y-2">
            <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" />
            <div className="font-extrabold text-sm text-emerald-900">
              כל תשלומי ההזמנות מקושרים ומסונכרנים ל-db.transactions!
            </div>
            <div className="text-slate-500">אין הזמנות עם תשלום לא מקושר לכרטסת.</div>
          </div>
        ) : (
          <>
            <div className="p-3 rounded-2xl bg-amber-50 border border-amber-200 flex items-start justify-between gap-3 flex-wrap">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <div className="font-extrabold text-amber-950">
                    זוהו {items.length} הזמנות עם `paid_amount` שאינו תואם לתנועות פעילות בכרטסת
                  </div>
                  <div className="text-[11px] text-amber-900 mt-0.5">
                    בחר לכל הזמנה האם לאפס את `paid_amount` או להמיר את הפער לתנועה אמיתית ב-`db.transactions`.
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={handleDownloadJson}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-amber-100 border border-amber-300 text-amber-950 font-extrabold text-[11px] shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>הורד גיבוי JSON</span>
              </button>
            </div>

            {backupKey && (
              <div className="px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span>גיבוי נשמר במפתח: {backupKey}</span>
              </div>
            )}

            <div className="space-y-2.5 max-h-[45vh] overflow-y-auto">
              {items.map((it) => {
                const choice = choiceByOrderId[it.order.id] || it.recommendedAction;
                return (
                  <div
                    key={it.order.id}
                    className="p-3 rounded-2xl border border-[#E8D5BE] bg-white space-y-2 tabular-nums"
                  >
                    <div className="flex items-start justify-between gap-2 flex-wrap">
                      <div className="space-y-0.5">
                        <div className="font-extrabold text-slate-900 flex items-center gap-1.5 flex-wrap">
                          <span>הזמנה #{it.order.id}</span>
                          <span>· {it.customerName}</span>
                          <span className="text-[10px] text-slate-500 font-bold">
                            ({it.order.friday_date})
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-600 flex items-center gap-2 flex-wrap">
                          <span>
                            `order.paid_amount`: <strong className="text-slate-900">{formatILS(it.orderPaidAmount)}</strong>
                          </span>
                          <span>·</span>
                          <span>
                            תנועות פעילות בכרטסת: <strong className="text-emerald-700">{formatILS(it.activeLinkedTxSum)}</strong>
                          </span>
                          <span>·</span>
                          <span className="text-red-700 font-bold">פער: {formatILS(it.gapAmount)}</span>
                        </div>
                      </div>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold border ${
                          it.hasDeletedTxHistory
                            ? 'bg-amber-100 border-amber-300 text-amber-950'
                            : 'bg-sky-50 border-sky-200 text-sky-900'
                        }`}
                      >
                        {it.hasDeletedTxHistory
                          ? 'נמחק בעבר — מומלץ לאפס paid_amount'
                          : 'תשלום היסטורי — מומלץ להמיר לתנועה אמיתית'}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-[#F3EAE0]">
                      <button
                        type="button"
                        onClick={() =>
                          setChoiceByOrderId((prev) => ({ ...prev, [it.order.id]: 'reset_paid' }))
                        }
                        className={`py-1.5 px-2.5 rounded-xl border font-extrabold text-[11px] transition-colors ${
                          choice === 'reset_paid'
                            ? 'bg-red-600 text-white border-red-600'
                            : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE] hover:bg-red-50'
                        }`}
                      >
                        אפס paid_amount (ל-{formatILS(it.activeLinkedTxSum)})
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setChoiceByOrderId((prev) => ({ ...prev, [it.order.id]: 'convert_to_tx' }))
                        }
                        className={`py-1.5 px-2.5 rounded-xl border font-extrabold text-[11px] transition-colors ${
                          choice === 'convert_to_tx'
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE] hover:bg-emerald-50'
                        }`}
                      >
                        המר לתנועה אמיתית (+{formatILS(it.gapAmount)})
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="pt-2 border-t border-[#E8D5BE] flex items-center justify-between gap-2 flex-wrap">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-slate-700 font-extrabold"
              >
                ביטול
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleExecute()}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-[#1E242B] hover:bg-slate-800 disabled:opacity-50 text-white font-extrabold shadow-sm"
              >
                <Wrench className="w-4 h-4" />
                <span>{busy ? 'מגבה ומבצע...' : `גבה ובצע את הבחירות (${items.length})`}</span>
              </button>
            </div>
          </>
        )}
      </div>
    </BottomSheet>
  );
}
