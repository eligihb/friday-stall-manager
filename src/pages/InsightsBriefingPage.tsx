import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  CheckSquare,
  ClipboardCheck,
  MessageCircle,
  Sparkles,
  Square,
  TrendingUp,
  Users,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatFridayLabel, formatHebrewDate, formatILS } from '../lib/format';
import { computeOrderCostAndPreorder } from '../lib/pricing';
import { buildWhatsAppShareUrl } from '../lib/whatsappFormat';
import { scheduleCloudPush } from '../lib/supabaseSync';
import { useFriday } from '../context/FridayContext';
import { FridaySelector } from '../components/FridaySelector';
import type { AdminProduct, BusinessSettings, Order, User } from '../types';

const REMINDERS_SENT_KEY = 'fsm_weekly_reminders_sent_v1';
const CHECKLIST_KEY = 'fsm_friday_checklist_v1';

const OPENING_STEPS = [
  { id: 'open-cash', label: 'ספירת קופת פתיחה ופאוץ׳ מטבעות' },
  { id: 'open-bakery', label: 'קבלת סחורה מהמאפייה ובדיקת כמויות מול ההזמנה' },
  { id: 'open-pack-preorders', label: 'אריזת הזמנות מוקדמות וסימון שמות' },
  { id: 'open-pack-subsidized', label: 'אריזת מארזים מסובסדים (כולל + משפחות)' },
  { id: 'open-setup', label: 'סידור דוכן, שקיות ושילוט מחירים' },
];

