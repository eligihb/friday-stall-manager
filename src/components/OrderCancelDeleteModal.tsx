import React, { useEffect, useState } from 'react';
import { AlertTriangle, Check, EyeOff, Trash2, XCircle } from 'lucide-react';
import { apiFetch } from '../lib/api';
import {
  VISIBLE_ADMIN_CANCEL_REASONS,
  type VisibleAdminCancelReason,
} from '../lib/businessConfig';
import { formatILS, formatOrderCode } from '../lib/format';
import { useAuth } from '../context/AuthContext';
import { BottomSheet } from './BottomSheet';
import type { Order } from '../types';

export interface OrderCancelDeleteModalProps {
  order: Order | null;
  onClose: () => void;
  onCompleted: (msg: string) => void;
}

type ModalCancelMode = 'visible_cancel' | 'admin_delete' | 'permanent_delete';

export function OrderCancelDeleteModal({
  order,
  onClose,
  onCompleted,
}: OrderCancelDeleteModalProps) {
  const { user: currentUser } = useAuth();
  const isStrictAdmin = currentUser?.role === 'admin';

  const [mode, setMode] = useState<ModalCancelMode>('visible_cancel');
  const [visibleReason, setVisibleReason] = useState<VisibleAdminCancelReason>('customer_changed_mind');
  const [note, setNote] = useState('');
  const [permanentAck, setPermanentAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!order) return;
    setMode('visible_cancel');
    setVisibleReason('customer_changed_mind');
    setNote('');
    setPermanentAck(false);
    setError('');
  }, [order]);

  if (!order) return null;

  const isCancelPending = order.status === 'cancel_pending' || order.status === 'cancel_requested';

  const handleConfirm = async () => {
    if (mode === 'permanent_delete' && !permanentAck) {
      setError('יש לסמן את תיבת האישור למחיקה לצמיתות');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const reasonLabel =
        mode === 'visible_cancel'
          ? VISIBLE_ADMIN_CANCEL_REASONS.find((r) => r.key === visibleReason)?.label || 'בוטלה'
          : mode === 'admin_delete'
          ? 'מחיקת מנהל'
          : 'מחיקה לצמיתות';

      await apiFetch(`/api/orders/${order.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({
          mode,
          cancellationReason:
            mode === 'visible_cancel'
              ? isCancelPending
                ? 'customer_request'
                : visibleReason
              : mode === 'admin_delete'
              ? 'admin_delete'
              : 'admin_delete',
          cancellationVisibility: mode === 'visible_cancel' ? 'customer' : 'hidden',
          reason: note.trim() || reasonLabel,
          cancellationNote: note.trim(),
        }),
      });

      const msg =
        mode === 'permanent_delete'
          ? `✓ הזמנה ${formatOrderCode(order.id)} נמחקה לצמיתות ותועדה ביומן`
          : mode === 'admin_delete'
          ? `✓ הזמנה ${formatOrderCode(order.id)} הוסתרה מהלקוח (מחיקת מנהל)`
          : `✓ הזמנה ${formatOrderCode(order.id)} בוטלה (גלויה ללקוח)`;
      onCompleted(msg);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בביצוע הפעולה');
    } finally {
      setBusy(false);
    }
  };

  return (
    <BottomSheet
      open={Boolean(order)}
      onClose={onClose}
      title={`ביטול / מחיקת הזמנה ${formatOrderCode(order.id)}`}
      subtitle={`${order.recipient_name} · ${formatILS(order.total_amount)}`}
      maxWidthClass="md:max-w-md"
    >
      <div dir="rtl" className="space-y-3 text-xs">
        {error && (
          <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 font-bold">
            {error}
          </div>
        )}

        {/* 1. ביטול גלוי ללקוח (עם סיבה) */}
        <label
          className={`block p-3 rounded-2xl border-2 cursor-pointer transition-all space-y-2 ${
            mode === 'visible_cancel'
              ? 'bg-amber-50/70 border-amber-500'
              : 'bg-white border-[#E8D5BE]'
          }`}
        >
          <div className="flex items-center gap-2">
            <input
              type="radio"
              name="cancel-mode"
              checked={mode === 'visible_cancel'}
              onChange={() => setMode('visible_cancel')}
              className="w-4 h-4 accent-[#C85A17]"
            />
            <XCircle className="w-4 h-4 text-amber-700 shrink-0" />
            <span className="font-black text-slate-900">
              {isCancelPending
                ? 'אשר ביטול גלוי ללקוח ("בוטלה על ידי הלקוח")'
                : 'ביטול גלוי ללקוח (עם סיבה)'}
            </span>
          </div>

          {mode === 'visible_cancel' && !isCancelPending && (
            <div className="grid grid-cols-2 gap-1.5 pt-1">
              {VISIBLE_ADMIN_CANCEL_REASONS.map((r) => (
                <button
                  key={r.key}
                  type="button"
                  onClick={() => setVisibleReason(r.key)}
                  className={`py-2 px-2 rounded-xl border text-[11px] font-extrabold transition-colors ${
                    visibleReason === r.key
                      ? 'bg-[#231A14] text-white border-[#231A14]'
                      : 'bg-white text-slate-700 border-[#E8D5BE]'
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>
          )}
        </label>

        {/* 2. מחיקת מנהל (מוסתר מהלקוח) — admin בלבד */}
        {isStrictAdmin && (
          <label
            className={`block p-3 rounded-2xl border-2 cursor-pointer transition-all space-y-1 ${
              mode === 'admin_delete'
                ? 'bg-slate-100 border-slate-700'
                : 'bg-white border-[#E8D5BE]'
            }`}
          >
            <div className="flex items-center gap-2">
              <input
                type="radio"
                name="cancel-mode"
                checked={mode === 'admin_delete'}
                onChange={() => setMode('admin_delete')}
                className="w-4 h-4 accent-slate-800"
              />
              <EyeOff className="w-4 h-4 text-slate-700 shrink-0" />
              <span className="font-black text-slate-900">מחיקת מנהל (מוסתר מהלקוח)</span>
            </div>
            <p className="text-[11px] text-slate-600 pr-6">
              מבטל את החיוב, מסתיר את ההזמנה לחלוטין מהלקוח ומתעד ביומן המחיקות.
            </p>
          </label>
        )}

        {/* 3. מחיקה לצמיתות (בלתי הפיך) — admin בלבד עם אישור כפול */}
        {isStrictAdmin && (
          <label
            className={`block p-3 rounded-2xl border-2 cursor-pointer transition-all space-y-2 ${
              mode === 'permanent_delete'
                ? 'bg-red-50 border-red-600'
                : 'bg-white border-red-200'
            }`}
          >
            <div className="flex items-center gap-2">
              <input
                type="radio"
                name="cancel-mode"
                checked={mode === 'permanent_delete'}
                onChange={() => {
                  setMode('permanent_delete');
                  setPermanentAck(false);
                }}
                className="w-4 h-4 accent-red-600"
              />
              <Trash2 className="w-4 h-4 text-red-700 shrink-0" />
              <span className="font-black text-red-900">מחיקה לצמיתות (בלתי הפיך)</span>
            </div>
            <p className="text-[11px] text-red-800 pr-6">
              מוחק את ההזמנה מהמערכת לצמיתות ומתעד ביומן המחיקות. לא ניתן לשחזור.
            </p>
            {mode === 'permanent_delete' && (
              <label className="flex items-center gap-2 p-2 rounded-xl bg-white border border-red-300 text-red-950 font-extrabold cursor-pointer">
                <input
                  type="checkbox"
                  checked={permanentAck}
                  onChange={(e) => setPermanentAck(e.target.checked)}
                  className="w-4 h-4 accent-red-600 shrink-0"
                />
                <span>אני מאשר מחיקה לצמיתות של הזמנה {formatOrderCode(order.id)}</span>
              </label>
            )}
          </label>
        )}

        <div>
          <label className="block font-bold text-slate-600 mb-1">הערה פנימית (אופציונלי)</label>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="הערה קצרה לתיעוד..."
            className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7]"
          />
        </div>

        <div className="grid grid-cols-2 gap-2 pt-1">
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="h-10 rounded-xl border border-[#E8D5BE] bg-white text-slate-700 font-extrabold"
          >
            ביטול
          </button>
          <button
            type="button"
            disabled={busy || (mode === 'permanent_delete' && !permanentAck)}
            onClick={() => void handleConfirm()}
            className={`h-10 rounded-xl text-white font-extrabold inline-flex items-center justify-center gap-1 disabled:opacity-45 ${
              mode === 'permanent_delete'
                ? 'bg-red-600 hover:bg-red-700'
                : mode === 'admin_delete'
                ? 'bg-slate-800 hover:bg-slate-900'
                : 'bg-[#C85A17] hover:bg-[#A9440F]'
            }`}
          >
            {mode === 'permanent_delete' ? (
              <AlertTriangle className="w-4 h-4" />
            ) : (
              <Check className="w-4 h-4" />
            )}
            <span>{busy ? 'מבצע...' : 'אישור'}</span>
          </button>
        </div>
      </div>
    </BottomSheet>
  );
}
