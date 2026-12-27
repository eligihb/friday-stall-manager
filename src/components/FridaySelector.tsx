import React, { useMemo, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight, RotateCcw, AlertCircle } from 'lucide-react';
import { formatShortFriday, getNextFridayISO } from '../lib/format';

interface FridaySelectorProps {
  value: string;
  onChange: (fridayIso: string) => void;
  label?: string;
  allowAll?: boolean;
}

function addDaysISO(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1);
  dt.setDate(dt.getDate() + days);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

function getDayOfWeek(isoDate: string): number {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return 5;
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(y, (m || 1) - 1, d || 1).getDay();
}

function snapToNearestFriday(isoDate: string): string {
  const dow = getDayOfWeek(isoDate);
  if (dow === 5) return isoDate;
  // הפרש ליום שישי הקרוב באותו שבוע (שבת -> -1, ראשון..חמישי -> +5..+1)
  const diff = dow === 6 ? -1 : 5 - dow;
  return addDaysISO(isoDate, diff);
}

function formatDayPillLabel(isoDate: string): string {
  if (!isoDate) return 'כל התאריכים';
  const dow = getDayOfWeek(isoDate);
  const parts = isoDate.slice(0, 10).split('-');
  const ddMm = parts.length === 3 ? `${parts[2]}/${parts[1]}` : formatShortFriday(isoDate);
  if (dow === 5) return `יום שישי, ${ddMm}`;
  const dayNames = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'שבת'];
  return `יום ${dayNames[dow]}, ${ddMm}`;
}

export function FridaySelector({
  value,
  onChange,
  label,
  allowAll = false,
}: FridaySelectorProps) {
  const nextFri = getNextFridayISO();
  const [pickerOpen, setPickerOpen] = useState(false);

  const effectiveDate = value || nextFri;
  const isNotUpcomingFriday = Boolean(value && value !== nextFri);
  const isNonFridayDate = useMemo(
    () => Boolean(value && getDayOfWeek(value) !== 5),
    [value]
  );
  const snappedFriday = useMemo(
    () => (value ? snapToNearestFriday(value) : nextFri),
    [value, nextFri]
  );

  const stepWeek = (deltaDays: number) => {
    const base = value || nextFri;
    onChange(addDaysISO(base, deltaDays));
  };

  return (
    <div className="inline-flex flex-col items-start gap-1 max-w-full">
      <div className="inline-flex items-center gap-1 flex-wrap max-w-full">
        <div className="inline-flex items-center bg-white border border-[#E8D5BE] rounded-xl shadow-sm overflow-hidden min-h-[40px]">
          {/* חץ אחורה לשבוע הקודם (-7 ימים) */}
          <button
            type="button"
            onClick={() => stepWeek(-7)}
            className="px-2 py-2 text-slate-600 hover:bg-[#FAF6F0] hover:text-[#C85A17] border-l border-[#EFE4D6] transition-colors"
            title="שבוע קודם (-7 ימים)"
            aria-label="שבוע קודם"
          >
            <ChevronRight className="w-4 h-4" />
          </button>

          {/* כפתור התאריך הפעיל — לחיצה פותחת בורר תאריך חופשי */}
          <button
            type="button"
            onClick={() => setPickerOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-2.5 py-2 hover:bg-[#FFF7ED] text-xs sm:text-sm font-extrabold text-slate-800 transition-colors whitespace-nowrap"
            title="לחץ לבחירת כל תאריך (עבר או עתיד)"
          >
            <Calendar className="w-3.5 h-3.5 text-[#C85A17] shrink-0" />
            {label && <span className="text-[11px] font-semibold text-slate-500 hidden sm:inline">{label}</span>}
            <span className="tabular-nums">{formatDayPillLabel(value)}</span>
            {value === nextFri && (
              <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-900">
                הקרוב
              </span>
            )}
          </button>

          {/* חץ קדימה לשבוע הבא (+7 ימים) */}
          <button
            type="button"
            onClick={() => stepWeek(7)}
            className="px-2 py-2 text-slate-600 hover:bg-[#FAF6F0] hover:text-[#C85A17] border-r border-[#EFE4D6] transition-colors"
            title="שבוע הבא (+7 ימים)"
            aria-label="שבוע הבא"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
        </div>

        {/* כפתור חזרה מהיר לשישי הקרוב — מופיע רק כשנמצאים בתאריך אחר */}
        {isNotUpcomingFriday && (
          <button
            type="button"
            onClick={() => {
              onChange(nextFri);
              setPickerOpen(false);
            }}
            className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 text-[11px] font-extrabold whitespace-nowrap transition-colors"
          >
            <RotateCcw className="w-3 h-3" />
            <span>חזור לשישי הקרוב</span>
          </button>
        )}
      </div>

      {/* בורר תאריך ישיר (Date Picker) */}
      {pickerOpen && (
        <div className="flex flex-wrap items-center gap-2 p-2 rounded-xl bg-white border border-[#E8D5BE] shadow-md text-xs z-30">
          <input
            type="date"
            dir="ltr"
            value={effectiveDate}
            onChange={(e) => {
              if (e.target.value) {
                onChange(e.target.value);
              }
            }}
            className="px-2.5 py-1.5 rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold tabular-nums"
          />
          {allowAll && (
            <button
              type="button"
              onClick={() => {
                onChange('');
                setPickerOpen(false);
              }}
              className="px-2.5 py-1.5 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] text-[11px] font-bold text-slate-700 hover:bg-[#F3E9DC]"
            >
              כל התאריכים
            </button>
          )}
          <button
            type="button"
            onClick={() => setPickerOpen(false)}
            className="px-2.5 py-1.5 rounded-lg bg-[#2B1B12] text-white text-[11px] font-bold"
          >
            סגור
          </button>
        </div>
      )}

      {/* התראה עדינה + הצעת הצמדה ליום שישי אם נבחר תאריך שאינו יום שישי */}
      {isNonFridayDate && (
        <div className="flex flex-wrap items-center gap-2 px-2.5 py-1.5 rounded-xl bg-amber-50 border border-amber-300 text-[11px] font-bold text-amber-950">
          <AlertCircle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
          <span>התאריך שנבחר אינו יום שישי</span>
          <button
            type="button"
            onClick={() => onChange(snappedFriday)}
            className="px-2 py-0.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[10px] font-extrabold"
          >
            הצמד לשישי ({formatShortFriday(snappedFriday)})
          </button>
        </div>
      )}
    </div>
  );
}
