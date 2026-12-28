import React, { useState } from 'react';
import { Info, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getUpcomingFridays } from '../lib/format';

interface StallClosingToggleProps {
  checked: boolean;
  onChangeChecked: (next: boolean) => void;
  closingDate: string;
  onChangeClosingDate: (nextDate: string) => void;
  defaultFridayDate?: string;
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
}: StallClosingToggleProps) {
  const { user } = useAuth();
  const [infoOpen, setInfoOpen] = useState(false);

  // למנהל בלבד — לקוח/ספק לעולם אינו רואה מתג זה
  if (!user || (user.role !== 'admin' && user.role !== 'staff')) {
    return null;
  }

  const effectiveDate = closingDate || defaultFridayDate || getUpcomingFridays(1)[0];
  const ddmm =
    effectiveDate && effectiveDate.length >= 10
      ? `${effectiveDate.slice(8, 10)}/${effectiveDate.slice(5, 7)}`
      : '';

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-xs">
        <label className="flex items-center gap-2 cursor-pointer font-bold text-slate-800 min-w-0">
          <input
            type="checkbox"
            checked={checked}
            onChange={(e) => {
              const next = e.target.checked;
              onChangeChecked(next);
              if (next && !closingDate && defaultFridayDate) {
                onChangeClosingDate(defaultFridayDate);
              }
            }}
            className="w-4 h-4 accent-[#C85A17] shrink-0 cursor-pointer"
          />
          <span className="truncate">
            כלול בסגירת דוכן {ddmm ? ddmm : ''}
          </span>
        </label>

        <div className="flex items-center gap-1.5 shrink-0">
          {checked && (
            <input
              type="date"
              dir="ltr"
              value={effectiveDate}
              onChange={(e) => onChangeClosingDate(e.target.value)}
              title="תאריך סגירת הדוכן"
              className="px-2 py-0.5 rounded-lg border border-[#E8D5BE] bg-white text-[11px] font-bold tabular-nums text-left"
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
