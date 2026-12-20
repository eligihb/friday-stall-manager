import React, { useEffect, useState } from 'react';
import { AlertTriangle, X } from 'lucide-react';

interface SensitiveEditConfirmModalProps {
  open: boolean;
  title: string;
  description: string;
  previousValueLabel?: string;
  newValueLabel?: string;
  confirmLabel?: string;
  requireReason?: boolean;
  onCancel: () => void;
  onConfirm: (reason: string) => void | Promise<void>;
}

export function SensitiveEditConfirmModal({
  open,
  title,
  description,
  previousValueLabel,
  newValueLabel,
  confirmLabel = 'אשר ושמור שינוי',
  requireReason = true,
  onCancel,
  onConfirm,
}: SensitiveEditConfirmModalProps) {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setReason('');
      setSubmitting(false);
    }
  }, [open]);

  if (!open) return null;

  const canConfirm = !requireReason || reason.trim().length >= 2;

  const handleConfirm = async () => {
    if (!canConfirm || submitting) return;
    setSubmitting(true);
    try {
      await onConfirm(reason.trim());
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] bg-black/55 flex items-center justify-center p-4"
      onClick={() => !submitting && onCancel()}
    >
      <div
        className="w-full max-w-md bg-white rounded-3xl border border-amber-300 shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bg-amber-50 border-b border-amber-200 px-4 py-3.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-amber-950">
            <AlertTriangle className="w-5 h-5 text-amber-600 shrink-0" />
            <h3 className="font-extrabold text-sm">{title}</h3>
          </div>
          <button
            type="button"
            disabled={submitting}
            onClick={onCancel}
            className="p-1 rounded-lg text-amber-800 hover:bg-amber-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-4 space-y-3 text-right">
          <p className="text-xs font-semibold text-slate-700 leading-relaxed">{description}</p>

          {(previousValueLabel || newValueLabel) && (
            <div className="p-2.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-xs space-y-1 tabular-nums">
              {previousValueLabel && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 font-bold">ערך קודם:</span>
                  <span className="font-bold text-slate-700">{previousValueLabel}</span>
                </div>
              )}
              {newValueLabel && (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-500 font-bold">ערך חדש:</span>
                  <span className="font-extrabold text-[#C85A17]">{newValueLabel}</span>
                </div>
              )}
            </div>
          )}

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              סיבת העריכה {requireReason ? '(חובה לתיעוד בהיסטוריה)' : '(אופציונלי)'}
            </label>
            <input
              type="text"
              autoFocus
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="לדוגמה: תיקון ספירה חוזרת / משיכת קפוא מהמקפיא"
              className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-semibold focus:border-[#C85A17] focus:outline-none"
            />
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={submitting}
              onClick={onCancel}
              className="px-4 py-2 rounded-xl border border-[#E8D5BE] bg-white hover:bg-[#FAF6F0] text-xs font-bold text-slate-700"
            >
              ביטול
            </button>
            <button
              type="button"
              disabled={!canConfirm || submitting}
              onClick={() => void handleConfirm()}
              className="px-4 py-2 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-45 text-white text-xs font-extrabold"
            >
              {submitting ? 'שומר...' : confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
