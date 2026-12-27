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
  Smartphone,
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
  /** אופציונלי (בשלב 3 סגירה): סה״כ דיגיטל + תוכן שדות ביט/פייבוקס/העברה/אחר בתוך שורת אקורדיון #3 */
  digitalTotal?: number;
  digitalContent?: React.ReactNode;
}

type AccordionSection = 'coins' | 'bills' | 'digital' | null;

const BASE_URL = import.meta.env.BASE_URL || '/';

const BILL_DENOMS: Array<{
  value: number;
  img: string;
  accentBg: string;
}> = [
  { value: 20, img: `${BASE_URL}money/bill-20.jpg`, accentBg: '#be123c' },
  { value: 50, img: `${BASE_URL}money/bill-50.jpg`, accentBg: '#15803d' },
  { value: 100, img: `${BASE_URL}money/bill-100.jpg`, accentBg: '#b45309' },
  { value: 200, img: `${BASE_URL}money/bill-200.jpg`, accentBg: '#1d4ed8' },
];

const COIN_IMAGE_MAP: Record<string, string> = {
  '0.5': `${BASE_URL}money/coin-0.5.png`,
  '1': `${BASE_URL}money/coin-1.png`,
  '2': `${BASE_URL}money/coin-2.png`,
  '5': `${BASE_URL}money/coin-5.png`,
  '10': `${BASE_URL}money/coin-10.png`,
};

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function CoinVisual({ value }: { value: number }) {
  const src = COIN_IMAGE_MAP[String(value)];
  if (src) {
    return (
      <img
        src={src}
        alt={`${value} ₪`}
        loading="lazy"
        className="w-8 h-8 object-contain rounded-full drop-shadow-sm select-none pointer-events-none"
      />
    );
  }
  const label = value < 1 ? `${Math.round(value * 100)}אג` : `₪${value}`;
  return (
    <span
      dir="ltr"
      className="w-8 h-8 rounded-full bg-amber-100 border border-amber-400 text-amber-950 text-[10px] font-black inline-flex items-center justify-center shrink-0"
    >
      {label}
    </span>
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
  digitalTotal,
  digitalContent,
}: CashPouchWidgetProps) {
  // אקורדיון: שורה אחת בלבד פתוחה בכל רגע (מתחיל סגור = אפס גלילה!)
  const [openSection, setOpenSection] = useState<AccordionSection>(null);
  const [configOpen, setConfigOpen] = useState(false);
  const [customCoinValueInput, setCustomCoinValueInput] = useState('');
  const [bouncingCoinKey, setBouncingCoinKey] = useState<string | null>(null);
  const [flyingBill, setFlyingBill] = useState<{ id: number; value: number; bg: string } | null>(null);
  const [envelopePulse, setEnvelopePulse] = useState(false);

  const toggleSection = (sec: Exclude<AccordionSection, null>) => {
    setOpenSection((cur) => (cur === sec ? null : sec));
  };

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
    setFlyingBill({ id: animId, value: bill.value, bg: bill.accentBg });
    setEnvelopePulse(true);
    window.setTimeout(() => setEnvelopePulse(false), 340);
    window.setTimeout(() => {
      setFlyingBill((curFly) => (curFly?.id === animId ? null : curFly));
    }, 420);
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
    <div className="space-y-2">
      {/* CSS Keyframes לאנימציית שטר עף למעטפה וקפיצת מטבע */}
      <style>{`
        @keyframes fsmBillFly {
          0% { transform: translateY(16px) scale(0.95) rotate(-4deg); opacity: 0.95; }
          60% { transform: translateY(-18px) scale(0.7) rotate(6deg); opacity: 0.9; }
          100% { transform: translateY(-34px) scale(0.25) rotate(12deg); opacity: 0; }
        }
        @keyframes fsmCoinPop {
          0% { transform: scale(1); }
          45% { transform: translateY(-4px) scale(1.14); }
          100% { transform: scale(1); }
        }
        .fsm-bill-fly { animation: fsmBillFly 400ms cubic-bezier(0.22, 1, 0.36, 1) forwards; }
        .fsm-coin-pop { animation: fsmCoinPop 260ms ease-out; }
      `}</style>

      {/* ==================== אקורדיון 1: מטבעות (פאוץ׳) ==================== */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] overflow-hidden shadow-sm">
        <div
          role="button"
          tabIndex={0}
          onClick={() => toggleSection('coins')}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              toggleSection('coins');
            }
          }}
          className={`px-3 py-2.5 flex items-center justify-between gap-2 cursor-pointer transition-colors ${
            openSection === 'coins' ? 'bg-amber-50/80 border-b border-[#E8D5BE]' : 'hover:bg-[#FFFBF5]'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <Coins className="w-4 h-4 text-[#C85A17] shrink-0" />
            <span className="text-xs font-extrabold text-slate-900 truncate">מטבעות (פאוץ׳)</span>
            <span dir="ltr" className="text-xs font-black text-[#C85A17] tabular-nums shrink-0">
              {formatILS(pouchTotal)}
            </span>
          </div>

          <div className="flex items-center gap-1 shrink-0" onClick={(e) => e.stopPropagation()}>
            <button
              type="button"
              onClick={handleFillFullPouch}
              className="px-2 py-1 rounded-lg bg-[#C85A17] hover:bg-[#A9440F] text-white text-[10px] font-extrabold shadow-sm"
              title={`טען פאוץ׳ מלא (${formatILS(fullPouchMaxTotal)})`}
            >
              טען פאוץ׳
            </button>
            <button
              type="button"
              onClick={() => setConfigOpen(true)}
              className="p-1.5 rounded-lg bg-[#FAF6F0] hover:bg-amber-100 border border-[#E8D5BE] text-slate-700"
              title="הגדרות פאוץ׳ מטבעות"
              aria-label="הגדרות פאוץ׳ מטבעות"
            >
              <Settings className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={onResetStage}
              className="p-1.5 rounded-lg bg-[#FAF6F0] hover:bg-red-50 border border-[#E8D5BE] text-slate-500 hover:text-red-600"
              title="אפס ספירה"
              aria-label="אפס ספירה"
            >
              <RotateCcw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => toggleSection('coins')}
              className="p-1 text-slate-400"
              aria-label="פתח או סגור פאוץ׳ מטבעות"
            >
              {openSection === 'coins' ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {openSection === 'coins' && (
          <div>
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
                      title={`הוסף מטבע ₪${slot.value}`}
                    >
                      <CoinVisual value={slot.value} />
                    </button>
                    <span dir="ltr" className="text-[10px] font-extrabold text-slate-700">
                      ₪{slot.value}
                    </span>
                    <div className="flex items-center justify-center gap-1 w-full">
                      <button
                        type="button"
                        onClick={() => handleUpdateCoin(slot.key, Math.max(0, qty - 1))}
                        className="w-6 h-6 rounded-lg bg-white border border-[#E8D5BE] flex items-center justify-center text-slate-700 active:scale-95"
                        aria-label={`הפחת מטבע ${slot.value}`}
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
                        className="w-8 h-6 text-center rounded-md border border-[#E8D5BE] bg-white text-[11px] font-extrabold tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() => handleUpdateCoin(slot.key, qty + 1, true)}
                        className="w-6 h-6 rounded-lg bg-[#C85A17] text-white flex items-center justify-center active:scale-95"
                        aria-label={`הוסף מטבע ${slot.value}`}
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                    <div dir="ltr" className="text-[10px] font-bold text-slate-600 tabular-nums">
                      {formatILS(sub)}
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="px-3 py-2 bg-[#FAF6F0] border-t border-[#E8D5BE] flex items-center justify-between text-xs">
              <span className="font-extrabold text-slate-800 tabular-nums">
                סה״כ פאוץ׳: <span className="text-[#C85A17]">{formatILS(pouchTotal)}</span>
              </span>
              <button
                type="button"
                onClick={() => setOpenSection(null)}
                className="px-3 py-1 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-1 shadow-sm"
              >
                <Check className="w-3.5 h-3.5" />
                <span>הכנס</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ==================== אקורדיון 2: שטרות (מעטפה) ==================== */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] overflow-hidden shadow-sm">
        <button
          type="button"
          onClick={() => toggleSection('bills')}
          className={`w-full px-3 py-2.5 flex items-center justify-between gap-2 text-right transition-colors ${
            openSection === 'bills' ? 'bg-emerald-50/70 border-b border-[#E8D5BE]' : 'hover:bg-[#FFFBF5]'
          }`}
        >
          <div className="flex items-center gap-2 min-w-0">
            <div
              className={`relative w-6 h-6 rounded-lg bg-emerald-100 border border-emerald-300 flex items-center justify-center text-emerald-800 shrink-0 transition-transform ${
                envelopePulse ? 'scale-115 bg-emerald-200' : ''
              }`}
            >
              <Mail className="w-3.5 h-3.5" />
              {flyingBill && (
                <span
                  key={flyingBill.id}
                  dir="ltr"
                  className="fsm-bill-fly pointer-events-none absolute -bottom-2 left-1/2 -translate-x-1/2 px-1.5 py-0.5 rounded text-[9px] font-black text-white shadow-md whitespace-nowrap"
                  style={{ background: flyingBill.bg }}
                >
                  +₪{flyingBill.value}
                </span>
              )}
            </div>
            <span className="text-xs font-extrabold text-slate-900 truncate">שטרות (מעטפה)</span>
            <span dir="ltr" className="text-xs font-black text-emerald-700 tabular-nums shrink-0">
              {formatILS(billsSummary.sum)}
            </span>
            {billsSummary.count > 0 && (
              <span className="px-1.5 py-0.5 rounded-md bg-emerald-100 text-emerald-900 text-[10px] font-extrabold tabular-nums">
                {billsSummary.count} שטרות
              </span>
            )}
          </div>
          {openSection === 'bills' ? (
            <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
          )}
        </button>

        {openSection === 'bills' && (
          <div>
            {/* 4 שטרות אמיתיים וקומפקטיים (2x2 במובייל, 4 בשורה בדסקטופ, גובה מקסימלי 60px) */}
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
                      className="relative w-full h-[58px] rounded-lg overflow-hidden bg-slate-100 border border-slate-200/80 flex items-center justify-center active:scale-95 transition-transform cursor-pointer"
                      title={`לחץ להכניס שטר ₪${bill.value}`}
                    >
                      <img
                        src={bill.img}
                        alt={`שטר ${bill.value} ₪`}
                        loading="lazy"
                        className="w-full h-full object-contain select-none pointer-events-none"
                      />
                      <span
                        dir="ltr"
                        className="absolute top-0.5 left-0.5 px-1.5 py-0.5 rounded bg-black/70 text-white text-[10px] font-black leading-none"
                      >
                        ₪{bill.value}
                      </span>
                    </button>
                    <div className="flex items-center justify-between gap-1 text-[11px] tabular-nums">
                      <button
                        type="button"
                        disabled={qty <= 0}
                        onClick={() => handleSubBill(bill.value)}
                        className="w-6 h-6 rounded-lg bg-white border border-[#E8D5BE] disabled:opacity-40 flex items-center justify-center text-slate-700"
                        aria-label={`הפחת שטר ${bill.value}`}
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <span dir="ltr" className="font-extrabold text-slate-900">
                        {qty}× <span className="text-slate-500 font-semibold">({formatILS(sub)})</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => handleAddBill(bill)}
                        className="w-6 h-6 rounded-lg bg-emerald-600 text-white flex items-center justify-center"
                        aria-label={`הוסף שטר ${bill.value}`}
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="px-3 py-2 bg-[#FAF6F0] border-t border-[#E8D5BE] flex items-center justify-between text-xs">
              <span className="font-extrabold text-slate-800 tabular-nums">
                סה״כ במעטפה: <span className="text-emerald-700">{formatILS(billsSummary.sum)}</span>
              </span>
              <button
                type="button"
                onClick={() => setOpenSection(null)}
                className="px-3 py-1 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-1 shadow-sm"
              >
                <Check className="w-3.5 h-3.5" />
                <span>הכנס</span>
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ==================== אקורדיון 3: דיגיטל (ביט / פייבוקס / העברה / אחר — בשלב 3) ==================== */}
      {digitalContent && (
        <div className="bg-white rounded-2xl border border-[#E8D5BE] overflow-hidden shadow-sm">
          <button
            type="button"
            onClick={() => toggleSection('digital')}
            className={`w-full px-3 py-2.5 flex items-center justify-between gap-2 text-right transition-colors ${
              openSection === 'digital' ? 'bg-sky-50/70 border-b border-[#E8D5BE]' : 'hover:bg-[#FFFBF5]'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <Smartphone className="w-4 h-4 text-sky-700 shrink-0" />
              <span className="text-xs font-extrabold text-slate-900 truncate">
                דיגיטל (ביט / פייבוקס / העברה / אחר)
              </span>
              <span dir="ltr" className="text-xs font-black text-sky-800 tabular-nums shrink-0">
                {formatILS(digitalTotal || 0)}
              </span>
            </div>
            {openSection === 'digital' ? (
              <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
            ) : (
              <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
            )}
          </button>

          {openSection === 'digital' && (
            <div>
              <div className="p-3 space-y-2.5">{digitalContent}</div>
              <div className="px-3 py-2 bg-[#FAF6F0] border-t border-[#E8D5BE] flex items-center justify-between text-xs">
                <span className="font-extrabold text-slate-800 tabular-nums">
                  סה״כ דיגיטל: <span className="text-sky-800">{formatILS(digitalTotal || 0)}</span>
                </span>
                <button
                  type="button"
                  onClick={() => setOpenSection(null)}
                  className="px-3 py-1 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold inline-flex items-center gap-1 shadow-sm"
                >
                  <Check className="w-3.5 h-3.5" />
                  <span>הכנס</span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================== התאמה ידנית (+/- ₪) + סיכום כולל ==================== */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3 space-y-2 text-xs">
        <div className="flex items-center justify-between gap-2">
          <span className="font-extrabold text-slate-800">התאמה ידנית (+/- ₪)</span>
          <div className="flex items-center gap-1.5">
            <input
              type="number"
              inputMode="decimal"
              step="1"
              dir="ltr"
              value={manualAdjustment !== 0 ? manualAdjustment : ''}
              placeholder="0"
              onChange={(e) => handleAdjustmentChange(e.target.value)}
              className="w-24 px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-center font-extrabold tabular-nums"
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
          placeholder="הערה קצרה (אופציונלי)"
          className="w-full px-3 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-semibold"
        />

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
                          ₪{v}
                        </option>
                      ))}
                      {!isPreset && <option value="custom">₪{slot.value} (מותאם)</option>}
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
                  placeholder="מטבע מותאם (₪)"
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
