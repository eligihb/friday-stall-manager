import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, X } from 'lucide-react';
import { formatILS } from '../lib/format';

export interface OrderSavedToastPayload {
  orderId: number | string;
  customerName?: string;
  fridayDate?: string;
  totalUnits: number;
  totalAmount: number;
  items: Array<{ name: string; quantity: number }>;
  isEdit?: boolean;
}

const EVENT_NAME = 'fsm:order-saved-toast';

export function notifyOrderSaved(payload: OrderSavedToastPayload): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<OrderSavedToastPayload>(EVENT_NAME, { detail: payload }));
}

function formatShortDDMM(iso?: string): string {
  if (!iso || iso.length < 10) return '';
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

export function OrderSavedToastHost() {
  const [toast, setToast] = useState<(OrderSavedToastPayload & { key: number }) | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    const clearTimer = () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };

    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<OrderSavedToastPayload>).detail;
      if (!detail) return;
      clearTimer();
      setToast({ ...detail, key: Date.now() });
      timerRef.current = window.setTimeout(() => {
        setToast(null);
        timerRef.current = null;
      }, 4500);
    };

    window.addEventListener(EVENT_NAME, handler);
    return () => {
      window.removeEventListener(EVENT_NAME, handler);
      clearTimer();
    };
  }, []);

  if (!toast) return null;

  const ddmm = formatShortDDMM(toast.fridayDate);
  const visibleItems = toast.items.filter((i) => i.quantity > 0).slice(0, 3);
  const extraCount = Math.max(0, toast.items.filter((i) => i.quantity > 0).length - visibleItems.length);
  const itemsLine = [
    ...visibleItems.map((i) => `${i.quantity}× ${i.name}`),
    ...(extraCount > 0 ? [`+ עוד ${extraCount} פריטים`] : []),
  ].join(' · ');

  return (
    <div
      dir="rtl"
      className="fixed top-0 inset-x-0 z-[120] pointer-events-none flex justify-center px-3"
      style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}
    >
      <div
        key={toast.key}
        role="status"
        aria-live="polite"
        onClick={() => setToast(null)}
        className="pointer-events-auto w-full max-w-md rounded-2xl bg-[#132A1E] text-white border-2 border-emerald-400/80 shadow-2xl px-3.5 py-2.5 cursor-pointer transition-all animate-in fade-in slide-in-from-top-2 duration-200"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-start gap-2 min-w-0">
            <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
            <div className="min-w-0 space-y-0.5">
              {/* שורה 1: כותרת בולטת */}
              <div className="font-black text-xs sm:text-sm leading-snug truncate">
                ✓ הזמנה #{toast.orderId} {toast.isEdit ? 'עודכנה' : 'נשמרה'}
                {toast.customerName ? ` · ${toast.customerName}` : ''}
                {ddmm ? ` · שישי ${ddmm}` : ''}
              </div>
              {/* שורה 2: כמות וסה"כ */}
              <div className="text-xs font-extrabold text-emerald-200 tabular-nums">
                כמות: {toast.totalUnits} יח׳ · <span className="text-white">סה״כ: {formatILS(toast.totalAmount)}</span>
              </div>
              {/* שורה 3: פירוט תמציתי */}
              {itemsLine && (
                <div className="text-[11px] text-emerald-100/85 truncate">{itemsLine}</div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setToast(null);
            }}
            aria-label="סגור הודעה"
            className="p-1 rounded-lg text-emerald-200 hover:bg-white/10 hover:text-white shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>
    </div>
  );
}
