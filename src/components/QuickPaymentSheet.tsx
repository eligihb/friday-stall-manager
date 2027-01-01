import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Banknote,
  Smartphone,
  Landmark,
  CheckCircle2,
  Wallet,
  Clock,
  Lock,
  Edit3,
  X,
  MoreHorizontal,
  AlertTriangle,
} from 'lucide-react';
import { formatILS } from '../lib/format';
import { getOrderPaymentSummary } from '../lib/accountingEngine';
import { formatOrderFridayContext, getIsraelTodayISO } from '../lib/ledgerFormat';
import {
  getCurrentHHMM,
  getOrderPaymentMeta,
  saveOrderPaymentMeta,
  type PaymentMethodLabel,
} from '../lib/paymentMeta';
import { BottomSheet } from './BottomSheet';
import { PaymentProofUpload, isDigitalPaymentMethod } from './PaymentProofUpload';
import { apiFetch } from '../lib/api';
import type { Order, PaymentMethod, Transaction, User } from '../types';

export interface QuickPaymentConfirmOptions {
  editExistingPayment?: boolean;
  paymentDate?: string;
  paymentProofImage?: string | null;
  paymentReference?: string;
}

interface QuickPaymentSheetProps {
  order: Order | null;
  orderUser?: User | null;
  transactions?: Transaction[];
  onClose: () => void;
  onConfirm: (
    orderId: number,
    paidAmount: number,
    method: PaymentMethod,
    options?: QuickPaymentConfirmOptions
  ) => Promise<void>;
}

type PaymentMethodChoice = 'cash' | 'bit' | 'paybox' | 'transfer' | 'other';

const CHOICE_TO_LABEL: Record<PaymentMethodChoice, PaymentMethodLabel> = {
  cash: 'מזומן',
  bit: 'ביט',
  paybox: 'פייבוקס',
  transfer: 'העברה בנקאית',
  other: 'מזומן',
};

function normalizeChoice(raw?: string | null): PaymentMethodChoice {
  if (raw === 'cash' || raw === 'bit' || raw === 'paybox' || raw === 'transfer' || raw === 'other') {
    return raw;
  }
  return 'paybox';
}

