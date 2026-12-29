import React, { useEffect, useState } from 'react';
import { AlertTriangle, History, Trash2 } from 'lucide-react';
import { BottomSheet } from './BottomSheet';
import { formatILS } from '../lib/format';
import {
  loadDeletionAuditLog,
  type DeletionLedgerType,
  type LedgerDeletionLogEntry,
} from '../lib/deletionAuditLog';

interface LedgerDeleteConfirmModalProps {
  open: boolean;
  onClose: () => void;
  title?: string;
  targetLabel: string;
  amount?: number;
  busy?: boolean;
  error?: string;
  onConfirm: (reason: string) => void | Promise<void>;
}

export function LedgerDeleteConfirmModal({
  open,
  onClose,
  title = 'אישור מחיקה בכרטסת',
  targetLabel,
  amount,
  busy = false,
  error = '',
  onConfirm,
}: LedgerDeleteConfirmModalProps) {
  const [reason, setReason] = useState('');

  useEffect(() => {
    if (open) setReason('');
  }, [open]);

  const canConfirm = reason.trim().length >= 2 && !busy;

  return (
    <BottomSheet open={open} onClose={onClose} title={title} maxWidthClass="md:max-w-md">
      <div dir="rtl" className="space-y-3.5 text-xs">
        <div className="p-3 rounded-2xl bg-red-50 border-2 border-red-300 text-red-900 flex items-start gap-2.5">
          <AlertTriangle className="w-5 h-5 text-red-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="font-extrabold text-sm">אזהרה: מחיקה זו תשפיע ישירות על היתרה!</div>
            <div className="text-[11px] leading-relaxed">
              אתה עומד למחוק את הרשומה: <strong>{targetLabel}</strong>
              {amount !== undefined && amount > 0 ? (
                <>
                  {' '}
                  בסך <strong className="tabular-nums">{formatILS(amount)}</strong>
                </>
              ) : null}
              . הפעולה תעדכן את היתרה ותתועד לצמיתות ביומן המחיקות.
            </div>
          </div>
        </div>

        {error && (
          <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 font-bold">
            {error}
          </div>
        )}

        <div>
          <label className="block text-xs font-extrabold text-slate-800 mb-1">
            הסבר / סיבת מחיקה <span className="text-red-600">(חובה)</span>
          </label>
          <textarea
            rows={2}
            required
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="לדוגמה: הוזן בטעות פעמיים / סכום שגוי / תשלום בוטל..."
            className="w-full px-3 py-2 rounded-xl border-2 border-[#E8D5BE] focus:border-red-400 bg-[#FDFBF7] text-xs font-semibold outline-none"
          />
          {reason.trim().length < 2 && (
            <div className="text-[10px] text-slate-500 mt-0.5">
              יש להזין הסבר קצר (לפחות 2 תווים) כדי להפעיל את כפתור המחיקה.
            </div>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="py-2.5 rounded-xl border border-[#E8D5BE] bg-white hover:bg-[#FAF6F0] text-slate-700 font-extrabold"
          >
            ביטול
          </button>
          <button
            type="button"
            disabled={!canConfirm}
            onClick={() => void onConfirm(reason.trim())}
            className="py-2.5 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-40 disabled:cursor-not-allowed text-white font-extrabold inline-flex items-center justify-center gap-1.5"
          >
            <Trash2 className="w-3.5 h-3.5" />
            <span>{busy ? 'מוחק...' : 'אשר ומחק'}</span>
          </button>
        </div>
      </div>
    </BottomSheet>
  );
}

export function DeletionAuditLogModal({
  open,
  onClose,
  ledgerType,
  entityId,
  entityName,
  title = 'יומן תיעוד מחיקות בכרטסת',
}: {
  open: boolean;
  onClose: () => void;
  ledgerType?: DeletionLedgerType;
  entityId?: string | number | null;
  entityName?: string | null;
  title?: string;
}) {
  const [entries, setEntries] = useState<LedgerDeletionLogEntry[]>([]);

  useEffect(() => {
    if (open) {
      setEntries(
        loadDeletionAuditLog(
          ledgerType,
          entityId !== undefined && entityId !== null ? { entityId, entityName } : undefined
        )
      );
    }
  }, [open, ledgerType, entityId, entityName]);

  return (
    <BottomSheet open={open} onClose={onClose} title={title} maxWidthClass="md:max-w-lg">
      <div dir="rtl" className="space-y-2.5 text-xs">
        {entries.length === 0 ? (
          <div className="py-8 text-center text-slate-400 font-semibold flex flex-col items-center gap-2">
            <History className="w-6 h-6 text-slate-300" />
            <span>אין מחיקות מתועדות ביומן.</span>
          </div>
        ) : (
          <div className="border border-[#E8D5BE] rounded-2xl divide-y divide-[#F1E6D8] overflow-hidden max-h-[60vh] overflow-y-auto">
            {entries.map((e) => (
              <div key={e.id} className="p-3 bg-white space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-extrabold text-slate-900">{e.targetLabel}</span>
                  <span className="font-extrabold text-red-700 tabular-nums shrink-0">
                    {formatILS(e.amount)}
                  </span>
                </div>
                <div className="text-[11px] text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-2 py-1 font-semibold">
                  סיבה: {e.reason}
                </div>
                <div className="text-[10px] text-slate-500 flex items-center justify-between gap-2">
                  <span>נמחק ע״י: <strong>{e.deletedBy}</strong>{e.entityName ? ` · ${e.entityName}` : ''}</span>
                  <span dir="ltr" className="tabular-nums">
                    {new Date(e.deletedAt).toLocaleString('he-IL', {
                      day: '2-digit',
                      month: '2-digit',
                      year: '2-digit',
                      hour: '2-digit',
                      minute: '2-digit',
                    })}
                  </span>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </BottomSheet>
  );
}
