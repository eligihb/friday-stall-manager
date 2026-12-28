import React, { useEffect, useState } from 'react';
import { Info, Lock, Unlock, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getUpcomingFridays } from '../lib/format';
import type { Order, User } from '../types';

/**
 * קובע האם יש לנעול באפור כברירת מחדל את "כלול בסגירת דוכן" עבור לקוחות גדולים / ספקים / משלמים מרוכזים / מכירות מיוחדות.
 * לקוחות רגילים (כולל קבועים רגילים) נשארים פתוחים לסימון כרגיל.
 */
export function shouldLockStallClosing(params: {
  order?: Partial<Pick<Order, 'order_type' | 'payer_id' | 'payer_name' | 'bundle_id'>> | null;
  user?: Partial<Pick<User, 'role' | 'customer_type' | 'default_pricing_mode'>> | null;
}): boolean {
  const { order, user } = params;
  // 1. ספק / סיטונאי (למשל נחמה גיאת)
  if (user?.role === 'supplier' || user?.customer_type === 'supplier' || order?.order_type === 'supplier') {
    return true;
  }
  // 2. לקוח גדול / בעל כרטסת ייעודית / משלם מרוכז (למשל יאיר שרפי)
  if (
    user?.default_pricing_mode === 'cost' ||
    user?.customer_type === 'vip_regular' ||
    order?.payer_id != null ||
    Boolean(order?.payer_name)
  ) {
    return true;
  }
  // 3. מכירה מיוחדת / מסובסדת / אגד מארזים (למשל אגד · 10)
  if (order?.order_type === 'special' || order?.order_type === 'charity' || Boolean(order?.bundle_id)) {
    return true;
  }
  return false;
}

interface StallClosingToggleProps {
  checked: boolean;
  onChangeChecked: (next: boolean) => void;
  closingDate: string;
  onChangeClosingDate: (nextDate: string) => void;
  defaultFridayDate?: string;
  /** נעילה באפור כברירת מחדל ללקוחות גדולים/ספקים/מכירות מיוחדות עם כפתור "שחרר חריג" */
  lockedByDefault?: boolean;
}

/**
 * מתג מינימליסטי למנהל בלבד:
 * [ ✓ ] כלול בסגירת דוכן DD/MM ▾   ⓘ
 * מונע כפל תקבולים בין תשלומי הזמנות לבין סגירת הקופה של הדוכן.
 */
