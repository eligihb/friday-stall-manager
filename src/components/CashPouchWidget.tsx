import React, { useMemo, useState } from 'react';
import {
  Coins,
  Settings,
  Check,
  ChevronDown,
  ChevronUp,
  Plus,
  Minus,
  Trash2,
  RotateCcw,
  Mail,
} from 'lucide-react';
import {
  ALLOWED_COIN_VALUES,
  DEFAULT_COIN_POUCH_SLOTS,
  computeCountsTotal,
  type CoinPouchSlot,
} from '../lib/cashRegisterStore';
import { formatILS } from '../lib/format';

export interface CashPouchWidgetProps {
  stage: 'opening' | 'closing';
  counts: Record<string, number>;
  manualTotal: number | null;
  notes?: string;
  coinPouchSlots: CoinPouchSlot[];
  onChangeCountsAndManual: (nextCounts: Record<string, number>, nextManualTotal: number | null) => void;
  onChangeNotes: (nextNotes: string) => void;
  onChangeSlots: (nextSlots: CoinPouchSlot[]) => void;
  onResetStage: () => void;
}

const BILL_DENOMS: Array<{
  value: number;
  label: string;
  bg: string;
  accent: string;
  ink: string;
  border: string;
}> = [
  { value: 20, label: '20 ₪', bg: 'linear-gradient(135deg,#e86a82,#b52a45)', accent: '#fbd0da', ink: '#5c0f20', border: '#e11d48' },
  { value: 50, label: '50 ₪', bg: 'linear-gradient(135deg,#4eb574,#1c7040)', accent: '#c7ecd2', ink: '#0b3d20', border: '#16a34a' },
  { value: 100, label: '100 ₪', bg: 'linear-gradient(135deg,#e29b4d,#9c571d)', accent: '#f6dcb5', ink: '#4a2508', border: '#d97706' },
  { value: 200, label: '200 ₪', bg: 'linear-gradient(135deg,#558dd6,#1b4d9c)', accent: '#bcd6f5', ink: '#0b2a5c', border: '#2563eb' },
];

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function IsraeliCoinSvg({ value }: { value: number }) {
  const isTen = value === 10;
  const isHalf = value === 0.5 || value === 0.1;
  const label = value < 1 ? `${Math.round(value * 100)}אג` : `${value}₪`;
  return (
    <svg viewBox="0 0 40 40" className="w-8 h-8 shrink-0 drop-shadow-sm" aria-hidden>
      {isTen ? (
        <>
          <circle cx="20" cy="20" r="18.5" fill="#d4d8df" stroke="#94a3b8" strokeWidth="1.5" />
          <circle cx="20" cy="20" r="12.5" fill="#eab308" stroke="#b45309" strokeWidth="1.2" />
          <text x="20" y="24" textAnchor="middle" fontSize="11" fontWeight="900" fill="#422006">
            10
          </text>
        </>
      ) : isHalf ? (
        <>
          <circle cx="20" cy="20" r="18.5" fill="#f59e0b" stroke="#b45309" strokeWidth="1.5" />
          <circle cx="20" cy="20" r="15" fill="none" stroke="#fef3c7" strokeWidth="1" strokeDasharray="2 2" />
          <text x="20" y="23.5" textAnchor="middle" fontSize="9.5" fontWeight="900" fill="#451a03">
            {label}
          </text>
        </>
      ) : (
        <>
          <circle cx="20" cy="20" r="18.5" fill="#e2e8f0" stroke="#64748b" strokeWidth="1.5" />
          <circle cx="20" cy="20" r="14.5" fill="none" stroke="#cbd5e1" strokeWidth="1.2" />
          <text x="20" y="24" textAnchor="middle" fontSize="11.5" fontWeight="900" fill="#1e293b">
            {value}
          </text>
        </>
      )}
    </svg>
  );
}