export function QuickPaymentSheet({
  order,
  transactions = [],
  onClose,
  onConfirm,
}: QuickPaymentSheetProps) {
  const paySummary = useMemo(
    () => (order ? getOrderPaymentSummary(order, transactions) : null),
    [order, transactions]
  );

  const [partialAmount, setPartialAmount] = useState('');
  const [methodChoice, setMethodChoice] = useState<PaymentMethodChoice>('paybox');
  const [paymentDate, setPaymentDate] = useState(() => getIsraelTodayISO());
  const [paidTime, setPaidTime] = useState(() => getCurrentHHMM());
  const [proofImage, setProofImage] = useState<string | null>(null);
  const [paymentRef, setPaymentRef] = useState('');
  const [isEditingExisting, setIsEditingExisting] = useState(false);
  const [confirmUnpaid, setConfirmUnpaid] = useState(false);
  const [saving, setSaving] = useState(false);
  const [validationError, setValidationError] = useState('');
  const amountInputRef = useRef<HTMLInputElement | null>(null);

  const hydrateFromOrder = () => {
    if (!order || !paySummary) return;
    const existingMeta = getOrderPaymentMeta(order.id);
    setPartialAmount(paySummary.paidAmount > 0 ? String(paySummary.paidAmount) : '');
    setPaymentDate(
      paySummary.latestPayment?.paidAt && /^\d{4}-\d{2}-\d{2}/.test(paySummary.latestPayment.paidAt)
        ? paySummary.latestPayment.paidAt.slice(0, 10)
        : getIsraelTodayISO()
    );
    setProofImage(order.payment_proof_image || null);
    setPaymentRef(paySummary.latestPayment?.ref || order.payment_reference || '');
    setValidationError('');
    if (paySummary.latestPayment?.method) {
      setMethodChoice(normalizeChoice(paySummary.latestPayment.method));
      setPaidTime(existingMeta?.paidTime || getCurrentHHMM());
    } else if (existingMeta) {
      const found = (
        Object.entries(CHOICE_TO_LABEL) as Array<[PaymentMethodChoice, PaymentMethodLabel]>
      ).find(([, lbl]) => lbl === existingMeta.methodLabel);
      setMethodChoice(found ? found[0] : 'paybox');
      setPaidTime(existingMeta.paidTime || getCurrentHHMM());
    } else {
      setMethodChoice('paybox');
      setPaidTime(getCurrentHHMM());
    }
    setIsEditingExisting(false);
    setConfirmUnpaid(false);
  };

  useEffect(() => {
    if (order) {
      hydrateFromOrder();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [order?.id]);

  const isLocked = Boolean(paySummary?.hasRecordedPayment && !isEditingExisting);
  const orderTotal = paySummary?.orderTotal ?? order?.total_amount ?? 0;

  const rawNum = partialAmount.trim() === '' ? 0 : Number(partialAmount);
  const isInvalidNumber = Number.isNaN(rawNum) || rawNum < 0;
  const exceedsOrderTotal = !isInvalidNumber && orderTotal > 0 && rawNum > orderTotal + 0.005;
  const numPartial = isInvalidNumber ? 0 : Math.round(rawNum * 100) / 100;
  const isPartialInput = Boolean(
    order && !isInvalidNumber && !exceedsOrderTotal && numPartial > 0 && numPartial < orderTotal - 0.005
  );

  const handleSelectMethod = (pm: PaymentMethodChoice) => {
    if (isLocked) return;
    setMethodChoice(pm);
    setValidationError('');
    // מילוי אוטומטי לסכום מלא בבחירת "ביט" (בתשלום חדש או לאחר לחיצה על ערוך תשלום)
    if (pm === 'bit' && orderTotal > 0) {
      setPartialAmount(String(orderTotal));
    }
  };

  const commitPayment = async (finalAmount: number) => {
    if (!order || !paySummary) return;
    if (Number.isNaN(finalAmount) || finalAmount < 0) {
      setValidationError('יש להזין סכום תקין (0 ומעלה)');
      return;
    }
    if (orderTotal > 0 && finalAmount > orderTotal + 0.005) {
      setValidationError(`לא ניתן להזין סכום גבוה מסך הכל ההזמנה (${formatILS(orderTotal)})`);
      return;
    }

    setSaving(true);
    setValidationError('');
    try {
      const apiMethod: PaymentMethod = methodChoice;
      if (finalAmount > 0) {
        saveOrderPaymentMeta(order.id, {
          methodLabel: CHOICE_TO_LABEL[methodChoice],
          paidTime: paidTime || getCurrentHHMM(),
        });
      }
      if (proofImage || paymentRef.trim()) {
        await apiFetch(`/api/orders/${order.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            ...(proofImage ? { payment_proof_image: proofImage } : {}),
            ...(paymentRef.trim() ? { payment_reference: paymentRef.trim() } : {}),
            included_in_stall_closing: false,
            stall_closing_date: null,
          }),
        }).catch(() => {});
      }
      await onConfirm(order.id, Math.max(0, finalAmount), apiMethod, {
        editExistingPayment: Boolean(paySummary.hasRecordedPayment),
        paymentDate: paymentDate || getIsraelTodayISO(),
        paymentProofImage: proofImage,
        paymentReference: paymentRef.trim(),
      });
      onClose();
    } catch (err) {
      setValidationError(err instanceof Error ? err.message : 'שגיאה בעדכון התשלום');
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open={Boolean(order)}
      onClose={onClose}
      title={order ? `עדכון תשלום — ${order.recipient_name}` : ''}
      subtitle={
        order ? `הזמנה #${order.id} · סה״כ לחיוב: ${formatILS(orderTotal)}` : undefined
      }
      maxWidthClass="md:max-w-md"
    >
      {order && paySummary && (
        <div className="space-y-3.5">
          {/* שורת הקשר שיוך להזמנה ויום השישי (מופרדת מתאריך התשלום בפועל) */}
          <div className="px-3 py-1.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-[11px] font-extrabold text-slate-700">
            {formatOrderFridayContext(order.id, order.friday_date)}
          </div>

          {/* תיעוד עריכת הזמנה (סכום קודם -> סכום חדש) אם קיימת עריכה */}
          {order.lastEditSummary && (
            <div className="p-2.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-950 text-xs font-extrabold">
              ✏️ {order.lastEditSummary}
            </div>
          )}

          {/* באנר מצב תשלום קנוני מהכרטסת (מקור אמת יחיד) */}
          <div
            className={`p-3 rounded-2xl border text-xs font-extrabold flex items-center justify-between gap-2 tabular-nums ${
              paySummary.status === 'paid'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-950'
                : paySummary.status === 'partial'
                ? 'bg-amber-50 border-amber-300 text-amber-950'
                : 'bg-slate-50 border-slate-200 text-slate-800'
            }`}
          >
            <div>
              {paySummary.status === 'paid' ? (
                <span>
                  ✅ שולם במלואו: {formatILS(paySummary.paidAmount)} מתוך {formatILS(orderTotal)}
                </span>
              ) : paySummary.status === 'partial' ? (
                <span>
                  ⚠️ שולם חלקית: {formatILS(paySummary.paidAmount)} מתוך {formatILS(orderTotal)} (נותר{' '}
                  {formatILS(paySummary.remainingAmount)})
                </span>
              ) : (
                <span>לא שולם · נותר לגבייה: {formatILS(orderTotal)}</span>
              )}
              {paySummary.overpaidCredit > 0.005 && (
                <div className="text-[11px] text-emerald-800 mt-0.5">
                  עודף זכות בכרטסת: {formatILS(paySummary.overpaidCredit)}
                </div>
              )}
            </div>
            <span className="px-2 py-0.5 rounded-full bg-white/80 border border-black/10 text-[11px] font-black shrink-0">
              {paySummary.percent}%
            </span>
          </div>

          {/* פס נעילת תשלום קיים + כפתור ערוך תשלום / ביטול עריכה */}
          {paySummary.hasRecordedPayment && (
            <div className="p-2.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-between gap-2 text-xs">
              <div className="inline-flex items-center gap-1.5 font-extrabold text-slate-800">
                <Lock className="w-3.5 h-3.5 text-[#C85A17]" />
                <span>{isLocked ? 'תשלום רשום — נעול' : 'מצב עריכת תשלום קיים'}</span>
              </div>
              {isLocked ? (
                <button
                  type="button"
                  onClick={() => setIsEditingExisting(true)}
                  className="px-3 py-1.5 rounded-lg bg-[#231A14] hover:bg-slate-800 text-white font-extrabold inline-flex items-center gap-1"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                  <span>ערוך תשלום</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={hydrateFromOrder}
                  className="px-3 py-1.5 rounded-lg bg-white hover:bg-slate-100 border border-[#E8D5BE] text-slate-700 font-extrabold inline-flex items-center gap-1"
                >
                  <X className="w-3.5 h-3.5" />
                  <span>ביטול עריכה</span>
                </button>
              )}
            </div>
          )}

          {/* אמצעי תשלום */}
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-2">אמצעי תשלום</label>
            <div className="grid grid-cols-3 sm:grid-cols-5 gap-1.5">
              {(
                [
                  ['cash', 'מזומן', Banknote],
                  ['bit', 'ביט', Wallet],
                  ['paybox', 'פייבוקס', Smartphone],
                  ['transfer', 'העברה', Landmark],
                  ['other', 'אחר', MoreHorizontal],
                ] as const
              ).map(([pm, label, Icon]) => {
                const active = methodChoice === pm;
                return (
                  <button
                    key={pm}
                    type="button"
                    disabled={isLocked}
                    onClick={() => handleSelectMethod(pm)}
                    className={`min-h-[54px] px-1.5 rounded-xl border-2 flex flex-col items-center justify-center gap-1 font-bold text-[11px] transition-all disabled:opacity-55 disabled:cursor-not-allowed ${
                      active
                        ? 'border-[#C85A17] bg-[#FFF7ED] text-[#8A330B] shadow-sm'
                        : 'border-[#E8D5BE] bg-[#FDFBF7] text-slate-600'
                    }`}
                  >
                    <Icon className="w-4 h-4" />
                    <span className="text-center leading-tight">{label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">
                תאריך תשלום בפועל
              </label>
              <input
                type="date"
                dir="ltr"
                disabled={isLocked}
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:opacity-60 text-left tabular-nums font-bold text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1 flex items-center gap-1">
                <Clock className="w-3.5 h-3.5 text-[#C85A17]" />
                <span>שעת תשלום</span>
              </label>
              <input
                type="time"
                dir="ltr"
                disabled={isLocked}
                value={paidTime}
                onChange={(e) => setPaidTime(e.target.value)}
                className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:opacity-60 text-left tabular-nums font-bold text-xs"
              />
            </div>
          </div>

          {!isLocked && isDigitalPaymentMethod(methodChoice) && (
            <PaymentProofUpload
              compact
              proofImage={proofImage}
              onChangeProofImage={setProofImage}
              reference={paymentRef}
              onChangeReference={setPaymentRef}
            />
          )}

          {/* כפתור ראשי: שולם הכל */}
          <button
            type="button"
            disabled={saving || isLocked}
            onClick={() => commitPayment(orderTotal)}
            className="w-full min-h-[48px] rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-45 disabled:cursor-not-allowed text-white font-extrabold text-sm flex items-center justify-center gap-2 shadow-sm"
          >
            <CheckCircle2 className="w-5 h-5" />
            <span>{saving ? 'מעדכן...' : `שולם הכל (${formatILS(orderTotal)})`}</span>
          </button>

          {/* שדה סכום ששולם (₪) + כפתור מהיר "סכום חלקי" + תקרה קשיחה <= orderTotal */}
          <div className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <label className="block text-xs font-extrabold text-slate-700">
                סכום ששולם (₪) — מקסימום {formatILS(orderTotal)}:
              </label>
              {!isLocked && (
                <button
                  type="button"
                  onClick={() => {
                    amountInputRef.current?.focus();
                    amountInputRef.current?.select();
                  }}
                  className="px-2 py-0.5 rounded-lg bg-white border border-[#C85A17]/50 text-[#9A3412] text-[11px] font-extrabold hover:bg-[#FFF7ED]"
                >
                  סכום חלקי
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <input
                ref={amountInputRef}
                type="number"
                inputMode="decimal"
                step="0.5"
                min="0"
                max={orderTotal}
                dir="ltr"
                disabled={isLocked}
                value={partialAmount}
                onChange={(e) => {
                  setPartialAmount(e.target.value);
                  setValidationError('');
                }}
                placeholder="0.00"
                className="flex-1 px-3.5 py-2.5 rounded-xl border border-[#E8D5BE] bg-white disabled:bg-slate-100 disabled:text-slate-500 text-left tabular-nums font-extrabold text-base"
              />
              <button
                type="button"
                disabled={saving || isLocked || isInvalidNumber || exceedsOrderTotal}
                onClick={() => commitPayment(numPartial)}
                className={`px-4 py-2.5 rounded-xl font-extrabold text-xs text-white shrink-0 disabled:opacity-45 disabled:cursor-not-allowed ${
                  isPartialInput
                    ? 'bg-amber-600 hover:bg-amber-700'
                    : numPartial === 0
                    ? 'bg-red-600 hover:bg-red-700'
                    : 'bg-emerald-600 hover:bg-emerald-700'
                }`}
              >
                {isPartialInput ? 'עדכן חלקי' : numPartial === 0 ? 'סמן לא שולם' : 'עדכן'}
              </button>
            </div>

            {(exceedsOrderTotal || validationError) && (
              <div className="p-2 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-extrabold flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>
                  {validationError ||
                    `לא ניתן להזין סכום גבוה מסך הכל ההזמנה (${formatILS(orderTotal)})`}
                </span>
              </div>
            )}

            {isPartialInput && !exceedsOrderTotal && (
              <div className="p-2 rounded-xl bg-amber-100 border border-amber-300 text-amber-950 text-xs font-extrabold tabular-nums">
                שולם חלקית: {formatILS(numPartial)} מתוך {formatILS(orderTotal)} (נותר{' '}
                {formatILS(Math.max(0, orderTotal - numPartial))})
              </div>
            )}
          </div>

          {/* כפתור ישיר "סמן לא שולם" עם אישור לפני ביצוע + אפשרות מפורשת להסרת החרגה מיתרת זכות */}
          {order.excludeFromAutoCreditCoverage && (
            <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-between gap-2">
              <span className="text-[11px] font-extrabold text-amber-900">
                הזמנה זו מוחרגת מכיסוי FIFO אוטומטי מיתרת זכות
              </span>
              <button
                type="button"
                disabled={saving}
                onClick={async () => {
                  setSaving(true);
                  setValidationError('');
                  try {
                    await apiFetch(`/api/orders/${order.id}`, {
                      method: 'PUT',
                      body: JSON.stringify({
                        excludeFromAutoCreditCoverage: false,
                        exclude_reason: 'הסרת החרגה מפורשת מיתרת זכות ע"י מנהל',
                      }),
                    });
                    onClose();
                  } catch (err) {
                    setValidationError(
                      err instanceof Error ? err.message : 'שגיאה בהסרת ההחרגה'
                    );
                  } finally {
                    setSaving(false);
                  }
                }}
                className="px-2.5 py-1 rounded-lg bg-white border border-amber-400 text-amber-900 text-[11px] font-extrabold hover:bg-amber-100 shrink-0 disabled:opacity-50"
              >
                הסר החרגה
              </button>
            </div>
          )}
          <div className="pt-1">
            {!confirmUnpaid ? (
              <button
                type="button"
                disabled={saving}
                onClick={() => setConfirmUnpaid(true)}
                className="w-full min-h-[42px] rounded-xl border border-red-200 bg-red-50/70 hover:bg-red-100 text-red-700 font-extrabold text-xs flex items-center justify-center gap-1.5 transition-colors disabled:opacity-45"
              >
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>סמן לא שולם</span>
              </button>
            ) : (
              <div className="p-3 rounded-xl border border-red-300 bg-red-50 space-y-2">
                <p className="text-xs font-extrabold text-red-900 text-right">
                  לאשר סימון הזמנה #{order.id} כ"לא שולם"?
                </p>
                <p className="text-[11px] font-semibold text-red-800/90 text-right">
                  התשלום הפעיל יאופס, ההזמנה תוחרג מכיסוי אוטומטי מיתרת זכות, וכל היסטוריית האסמכתאות תישמר.
                </p>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={saving}
                    onClick={async () => {
                      setConfirmUnpaid(false);
                      await commitPayment(0);
                    }}
                    className="flex-1 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-extrabold disabled:opacity-50"
                  >
                    {saving ? 'מעדכן...' : 'אשר — סמן לא שולם'}
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => setConfirmUnpaid(false)}
                    className="px-4 py-2 rounded-xl bg-white border border-slate-300 text-slate-700 text-xs font-extrabold hover:bg-slate-50"
                  >
                    ביטול
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </BottomSheet>
  );
}
