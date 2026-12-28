import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Download, ShieldCheck, Trash2 } from 'lucide-react';
import { BottomSheet } from './BottomSheet';
import { apiFetch } from '../lib/api';
import { appendDeletionAuditLog } from '../lib/deletionAuditLog';
import { useAuth } from '../context/AuthContext';
import {
  findDuplicateTransactionGroups,
  type DuplicateTransactionGroup,
} from '../lib/dedupTransactions';
import { formatILS, PAYMENT_METHOD_LABELS } from '../lib/format';
import type { Transaction } from '../types';

interface TransactionDedupModalProps {
  open: boolean;
  onClose: () => void;
  transactions: Transaction[];
  onCleaned: () => void | Promise<void>;
}

export function TransactionDedupModal({
  open,
  onClose,
  transactions,
  onCleaned,
}: TransactionDedupModalProps) {
  const { user: currentUser } = useAuth();
  const groups: DuplicateTransactionGroup[] = useMemo(
    () => findDuplicateTransactionGroups(transactions),
    [transactions]
  );

  // מפה: signature -> id הרשומה שהמנהל בוחר לשמור
  const [keepBySig, setKeepBySig] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [backupKeySaved, setBackupKeySaved] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    const init: Record<string, number> = {};
    for (const g of groups) {
      init[g.signature] = g.recommendedKeepId;
    }
    setKeepBySig(init);
    setBackupKeySaved(null);
    setError('');
  }, [open, groups]);

  const deleteIds = useMemo(() => {
    const ids: number[] = [];
    for (const g of groups) {
      const keepId = keepBySig[g.signature] ?? g.recommendedKeepId;
      for (const item of g.items) {
        if (item.id !== keepId) ids.push(item.id);
      }
    }
    return ids;
  }, [groups, keepBySig]);

  const totalExtraAmount = useMemo(
    () =>
      Math.round(
        groups.reduce((s, g) => {
          const keepId = keepBySig[g.signature] ?? g.recommendedKeepId;
          return (
            s +
            g.items
              .filter((x) => x.id !== keepId)
              .reduce((isum, x) => isum + (Number(x.amount) || 0), 0)
          );
        }, 0) * 100
      ) / 100,
    [groups, keepBySig]
  );

  const createBackupPayload = () => {
    const timestamp = Date.now();
    const key = `fsm_backup_pre_dedup_${timestamp}`;
    const payload = {
      created_at: new Date(timestamp).toISOString(),
      created_by: currentUser?.name || 'מנהל',
      total_transactions_before: transactions.length,
      planned_delete_ids: deleteIds,
      transactions,
    };
    try {
      localStorage.setItem(key, JSON.stringify(payload));
    } catch {
      // ignore storage quota warning
    }
    return { key, payload };
  };

  const handleDownloadBackupJson = () => {
    const { key, payload } = createBackupPayload();
    setBackupKeySaved(key);
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${key}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const handleBackupAndDelete = async () => {
    if (deleteIds.length === 0) return;
    setBusy(true);
    setError('');
    try {
      const { key } = createBackupPayload();
      setBackupKeySaved(key);
      await apiFetch('/api/finance/transactions/dedup', {
        method: 'POST',
        body: JSON.stringify({ deleteIds }),
      });
      appendDeletionAuditLog({
        ledgerType: 'expenses',
        targetLabel: `ניקוי ${deleteIds.length} רשומות כפולות בכרטסת תנועות (גיבוי: ${key})`,
        amount: totalExtraAmount,
        deletedBy: currentUser?.name || 'מנהל',
        reason: `ניקוי כפילויות יזום לאחר גיבוי (${key})`,
      });
      await onCleaned();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בניקוי הכפילויות');
    } finally {
      setBusy(false);
    }
  };

  if (!currentUser || (currentUser.role !== 'admin' && currentUser.role !== 'staff')) {
    return null;
  }

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="בדיקה וניקוי כפילויות בכרטסת תנועות"
      subtitle="למנהל בלבד · תצוגה מקדימה + גיבוי JSON אוטומטי לפני כל מחיקה"
      maxWidthClass="md:max-w-2xl"
    >
      <div dir="rtl" className="space-y-4 text-xs">
        {error && (
          <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 font-bold">
            {error}
          </div>
        )}

        {groups.length === 0 ? (
          <div className="py-8 text-center space-y-2">
            <CheckCircle2 className="w-8 h-8 text-emerald-600 mx-auto" />
            <div className="font-extrabold text-sm text-emerald-900">
              לא נמצאו כפילויות בכרטסת התנועות!
            </div>
            <div className="text-slate-500">כל התנועות ייחודיות ותקינות.</div>
          </div>
        ) : (
          <>
            <div className="p-3 rounded-2xl bg-amber-50 border border-amber-200 flex items-start justify-between gap-3 flex-wrap">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <div>
                  <div className="font-extrabold text-amber-950">
                    זוהו {groups.length} קבוצות כפילויות ({deleteIds.length} רשומות מיותרות · {formatILS(totalExtraAmount)})
                  </div>
                  <div className="text-[11px] text-amber-900 mt-0.5">
                    בחר בכל קבוצה איזו רשומה לשמור. לפני המחיקה יישמר אוטומטית גיבוי JSON מלא ב-localStorage.
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={handleDownloadBackupJson}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white hover:bg-amber-100 border border-amber-300 text-amber-950 font-extrabold text-[11px] shrink-0"
              >
                <Download className="w-3.5 h-3.5" />
                <span>הורד גיבוי JSON</span>
              </button>
            </div>

            {backupKeySaved && (
              <div className="px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 shrink-0" />
                <span>גיבוי נשמר במפתח: {backupKeySaved}</span>
              </div>
            )}

            <div className="space-y-3 max-h-[50vh] overflow-y-auto">
              {groups.map((g, gIdx) => {
                const keepId = keepBySig[g.signature] ?? g.recommendedKeepId;
                return (
                  <div
                    key={g.signature}
                    className="rounded-2xl border border-[#E8D5BE] bg-white overflow-hidden"
                  >
                    <div className="px-3.5 py-2 bg-[#FAF6F0] border-b border-[#E8D5BE] flex items-center justify-between gap-2">
                      <span className="font-extrabold text-slate-900">
                        קבוצה #{gIdx + 1} · {g.items[0].category} ({g.items.length} רשומות)
                      </span>
                      <span className="font-extrabold text-red-700 tabular-nums">
                        עודף: {formatILS(g.extraAmount)}
                      </span>
                    </div>
                    <div className="divide-y divide-[#F1E6D8]">
                      {g.items.map((item) => {
                        const isKept = item.id === keepId;
                        return (
                          <label
                            key={item.id}
                            className={`px-3.5 py-2.5 flex items-start justify-between gap-2 cursor-pointer transition-colors ${
                              isKept ? 'bg-emerald-50/50' : 'bg-red-50/30 hover:bg-red-50/60'
                            }`}
                          >
                            <div className="flex items-start gap-2 min-w-0">
                              <input
                                type="radio"
                                name={`keep_${g.signature}`}
                                checked={isKept}
                                onChange={() =>
                                  setKeepBySig((prev) => ({ ...prev, [g.signature]: item.id }))
                                }
                                className="mt-0.5 accent-emerald-600 cursor-pointer"
                              />
                              <div className="min-w-0 space-y-0.5 tabular-nums">
                                <div className="flex items-center gap-1.5 flex-wrap">
                                  <span className="font-extrabold text-slate-900">
                                    ID #{item.id}
                                  </span>
                                  {item.uid && (
                                    <span className="text-[10px] text-slate-500 font-mono">
                                      {item.uid.slice(0, 14)}
                                    </span>
                                  )}
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[10px] font-extrabold ${
                                      isKept
                                        ? 'bg-emerald-100 text-emerald-900'
                                        : 'bg-red-100 text-red-800'
                                    }`}
                                  >
                                    {isKept ? '✓ נשמרת' : '✕ תימחק'}
                                  </span>
                                  {item.included_in_stall_closing && (
                                    <span className="px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-900 text-[10px] font-extrabold">
                                      כלול בדוכן {item.stall_closing_date || item.friday_date || ''}
                                    </span>
                                  )}
                                </div>
                                <div className="text-[11px] text-slate-600 flex items-center gap-2 flex-wrap">
                                  <span>תאריך: <strong>{item.date}</strong></span>
                                  <span>אמצעי: <strong>{PAYMENT_METHOD_LABELS[item.payment_method] || item.payment_method}</strong></span>
                                  {item.order_id && <span>הזמנה: <strong>#{item.order_id}</strong></span>}
                                  {item.user_id && <span>לקוח/ספק: <strong>{item.user_name || `#${item.user_id}`}</strong></span>}
                                </div>
                                {item.notes && (
                                  <div className="text-[10px] text-slate-500 truncate">{item.notes}</div>
                                )}
                              </div>
                            </div>
                            <span className="font-black text-sm text-slate-900 shrink-0 tabular-nums">
                              {formatILS(item.amount)}
                            </span>
                          </label>
                        );
                      })}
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
                disabled={busy || deleteIds.length === 0}
                onClick={() => void handleBackupAndDelete()}
                className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white font-extrabold shadow-sm"
              >
                <Trash2 className="w-4 h-4" />
                <span>{busy ? 'מגבה ומוחק...' : `גבה ומחק ${deleteIds.length} כפילויות נבחרות`}</span>
              </button>
            </div>
          </>
        )}
      </div>
    </BottomSheet>
  );
}