function IsraeliBanknoteSvg({ bill }: { bill: (typeof BILL_DENOMS)[number] }) {
  return (
    <div
      className="relative w-full aspect-[2.05/1] rounded-lg overflow-hidden shadow-sm border border-white/40 select-none"
      style={{ background: bill.bg }}
      aria-hidden
    >
      <svg viewBox="0 0 110 54" className="absolute inset-0 w-full h-full">
        <circle cx="28" cy="27" r="16" fill={bill.accent} opacity="0.5" />
        <circle cx="28" cy="23" r="6.5" fill={bill.ink} opacity="0.32" />
        <path d="M15 41 Q28 31 41 41" fill={bill.ink} opacity="0.28" />
        <rect x="50" y="6" width="2.2" height="42" fill={bill.accent} opacity="0.6" />
        <path d="M60 44 L102 44" stroke={bill.accent} strokeWidth="1.2" opacity="0.7" />
        <text x="102" y="23" textAnchor="end" fontSize="17" fontWeight="900" fill="#fff">
          {bill.value}
        </text>
        <text x="102" y="36" textAnchor="end" fontSize="7.2" fontWeight="700" fill={bill.accent}>
          שקלים חדשים
        </text>
        <text x="7" y="11" fontSize="6.5" fontWeight="900" fill="#fff" opacity="0.9">
          ₪{bill.value}
        </text>
      </svg>
    </div>
  );
}