const CLOSING_STEPS = [
  { id: 'close-cash', label: 'ספירת מזומן סגירה (שטרות + מטבעות)' },
  { id: 'close-digital', label: 'רישום תקבולים דיגיטליים (ביט, פייבוקס, העברה)' },
  { id: 'close-waste', label: 'תיעוד שאריות / פחת וסחורה לשבוע הבא' },
  { id: 'close-debts', label: 'וידוא שכל ההזמנות שנמסרו מסומנות כ"נמסר" ושולמו' },
  { id: 'close-sync', label: 'וידוא סנכרון מלא לענן לפני יציאה' },
];

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function loadRecord<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function InsightsBriefingPage() {
  const { fridayDate, setFridayDate, refreshTick } = useFriday();
  const [orders, setOrders] = useState<Order[]>([]);
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [settings, setSettings] = useState<BusinessSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [remindersMap, setRemindersMap] = useState<Record<string, Record<number, boolean>>>(() =>
    loadRecord(REMINDERS_SENT_KEY, {})
  );
  const [checklistMap, setChecklistMap] = useState<Record<string, Record<string, boolean>>>(() =>
    loadRecord(CHECKLIST_KEY, {})
  );

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [oRes, pRes, uRes, sRes] = await Promise.all([
        apiFetch<{ orders: Order[] }>('/api/orders'),
        apiFetch<{ products: AdminProduct[] }>('/api/products'),
        apiFetch<{ users: User[] }>('/api/users'),
        apiFetch<{ settings: BusinessSettings }>('/api/settings').catch(() => ({ settings: null })),
      ]);
      setOrders(oRes.orders || []);
      setProducts((pRes.products || []).filter((p) => p.is_active));
      setUsers((uRes.users || []).filter((u) => u.role !== 'admin' && u.role !== 'staff'));
      setSettings(sRes.settings);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת נתוני התדריך');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData, refreshTick]);

  // === 1. תדריך יום חמישי: השוואה מול ממוצע 4 שבועות אחרונים + צפי הכנסות, עלות ורווח נקי ===
  const briefing = useMemo(() => {
    const validOrders = orders.filter(
      (o) => o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
    );
    const currentOrders = validOrders.filter((o) => o.friday_date === fridayDate);
    const pastFridays = Array.from(
      new Set(validOrders.filter((o) => o.friday_date < fridayDate).map((o) => o.friday_date))
    )
      .sort((a, b) => b.localeCompare(a))
      .slice(0, 4);

    const qtyByProdCurrent = new Map<number, number>();
    for (const o of currentOrders) {
      for (const it of o.items || []) {
        qtyByProdCurrent.set(it.product_id, (qtyByProdCurrent.get(it.product_id) || 0) + it.quantity);
      }
    }

    const qtyByProdPast = new Map<number, number>();
    for (const o of validOrders) {
      if (!pastFridays.includes(o.friday_date)) continue;
      for (const it of o.items || []) {
        qtyByProdPast.set(it.product_id, (qtyByProdPast.get(it.product_id) || 0) + it.quantity);
      }
    }

    const weeksDivisor = Math.max(1, pastFridays.length);
    const productRows = products
      .map((p) => {
        const currentQty = qtyByProdCurrent.get(p.id) || 0;
        const avg4Qty = round2((qtyByProdPast.get(p.id) || 0) / weeksDivisor);
        return {
          product: p,
          currentQty,
          avg4Qty,
          diff: round2(currentQty - avg4Qty),
        };
      })
      .filter((r) => r.currentQty > 0 || r.avg4Qty > 0);

    let expectedRevenue = 0;
    let expectedCost = 0;
    for (const o of currentOrders) {
      const dual = computeOrderCostAndPreorder(o.items || [], products);
      expectedCost += dual.costTotal;
      expectedRevenue += o.order_type === 'charity' ? dual.costTotal : Number(o.total_amount) || 0;
    }

    return {
      pastFridaysCount: pastFridays.length,
      ordersCount: currentOrders.length,
      productRows,
      expectedRevenue: round2(expectedRevenue),
      expectedCost: round2(expectedCost),
      expectedNetProfit: round2(expectedRevenue - expectedCost),
    };
  }, [orders, products, fridayDate]);

  // === 2. תדירות לקוחות ותזכורות ===
  const customerInsights = useMemo(() => {
    const validOrders = orders.filter(
      (o) =>
        o.user_id &&
        o.order_type !== 'charity' &&
        o.status !== 'cancelled' &&
        o.status !== 'deleted_by_vendor'
    );
    const byUser = new Map<number, string[]>();
    for (const o of validOrders) {
      if (!o.user_id) continue;
      const arr = byUser.get(o.user_id) || [];
      arr.push(o.friday_date);
      byUser.set(o.user_id, arr);
    }

    const rows = users
      .map((u) => {
        const dates = Array.from(new Set(byUser.get(u.id) || [])).sort((a, b) => b.localeCompare(a));
        const totalOrders = dates.length;
        const lastDate = dates[0] || '';
        const orderedThisWeek = dates.includes(fridayDate);
        let avgDaysBetween = 0;
        if (dates.length >= 2) {
          const newest = Date.parse(`${dates[0]}T12:00:00`);
          const oldest = Date.parse(`${dates[dates.length - 1]}T12:00:00`);
          if (Number.isFinite(newest) && Number.isFinite(oldest) && newest > oldest) {
            avgDaysBetween = Math.round((newest - oldest) / (1000 * 60 * 60 * 24) / (dates.length - 1));
          }
        }
        const frequencyLabel =
          totalOrders < 2
            ? totalOrders === 1
              ? 'הזמנה אחת'
              : 'ללא הזמנות'
            : avgDaysBetween <= 9
            ? 'כל שבוע'
            : avgDaysBetween <= 17
            ? 'כל שבועיים'
            : `כל ~${Math.max(1, Math.round(avgDaysBetween / 7))} שבועות`;

        return {
          user: u,
          totalOrders,
          lastDate,
          orderedThisWeek,
          frequencyLabel,
          isRegular: totalOrders >= 2 || u.customer_type === 'regular' || u.customer_type === 'vip_regular',
        };
      })
      .filter((r) => r.totalOrders > 0)
      .sort((a, b) => b.totalOrders - a.totalOrders || b.lastDate.localeCompare(a.lastDate));

    const missingRegulars = rows.filter((r) => r.isRegular && !r.orderedThisWeek);
    return { rows, missingRegulars };
  }, [orders, users, fridayDate]);

  const sentThisWeek = remindersMap[fridayDate] || {};
  const toggleReminderSent = (userId: number, forceVal?: boolean) => {
    setRemindersMap((prev) => {
      const cur = prev[fridayDate] || {};
      const nextVal = forceVal !== undefined ? forceVal : !cur[userId];
      const next = { ...prev, [fridayDate]: { ...cur, [userId]: nextVal } };
      try {
        localStorage.setItem(REMINDERS_SENT_KEY, JSON.stringify(next));
        scheduleCloudPush();
      } catch {
        // ignore
      }
      return next;
    });
  };

  // === 3. צ'ק-ליסט שישי ===
  const weekChecklist = checklistMap[fridayDate] || {};
  const toggleCheck = (stepId: string) => {
    setChecklistMap((prev) => {
      const cur = prev[fridayDate] || {};
      const next = { ...prev, [fridayDate]: { ...cur, [stepId]: !cur[stepId] } };
      try {
        localStorage.setItem(CHECKLIST_KEY, JSON.stringify(next));
        scheduleCloudPush();
      } catch {
        // ignore
      }
      return next;
    });
  };

  const totalChecks = OPENING_STEPS.length + CLOSING_STEPS.length;
  const doneChecks = [...OPENING_STEPS, ...CLOSING_STEPS].filter((s) => weekChecklist[s.id]).length;

  return (
    <div className="space-y-5">
      {/* כותרת */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="font-serif text-2xl sm:text-3xl font-bold text-slateink-800 flex items-center gap-2">
            <Sparkles className="w-6 h-6 text-[#C85A17]" />
            <span>תובנות ותדריך</span>
          </h2>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            תדריך יום חמישי, תזכורות לקבועים וצ׳ק-ליסט שישי מבוססי נתוני אמת.
          </p>
        </div>
        <FridaySelector value={fridayDate} onChange={setFridayDate} label="שישי:" />
      </div>

      {error && (
        <div className="px-4 py-3 rounded-2xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
          {error}
        </div>
      )}

      {loading ? (
        <div className="bg-white rounded-3xl border border-[#E8D5BE] p-10 text-center text-xs text-slate-400">
          טוען נתוני אמת...
        </div>
      ) : (
        <>
          {/* === אזור 1: תדריך יום חמישי === */}
          <div className="bg-white rounded-3xl border border-[#E8D5BE] shadow-soft overflow-hidden">
            <div className="px-5 py-4 border-b border-[#F1E6D8] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <TrendingUp className="w-5 h-5 text-[#C85A17]" />
                <div>
                  <h3 className="font-extrabold text-base text-slate-900">
                    תדריך יום חמישי — {formatFridayLabel(fridayDate)}
                  </h3>
                  <p className="text-xs text-slate-500">
                    השוואה מול ממוצע {briefing.pastFridaysCount || 0} ימי שישי אחרונים ({briefing.ordersCount} הזמנות פעילות)
                  </p>
                </div>
              </div>
            </div>

            <div className="p-4 space-y-4">
              {/* צפי הכנסות, עלות ורווח נקי */}
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 tabular-nums">
                <div className="p-3.5 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE]">
                  <div className="text-xs font-bold text-slate-500">צפי הכנסות</div>
                  <div className="text-xl font-extrabold text-slate-900 mt-0.5">
                    {formatILS(briefing.expectedRevenue)}
                  </div>
                </div>
                <div className="p-3.5 rounded-2xl bg-white border border-[#E8D5BE]">
                  <div className="text-xs font-bold text-slate-500">עלות סחורה משוערת</div>
                  <div className="text-xl font-extrabold text-slate-800 mt-0.5">
                    {formatILS(briefing.expectedCost)}
                  </div>
                </div>
                <div className="p-3.5 rounded-2xl bg-emerald-50/70 border border-emerald-200">
                  <div className="text-xs font-bold text-emerald-900">צפי רווח נקי (מהזמנות)</div>
                  <div className="text-xl font-extrabold text-emerald-700 mt-0.5">
                    {formatILS(briefing.expectedNetProfit)}
                  </div>
                </div>
              </div>

              {/* טבלת השוואת מוצרים מול ממוצע 4 שבועות */}
              {briefing.productRows.length === 0 ? (
                <div className="text-center py-6 text-xs text-slate-400">
                  אין עדיין נתוני הזמנות להשוואה בתאריך זה.
                </div>
              ) : (
                <div className="overflow-x-auto rounded-2xl border border-[#E8D5BE]">
                  <table className="w-full text-xs">
                    <thead className="bg-[#FAF6F0] text-slate-600 font-extrabold border-b border-[#E8D5BE]">
                      <tr>
                        <th className="py-2.5 px-3 text-right">מוצר</th>
                        <th className="py-2.5 px-3 text-center">מוזמן השבוע</th>
                        <th className="py-2.5 px-3 text-center">ממוצע 4 שבועות</th>
                        <th className="py-2.5 px-3 text-center">פער</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F3E9DC] tabular-nums">
                      {briefing.productRows.map((r) => (
                        <tr key={r.product.id} className="hover:bg-[#FDFBF7]">
                          <td className="py-2.5 px-3 font-bold text-slate-900">{r.product.name}</td>
                          <td className="py-2.5 px-3 text-center font-extrabold text-slate-900">
                            {r.currentQty}
                          </td>
                          <td className="py-2.5 px-3 text-center text-slate-600">{r.avg4Qty}</td>
                          <td className="py-2.5 px-3 text-center font-extrabold">
                            <span
                              className={
                                r.diff > 0
                                  ? 'text-emerald-700'
                                  : r.diff < 0
                                  ? 'text-amber-700'
                                  : 'text-slate-400'
                              }
                            >
                              {r.diff > 0 ? `+${r.diff}` : r.diff}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>

          {/* === אזור 2: תדירות לקוחות ותזכורות === */}
          <div className="bg-white rounded-3xl border border-[#E8D5BE] shadow-soft overflow-hidden">
            <div className="px-5 py-4 border-b border-[#F1E6D8] flex items-center gap-2">
              <Users className="w-5 h-5 text-[#C85A17]" />
              <div>
                <h3 className="font-extrabold text-base text-slate-900">
                  תדירות לקוחות ותזכורות ({customerInsights.missingRegulars.length} קבועים טרם הזמינו השבוע)
                </h3>
                <p className="text-xs text-slate-500">
                  שליחת תזכורת וואטסאפ בלחיצה + סימון &quot;נשלח השבוע&quot;
                </p>
              </div>
            </div>

            <div className="p-4 space-y-4">
              {/* קבועים שעוד לא הזמינו השבוע */}
              {customerInsights.missingRegulars.length === 0 ? (
                <div className="p-4 rounded-2xl bg-emerald-50/70 border border-emerald-200 text-xs font-bold text-emerald-900 text-center">
                  ✓ כל הלקוחות הקבועים כבר הזמינו לשבוע זה!
                </div>
              ) : (
                <div className="rounded-2xl border border-[#E8D5BE] divide-y divide-[#F3E9DC]">
                  {customerInsights.missingRegulars.map((row) => {
                    const isSent = Boolean(sentThisWeek[row.user.id]);
                    const msg = `שלום ${row.user.name} 😊\nנפתחו ההזמנות ל${formatFridayLabel(fridayDate)} ב${settings?.business_name || 'דוכן שישי תימני'}.\nנשמח לשמור לך את ההזמנה הקבועה!`;
                    const waUrl = buildWhatsAppShareUrl(msg, row.user.phone || '');
                    return (
                      <div
                        key={row.user.id}
                        className="px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-extrabold text-slate-900">{row.user.name}</div>
                          <div className="text-[11px] text-slate-500 tabular-nums">
                            {row.totalOrders} הזמנות · {row.frequencyLabel} · הזמנה אחרונה:{' '}
                            {row.lastDate ? formatHebrewDate(row.lastDate) : '—'}
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {row.user.phone && (
                            <a
                              href={waUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              onClick={() => toggleReminderSent(row.user.id, true)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#25D366]/15 border border-[#25D366]/40 text-emerald-900 font-extrabold"
                            >
                              <MessageCircle className="w-3.5 h-3.5 text-[#128C7E]" />
                              <span>תזכורת וואטסאפ</span>
                            </a>
                          )}
                          <button
                            type="button"
                            onClick={() => toggleReminderSent(row.user.id)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border font-extrabold ${
                              isSent
                                ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                                : 'bg-white border-[#E8D5BE] text-slate-600'
                            }`}
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>{isSent ? 'נשלח השבוע' : 'סמן כנשלח'}</span>
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* טבלת תדירות לקוחות מובילים */}
              <div className="overflow-x-auto rounded-2xl border border-[#E8D5BE]">
                <table className="w-full text-xs">
                  <thead className="bg-[#FAF6F0] text-slate-600 font-extrabold border-b border-[#E8D5BE]">
                    <tr>
                      <th className="py-2 px-3 text-right">לקוח</th>
                      <th className="py-2 px-3 text-center">סה״כ הזמנות</th>
                      <th className="py-2 px-3 text-center">תדירות</th>
                      <th className="py-2 px-3 text-center">תאריך אחרון</th>
                      <th className="py-2 px-3 text-center">השבוע</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F3E9DC] tabular-nums">
                    {customerInsights.rows.slice(0, 15).map((r) => (
                      <tr key={r.user.id}>
                        <td className="py-2 px-3 font-bold text-slate-900">{r.user.name}</td>
                        <td className="py-2 px-3 text-center font-extrabold">{r.totalOrders}</td>
                        <td className="py-2 px-3 text-center text-slate-600">{r.frequencyLabel}</td>
                        <td className="py-2 px-3 text-center text-slate-500">
                          {r.lastDate ? formatHebrewDate(r.lastDate) : '—'}
                        </td>
                        <td className="py-2 px-3 text-center font-bold">
                          {r.orderedThisWeek ? (
                            <span className="text-emerald-700">הזמין ✓</span>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* === אזור 3: צ'ק-ליסט שישי (נשמר לפי תאריך השישי) === */}
          <div className="bg-white rounded-3xl border border-[#E8D5BE] shadow-soft overflow-hidden">
            <div className="px-5 py-4 border-b border-[#F1E6D8] flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ClipboardCheck className="w-5 h-5 text-[#C85A17]" />
                <div>
                  <h3 className="font-extrabold text-base text-slate-900">
                    צ׳ק-ליסט שישי — {formatFridayLabel(fridayDate)}
                  </h3>
                  <p className="text-xs text-slate-500">נשמר אוטומטית לפי תאריך השישי</p>
                </div>
              </div>
              <span className="px-3 py-1 rounded-full bg-[#FAF6F0] border border-[#E8D5BE] text-xs font-extrabold text-slate-800 tabular-nums">
                {doneChecks} / {totalChecks} הושלמו
              </span>
            </div>

            <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <div className="text-xs font-extrabold text-slate-700">שלבי פתיחה</div>
                <div className="rounded-2xl border border-[#E8D5BE] divide-y divide-[#F3E9DC]">
                  {OPENING_STEPS.map((st) => {
                    const checked = Boolean(weekChecklist[st.id]);
                    return (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => toggleCheck(st.id)}
                        className="w-full px-3.5 py-2.5 text-right flex items-center gap-2.5 hover:bg-[#FDFBF7] text-xs font-bold"
                      >
                        {checked ? (
                          <CheckSquare className="w-4 h-4 text-emerald-600 shrink-0" />
                        ) : (
                          <Square className="w-4 h-4 text-slate-300 shrink-0" />
                        )}
                        <span className={checked ? 'line-through text-slate-400' : 'text-slate-800'}>
                          {st.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-extrabold text-slate-700">שלבי סגירה</div>
                <div className="rounded-2xl border border-[#E8D5BE] divide-y divide-[#F3E9DC]">
                  {CLOSING_STEPS.map((st) => {
                    const checked = Boolean(weekChecklist[st.id]);
                    return (
                      <button
                        key={st.id}
                        type="button"
                        onClick={() => toggleCheck(st.id)}
                        className="w-full px-3.5 py-2.5 text-right flex items-center gap-2.5 hover:bg-[#FDFBF7] text-xs font-bold"
                      >
                        {checked ? (
                          <CheckSquare className="w-4 h-4 text-emerald-600 shrink-0" />
                        ) : (
                          <Square className="w-4 h-4 text-slate-300 shrink-0" />
                        )}
                        <span className={checked ? 'line-through text-slate-400' : 'text-slate-800'}>
                          {st.label}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