export function StallClosingToggle({
  checked,
  onChangeChecked,
  closingDate,
  onChangeClosingDate,
  defaultFridayDate,
  lockedByDefault = false,
}: StallClosingToggleProps) {
  const { user } = useAuth();
  const [infoOpen, setInfoOpen] = useState(false);
  const [overrideUnlocked, setOverrideUnlocked] = useState(false);

  useEffect(() => {
    setOverrideUnlocked(false);
  }, [lockedByDefault, defaultFridayDate]);

  // למנהל בלבד — לקוח/ספק לעולם אינו רואה מתג זה
  if (!user || (user.role !== 'admin' && user.role !== 'staff')) {
    return null;
  }

  const isLocked = Boolean(lockedByDefault) && !overrideUnlocked && !checked;
  const effectiveDate = closingDate || defaultFridayDate || getUpcomingFridays(1)[0];
  const ddmm =
    effectiveDate && effectiveDate.length >= 10
      ? `${effectiveDate.slice(8, 10)}/${effectiveDate.slice(5, 7)}`
      : '';

  return (
    <div className="space-y-1.5">
      <div
        className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border text-xs transition-colors ${
          isLocked
            ? 'bg-slate-100 border-slate-300 text-slate-500'
            : 'bg-[#FAF6F0] border-[#E8D5BE] text-slate-800'
        }`}
      >
        <label
          className={`flex items-center gap-2 font-bold min-w-0 ${
            isLocked ? 'cursor-not-allowed opacity-75' : 'cursor-pointer'
          }`}
        >
          <input
            type="checkbox"
            disabled={isLocked}
            checked={checked}
            onChange={(e) => {
              const next = e.target.checked;
              onChangeChecked(next);
              if (next && !closingDate && defaultFridayDate) {
                onChangeClosingDate(defaultFridayDate);
              }
            }}
            className="w-4 h-4 accent-[#C85A17] shrink-0 cursor-pointer disabled:cursor-not-allowed"
          />
          {isLocked && <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" />}
          <span className="truncate">
            כלול בסגירת דוכן {ddmm ? ddmm : ''}
          </span>
        </label>

        <div className="flex items-center gap-1.5 shrink-0">
          {isLocked && (
            <button
              type="button"
              onClick={() => setOverrideUnlocked(true)}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-white hover:bg-amber-50 border border-slate-300 text-slate-700 text-[10px] font-extrabold transition-colors"
            >
              <Unlock className="w-3 h-3 text-amber-700" />
              <span>שחרר חריג</span>
            </button>
          )}
          {checked && !isLocked && (
            <input
              type="date"
              dir="ltr"
              value={effectiveDate}
              onChange={(e) => onChangeClosingDate(e.target.value)}
              title="תאריך סגירת הדוכן"
              className="px-2 py-0.5 rounded-lg border border-[#E8D5BE] bg-white text-[11px] font-bold tabular-nums text-left text-slate-900"
            />
          )}
          <button
            type="button"
            onClick={() => setInfoOpen(true)}
            title="איך לעבוד עם 'כלול בסגירת דוכן'?"
            className="p-1 rounded-full text-sky-700 hover:bg-sky-100 transition-colors"
            aria-label="הסבר על כלול בסגירת דוכן"
          >
            <Info className="w-4 h-4" />
          </button>
        </div>
      </div>

      {infoOpen && (
        <div
          className="fixed inset-0 z-[110] bg-black/60 flex items-center justify-center p-4"
          onClick={() => setInfoOpen(false)}
        >
          <div
            dir="rtl"
            className="bg-white rounded-2xl border border-[#E8D5BE] shadow-xl max-w-md w-full p-4 space-y-3 text-xs text-slate-800"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#F1E6D8]">
              <div className="font-extrabold text-sm text-slate-900 flex items-center gap-1.5">
                <Info className="w-4 h-4 text-sky-600 shrink-0" />
                <span>איך לעבוד עם ״כלול בסגירת דוכן״?</span>
              </div>
              <button
                type="button"
                onClick={() => setInfoOpen(false)}
                className="p-1 rounded-lg hover:bg-slate-100 text-slate-500"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2.5 leading-relaxed">
              {lockedByDefault && (
                <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-950 font-semibold">
                  לקוחות גדולים, ספקים ומכירות מיוחדות מתנהלים בכרטסת נפרדת ואינם כלולים לרוב בסגירת הדוכן. ניתן לשחרר חריג במידת הצורך.
                </div>
              )}
              <div className="p-2.5 rounded-xl bg-emerald-50 border border-emerald-200">
                <div className="font-extrabold text-emerald-900 mb-0.5">✓ מתי לסמן:</div>
                <div className="text-emerald-950">
                  כשהלקוח שילם בדוכן (מזומן / ביט וכו׳) והכסף <strong>כבר נספר</strong> בתוך סגירת הקופה של אותו יום שישי.
                </div>
              </div>

              <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                <div className="font-extrabold text-slate-800 mb-0.5">✕ מתי לא לסמן:</div>
                <div className="text-slate-700">
                  כשהתשלום הגיע בנפרד (למשל ביט / העברה בנקאית באמצע השבוע) ולא נספר בסגירת הדוכן.
                </div>
              </div>

              <div className="p-2.5 rounded-xl bg-sky-50 border border-sky-200">
                <div className="font-extrabold text-sky-900 mb-0.5">מה המערכת עושה כשמסומן ✓:</div>
                <div className="text-sky-950">
                  סוגרת את החוב של הלקוח בכרטסת ובהזמנה, אבל <strong>לא סופרת את הכסף פעמיים ב-P&L</strong> — היא מעבירה את הסכום משורת <strong>מזדמנים</strong> לשורת <strong>הזמנות</strong> בלי לנפח הכנסות.
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={() => setInfoOpen(false)}
              className="w-full py-2 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white font-extrabold text-xs"
            >
              הבנתי
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