export function CashPouchWidget({
  stage,
  counts,
  manualTotal,
  notes = '',
  coinPouchSlots,
  onChangeCountsAndManual,
  onChangeNotes,
  onChangeSlots,
  onResetStage,
}: CashPouchWidgetProps) {
  const [pouchCollapsed, setPouchCollapsed] = useState(false);
  const [billsCollapsed, setBillsCollapsed] = useState(false);
  const [configOpen, setConfigOpen] = useState(false);
  const [customCoinValueInput, setCustomCoinValueInput] = useState('');
  const [bouncingCoinKey, setBouncingCoinKey] = useState<string | null>(null);
  const [flyingBill, setFlyingBill] = useState<{ id: number; value: number; bg: string } | null>(null);
  const [envelopePulse, setEnvelopePulse] = useState(false);

  const pouchTotal = useMemo(() => {
    let sum = 0;
    for (const slot of coinPouchSlots) {
      sum += (Number(counts[slot.key]) || 0) * slot.value;
    }
    return round2(sum);
  }, [counts, coinPouchSlots]);

  const billsSummary = useMemo(() => {
    let sum = 0;
    let totalBillsCount = 0;
    for (const b of BILL_DENOMS) {
      const qty = Math.max(0, Number(counts[String(b.value)]) || 0);
      totalBillsCount += qty;
      sum += qty * b.value;
    }
    return { sum: round2(sum), count: totalBillsCount };
  }, [counts]);

  const countedTotal = useMemo(
    () => round2(computeCountsTotal(counts, coinPouchSlots)),
    [counts, coinPouchSlots]
  );

  const manualAdjustment = useMemo(() => {
    if (manualTotal === null || manualTotal === undefined) return 0;
    return round2(manualTotal - countedTotal);
  }, [manualTotal, countedTotal]);

  const grandTotal = useMemo(
    () => Math.max(0, round2(countedTotal + manualAdjustment)),
    [countedTotal, manualAdjustment]
  );

  const emitWithSameAdjustment = (nextCounts: Record<string, number>) => {
    const nextCounted = round2(computeCountsTotal(nextCounts, coinPouchSlots));
    const nextManual =
      Math.abs(manualAdjustment) >= 0.01
        ? Math.max(0, round2(nextCounted + manualAdjustment))
        : null;
    onChangeCountsAndManual(nextCounts, nextManual);
  };

  const handleUpdateCoin = (slotKey: string, nextQty: number, animate = false) => {
    const safe = Math.max(0, Math.round(nextQty));
    const nextCounts = { ...counts, [slotKey]: safe };
    emitWithSameAdjustment(nextCounts);
    if (animate) {
      setBouncingCoinKey(slotKey);
      window.setTimeout(() => setBouncingCoinKey((cur) => (cur === slotKey ? null : cur)), 280);
    }
  };

  const handleFillFullPouch = () => {
    const nextCounts: Record<string, number> = { ...counts };
    for (const slot of coinPouchSlots) {
      nextCounts[slot.key] = Math.max(0, Math.round(slot.max));
    }
    emitWithSameAdjustment(nextCounts);
  };

  const handleAddBill = (bill: (typeof BILL_DENOMS)[number]) => {
    const key = String(bill.value);
    const cur = Math.max(0, Number(counts[key]) || 0);
    const nextCounts = { ...counts, [key]: cur + 1 };
    emitWithSameAdjustment(nextCounts);
    const animId = Date.now();
    setFlyingBill({ id: animId, value: bill.value, bg: bill.bg });
    setEnvelopePulse(true);
    window.setTimeout(() => setEnvelopePulse(false), 360);
    window.setTimeout(() => {
      setFlyingBill((curFly) => (curFly?.id === animId ? null : curFly));
    }, 440);
  };

  const handleSubBill = (billValue: number) => {
    const key = String(billValue);
    const cur = Math.max(0, Number(counts[key]) || 0);
    if (cur <= 0) return;
    const nextCounts = { ...counts, [key]: cur - 1 };
    emitWithSameAdjustment(nextCounts);
  };

  const handleAdjustmentChange = (rawVal: string) => {
    if (rawVal === '' || rawVal === '-' || rawVal === '+') {
      onChangeCountsAndManual(counts, null);
      return;
    }
    const parsed = Number(rawVal);
    if (Number.isNaN(parsed)) return;
    if (Math.abs(parsed) < 0.01) {
      onChangeCountsAndManual(counts, null);
    } else {
      onChangeCountsAndManual(counts, Math.max(0, round2(countedTotal + parsed)));
    }
  };

  // --- Pouch Config Modal actions ---
  const handleAddColumn = (val = 1) => {
    const nextSlots: CoinPouchSlot[] = [
      ...coinPouchSlots,
      { key: `slot-custom-${Date.now()}`, value: val, max: 20 },
    ];
    onChangeSlots(nextSlots);
  };

  const handleUpdateSlot = (slotKey: string, patch: Partial<Pick<CoinPouchSlot, 'value' | 'max'>>) => {
    const nextSlots = coinPouchSlots.map((s) => (s.key === slotKey ? { ...s, ...patch } : s));
    onChangeSlots(nextSlots);
  };

  const handleRemoveSlot = (slotKey: string) => {
    if (coinPouchSlots.length <= 1) return;
    const nextSlots = coinPouchSlots.filter((s) => s.key !== slotKey);
    const nextCounts = { ...counts };
    delete nextCounts[slotKey];
    onChangeSlots(nextSlots);
    emitWithSameAdjustment(nextCounts);
  };

  const fullPouchMaxTotal = useMemo(
    () =>
      round2(
        coinPouchSlots.reduce(
          (sum, s) => sum + Math.max(0, Number(s.max) || 0) * (Number(s.value) || 0),
          0
        )
      ),
    [coinPouchSlots]
  );

  return (
    <div className="space-y-2.5">
      {/* CSS Keyframes לאנימציית שטר עף למעטפה וקפיצת מטבע */}
      <style>{`
        @keyframes fsmBillFly {
          0% { transform: translateY(18px) scale(0.95) rotate(-4deg); opacity: 0.95; }
          60% { transform: translateY(-20px) scale(0.7) rotate(6deg); opacity: 0.9; }
          100% { transform: translateY(-38px) scale(0.25) rotate(12deg); opacity: 0; }
        }
        @keyframes fsmCoinPop {
          0% { transform: scale(1); }
          45% { transform: translateY(-4px) scale(1.14); }
          100% { transform: scale(1); }
        }
        .fsm-bill-fly { animation: fsmBillFly 420ms cubic-bezier(0.22, 1, 0.36, 1) forwards; }
        .fsm-coin-pop { animation: fsmCoinPop 260ms ease-out; }
      `}</style>

      {/* ==================== 1. פאוץ׳ מטבעות (מלבן קומפקטי מתכווץ) ==================== */}
      {pouchCollapsed ? (
        <button
          type="button"
          onClick={() => setPouchCollapsed(false)}
          className="w-full px-3.5 py-2.5 rounded-2xl bg-amber-50/90 hover:bg-amber-100/80 border border-amber-300 flex items-center justify-between gap-2 text-xs transition-colors"
        >
          <span className="inline-flex items-center gap-2 font-extrabold text-amber-950">
            <Coins className="w-4 h-4 text-amber-600 shrink-0" />
            <span>פאוץ׳ מטבעות: {formatILS(pouchTotal)}</span>
          </span>
          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-amber-800">
            <span>לחץ לעריכה</span>
            <ChevronDown className="w-3.5 h-3.5" />
          </span>
        </button>
      ) : (
        <div className="bg-white rounded-2xl border border-[#E8D5BE] overflow-hidden shadow-sm">
          {/* כותרת ופעולות מהירות */}
          <div className="px-3 py-2 bg-[#FAF6F0] border-b border-[#E8D5BE] flex items-center justify-between gap-2 flex-wrap">
            <div className="flex items-center gap-1.5 text-xs font-extrabold text-slate-900">
              <Coins className="w-4 h-4 text-[#C85A17]" />
              <span>פאוץ׳ מטבעות ({stage === 'opening' ? 'פתיחה' : 'סגירה'})</span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={handleFillFullPouch}
                className="px-2.5 py-1.5 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-[11px] font-extrabold inline-flex items-center gap-1 shadow-sm"
                title={`ממלא את כל ${coinPouchSlots.length} העמודות (${formatILS(fullPouchMaxTotal)})`}
              >
                <Coins className="w-3.5 h-3.5" />
                <span>טען פאוץ׳ מלא</span>
              </button>
              <button
                type="button"
                onClick={() => setConfigOpen(true)}
                className="p-1.5 rounded-xl bg-white hover:bg-amber-50 border border-[#E8D5BE] text-slate-700"
                title="הגדרות פאוץ׳ מטבעות (עמודות, ערכים ומקסימום)"
                aria-label="הגדרות פאוץ׳ מטבעות"
              >
                <Settings className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={onResetStage}
                className="p-1.5 rounded-xl bg-white hover:bg-red-50 border border-[#E8D5BE] text-slate-500 hover:text-red-600"
                title="אפס ספירה"
                aria-label="אפס ספירה"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>

          {/* מלבן קומפקטי של כל עמודות הפאוץ׳ יחד */}
          <div className="p-2.5 grid grid-cols-3 sm:grid-cols-6 gap-1.5">
            {coinPouchSlots.map((slot) => {
              const qty = Math.max(0, Number(counts[slot.key]) || 0);
              const sub = round2(qty * slot.value);
              const isBouncing = bouncingCoinKey === slot.key;
              return (
                <div
                  key={slot.key}
                  className="rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] p-1.5 flex flex-col items-center gap-1 text-center"
                >
                  <button
                    type="button"
                    onClick={() => handleUpdateCoin(slot.key, qty + 1, true)}
                    className={`cursor-pointer focus:outline-none ${isBouncing ? 'fsm-coin-pop' : ''}`}
                    title={`הוסף מטבע ${slot.value}₪`}
                  >
                    <IsraeliCoinSvg value={slot.value} />
                  </button>
                  <div className="flex items-center justify-center gap-1 w-full">
                    <button
                      type="button"
                      onClick={() => handleUpdateCoin(slot.key, Math.max(0, qty - 1))}
                      className="w-6 h-6 rounded-lg bg-white border border-[#E8D5BE] flex items-center justify-center text-slate-700 active:scale-95"
                      aria-label={`הפחת מטבע ${slot.value}₪`}
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <input
                      type="number"
                      inputMode="numeric"
                      min="0"
                      dir="ltr"
                      value={qty > 0 ? qty : ''}
                      placeholder="0"
                      onFocus={(e) => e.currentTarget.select()}
                      onChange={(e) => {
                        const cleaned = e.target.value.replace(/^0+(?=\d)/, '');
                        handleUpdateCoin(slot.key, Math.max(0, Number(cleaned) || 0));
                      }}
                      className="w-9 h-6 text-center rounded-md border border-[#E8D5BE] bg-white text-[11px] font-extrabold tabular-nums"
                    />
                    <button
                      type="button"
                      onClick={() => handleUpdateCoin(slot.key, qty + 1, true)}
                      className="w-6 h-6 rounded-lg bg-[#C85A17] text-white flex items-center justify-center active:scale-95"
                      aria-label={`הוסף מטבע ${slot.value}₪`}
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                  </div>
                  <div className="text-[10px] font-bold text-slate-600 tabular-nums leading-tight">
                    {qty}×{slot.value} = <strong className="text-slate-900">{formatILS(sub)}</strong>
                  </div>
                </div>
              );
            })}
          </div>

          {/* שורת סיכום פאוץ׳ + כפתור הכנס (מכווץ אוטומטית) */}
          <div className="px-3 py-2 bg-[#FAF6F0] border-t border-[#E8D5BE] flex items-center justify-between gap-2 text-xs">
            <span className="font-extrabold text-slate-800 tabular-nums">
              סה״כ פאוץ׳ מטבעות: <span className="text-[#C85A17]">{formatILS(pouchTotal)}</span>
            </span>
            <button
              type="button"
              onClick={() => setPouchCollapsed(true)}
              className="px-3 py-1 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-1 shadow-sm"
            >
              <Check className="w-3.5 h-3.5" />
              <span>הכנס</span>
            </button>
          </div>
        </div>
      )}

      {/* ==================== 2. מעטפת שטרות עם SVG ריאליסטי ואנימציה ==================== */}
      {billsCollapsed ? (
        <button
          type="button"
          onClick={() => setBillsCollapsed(false)}
          className="w-full px-3.5 py-2.5 rounded-2xl bg-emerald-50/90 hover:bg-emerald-100/80 border border-emerald-300 flex items-center justify-between gap-2 text-xs transition-colors"
        >
          <span className="inline-flex items-center gap-2 font-extrabold text-emerald-950">
            <Mail className="w-4 h-4 text-emerald-700 shrink-0" />
            <span>
              מעטפת שטרות: {formatILS(billsSummary.sum)} ({billsSummary.count} שטרות)
            </span>
          </span>
          <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-800">
            <span>לחץ לעריכה</span>
            <ChevronDown className="w-3.5 h-3.5" />
          </span>
        </button>
      ) : (
        <div className="bg-white rounded-2xl border border-[#E8D5BE] overflow-hidden shadow-sm">
          {/* כותרת + מעטפה אינטראקטיבית */}
          <div className="px-3 py-2 bg-[#FAF6F0] border-b border-[#E8D5BE] flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-extrabold text-slate-900">
              <div
                className={`relative w-8 h-8 rounded-xl bg-emerald-100 border border-emerald-300 flex items-center justify-center text-emerald-800 transition-transform ${
                  envelopePulse ? 'scale-115 bg-emerald-200' : ''
                }`}
              >
                <Mail className="w-4 h-4" />
                {flyingBill && (
                  <span
                    key={flyingBill.id}
                    className="fsm-bill-fly pointer-events-none absolute -bottom-2 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded text-[9px] font-black text-white shadow-md whitespace-nowrap"
                    style={{ background: flyingBill.bg }}
                  >
                    +₪{flyingBill.value}
                  </span>
                )}
              </div>
              <div>
                <div>מעטפת שטרות — לחץ על שטר להכנסה</div>
                <div className="text-[11px] font-bold text-emerald-700 tabular-nums">
                  במעטפה: {billsSummary.count} שטרות · {formatILS(billsSummary.sum)}
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setBillsCollapsed(true)}
              className="p-1 text-slate-400 hover:text-slate-600"
              title="כווץ"
            >
              <ChevronUp className="w-4 h-4" />
            </button>
          </div>

          {/* 4 שטרות ישראליים ריאליסטיים */}
          <div className="p-2.5 grid grid-cols-2 sm:grid-cols-4 gap-2">
            {BILL_DENOMS.map((bill) => {
              const qty = Math.max(0, Number(counts[String(bill.value)]) || 0);
              const sub = round2(qty * bill.value);
              return (
                <div
                  key={bill.value}
                  className="rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] p-1.5 space-y-1.5"
                >
                  <button
                    type="button"
                    onClick={() => handleAddBill(bill)}
                    className="w-full block active:scale-95 transition-transform cursor-pointer focus:outline-none"
                    title={`לחץ להכניס שטר ${bill.value}₪ למעטפה`}
                  >
                    <IsraeliBanknoteSvg bill={bill} />
                  </button>
                  <div className="flex items-center justify-between gap-1 text-[11px] tabular-nums">
                    <button
                      type="button"
                      disabled={qty <= 0}
                      onClick={() => handleSubBill(bill.value)}
                      className="w-6 h-6 rounded-lg bg-white border border-[#E8D5BE] disabled:opacity-40 flex items-center justify-center text-slate-700"
                      aria-label={`הפחת שטר ${bill.value}₪`}
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <span className="font-extrabold text-slate-900">
                      ×{qty} <span className="text-slate-500 font-semibold">({formatILS(sub)})</span>
                    </span>
                    <button
                      type="button"
                      onClick={() => handleAddBill(bill)}
                      className="w-6 h-6 rounded-lg bg-emerald-600 text-white flex items-center justify-center"
                      aria-label={`הוסף שטר ${bill.value}₪`}
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* שורת סיכום שטרות + הכנס */}
          <div className="px-3 py-2 bg-[#FAF6F0] border-t border-[#E8D5BE] flex items-center justify-between gap-2 text-xs">
            <span className="font-extrabold text-slate-800 tabular-nums">
              סה״כ במעטפת שטרות: <span className="text-emerald-700">{formatILS(billsSummary.sum)}</span>
            </span>
            <button
              type="button"
              onClick={() => setBillsCollapsed(true)}
              className="px-3 py-1 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-1 shadow-sm"
            >
              <Check className="w-3.5 h-3.5" />
              <span>הכנס</span>
            </button>
          </div>
        </div>
      )}

      {/* ==================== 3. התאמה / תוספת ידנית (+/- ₪) + סיכום כולל ==================== */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3 space-y-2.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="font-extrabold text-slate-800">התאמה / תוספת ידנית (+/- ₪)</span>
          <div className="flex items-center gap-1.5">
            <input
              type="number"
              inputMode="decimal"
              step="1"
              dir="ltr"
              value={manualAdjustment !== 0 ? manualAdjustment : ''}
              placeholder="0 (למשל +16 או -10)"
              onChange={(e) => handleAdjustmentChange(e.target.value)}
              className="w-36 px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-center font-extrabold tabular-nums"
            />
            {manualAdjustment !== 0 && (
              <button
                type="button"
                onClick={() => onChangeCountsAndManual(counts, null)}
                className="px-2 py-1.5 rounded-xl border border-slate-200 text-slate-500 text-[11px] font-bold hover:bg-slate-50"
              >
                אפס
              </button>
            )}
          </div>
        </div>

        <input
          type="text"
          value={notes}
          onChange={(e) => onChangeNotes(e.target.value)}
          placeholder="הערה קצרה להתאמה / קופה (אופציונלי)"
          className="w-full px-3 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-semibold"
        />

        {/* שורת סיכום כולל בזמן אמת */}
        <div className="pt-2 border-t border-[#E8D5BE] flex flex-wrap items-center justify-between gap-2 tabular-nums">
          <span className="text-[11px] font-bold text-slate-600">
            פאוץ׳ {formatILS(pouchTotal)} + שטרות {formatILS(billsSummary.sum)}
            {manualAdjustment !== 0
              ? ` ${manualAdjustment > 0 ? '+' : '−'} התאמה ${formatILS(Math.abs(manualAdjustment))}`
              : ''}
          </span>
          <span className="text-sm font-black text-slate-950">
            סה״כ {stage === 'opening' ? 'פתיחה' : 'סגירה'}:{' '}
            <span className="text-[#C85A17]">{formatILS(grandTotal)}</span>
          </span>
        </div>
      </div>

      {/* ==================== מודאל הגדרות פאוץ׳ מטבעות (⚙️) ==================== */}
      {configOpen && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-3">
          <div className="w-full max-w-md bg-white rounded-3xl border border-[#E8D5BE] p-4 space-y-3 shadow-xl max-h-[85vh] flex flex-col">
            <div className="flex items-center justify-between">
              <div>
                <h4 className="text-sm font-extrabold text-slate-900">הגדרות פאוץ׳ מטבעות</h4>
                <div className="text-[11px] text-slate-500 tabular-nums">
                  {coinPouchSlots.length} עמודות · סה״כ פאוץ׳ מלא: {formatILS(fullPouchMaxTotal)}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setConfigOpen(false)}
                className="text-slate-500 font-bold px-2"
              >
                ✕
              </button>
            </div>

            <div className="overflow-y-auto space-y-2 flex-1 pr-0.5">
              {coinPouchSlots.map((slot, idx) => {
                const isPreset = (ALLOWED_COIN_VALUES as readonly number[]).includes(slot.value);
                return (
                  <div
                    key={slot.key}
                    className="p-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] flex items-center justify-between gap-2 text-xs"
                  >
                    <span className="font-extrabold text-slate-500 w-6">#{idx + 1}</span>
                    <select
                      value={isPreset ? String(slot.value) : 'custom'}
                      onChange={(e) => {
                        if (e.target.value !== 'custom') {
                          handleUpdateSlot(slot.key, { value: Number(e.target.value) });
                        }
                      }}
                      className="px-2 py-1 rounded-lg border border-[#E8D5BE] bg-white font-extrabold"
                    >
                      {ALLOWED_COIN_VALUES.map((v) => (
                        <option key={v} value={String(v)}>
                          {v} ₪
                        </option>
                      ))}
                      {!isPreset && <option value="custom">{slot.value} ₪ (מותאם)</option>}
                    </select>
                    <label className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-600">
                      <span>מקס׳:</span>
                      <input
                        type="number"
                        inputMode="numeric"
                        min="1"
                        dir="ltr"
                        value={slot.max}
                        onChange={(e) =>
                          handleUpdateSlot(slot.key, {
                            max: Math.max(1, Math.round(Number(e.target.value) || 1)),
                          })
                        }
                        className="w-12 px-1.5 py-1 rounded-lg border border-[#E8D5BE] bg-white text-center font-extrabold"
                      />
                    </label>
                    {coinPouchSlots.length > 1 && (
                      <button
                        type="button"
                        onClick={() => handleRemoveSlot(slot.key)}
                        className="p-1.5 rounded-lg border border-red-200 text-red-600 hover:bg-red-50"
                        title="הסר עמודה"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                );
              })}
            </div>

            {/* הוספת עמודה רגילה או מטבע מותאם אישית */}
            <div className="pt-2 border-t border-[#E8D5BE] space-y-2 text-xs">
              <div className="flex items-center gap-1.5">
                <input
                  type="number"
                  inputMode="decimal"
                  min="0.1"
                  step="0.5"
                  dir="ltr"
                  value={customCoinValueInput}
                  onChange={(e) => setCustomCoinValueInput(e.target.value)}
                  placeholder="ערך מטבע מותאם (₪)"
                  className="flex-1 px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-center font-bold"
                />
                <button
                  type="button"
                  onClick={() => {
                    const v = Number(customCoinValueInput);
                    handleAddColumn(v > 0 ? round2(v) : 1);
                    setCustomCoinValueInput('');
                  }}
                  className="px-3 py-1.5 rounded-xl bg-[#1E242B] text-white font-extrabold inline-flex items-center gap-1 shrink-0"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>הוסף עמודה</span>
                </button>
              </div>
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => onChangeSlots([...DEFAULT_COIN_POUCH_SLOTS])}
                  className="px-3 py-1.5 rounded-xl border border-[#E8D5BE] text-slate-600 font-bold"
                >
                  אפס לברירת מחדל
                </button>
                <button
                  type="button"
                  onClick={() => setConfigOpen(false)}
                  className="px-4 py-1.5 rounded-xl bg-emerald-600 text-white font-extrabold"
                >
                  סגור ושמור
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
