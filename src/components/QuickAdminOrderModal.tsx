import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Zap,
  X,
  Plus,
  Minus,
  CheckCircle2,
  Search,
  Phone,
  ArrowLeft,
  Sparkles,
  History,
  RotateCcw,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatFridayLabel, formatHebrewDate, formatILS } from '../lib/format';
import { filterUsersByNameOrPhone, getPhoneLast4 } from '../lib/whatsappParser';
import { getCurrentHHMM, saveOrderPaymentMeta, type PaymentMethodLabel } from '../lib/paymentMeta';
import { pushLocalStateToCloud } from '../lib/supabaseSync';
import { isProductActiveForPricingMode } from '../lib/storefrontConfig';
import { useFriday } from '../context/FridayContext';
import type { AdminProduct, OrderType, PaymentMethod, SpecialSaleHistorySuggestion, User } from '../types';

const SPECIAL_PRESETS = ['בית כנסת', 'שבת חתן', 'קידוש / אזכרה', 'אירוע משפחתי'];

interface QuickAdminOrderModalProps {
  open: boolean;
  onClose: () => void;
  onOrderSaved?: () => void;
}

type QuickPayOption = 'unpaid' | 'cash' | 'bit' | 'paybox' | 'transfer';

const PAY_OPTIONS: Array<{ key: QuickPayOption; label: string }> = [
  { key: 'unpaid', label: 'לא שולם' },
  { key: 'cash', label: 'מזומן' },
  { key: 'bit', label: 'Bit' },
  { key: 'paybox', label: 'PayBox' },
  { key: 'transfer', label: 'העברה' },
];

const PAY_META_LABELS: Record<Exclude<QuickPayOption, 'unpaid'>, PaymentMethodLabel> = {
  cash: 'מזומן',
  bit: 'ביט',
  paybox: 'פייבוקס',
  transfer: 'העברה בנקאית',
};

