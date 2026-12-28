import React from 'react';
import { ChevronRight, ChevronLeft, Calendar } from 'lucide-react';
import { formatFridayLabel, getNextFridayISO } from '../lib/format';

export type PeriodMode = 'friday' | 'month' | '3months' | '6months' | 'weeks' | 'all';

export interface PeriodSelection {
  mode: PeriodMode;
  fridayDate: string;
  month: string; // YYYY-MM
  selectedFridays: string[];
}

export interface PeriodSelectorProps {
  value: PeriodSelection;
  onChange: (next: PeriodSelection) => void;
  availableFridays: string[];
}

const HEBREW_MONTHS = [
  'ינואר',
  'פברואר',
  'מרץ',
  'אפריל',
  'מאי',
  'יוני',
  'יולי',
  'אוגוסט',
  'ספטמבר',
  'אוקטובר',
  'נובמבר',
  'דצמבר',
];

function toLocalIso(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function shiftFridayIso(iso: string, deltaWeeks: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, (d || 1) + deltaWeeks * 7, 12, 0, 0);
  return toLocalIso(dt);
}

export function shiftMonthIso(ym: string, deltaMonths: number): string {
  const [y, m] = ym.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1 + deltaMonths, 1, 12, 0, 0);
  return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}`;
}

export function formatMonthHebrew(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  const name = HEBREW_MONTHS[(m || 1) - 1] || ym;
  return `${name} ${y}`;
}

export function getCalendarFridaysInMonth(ym: string): string[] {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m) return [];
  const res: string[] = [];
  const d = new Date(y, m - 1, 1, 12, 0, 0);
  while (d.getMonth() === m - 1) {
    if (d.getDay() === 5) {
      res.push(toLocalIso(d));
    }
    d.setDate(d.getDate() + 1);
  }
  return res;
}

export function formatShortDDMM(iso: string): string {
  const parts = iso.split('-');
  if (parts.length !== 3) return iso;
  return `${parts[2]}/${parts[1]}`;
}

export function createDefaultPeriodSelection(initialFriday?: string): PeriodSelection {
  const fri = initialFriday || getNextFridayISO();
  return {
    mode: 'friday',
    fridayDate: fri,
    month: fri.slice(0, 7),
    selectedFridays: [fri],
  };
}

export function resolvePeriodSelection(
  sel: PeriodSelection,
  availableFridays: string[]
): {
  fridays: string[];
  label: string;
  fromDate: string | null;
  toDate: string | null;
} {
  if (sel.mode === 'friday') {
    return {
      fridays: [sel.fridayDate],
      label: formatFridayLabel(sel.fridayDate),
      fromDate: sel.fridayDate,
      toDate: sel.fridayDate,
    };
  }
  if (sel.mode === 'month') {
    const calFridays = getCalendarFridaysInMonth(sel.month);
    const matchingAvail = availableFridays.filter((f) => f.startsWith(`${sel.month}-`));
    const merged = Array.from(new Set([...calFridays, ...matchingAvail])).sort();
    const [y, m] = sel.month.split('-').map(Number);
    const lastDay = new Date(y, m, 0).getDate();
    return {
      fridays: merged,
      label: formatMonthHebrew(sel.month),
      fromDate: `${sel.month}-01`,
      toDate: `${sel.month}-${String(lastDay).padStart(2, '0')}`,
    };
  }
  if (sel.mode === '3months' || sel.mode === '6months') {
    const monthsSpan = sel.mode === '3months' ? 3 : 6;
    const endMonth = sel.month || getNextFridayISO().slice(0, 7);
    const startMonth = shiftMonthIso(endMonth, -(monthsSpan - 1));
    const [ey, em] = endMonth.split('-').map(Number);
    const lastDay = new Date(ey, em, 0).getDate();
    const fromDate = `${startMonth}-01`;
    const toDate = `${endMonth}-${String(lastDay).padStart(2, '0')}`;
    const fridaysSet = new Set<string>();
    for (let i = 0; i < monthsSpan; i++) {
      const mIso = shiftMonthIso(startMonth, i);
      for (const f of getCalendarFridaysInMonth(mIso)) fridaysSet.add(f);
    }
    for (const f of availableFridays) {
      if (f >= fromDate && f <= toDate) fridaysSet.add(f);
    }
    return {
      fridays: Array.from(fridaysSet).sort(),
      label:
        sel.mode === '3months'
          ? `3 חודשים (${formatMonthHebrew(startMonth)} – ${formatMonthHebrew(endMonth)})`
          : `חצי שנה (${formatMonthHebrew(startMonth)} – ${formatMonthHebrew(endMonth)})`,
      fromDate,
      toDate,
    };
  }
  if (sel.mode === 'weeks') {
    const sorted = Array.from(new Set(sel.selectedFridays)).sort();
    const label =
      sorted.length === 0
        ? 'לא נבחרו שבועות'
        : sorted.length === 1
          ? formatFridayLabel(sorted[0])
          : `${sorted.length} שבועות (${formatShortDDMM(sorted[0])}–${formatShortDDMM(sorted[sorted.length - 1])})`;
    return {
      fridays: sorted,
      label,
      fromDate: sorted[0] || null,
      toDate: sorted[sorted.length - 1] || null,
    };
  }
  // mode === 'all'
  const sortedAll = Array.from(new Set(availableFridays)).sort();
  return {
    fridays: sortedAll,
    label: 'כל התקופות (מצטבר)',
    fromDate: sortedAll[0] || null,
    toDate: sortedAll[sortedAll.length - 1] || null,
  };
}

export function PeriodSelector({
  value,
  onChange,
  availableFridays,
}: PeriodSelectorProps) {
  const uniqueFridays = React.useMemo(() => {
    const set = new Set<string>(availableFridays.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)));
    if (value.fridayDate) set.add(value.fridayDate);
    return Array.from(set).sort((a, b) => b.localeCompare(a));
  }, [availableFridays, value.fridayDate]);

  const toggleWeek = (fri: string) => {
    const exists = value.selectedFridays.includes(fri);
    const next = exists
      ? value.selectedFridays.filter((d) => d !== fri)
      : [...value.selectedFridays, fri];
    onChange({ ...value, selectedFridays: next });
  };

  return (
    <div
      dir="rtl"
      className="bg-white rounded-2xl border border-[#E8D5BE] p-2.5 space-y-2 shadow-sm"
    >
      {/* שורה 1: 6 מצבים ברשת נקייה */}
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-1 bg-[#FAF6F0] p-1 rounded-xl border border-[#E8D5BE]">
        {(
          [
            { key: 'friday', label: 'שישי בודד' },
            { key: 'month', label: 'חודש' },
            { key: '3months', label: '3 חודשים' },
            { key: '6months', label: 'חצי שנה' },
            { key: 'weeks', label: 'בחירת שבועות' },
            { key: 'all', label: 'הכל' },
          ] as Array<{ key: PeriodMode; label: string }>
        ).map((m) => (
          <button
            key={m.key}
            type="button"
            onClick={() => onChange({ ...value, mode: m.key })}
            className={`py-1.5 px-1.5 rounded-lg text-[11px] sm:text-xs font-extrabold transition-colors whitespace-nowrap ${
              value.mode === m.key
                ? 'bg-[#1E242B] text-white shadow-sm'
                : 'text-slate-600 hover:bg-white'
            }`}
          >
            {m.label}
          </button>
        ))}
      </div>

      {/* בקרת ניווט לפי המצב הנבחר */}
      {value.mode === 'friday' && (
        <div className="flex items-center justify-between gap-2 px-1">
          <button
            type="button"
            onClick={() =>
              onChange({ ...value, fridayDate: shiftFridayIso(value.fridayDate, -1) })
            }
            className="w-8 h-8 rounded-xl bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] flex items-center justify-center text-slate-700"
            title="שישי קודם"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          <div className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-extrabold text-slate-900">
            <Calendar className="w-4 h-4 text-[#C85A17]" />
            <span>{formatFridayLabel(value.fridayDate)}</span>
          </div>
          <button
            type="button"
            onClick={() =>
              onChange({ ...value, fridayDate: shiftFridayIso(value.fridayDate, 1) })
            }
            className="w-8 h-8 rounded-xl bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] flex items-center justify-center text-slate-700"
            title="שישי הבא"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
        </div>
      )}

      {(value.mode === 'month' || value.mode === '3months' || value.mode === '6months') && (
        <div className="flex items-center justify-between gap-2 px-1">
          <button
            type="button"
            onClick={() => onChange({ ...value, month: shiftMonthIso(value.month, -1) })}
            className="w-8 h-8 rounded-xl bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] flex items-center justify-center text-slate-700"
            title="חודש קודם"
          >
            <ChevronRight className="w-4 h-4" />
          </button>
          <div className="inline-flex items-center gap-1.5 text-xs sm:text-sm font-extrabold text-slate-900">
            <Calendar className="w-4 h-4 text-[#C85A17]" />
            <span>{formatMonthHebrew(value.month)}</span>
          </div>
          <button
            type="button"
            onClick={() => onChange({ ...value, month: shiftMonthIso(value.month, 1) })}
            className="w-8 h-8 rounded-xl bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] flex items-center justify-center text-slate-700"
            title="חודש הבא"
          >
            <ChevronLeft className="w-4 h-4" />
          </button>
        </div>
      )}

      {value.mode === 'weeks' && (
        <div className="space-y-1.5 px-0.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-bold text-slate-600">
              נבחרו {value.selectedFridays.length} מתוך {uniqueFridays.length} ימי שישי
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => onChange({ ...value, selectedFridays: [...uniqueFridays] })}
                className="px-2 py-0.5 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] font-extrabold text-slate-700 hover:bg-amber-50"
              >
                בחר הכל
              </button>
              <button
                type="button"
                onClick={() => onChange({ ...value, selectedFridays: [] })}
                className="px-2 py-0.5 rounded-lg bg-white border border-slate-200 font-bold text-slate-500 hover:bg-slate-50"
              >
                נקה
              </button>
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
            {uniqueFridays.map((fri) => {
              const active = value.selectedFridays.includes(fri);
              return (
                <button
                  key={fri}
                  type="button"
                  onClick={() => toggleWeek(fri)}
                  className={`px-2.5 py-1 rounded-xl text-[11px] font-extrabold tabular-nums transition-colors ${
                    active
                      ? 'bg-[#C85A17] text-white shadow-sm'
                      : 'bg-[#FAF6F0] border border-[#E8D5BE] text-slate-700 hover:bg-amber-50'
                  }`}
                >
                  {active ? '✓ ' : ''}
                  {formatShortDDMM(fri)}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {value.mode === 'all' && (
        <div className="text-center text-xs font-extrabold text-slate-600 py-0.5">
          מצטבר כללי — כל {uniqueFridays.length} ימי השישי במערכת
        </div>
      )}
    </div>
  );
}
