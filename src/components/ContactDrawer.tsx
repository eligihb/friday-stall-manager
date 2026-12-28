import React, { useEffect, useState } from 'react';
import { CheckCircle2, XCircle, History, Save, UserPlus, Tag } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatFridayLabel, formatILS, ROLE_LABELS } from '../lib/format';
import { useContactDrawer } from '../context/ContactDrawerContext';
import { useFriday } from '../context/FridayContext';
import { BottomSheet } from './BottomSheet';
import { AdvanceOpeningCreditModal } from './LedgerCreditRefundModals';
import {
  CUSTOMER_TYPE_LABELS,
  CUSTOMER_TYPE_ORDER,
  deriveCustomerType,
} from '../lib/customerTypes';
import type { AdminProduct, CustomerType, Order, User, UserRole } from '../types';

const ACTIVE_STORAGE_KEY = 'fsm_user_active_map';

function loadActiveMap(): Record<number, boolean> {
  try {
    const raw = localStorage.getItem(ACTIVE_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveActiveMap(map: Record<number, boolean>) {
  try {
    localStorage.setItem(ACTIVE_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore
  }
}

export function ContactDrawer() {
  const { drawerState, closeDrawer } = useContactDrawer();
  const { triggerRefresh } = useFriday();

  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [advanceModalOpen, setAdvanceModalOpen] = useState(false);
  const [error, setError] = useState('');
  const [savedMsg, setSavedMsg] = useState('');
  const [userOrders, setUserOrders] = useState<Order[]>([]);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [showCustomPrices, setShowCustomPrices] = useState(false);

  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [role, setRole] = useState<UserRole>('customer');
  const [customerType, setCustomerType] = useState<'' | CustomerType>('');
  const [activeOrderCount, setActiveOrderCount] = useState(0);
  const [isActive, setIsActive] = useState(true);
  const [discountPercent, setDiscountPercent] = useState('0');
  const [fixedDiscount, setFixedDiscount] = useState('0');
  const [discountNote, setDiscountNote] = useState('');
  const [customPrices, setCustomPrices] = useState<Record<number, string>>({});
  const [notes, setNotes] = useState('');

  useEffect(() => {
    if (!drawerState.open) return;
    setError('');
    setSavedMsg('');
    if (drawerState.mode === 'create') {
      setCurrentUser(null);
      setUserOrders([]);
      setName('');
      setPhone('');
      setRole(drawerState.defaultRole);
      setCustomerType('');
      setActiveOrderCount(0);
      setIsActive(true);
      setDiscountPercent('0');
      setFixedDiscount('0');
      setDiscountNote('');
      setCustomPrices({});
      setShowCustomPrices(false);
      setNotes('');
      apiFetch<{ products: AdminProduct[] }>('/api/products')
        .then((res) => setProducts((res.products || []).filter((p) => p.is_active)))
        .catch(() => {});
      return;
    }

    if (drawerState.userId) {
      let active = true;
      setLoading(true);
      Promise.all([
        apiFetch<{ users: User[] }>('/api/users'),
        apiFetch<{ orders: Order[] }>('/api/orders'),
        apiFetch<{ products: AdminProduct[] }>('/api/products').catch(() => ({ products: [] as AdminProduct[] })),
      ])
        .then(([uRes, oRes, pRes]) => {
          if (!active) return;
          setProducts((pRes.products || []).filter((p) => p.is_active));
          const found = uRes.users.find((u) => u.id === drawerState.userId) || null;
          setCurrentUser(found);
          if (found) {
            const activeMap = loadActiveMap();
            setName(found.name);
            setPhone(found.phone || '');
            setRole(found.role);
            setCustomerType((found.customer_type || '') as '' | CustomerType);
            setActiveOrderCount(
              oRes.orders.filter(
                (o) =>
                  o.user_id === found.id &&
                  o.status !== 'cancelled' &&
                  o.status !== 'deleted_by_vendor'
              ).length
            );
            setIsActive(
              activeMap[found.id] !== undefined ? activeMap[found.id] : found.is_active !== false
            );
            setDiscountPercent(String(found.discount_percent ?? 0));
            setFixedDiscount(String(found.fixed_discount ?? 0));
            setDiscountNote(found.discount_note || '');
            const cp: Record<number, string> = {};
            if (found.custom_prices) {
              for (const [k, v] of Object.entries(found.custom_prices)) {
                cp[Number(k)] = String(v);
              }
            }
            setCustomPrices(cp);
            setShowCustomPrices(Object.keys(cp).length > 0);
            setNotes(found.notes || '');
            setUserOrders(
              oRes.orders
                .filter((o) => o.user_id === found.id)
                .sort((a, b) => b.id - a.id)
                .slice(0, 6)
            );
          }
        })
        .catch((err) => {
          if (active) setError(err instanceof Error ? err.message : 'שגיאה בטעינת פרטי איש הקשר');
        })
        .finally(() => {
          if (active) setLoading(false);
        });
      return () => {
        active = false;
      };
    }
  }, [drawerState]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    setError('');
    try {
      const disc = Math.max(0, Math.min(100, Number(discountPercent) || 0));
      const fixedDisc = Math.max(0, Number(fixedDiscount) || 0);
      const parsedCustomPrices: Record<number, number> = {};
      for (const [pid, val] of Object.entries(customPrices)) {
        if (val.trim() !== '' && !Number.isNaN(Number(val)) && Number(val) >= 0) {
          parsedCustomPrices[Number(pid)] = Number(val);
        }
      }
      if (drawerState.mode === 'edit' && currentUser) {
        await apiFetch(`/api/users/${currentUser.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            name: name.trim(),
            phone: phone.trim(),
            role,
            customer_type: customerType || null,
            balance: currentUser.balance,
            notes: notes.trim(),
            discount_percent: disc,
            fixed_discount: fixedDisc,
            discount_note: discountNote.trim(),
            custom_prices: parsedCustomPrices,
            is_active: isActive,
          }),
        });
        const map = loadActiveMap();
        map[currentUser.id] = isActive;
        saveActiveMap(map);
        setSavedMsg('הפרטים עודכנו בהצלחה ✓');
      } else {
        const res = await apiFetch<{ id: number }>('/api/users', {
          method: 'POST',
          body: JSON.stringify({
            name: name.trim(),
            phone: phone.trim(),
            role,
            customer_type: customerType || null,
            balance: 0,
            notes: notes.trim(),
            discount_percent: disc,
            fixed_discount: fixedDisc,
            discount_note: discountNote.trim(),
            custom_prices: parsedCustomPrices,
          }),
        });
        if (res?.id) {
          const map = loadActiveMap();
          map[res.id] = isActive;
          saveActiveMap(map);
        }
        setSavedMsg('נוסף בהצלחה ✓');
      }
      triggerRefresh();
      setTimeout(() => {
        closeDrawer();
      }, 450);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת הפרטים');
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet
      open={drawerState.open}
      onClose={closeDrawer}
      title={
        drawerState.mode === 'edit'
          ? currentUser
            ? `כרטיס ${ROLE_LABELS[currentUser.role]} — ${currentUser.name}`
            : 'עריכת איש קשר'
          : 'הוסף לקוח / ספק חדש'
      }
      subtitle={
        drawerState.mode === 'edit' && currentUser
          ? `יתרה נוכחית: ${formatILS(currentUser.balance)}`
          : 'הוספה מהירה מכל מסך במערכת'
      }
      maxWidthClass="md:max-w-md"
    >
      {loading ? (
        <div className="py-10 text-center text-sm text-slate-400">טוען פרטים...</div>
      ) : (
        <form onSubmit={handleSave} className="space-y-4">
          {savedMsg && (
            <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-bold">
              {savedMsg}
            </div>
          )}
          {drawerState.mode === 'edit' && currentUser && (
            <button
              type="button"
              onClick={() => setAdvanceModalOpen(true)}
              className="w-full py-2 px-3 rounded-xl bg-purple-50 hover:bg-purple-100 border border-purple-200 text-purple-900 text-xs font-extrabold"
            >
              + מקדמה / יתרת פתיחה בזכות בכרטסת
            </button>
          )}
          {error && (
            <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
              {error}
            </div>
          )}

          {/* סוג + סטטוס פעיל/לא פעיל */}
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex bg-[#FAF6F0] p-1 rounded-xl border border-[#E8D5BE]">
              {(
                [
                  ['customer', 'לקוח'],
                  ['supplier', 'ספק'],
                ] as const
              ).map(([rVal, lbl]) => (
                <button
                  key={rVal}
                  type="button"
                  onClick={() => setRole(rVal)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition-colors ${
                    role === rVal ? 'bg-[#C85A17] text-white' : 'text-slate-600'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => setIsActive((v) => !v)}
              className={`inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-extrabold border ${
                isActive
                  ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                  : 'bg-slate-100 border-slate-300 text-slate-600'
              }`}
            >
              {isActive ? <CheckCircle2 className="w-3.5 h-3.5" /> : <XCircle className="w-3.5 h-3.5" />}
              <span>{isActive ? 'פעיל' : 'לא פעיל'}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">שם מלא *</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="שם פרטי ומשפחה"
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-bold"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">טלפון</label>
              <input
                type="tel"
                inputMode="tel"
                dir="ltr"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="050-0000000"
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm tabular-nums"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">סוג לקוח</label>
            <select
              value={customerType}
              onChange={(e) => setCustomerType(e.target.value as '' | CustomerType)}
              className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-semibold"
            >
              <option value="">
                {currentUser
                  ? `אוטומטי (${CUSTOMER_TYPE_LABELS[deriveCustomerType(currentUser, activeOrderCount)]})`
                  : 'אוטומטי (קבוע מהזמנה 2)'}
              </option>
              {CUSTOMER_TYPE_ORDER.map((ct) => (
                <option key={ct} value={ct}>
                  {CUSTOMER_TYPE_LABELS[ct]}
                </option>
              ))}
            </select>
          </div>

          {/* שכבת הנחת מנהל / סבסוד קבוע (נשמר בכרטיס הלקוח בלבד) */}
          <div className="p-3 rounded-2xl bg-amber-50/70 border border-amber-200 space-y-2.5">
            <div>
              <div className="text-xs font-extrabold text-amber-950">
                הנחת מנהל / סבסוד קבוע (אישי בלבד)
              </div>
              <div className="text-[11px] text-amber-800">
                אינו משנה את המחירון הכללי — מוחל אוטומטית בהזמנות של לקוח זה בלבד.
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-xs font-bold text-amber-950 mb-1">הנחה באחוזים (%)</label>
                <input
                  type="number"
                  min="0"
                  max="100"
                  step="0.5"
                  dir="ltr"
                  value={discountPercent}
                  onChange={(e) => setDiscountPercent(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-amber-300 bg-white text-left text-sm font-bold tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-amber-950 mb-1">הנחה בסכום קבוע (₪)</label>
                <input
                  type="number"
                  min="0"
                  step="0.5"
                  dir="ltr"
                  value={fixedDiscount}
                  onChange={(e) => setFixedDiscount(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-amber-300 bg-white text-left text-sm font-bold tabular-nums"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-bold text-amber-950 mb-1">הערת הנחה / סבסוד קבוע</label>
              <input
                type="text"
                value={discountNote}
                onChange={(e) => setDiscountNote(e.target.value)}
                placeholder="למשל: סבסוד קבוע / הנחת חבר"
                className="w-full px-3 py-1.5 rounded-xl border border-amber-300 bg-white text-xs font-semibold"
              />
            </div>

            {products.length > 0 && (
              <div className="border border-amber-200 rounded-xl overflow-hidden bg-white">
                <button
                  type="button"
                  onClick={() => setShowCustomPrices((v) => !v)}
                  className="w-full px-3 py-2 bg-amber-50/80 flex items-center justify-between text-xs font-bold text-amber-950"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <Tag className="w-3.5 h-3.5 text-[#C85A17]" />
                    <span>מחיר אישי למוצר בודד</span>
                  </span>
                  <span>{showCustomPrices ? 'הסתר' : 'פתח'}</span>
                </button>
                {showCustomPrices && (
                  <div className="p-2 max-h-40 overflow-y-auto divide-y divide-[#F3E9DC]">
                    {products.map((p) => (
                      <div key={p.id} className="py-1.5 flex items-center justify-between gap-2 text-xs">
                        <span className="font-semibold text-slate-800 truncate">{p.name}</span>
                        <input
                          type="number"
                          min="0"
                          step="any"
                          dir="ltr"
                          placeholder={String(role === 'supplier' ? p.supplier_price : p.preorder_price)}
                          value={customPrices[p.id] ?? ''}
                          onChange={(e) =>
                            setCustomPrices((prev) => ({ ...prev, [p.id]: e.target.value }))
                          }
                          className="w-20 px-2 py-1 rounded-lg border border-[#E8D5BE] text-left tabular-nums font-bold"
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">הערות כלליות</label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="הערות / העדפות / כתובת"
              className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm"
            />
          </div>

          {/* היסטוריית הזמנות אחרונות */}
          {drawerState.mode === 'edit' && userOrders.length > 0 && (
            <div className="pt-2 border-t border-[#F3E9DC] space-y-1.5">
              <div className="text-xs font-extrabold text-slate-600 flex items-center gap-1">
                <History className="w-3.5 h-3.5 text-[#C85A17]" />
                <span>הזמנות אחרונות ({userOrders.length})</span>
              </div>
              <div className="space-y-1 max-h-36 overflow-y-auto">
                {userOrders.map((o) => (
                  <div
                    key={o.id}
                    className="flex items-center justify-between text-xs px-2.5 py-1.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE]/70 tabular-nums"
                  >
                    <span>
                      #{o.id} · {formatFridayLabel(o.friday_date)}
                    </span>
                    <span className="font-extrabold text-slate-900">{formatILS(o.total_amount)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <button
            type="submit"
            disabled={saving}
            className="w-full py-2.5 px-4 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-50 text-white font-extrabold text-sm flex items-center justify-center gap-1.5 shadow-sm"
          >
            {drawerState.mode === 'edit' ? <Save className="w-4 h-4" /> : <UserPlus className="w-4 h-4" />}
            <span>{saving ? 'שומר...' : drawerState.mode === 'edit' ? 'שמור שינויים' : 'הוסף לקוח / ספק'}</span>
          </button>
        </form>
      )}
      {currentUser && (
        <AdvanceOpeningCreditModal
          open={advanceModalOpen}
          userId={currentUser.id}
          userName={currentUser.name}
          onClose={() => setAdvanceModalOpen(false)}
          onSaved={() => {
            setSavedMsg('המקדמה / יתרת הפתיחה נשמרה בכרטסת ✓');
            triggerRefresh();
          }}
        />
      )}
    </BottomSheet>
  );
}