export function QuickAdminOrderModal({
  open,
  onClose,
  onOrderSaved,
}: QuickAdminOrderModalProps) {
  const { fridayDate, triggerRefresh } = useFriday();
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [loading, setLoading] = useState(false);

  // שדות הטופס
  const [orderType, setOrderType] = useState<OrderType>('customer');
  const [specialEventLabel, setSpecialEventLabel] = useState('בית כנסת');
  const [customerInput, setCustomerInput] = useState('');
  const [phoneInput, setPhoneInput] = useState('');
  const [selectedUser, setSelectedUser] = useState<User | null>(null);
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [quantities, setQuantities] = useState<Record<number, number>>({});
  const [itemPriceOverrides, setItemPriceOverrides] = useState<Record<number, string>>({});
  const [discountPercent, setDiscountPercent] = useState('0');
  const [fixedDiscount, setFixedDiscount] = useState('0');
  const [specialHistoryByProduct, setSpecialHistoryByProduct] = useState<
    Record<number, { recommended_unit_price: number | null; matches: SpecialSaleHistorySuggestion[] }>
  >({});
  const [payOption, setPayOption] = useState<QuickPayOption>('unpaid');
  const [customPaidAmount, setCustomPaidAmount] = useState('');
  const [notes, setNotes] = useState('');

  // מצב סבב ההזנה
  const [sessionCount, setSessionCount] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [savedToast, setSavedToast] = useState('');

  const nameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setSessionCount(0);
    setSavedToast('');
    setError('');
    setLoading(true);
    Promise.all([
      apiFetch<{ products: AdminProduct[] }>('/api/products'),
      apiFetch<{ users: User[] }>('/api/users'),
    ])
      .then(([prodRes, usrRes]) => {
        setProducts(prodRes.products.filter((p) => isProductActiveForPricingMode(p)));
        setUsers(usrRes.users.filter((u) => u.role !== 'admin'));
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : 'שגיאה בטעינת הנתונים');
      })
      .finally(() => {
        setLoading(false);
        setTimeout(() => nameInputRef.current?.focus(), 60);
      });
  }, [open]);

  const roleFilteredUsers = useMemo(() => {
    if (orderType === 'supplier') return users.filter((u) => u.role === 'supplier');
    return users;
  }, [users, orderType]);

  const suggestions = useMemo(() => {
    const q = customerInput.trim();
    if (!q || selectedUser) return [];
    return filterUsersByNameOrPhone(q, roleFilteredUsers).slice(0, 6);
  }, [customerInput, roleFilteredUsers, selectedUser]);

  const getListPrice = (p: AdminProduct) => {
    if (orderType === 'charity') return 0;
    const custom = selectedUser?.custom_prices?.[p.id];
    if (custom !== undefined && !Number.isNaN(Number(custom)) && Number(custom) >= 0) {
      return Number(custom);
    }
    return orderType === 'supplier' ? p.supplier_price : p.preorder_price;
  };

  const getUnitPrice = (p: AdminProduct) => {
    if (orderType === 'charity') return 0;
    const rawOv = itemPriceOverrides[p.id];
    if (rawOv !== undefined && rawOv.trim() !== '' && !Number.isNaN(Number(rawOv)) && Number(rawOv) >= 0) {
      return Number(rawOv);
    }
    return getListPrice(p);
  };

  // טעינת מחיר מומלץ / היסטורי במכירות מיוחדות
  useEffect(() => {
    if (!open || orderType !== 'special') {
      setSpecialHistoryByProduct({});
      return;
    }
    const activeItems = Object.entries(quantities)
      .filter(([, q]) => q > 0)
      .map(([pid, q]) => ({ pid: Number(pid), q }));
    if (activeItems.length === 0) {
      setSpecialHistoryByProduct({});
      return;
    }
    let cancelled = false;
    Promise.all(
      activeItems.map(async ({ pid, q }) => {
        try {
          const res = await apiFetch<{
            matches: SpecialSaleHistorySuggestion[];
            recommended_unit_price: number | null;
          }>(`/api/orders/special-price-history?product_id=${pid}&quantity=${q}`);
          return [
            pid,
            { recommended_unit_price: res.recommended_unit_price, matches: res.matches || [] },
          ] as [number, { recommended_unit_price: number | null; matches: SpecialSaleHistorySuggestion[] }];
        } catch {
          return [pid, { recommended_unit_price: null, matches: [] }] as [
            number,
            { recommended_unit_price: number | null; matches: SpecialSaleHistorySuggestion[] },
          ];
        }
      })
    ).then((entries) => {
      if (cancelled) return;
      const map: Record<number, { recommended_unit_price: number | null; matches: SpecialSaleHistorySuggestion[] }> = {};
      for (const [pid, val] of entries) map[pid] = val;
      setSpecialHistoryByProduct(map);
    });
    return () => {
      cancelled = true;
    };
  }, [open, orderType, quantities]);

  const totals = useMemo(() => {
    let sub = 0;
    let units = 0;
    let cost = 0;
    for (const p of products) {
      const q = quantities[p.id] || 0;
      if (q <= 0) continue;
      units += q;
      sub += q * getUnitPrice(p);
      cost += q * p.cost_price;
    }
    const pct = orderType === 'charity' ? 0 : Math.max(0, Math.min(100, Number(discountPercent) || 0));
    const fixed = orderType === 'charity' ? 0 : Math.max(0, Number(fixedDiscount) || 0);
    const pctILS = pct > 0 ? Math.round(((sub * pct) / 100) * 100) / 100 : 0;
    const totalDiscount = Math.round((pctILS + fixed) * 100) / 100;
    const amount = orderType === 'charity' ? 0 : Math.max(0, Math.round((sub - totalDiscount) * 100) / 100);
    return {
      amount,
      totalDiscount,
      units,
      cost: Math.round(cost * 100) / 100,
    };
  }, [products, quantities, itemPriceOverrides, discountPercent, fixedDiscount, orderType, selectedUser]);

  const resetFormForNext = () => {
    setCustomerInput('');
    setPhoneInput('');
    setSelectedUser(null);
    setShowSuggestions(false);
    setQuantities({});
    setItemPriceOverrides({});
    setDiscountPercent('0');
    setFixedDiscount('0');
    setSpecialHistoryByProduct({});
    setPayOption('unpaid');
    setCustomPaidAmount('');
    setNotes('');
    setError('');
    setTimeout(() => nameInputRef.current?.focus(), 40);
  };

  const submitOrder = async (keepOpenForNext: boolean) => {
    const cleanName = (selectedUser?.name || customerInput).trim();
    if (!cleanName) {
      setError('יש להזין שם לקוח או לבחור מהרשימה');
      nameInputRef.current?.focus();
      return;
    }

    const items = Object.entries(quantities)
      .filter(([, q]) => q > 0)
      .map(([product_id, quantity]) => {
        const pid = Number(product_id);
        const rawOv = itemPriceOverrides[pid];
        const hasOv =
          rawOv !== undefined && rawOv.trim() !== '' && !Number.isNaN(Number(rawOv)) && Number(rawOv) >= 0;
        return {
          product_id: pid,
          quantity,
          ...(hasOv ? { unit_price: Number(rawOv) } : {}),
        };
      });

    if (items.length === 0) {
      setError('יש לבחור לפחות מוצר אחד');
      return;
    }

    setSaving(true);
    setError('');
    try {
      let resolvedUserId: number | null = selectedUser?.id ?? null;

      // אם הוזן לקוח חדש עם טלפון שאינו במאגר — יוצרים כרטיס לקוח אוטומטית
      if (!resolvedUserId && phoneInput.trim() && orderType !== 'charity') {
        try {
          const created = await apiFetch<{ user: User }>('/api/users', {
            method: 'POST',
            body: JSON.stringify({
              name: cleanName,
              phone: phoneInput.trim(),
              role: orderType === 'supplier' ? 'supplier' : 'customer',
            }),
          });
          if (created.user?.id) {
            resolvedUserId = created.user.id;
            setUsers((prev) => [created.user, ...prev]);
          }
        } catch {
          // ממשיכים כהזמנה עם שם בלבד
        }
      }

      const isPaid = orderType !== 'charity' && payOption !== 'unpaid';
      const resolvedPaidAmt = isPaid
        ? customPaidAmount.trim() !== ''
          ? Math.max(0, Number(customPaidAmount) || 0)
          : totals.amount
        : 0;
      const apiMethod: PaymentMethod =
        payOption === 'bit' || payOption === 'paybox'
          ? 'paybox'
          : payOption === 'transfer'
          ? 'transfer'
          : 'cash';

      const combinedNotes = [
        phoneInput.trim() && !resolvedUserId ? `טלפון: ${phoneInput.trim()}` : '',
        notes.trim(),
      ]
        .filter(Boolean)
        .join(' | ');

      const res = await apiFetch<{ id: number; total_amount: number }>('/api/orders', {
        method: 'POST',
        body: JSON.stringify({
          friday_date: fridayDate,
          order_type: orderType,
          special_event_label: orderType === 'special' ? specialEventLabel.trim() : null,
          price_tier: orderType === 'supplier' ? 'supplier_price' : 'preorder_price',
          user_id: resolvedUserId,
          recipient_name: cleanName,
          discount_percent: orderType === 'charity' ? 0 : Math.max(0, Math.min(100, Number(discountPercent) || 0)),
          fixed_discount: orderType === 'charity' ? 0 : Math.max(0, Number(fixedDiscount) || 0),
          credit_discount: orderType === 'charity' ? 0 : Math.max(0, Number(fixedDiscount) || 0),
          paid_amount: resolvedPaidAmt,
          payment_method: apiMethod,
          notes: combinedNotes,
          items,
        }),
      });

      if (orderType !== 'charity' && payOption !== 'unpaid' && res.id) {
        saveOrderPaymentMeta(res.id, {
          methodLabel: PAY_META_LABELS[payOption],
          paidTime: getCurrentHHMM(),
        });
      }

      // סנכרון מיידי לענן Supabase
      void pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true });
      triggerRefresh();
      onOrderSaved?.();

      const nextCount = sessionCount + 1;
      setSessionCount(nextCount);
      setSavedToast(`✓ נשמרה הזמנה #${res.id} עבור ${cleanName}`);

      if (keepOpenForNext) {
        resetFormForNext();
      } else {
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת ההזמנה');
    } finally {
      setSaving(false);
    }
  };

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-2 sm:p-4 overflow-y-auto">
      <div className="w-full max-w-2xl bg-[#FAF6F0] rounded-3xl border border-[#E8D5BE] shadow-lg overflow-hidden my-auto max-h-[94vh] flex flex-col">
        {/* כותרת עליונה עם מונה סבב נוכחי וכפתור יציאה */}
        <div className="bg-[#231A14] text-white px-4 sm:px-5 py-3.5 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-[#C85A17] flex items-center justify-center shrink-0">
              <Zap className="w-4 h-4 text-white" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="font-serif text-lg font-bold leading-tight">
                  הזמנה מהירה (מנהל)
                </h2>
                <span className="px-2.5 py-0.5 rounded-full bg-white/15 text-amber-200 text-xs font-extrabold tabular-nums">
                  הוזנו כעת: {sessionCount} הזמנות
                </span>
              </div>
              <p className="text-[11px] text-stone-300 mt-0.5">
                {formatFridayLabel(fridayDate)}
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white text-xs font-bold shrink-0"
          >
            <X className="w-4 h-4" />
            <span>סיום ויציאה</span>
          </button>
        </div>

        {/* גוף הטופס */}
        <div className="p-4 sm:p-5 overflow-y-auto space-y-4 flex-1">
          {savedToast && (
            <div className="px-3.5 py-2.5 rounded-xl bg-emerald-50 border border-emerald-300 text-emerald-900 text-xs font-extrabold flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              <span>{savedToast}</span>
            </div>
          )}

          {error && (
            <div className="px-3.5 py-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
              {error}
            </div>
          )}

          {/* 1. סוג הזמנה */}
          <div className="space-y-2">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 bg-white p-1.5 rounded-2xl border border-[#E8D5BE]">
              {(
                [
                  ['customer', 'לקוח פרטי'],
                  ['supplier', 'לקוח גדול / ספק'],
                  ['special', 'מכירה מיוחדת'],
                  ['charity', 'מסובסד'],
                ] as Array<[OrderType, string]>
              ).map(([typeKey, label]) => (
                <button
                  key={typeKey}
                  type="button"
                  onClick={() => {
                    setOrderType(typeKey);
                    if (typeKey === 'charity') setPayOption('unpaid');
                  }}
                  className={`py-2 px-2 rounded-xl text-xs font-extrabold transition-colors inline-flex items-center justify-center gap-1 ${
                    orderType === typeKey
                      ? typeKey === 'special'
                        ? 'bg-indigo-700 text-white'
                        : 'bg-[#2B1B12] text-amber-50'
                      : 'text-slate-600 hover:bg-[#FAF6F0]'
                  }`}
                >
                  {typeKey === 'special' && <Sparkles className="w-3.5 h-3.5" />}
                  <span>{label}</span>
                </button>
              ))}
            </div>

            {orderType === 'special' && (
              <div className="p-2.5 rounded-2xl bg-indigo-50 border border-indigo-200 space-y-1.5">
                <div className="flex flex-wrap items-center gap-1">
                  {SPECIAL_PRESETS.map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() => setSpecialEventLabel(preset)}
                      className={`px-2 py-0.5 rounded-lg text-[11px] font-bold border ${
                        specialEventLabel === preset
                          ? 'bg-indigo-700 text-white border-indigo-700'
                          : 'bg-white text-indigo-900 border-indigo-200'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={specialEventLabel}
                  onChange={(e) => setSpecialEventLabel(e.target.value)}
                  placeholder="סוג אירוע (בית כנסת / שבת חתן / קידוש)..."
                  className="w-full px-3 py-1.5 rounded-xl border border-indigo-200 bg-white text-xs font-bold"
                />
              </div>
            )}
          </div>

          {/* 2. בחירת לקוח / שם וטלפון עם Auto-complete */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div className="relative">
              <label className="block text-xs font-bold text-slate-700 mb-1">
                שם לקוח / חיפוש מהיר *
              </label>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  ref={nameInputRef}
                  type="text"
                  value={customerInput}
                  onChange={(e) => {
                    setCustomerInput(e.target.value);
                    setSelectedUser(null);
                    setShowSuggestions(true);
                  }}
                  onFocus={() => setShowSuggestions(true)}
                  placeholder="הקלד שם או 4 ספרות טלפון..."
                  className="w-full pr-9 pl-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-white text-sm font-bold focus:border-[#C85A17] focus:outline-none"
                />
              </div>

              {selectedUser && (
                <div className="mt-1 flex items-center justify-between px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-[11px] font-bold text-emerald-800">
                  <span>נבחר: {selectedUser.name}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedUser(null);
                      setCustomerInput('');
                      setPhoneInput('');
                      nameInputRef.current?.focus();
                    }}
                    className="text-emerald-700 hover:underline"
                  >
                    שנה
                  </button>
                </div>
              )}

              {showSuggestions && suggestions.length > 0 && (
                <div className="absolute z-20 mt-1 w-full bg-white rounded-xl border border-[#E8D5BE] shadow-md divide-y divide-[#F3E9DC] max-h-48 overflow-y-auto">
                  {suggestions.map((u) => (
                    <button
                      key={u.id}
                      type="button"
                      onClick={() => {
                        setSelectedUser(u);
                        setCustomerInput(u.name);
                        setPhoneInput(u.phone || '');
                        setDiscountPercent(String(u.discount_percent ?? 0));
                        setFixedDiscount(String(u.fixed_discount ?? 0));
                        setShowSuggestions(false);
                      }}
                      className="w-full px-3 py-2 text-right hover:bg-[#FFF7ED] flex items-center justify-between gap-2 text-xs"
                    >
                      <span className="font-bold text-slate-900">{u.name}</span>
                      <span className="text-slate-500 tabular-nums">
                        {u.phone || (getPhoneLast4(u.phone) ? `#${getPhoneLast4(u.phone)}` : '')}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-700 mb-1">
                טלפון (אופציונלי)
              </label>
              <div className="relative">
                <Phone className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                <input
                  type="tel"
                  inputMode="tel"
                  dir="ltr"
                  value={phoneInput}
                  onChange={(e) => setPhoneInput(e.target.value)}
                  placeholder="050-0000000"
                  className="w-full pr-9 pl-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-white text-sm font-bold text-left tabular-nums focus:border-[#C85A17] focus:outline-none"
                />
              </div>
            </div>
          </div>

          {/* 3. רשימת מוצרי המחירון עם + / - והקלדת כמות ישירה */}
          <div>
            <div className="flex items-center justify-between mb-1.5">
              <label className="text-xs font-extrabold text-slate-700">מוצרים וכמויות</label>
              <span className="text-xs font-bold text-slate-500 tabular-nums">
                {totals.units} יחידות נבחרו
              </span>
            </div>

            {loading ? (
              <div className="bg-white rounded-2xl p-6 text-center text-xs text-slate-400 border border-[#E8D5BE]">
                טוען מוצרים...
              </div>
            ) : (
              <div className="bg-white rounded-2xl border border-[#E8D5BE] divide-y divide-[#F3E9DC] max-h-60 overflow-y-auto">
                {products.map((p) => {
                  const q = quantities[p.id] || 0;
                  const listPrice = getListPrice(p);
                  const unitPrice = getUnitPrice(p);
                  const hasOv =
                    itemPriceOverrides[p.id] !== undefined &&
                    itemPriceOverrides[p.id].trim() !== '' &&
                    Math.abs(unitPrice - listPrice) > 0.005;
                  const spHist = orderType === 'special' && q > 0 ? specialHistoryByProduct[p.id] : undefined;
                  return (
                    <div
                      key={p.id}
                      className={`px-3 py-2 space-y-1.5 ${
                        q > 0 ? 'bg-[#FFF7ED]/70' : ''
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0 flex-1">
                          <div className="font-bold text-sm text-slate-900 truncate">{p.name}</div>
                          <div className="text-[11px] text-slate-500 tabular-nums flex items-center gap-1.5">
                            {orderType === 'charity' ? (
                              <span>עלות {formatILS(p.cost_price)}</span>
                            ) : (
                              <>
                                <span className={hasOv ? 'line-through text-slate-400' : ''}>
                                  {formatILS(listPrice)}
                                </span>
                                {hasOv && (
                                  <span className="font-extrabold text-[#C85A17]">
                                    {formatILS(unitPrice)}
                                  </span>
                                )}
                              </>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() =>
                              setQuantities((prev) => ({
                                ...prev,
                                [p.id]: Math.max(0, (prev[p.id] || 0) - 1),
                              }))
                            }
                            className="w-8 h-8 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center active:scale-95"
                          >
                            <Minus className="w-3.5 h-3.5" />
                          </button>
                          <input
                            type="number"
                            min="0"
                            inputMode="numeric"
                            dir="ltr"
                            value={q === 0 ? '' : q}
                            placeholder="0"
                            onChange={(e) => {
                              const val = Math.max(0, Math.floor(Number(e.target.value) || 0));
                              setQuantities((prev) => ({ ...prev, [p.id]: val }));
                            }}
                            className="w-12 h-8 rounded-lg border border-[#E8D5BE] bg-white text-center font-extrabold text-sm tabular-nums focus:border-[#C85A17] focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setQuantities((prev) => ({
                                ...prev,
                                [p.id]: (prev[p.id] || 0) + 1,
                              }))
                            }
                            className="w-8 h-8 rounded-lg bg-[#C85A17] text-white flex items-center justify-center active:scale-95"
                          >
                            <Plus className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>

                      {q > 0 && orderType !== 'charity' && (
                        <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#E8D5BE]/60 text-[11px]">
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold text-slate-600">מחיר ליח׳ (₪):</span>
                            <input
                              type="number"
                              min="0"
                              step="0.5"
                              dir="ltr"
                              value={itemPriceOverrides[p.id] ?? String(listPrice)}
                              onChange={(e) =>
                                setItemPriceOverrides((prev) => ({ ...prev, [p.id]: e.target.value }))
                              }
                              className="w-16 px-1.5 py-0.5 rounded-lg border border-[#E8D5BE] bg-white text-left font-extrabold tabular-nums"
                            />
                            {hasOv && (
                              <button
                                type="button"
                                onClick={() =>
                                  setItemPriceOverrides((prev) => {
                                    const next = { ...prev };
                                    delete next[p.id];
                                    return next;
                                  })
                                }
                                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-bold"
                              >
                                <RotateCcw className="w-2.5 h-2.5" />
                                <span>אפס</span>
                              </button>
                            )}
                          </div>
                          <span className="font-extrabold text-slate-700 tabular-nums">
                            {formatILS(q * unitPrice)}
                          </span>
                        </div>
                      )}

                      {spHist && spHist.matches.length > 0 && (
                        <div className="p-2 rounded-xl bg-indigo-50 border border-indigo-200 text-[11px] space-y-1">
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="inline-flex items-center gap-1 font-extrabold text-indigo-950">
                              <History className="w-3 h-3 text-indigo-700" />
                              <span>
                                מומלץ היסטורי:{' '}
                                {spHist.recommended_unit_price !== null
                                  ? `${formatILS(spHist.recommended_unit_price)}/יח׳`
                                  : ''}
                              </span>
                            </span>
                            {spHist.recommended_unit_price !== null && (
                              <button
                                type="button"
                                onClick={() =>
                                  setItemPriceOverrides((prev) => ({
                                    ...prev,
                                    [p.id]: String(spHist.recommended_unit_price),
                                  }))
                                }
                                className="px-2 py-0.5 rounded-lg bg-indigo-700 text-white font-extrabold"
                              >
                                החל
                              </button>
                            )}
                          </div>
                          {spHist.matches[0] && (
                            <div className="text-[10px] text-indigo-900/80 tabular-nums">
                              לדוגמה: {spHist.matches[0].event_label} · {spHist.matches[0].recipient_name} (
                              {formatHebrewDate(spHist.matches[0].friday_date)}) — {spHist.matches[0].quantity} יח׳ ב-
                              {formatILS(spHist.matches[0].unit_price)}/יח׳
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 3.5 הנחת מנהל (מחוץ למחירון הכללי) */}
          {orderType !== 'charity' && (
            <div className="bg-amber-50/70 rounded-2xl border border-amber-200 p-3 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-extrabold text-amber-950">הנחת מנהל (מחוץ למחירון הכללי)</span>
                {totals.totalDiscount > 0 && (
                  <span className="font-extrabold text-emerald-800 tabular-nums">
                    -{formatILS(totals.totalDiscount)}
                  </span>
                )}
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] font-bold text-amber-950 mb-1">הנחה באחוזים (%)</label>
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.5"
                    dir="ltr"
                    value={discountPercent}
                    onChange={(e) => setDiscountPercent(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-xl border border-amber-300 bg-white text-left text-xs font-extrabold tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-amber-950 mb-1">הנחה בסכום קבוע (₪)</label>
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    dir="ltr"
                    value={fixedDiscount}
                    onChange={(e) => setFixedDiscount(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded-xl border border-amber-300 bg-white text-left text-xs font-extrabold tabular-nums"
                  />
                </div>
              </div>
            </div>
          )}

          {/* 4. סטטוס תשלום + כפתור "לא שולם" שנועל אוטומטית את שדות התשלום */}
          {orderType !== 'charity' && (
            <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3 space-y-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-extrabold text-slate-700">סטטוס תשלום</span>
                <div className="inline-flex p-0.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-xs font-extrabold">
                  <button
                    type="button"
                    onClick={() => {
                      setPayOption('unpaid');
                      setCustomPaidAmount('');
                    }}
                    className={`px-3.5 py-1 rounded-lg transition-colors ${
                      payOption === 'unpaid'
                        ? 'bg-slate-800 text-white'
                        : 'text-slate-600 hover:bg-white'
                    }`}
                  >
                    לא שולם
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      if (payOption === 'unpaid') setPayOption('cash');
                      if (!customPaidAmount && totals.amount > 0) {
                        setCustomPaidAmount(String(totals.amount));
                      }
                    }}
                    className={`px-3.5 py-1 rounded-lg transition-colors ${
                      payOption !== 'unpaid'
                        ? 'bg-emerald-700 text-white'
                        : 'text-slate-600 hover:bg-white'
                    }`}
                  >
                    שולם / חלקי
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                <div className="sm:col-span-8 grid grid-cols-4 gap-1.5">
                  {PAY_OPTIONS.filter((opt) => opt.key !== 'unpaid').map((opt) => (
                    <button
                      key={opt.key}
                      type="button"
                      disabled={payOption === 'unpaid'}
                      onClick={() => setPayOption(opt.key)}
                      className={`py-2 px-1.5 rounded-xl border text-xs font-extrabold transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                        payOption === opt.key
                          ? 'bg-emerald-700 text-white border-emerald-700'
                          : 'bg-[#FDFBF7] text-slate-700 border-[#E8D5BE] hover:bg-[#FAF6F0]'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
                <div className="sm:col-span-4">
                  <input
                    type="number"
                    min="0"
                    step="0.5"
                    dir="ltr"
                    disabled={payOption === 'unpaid'}
                    value={payOption === 'unpaid' ? '0' : customPaidAmount || (totals.amount > 0 ? String(totals.amount) : '')}
                    onChange={(e) => setCustomPaidAmount(e.target.value)}
                    placeholder="סכום ששולם (₪)"
                    className="w-full h-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:bg-slate-100 disabled:text-slate-400 disabled:cursor-not-allowed text-left text-xs font-extrabold tabular-nums"
                  />
                </div>
              </div>
            </div>
          )}

          <div>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="הערה להזמנה (אופציונלי)"
              className="w-full px-3.5 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs font-semibold focus:border-[#C85A17] focus:outline-none"
            />
          </div>
        </div>

        {/* פוטר פעולות קבוע */}
        <div className="bg-white border-t border-[#E8D5BE] px-4 sm:px-5 py-3.5 space-y-2.5 shrink-0">
          <div className="flex items-center justify-between text-sm font-extrabold tabular-nums">
            <span className="text-slate-600">
              {orderType === 'charity' ? 'עלות משוערת:' : 'סה״כ לתשלום:'}
            </span>
            <span className="text-xl text-[#C85A17]">
              {orderType === 'charity' ? formatILS(totals.cost) : formatILS(totals.amount)}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
            <button
              type="button"
              disabled={saving || totals.units === 0}
              onClick={() => void submitOrder(true)}
              className="sm:col-span-8 min-h-[46px] px-4 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-50 text-white font-extrabold text-sm flex items-center justify-center gap-2 transition-colors"
            >
              <span>{saving ? 'שומר...' : 'שמור ועבור להזמנה הבאה'}</span>
              <ArrowLeft className="w-4 h-4 shrink-0" />
            </button>
            <button
              type="button"
              disabled={saving || totals.units === 0}
              onClick={() => void submitOrder(false)}
              className="sm:col-span-4 min-h-[46px] px-4 rounded-xl bg-[#2B1B12] hover:bg-[#3e291d] disabled:opacity-50 text-amber-50 font-extrabold text-xs transition-colors"
            >
              שמור וסיים
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
