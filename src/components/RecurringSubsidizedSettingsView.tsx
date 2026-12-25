import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Plus,
  Minus,
  Edit3,
  Trash2,
  RefreshCw,
  Save,
  Lock,
  CheckCircle2,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatFridayLabel, formatILS, getActiveWeekRange } from '../lib/format';
import {
  computeSubsidySettlement,
  loadRecurringTemplates,
  loadSubsidyPricingConfig,
  saveRecurringTemplates,
  saveSubsidyPricingConfig,
  type RecurringGroupType,
  type RecurringSubsidizedTemplate,
  type SubsidyCalcMode,
  type SubsidyPricingConfig,
} from '../lib/subsidizedRecurring';
import { matchProductFromText } from '../lib/freeTextSubsidizedParser';
import { pushLocalStateToCloud } from '../lib/supabaseSync';
import { useAuth } from '../context/AuthContext';
import { useFriday } from '../context/FridayContext';
import { BottomSheet } from './BottomSheet';
import type { AdminProduct, Order, SubsidizedOverviewResponse } from '../types';

export function RecurringSubsidizedSettingsView() {
  const { user: currentUser } = useAuth();
  const isSuperAdmin = currentUser?.role === 'admin';
  const { fridayDate, triggerRefresh } = useFriday();

  const [templates, setTemplates] = useState<RecurringSubsidizedTemplate[]>(() =>
    loadRecurringTemplates()
  );
  const [pricingCfg, setPricingCfg] = useState<SubsidyPricingConfig>(() =>
    loadSubsidyPricingConfig()
  );
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [allSubsidizedOrders, setAllSubsidizedOrders] = useState<Order[]>([]);
  const [overview, setOverview] = useState<SubsidizedOverviewResponse | null>(null);
  const [summaryScope, setSummaryScope] = useState<'week' | 'month'>('week');
  const [groupFilter, setGroupFilter] = useState<'all' | RecurringGroupType>('all');

  const [loading, setLoading] = useState(true);
  const [savingPricing, setSavingPricing] = useState(false);
  const [seedingWeek, setSeedingWeek] = useState(false);
  /** כמה ימי שישי קדימה לחדש (1 = השבוע הפעיל בלבד) */
  const [weeksAhead, setWeeksAhead] = useState<number>(1);
  const [toast, setToast] = useState('');
  const [error, setError] = useState('');

  // חלונית הוספה / עריכה של רשומה קבועה
  const [editModalOpen, setEditModalOpen] = useState(false);
  const [editingTpl, setEditingTpl] = useState<RecurringSubsidizedTemplate | null>(null);
  const [formName, setFormName] = useState('');
  const [formGroup, setFormGroup] = useState<RecurringGroupType>('kollel');
  const [formPayer, setFormPayer] = useState('יאיר שרפי');
  const [formActive, setFormActive] = useState(true);
  const [formQtyByProdId, setFormQtyByProdId] = useState<Record<number, number>>({});
  const [savingTpl, setSavingTpl] = useState(false);

  // אישור מחיקה ללא window.confirm
  const [deleteTarget, setDeleteTarget] = useState<RecurringSubsidizedTemplate | null>(null);
  const [deletingTpl, setDeletingTpl] = useState(false);

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 3200);
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [prodRes, ordRes, subRes] = await Promise.all([
        apiFetch<{ products: AdminProduct[] }>('/api/products'),
        apiFetch<{ orders: Order[] }>('/api/orders?order_type=charity'),
        apiFetch<SubsidizedOverviewResponse>('/api/subsidized').catch(() => null),
      ]);
      setProducts(prodRes.products.filter((p) => p.is_active));
      setAllSubsidizedOrders(ordRes.orders || []);
      setOverview(subRes);
      setTemplates(loadRecurringTemplates());
      setPricingCfg(loadSubsidyPricingConfig());
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת הזמנות קבועות');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeFriday = fridayDate || getActiveWeekRange().fridayDate;
  const currentMonthPrefix = activeFriday.slice(0, 7);

  const weekOrders = useMemo(
    () =>
      allSubsidizedOrders.filter(
        (o) =>
          o.friday_date === activeFriday &&
          o.status !== 'cancelled' &&
          o.status !== 'deleted_by_vendor'
      ),
    [allSubsidizedOrders, activeFriday]
  );

  const monthOrders = useMemo(
    () =>
      allSubsidizedOrders.filter(
        (o) =>
          (o.friday_date || '').startsWith(currentMonthPrefix) &&
          o.status !== 'cancelled' &&
          o.status !== 'deleted_by_vendor'
      ),
    [allSubsidizedOrders, currentMonthPrefix]
  );

  const monthFridaysCount = useMemo(() => {
    const distinct = new Set(monthOrders.map((o) => o.friday_date));
    return Math.max(1, distinct.size);
  }, [monthOrders]);

  const settlement = useMemo(() => {
    const targetOrders = summaryScope === 'week' ? weekOrders : monthOrders;
    const weeks = summaryScope === 'week' ? 1 : monthFridaysCount;
    return computeSubsidySettlement(targetOrders, products, pricingCfg, weeks);
  }, [summaryScope, weekOrders, monthOrders, products, pricingCfg, monthFridaysCount]);

  const filteredTemplates = useMemo(() => {
    if (groupFilter === 'all') return templates;
    return templates.filter((t) => t.group === groupFilter);
  }, [templates, groupFilter]);

  const persistTemplatesToCloud = async (next: RecurringSubsidizedTemplate[], successMsg: string) => {
    const prev = templates;
    setTemplates(next);
    saveRecurringTemplates(next, false);
    const ok = await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
    if (!ok) {
      setTemplates(prev);
      saveRecurringTemplates(prev, false);
      setError('שגיאה בשמירה לענן Supabase — השינוי שוחזר');
      return false;
    }
    notify(successMsg);
    return true;
  };

  const handleToggleActive = async (tpl: RecurringSubsidizedTemplate) => {
    if (!isSuperAdmin) return;
    const next = templates.map((t) =>
      t.id === tpl.id ? { ...t, isActive: !t.isActive } : t
    );
    await persistTemplatesToCloud(
      next,
      `✓ "${tpl.recipientName}" ${!tpl.isActive ? 'הופעל לחידוש אוטומטי' : 'הושהה'}`
    );
  };

  const openAddTemplate = () => {
    setEditingTpl(null);
    setFormName('');
    setFormGroup('kollel');
    setFormPayer(pricingCfg.defaultPayerName || 'יאיר שרפי');
    setFormActive(true);
    setFormQtyByProdId({});
    setEditModalOpen(true);
  };

  const openEditTemplate = (tpl: RecurringSubsidizedTemplate) => {
    setEditingTpl(tpl);
    setFormName(tpl.recipientName);
    setFormGroup(tpl.group || 'kollel');
    setFormPayer(tpl.payerName || pricingCfg.defaultPayerName || 'יאיר שרפי');
    setFormActive(tpl.isActive);
    const qMap: Record<number, number> = {};
    for (const di of tpl.defaultItems || []) {
      const matched = matchProductFromText(di.productName, products);
      if (matched && di.quantity > 0) {
        qMap[matched.id] = (qMap[matched.id] || 0) + di.quantity;
      }
    }
    setFormQtyByProdId(qMap);
    setEditModalOpen(true);
  };

  const handleSaveTemplate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin) return;
    const cleanName = formName.trim();
    if (!cleanName) {
      setError('יש להזין שם מקבל');
      return;
    }
    setSavingTpl(true);
    setError('');
    try {
      const defaultItems = products
        .filter((p) => (formQtyByProdId[p.id] || 0) > 0)
        .map((p) => ({
          productName: p.name,
          quantity: formQtyByProdId[p.id],
        }));

      const nextRecord: RecurringSubsidizedTemplate = {
        id: editingTpl ? editingTpl.id : `rec-${Date.now()}`,
        recipientName: cleanName,
        group: formGroup,
        payerName: formPayer.trim() || 'יאיר שרפי',
        isRecurring: true,
        isActive: formActive,
        billingCycle: 'monthly',
        defaultItems,
      };

      const nextList = editingTpl
        ? templates.map((t) => (t.id === editingTpl.id ? nextRecord : t))
        : [...templates, nextRecord];

      const ok = await persistTemplatesToCloud(
        nextList,
        editingTpl ? `✓ עודכנה תבנית "${cleanName}"` : `✓ נוספה תבנית "${cleanName}"`
      );
      if (ok) {
        setEditModalOpen(false);
      }
    } finally {
      setSavingTpl(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!isSuperAdmin || !deleteTarget) return;
    setDeletingTpl(true);
    try {
      const removedName = deleteTarget.recipientName;
      const next = templates.filter((t) => t.id !== deleteTarget.id);
      const ok = await persistTemplatesToCloud(next, `✓ התבנית "${removedName}" נמחקה`);
      if (ok) setDeleteTarget(null);
    } finally {
      setDeletingTpl(false);
    }
  };

  const handleSavePricingConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin) return;
    setSavingPricing(true);
    setError('');
    try {
      const cleanCfg: SubsidyPricingConfig = {
        ...pricingCfg,
        defaultPayerName: pricingCfg.defaultPayerName.trim() || 'יאיר שרפי',
        ownerOffsetName: pricingCfg.ownerOffsetName.trim() || 'אליה',
        percentOfCost: Math.max(0, Number(pricingCfg.percentOfCost) || 0),
        fixedWeeklyCharge: Math.max(0, Number(pricingCfg.fixedWeeklyCharge) || 0),
      };
      saveSubsidyPricingConfig(cleanCfg, false);
      setPricingCfg(cleanCfg);
      const ok = await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      if (!ok) {
        throw new Error('שגיאה בשמירת תעריף הסבסוד בענן Supabase');
      }
      notify('✓ הגדרות הסבסוד והקיזוז נשמרו בענן');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת הגדרות הסבסוד');
    } finally {
      setSavingPricing(false);
    }
  };

  const handleLoadRecurringForActiveWeek = async () => {
    setSeedingWeek(true);
    setError('');
    try {
      const activeWithItems = templates.filter((t) => t.isActive && t.defaultItems.length > 0);
      if (activeWithItems.length === 0) {
        setError('אין תבניות פעילות עם מוצרים מוגדרים מראש לטעינה');
        return;
      }

      const payerNorm = (pricingCfg.defaultPayerName || 'יאיר שרפי').trim();
      const fridays: string[] = [];
      const base = new Date(`${activeFriday}T12:00:00`);
      for (let w = 0; w < Math.max(1, Math.min(26, weeksAhead)); w += 1) {
        const d = new Date(base);
        d.setDate(base.getDate() + w * 7);
        fridays.push(
          `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
        );
      }

      let addedCount = 0;
      for (const targetFriday of fridays) {
      const fridayOrders = allSubsidizedOrders.filter(
        (o) =>
          o.friday_date === targetFriday &&
          o.status !== 'cancelled' &&
          o.status !== 'deleted_by_vendor'
      );
      const existingIds = new Set(
        fridayOrders
          .map((o) => o.recurring_template_id)
          .filter((id): id is string => Boolean(id))
      );
      const existingNames = new Set(
        fridayOrders.map((o) => o.recipient_name.trim().toLowerCase())
      );
      for (const tpl of activeWithItems) {
        // המשלם המרוכז (יאיר שרפי) אינו מקבל חבילה בעצמו
        if (tpl.recipientName.trim() === payerNorm) continue;
        if (
          existingIds.has(tpl.id) ||
          existingNames.has(tpl.recipientName.trim().toLowerCase())
        ) {
          continue;
        }
        const items: Array<{ product_id: number; quantity: number }> = [];
        for (const di of tpl.defaultItems) {
          const matchedProd = matchProductFromText(di.productName, products);
          if (matchedProd && di.quantity > 0) {
            items.push({ product_id: matchedProd.id, quantity: di.quantity });
          }
        }
        if (items.length === 0) continue;

        const matchedEntity =
          overview?.entities.find((e) => e.name.includes(tpl.payerName)) ||
          overview?.entities[0] ||
          null;

        await apiFetch('/api/orders', {
          method: 'POST',
          body: JSON.stringify({
            friday_date: targetFriday,
            order_type: 'charity',
            source: 'auto',
            recurring_template_id: tpl.id,
            subsidized_entity_id: matchedEntity ? matchedEntity.id : null,
            recipient_name: tpl.recipientName,
            notes: `הזמנה קבועה (${tpl.payerName})`,
            items,
          }),
        });
        addedCount += 1;
      }
      }

      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      triggerRefresh();
      await loadData();
      notify(
        addedCount > 0
          ? `✓ נטענו ${addedCount} הזמנות קבועות ל-${formatFridayLabel(activeFriday)}`
          : 'כל ההזמנות הקבועות הפעילות כבר קיימות בשבוע זה (ללא כפילויות)'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת הזמנות קבועות');
    } finally {
      setSeedingWeek(false);
    }
  };

  const draftFormCost = useMemo(() => {
    return products.reduce((s, p) => s + (formQtyByProdId[p.id] || 0) * p.cost_price, 0);
  }, [products, formQtyByProdId]);

  const familyCount = templates.filter((t) => t.group === 'family').length;
  const kollelCount = templates.filter((t) => t.group === 'kollel').length;

  return (
    <div className="space-y-3">
      {!isSuperAdmin && (
        <div className="px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-bold flex items-center gap-2">
          <Lock className="w-4 h-4 shrink-0 text-amber-700" />
          <span>עריכת תבניות הזמנה קבועות ותעריף סבסוד מותרת למנהל ראשי בלבד.</span>
        </div>
      )}

      {toast && (
        <div className="px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-extrabold flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{toast}</span>
          </span>
          <button type="button" onClick={() => setToast('')} className="opacity-80 hover:opacity-100">
            ✕
          </button>
        </div>
      )}

      {error && (
        <div className="px-3.5 py-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
          {error}
        </div>
      )}

      {/* 1. סיכום סבסוד וקיזוז מול אליה (שבוע פעיל / סיכום חודשי) */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-extrabold text-slate-900">
              סיכום סבסוד וקיזוז ({familyCount} משפחות + {kollelCount} אברכים)
            </div>
            <div className="text-[11px] text-slate-500">
              משלם מרוכז: <strong>{pricingCfg.defaultPayerName || 'יאיר שרפי'}</strong> · קיזוז מול:{' '}
              <strong>{pricingCfg.ownerOffsetName || 'אליה'}</strong>
            </div>
          </div>

          <div className="inline-flex p-0.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-xs font-bold">
            <button
              type="button"
              onClick={() => setSummaryScope('week')}
              className={`px-2.5 py-1 rounded-lg ${
                summaryScope === 'week' ? 'bg-[#1E242B] text-white' : 'text-slate-600'
              }`}
            >
              שבוע פעיל ({activeFriday.slice(5)})
            </button>
            <button
              type="button"
              onClick={() => setSummaryScope('month')}
              className={`px-2.5 py-1 rounded-lg ${
                summaryScope === 'month' ? 'bg-[#1E242B] text-white' : 'text-slate-600'
              }`}
            >
              חודשי ({currentMonthPrefix})
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 tabular-nums">
          <div className="rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] p-3">
            <div className="text-[11px] font-bold text-slate-500">סה״כ עלות (לפי מחיר עלות)</div>
            <div className="text-lg font-extrabold text-slate-900 mt-0.5">
              {loading ? '—' : formatILS(settlement.totalCost)}
            </div>
            <div className="text-[10px] text-slate-500">{settlement.totalUnits} יחידות</div>
          </div>

          <div className="rounded-xl bg-emerald-50/70 border border-emerald-200 p-3">
            <div className="text-[11px] font-bold text-emerald-900">
              סה״כ לחיוב מ{pricingCfg.defaultPayerName || 'יאיר שרפי'}
            </div>
            <div className="text-lg font-extrabold text-emerald-800 mt-0.5">
              {loading ? '—' : formatILS(settlement.billedToPayer)}
            </div>
            <div className="text-[10px] text-emerald-700">לפי תעריף הסבסוד המוגדר</div>
          </div>

          <div className="rounded-xl bg-purple-50 border border-purple-300 p-3">
            <div className="text-[11px] font-extrabold text-purple-900">
              הפרש סבסוד לקיזוז מול {pricingCfg.ownerOffsetName || 'אליה'}
            </div>
            <div className="text-lg font-extrabold text-purple-900 mt-0.5">
              {loading ? '—' : formatILS(settlement.offsetWithOwner)}
            </div>
            <div className="text-[10px] text-purple-700">סה״כ עלות פחות סה״כ לחיוב</div>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <label className="inline-flex items-center gap-1 text-xs font-bold text-slate-700">
            <span>חידוש קדימה:</span>
            <select
              value={weeksAhead}
              onChange={(e) => setWeeksAhead(Number(e.target.value) || 1)}
              className="px-2 py-1.5 rounded-lg border border-[#E8D5BE] bg-white text-xs font-bold"
            >
              {[1, 2, 3, 4, 8, 13, 26].map((n) => (
                <option key={n} value={n}>
                  {n === 1
                    ? 'שבוע זה בלבד'
                    : n === 4
                      ? '4 שישי (~חודש)'
                      : n === 8
                        ? '8 שישי (~חודשיים)'
                        : n === 13
                          ? '13 שישי (~3 חודשים)'
                          : n === 26
                            ? '26 שישי (~חצי שנה)'
                            : `${n} שישי`}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={seedingWeek}
            onClick={() => void handleLoadRecurringForActiveWeek()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-purple-700 hover:bg-purple-800 disabled:opacity-60 text-white text-xs font-extrabold"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${seedingWeek ? 'animate-spin' : ''}`} />
            <span>
              {seedingWeek ? 'טוען הזמנות קבועות...' : 'טען הזמנות קבועות לשבוע זה'}
            </span>
          </button>

          {isSuperAdmin && (
            <button
              type="button"
              onClick={openAddTemplate}
              className="inline-flex items-center gap-1 px-3.5 py-2 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-xs font-extrabold"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>הוסף רשומה קבועה</span>
            </button>
          )}
        </div>
      </div>

      {/* 2. הגדרת תעריף הסבסוד ביחס למחיר העלות */}
      <form
        onSubmit={handleSavePricingConfig}
        className="bg-white rounded-2xl border border-[#E8D5BE] p-4 space-y-3"
      >
        <div className="text-xs font-extrabold text-slate-800">
          חישוב סבסוד ביחס למחיר העלות (costPrice)
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          {(
            [
              ['percent_of_cost', 'אחוז ממחיר העלות (%)'],
              ['per_product_price', 'תעריף סבסוד למוצר'],
              ['fixed_weekly_amount', 'סכום שבועי קבוע (₪)'],
            ] as Array<[SubsidyCalcMode, string]>
          ).map(([mKey, label]) => (
            <button
              key={mKey}
              type="button"
              disabled={!isSuperAdmin}
              onClick={() => setPricingCfg((prev) => ({ ...prev, mode: mKey }))}
              className={`py-2 px-2.5 rounded-xl border text-xs font-extrabold transition-colors ${
                pricingCfg.mode === mKey
                  ? 'bg-[#1E242B] text-white border-[#1E242B]'
                  : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {pricingCfg.mode === 'percent_of_cost' && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">
                אחוז לחיוב המשלם מתוך העלות (%)
              </label>
              <input
                type="number"
                min="0"
                max="200"
                step="any"
                dir="ltr"
                disabled={!isSuperAdmin}
                value={pricingCfg.percentOfCost}
                onChange={(e) =>
                  setPricingCfg((prev) => ({
                    ...prev,
                    percentOfCost: Math.max(0, Number(e.target.value) || 0),
                  }))
                }
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm font-extrabold tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">שם משלם מרוכז</label>
              <input
                type="text"
                disabled={!isSuperAdmin}
                value={pricingCfg.defaultPayerName}
                onChange={(e) =>
                  setPricingCfg((prev) => ({ ...prev, defaultPayerName: e.target.value }))
                }
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-semibold"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">קיזוז מול (בעל הדוכן)</label>
              <input
                type="text"
                disabled={!isSuperAdmin}
                value={pricingCfg.ownerOffsetName}
                onChange={(e) =>
                  setPricingCfg((prev) => ({ ...prev, ownerOffsetName: e.target.value }))
                }
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-semibold"
              />
            </div>
          </div>
        )}

        {pricingCfg.mode === 'fixed_weekly_amount' && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">
                סכום שבועי מוסכם לחיוב (₪)
              </label>
              <input
                type="number"
                min="0"
                step="any"
                dir="ltr"
                disabled={!isSuperAdmin}
                value={pricingCfg.fixedWeeklyCharge}
                onChange={(e) =>
                  setPricingCfg((prev) => ({
                    ...prev,
                    fixedWeeklyCharge: Math.max(0, Number(e.target.value) || 0),
                  }))
                }
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm font-extrabold tabular-nums"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">שם משלם מרוכז</label>
              <input
                type="text"
                disabled={!isSuperAdmin}
                value={pricingCfg.defaultPayerName}
                onChange={(e) =>
                  setPricingCfg((prev) => ({ ...prev, defaultPayerName: e.target.value }))
                }
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-semibold"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">קיזוז מול (בעל הדוכן)</label>
              <input
                type="text"
                disabled={!isSuperAdmin}
                value={pricingCfg.ownerOffsetName}
                onChange={(e) =>
                  setPricingCfg((prev) => ({ ...prev, ownerOffsetName: e.target.value }))
                }
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-semibold"
              />
            </div>
          </div>
        )}

        {pricingCfg.mode === 'per_product_price' && (
          <div className="space-y-2">
            <div className="max-h-56 overflow-y-auto border border-[#E8D5BE] rounded-xl divide-y divide-[#F1E6D8]">
              {products.map((p) => {
                const custom = pricingCfg.perProductCharge[p.id];
                const effective = custom !== undefined ? custom : p.cost_price;
                const diff = Math.round((p.cost_price - effective) * 100) / 100;
                return (
                  <div
                    key={p.id}
                    className="px-3 py-2 flex items-center justify-between gap-2 text-xs tabular-nums"
                  >
                    <div>
                      <span className="font-bold text-slate-900">{p.name}</span>
                      <span className="text-slate-500 mr-2">עלות: {formatILS(p.cost_price)}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      {diff !== 0 && (
                        <span className="text-[11px] font-bold text-purple-800">
                          קיזוז: {formatILS(diff)}
                        </span>
                      )}
                      <input
                        type="number"
                        min="0"
                        step="0.1"
                        dir="ltr"
                        disabled={!isSuperAdmin}
                        value={custom !== undefined ? custom : p.cost_price}
                        onChange={(e) => {
                          const raw = e.target.value;
                          setPricingCfg((prev) => ({
                            ...prev,
                            perProductCharge: {
                              ...prev.perProductCharge,
                              [p.id]: raw === '' ? p.cost_price : Math.max(0, Number(raw) || 0),
                            },
                          }));
                        }}
                        className="w-20 px-2 py-1 rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] text-left font-bold"
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {isSuperAdmin && (
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingPricing}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#1E242B] hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-extrabold"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingPricing ? 'שומר...' : 'שמור תעריף סבסוד'}</span>
            </button>
          </div>
        )}
      </form>

      {/* 3. רשימת תבניות ההזמנות הקבועות (10 אברכים + 2 משפחות) */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] overflow-hidden">
        <div className="px-4 py-3 bg-[#FAF6F0] border-b border-[#E8D5BE] flex flex-wrap items-center justify-between gap-2">
          <div className="text-xs font-extrabold text-slate-800">
            רשימת זכאים קבועה ({templates.length})
          </div>
          <div className="flex items-center gap-1 text-[11px] font-bold">
            {(
              [
                ['all', `הכל (${templates.length})`],
                ['family', `משפחות (${familyCount})`],
                ['kollel', `אברכים (${kollelCount})`],
              ] as const
            ).map(([gKey, label]) => (
              <button
                key={gKey}
                type="button"
                onClick={() => setGroupFilter(gKey)}
                className={`px-2.5 py-1 rounded-lg border ${
                  groupFilter === gKey
                    ? 'bg-[#C85A17] text-white border-[#C85A17]'
                    : 'bg-white text-slate-600 border-[#E8D5BE]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="divide-y divide-[#F1E6D8]">
          {filteredTemplates.map((tpl) => (
            <div
              key={tpl.id}
              className={`px-4 py-2.5 flex items-center justify-between gap-2 ${
                tpl.isActive ? '' : 'bg-slate-50 opacity-70'
              }`}
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 flex-wrap">
                  <span className="font-bold text-sm text-slate-900">{tpl.recipientName}</span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                      tpl.group === 'family'
                        ? 'bg-amber-100 text-amber-900'
                        : 'bg-purple-100 text-purple-900'
                    }`}
                  >
                    {tpl.group === 'family' ? 'משפחה' : 'אברך / כולל'}
                  </span>
                  <span className="px-2 py-0.5 rounded-full bg-[#FAF6F0] border border-[#E8D5BE] text-[10px] font-bold text-slate-700">
                    משלם: {tpl.payerName}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 mt-0.5 truncate">
                  {tpl.defaultItems.length > 0
                    ? tpl.defaultItems.map((it) => `${it.quantity}× ${it.productName}`).join(' · ')
                    : 'ללא מוצרים קבועים מראש (מתעדכן בייבוא או בעריכה)'}
                </div>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  disabled={!isSuperAdmin}
                  onClick={() => void handleToggleActive(tpl)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border ${
                    tpl.isActive
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                      : 'bg-slate-100 border-slate-300 text-slate-500'
                  }`}
                >
                  {tpl.isActive ? 'פעיל' : 'מושבת'}
                </button>
                {isSuperAdmin && (
                  <>
                    <button
                      type="button"
                      onClick={() => openEditTemplate(tpl)}
                      className="p-1.5 rounded-lg text-slate-500 hover:bg-[#FAF6F0] hover:text-slate-900"
                      title="עריכה"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeleteTarget(tpl)}
                      className="p-1.5 rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600"
                      title="מחיקה"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* חלונית הוספה / עריכה של רשומה קבועה */}
      <BottomSheet
        open={editModalOpen}
        onClose={() => !savingTpl && setEditModalOpen(false)}
        title={editingTpl ? `עריכת "${editingTpl.recipientName}"` : 'הוספת הזמנה קבועה חדשה'}
        subtitle="הזמנה מסובסדת מתחדשת שבועית"
        maxWidthClass="md:max-w-lg"
      >
        <form onSubmit={handleSaveTemplate} className="space-y-3">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">שם מקבל הזכאות</label>
            <input
              type="text"
              required
              value={formName}
              onChange={(e) => setFormName(e.target.value)}
              placeholder="לדוגמה: יוסף חיים שרעבי / שרפי 1 - מעיין"
              className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-semibold"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">קבוצה</label>
              <select
                value={formGroup}
                onChange={(e) => setFormGroup(e.target.value as RecurringGroupType)}
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-semibold"
              >
                <option value="kollel">אברך / כולל</option>
                <option value="family">משפחה</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">משלם מרוכז</label>
              <input
                type="text"
                value={formPayer}
                onChange={(e) => setFormPayer(e.target.value)}
                placeholder="יאיר שרפי"
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-semibold"
              />
            </div>
          </div>

          <div>
            <div className="flex items-center justify-between mb-1">
              <label className="text-xs font-bold text-slate-700">מוצרים וכמויות קבועות לשישי</label>
              <span className="text-xs font-bold text-purple-800 tabular-nums">
                עלות שבועית: {formatILS(draftFormCost)}
              </span>
            </div>
            <div className="max-h-56 overflow-y-auto border border-[#E8D5BE] rounded-xl divide-y divide-[#F1E6D8]">
              {products.map((p) => {
                const q = formQtyByProdId[p.id] || 0;
                return (
                  <div
                    key={p.id}
                    className={`px-3 py-2 flex items-center justify-between gap-2 ${
                      q > 0 ? 'bg-purple-50/60' : 'bg-white'
                    }`}
                  >
                    <div>
                      <div className="text-xs font-bold text-slate-900">{p.name}</div>
                      <div className="text-[10px] text-slate-500 tabular-nums">
                        עלות: {formatILS(p.cost_price)}
                      </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setFormQtyByProdId((prev) => ({
                            ...prev,
                            [p.id]: Math.max(0, (prev[p.id] || 0) - 1),
                          }))
                        }
                        className="w-8 h-8 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center"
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
                        onChange={(e) =>
                          setFormQtyByProdId((prev) => ({
                            ...prev,
                            [p.id]: Math.max(0, Math.floor(Number(e.target.value) || 0)),
                          }))
                        }
                        className="w-11 h-8 rounded-lg border border-[#E8D5BE] text-center text-xs font-extrabold tabular-nums"
                      />
                      <button
                        type="button"
                        onClick={() =>
                          setFormQtyByProdId((prev) => ({
                            ...prev,
                            [p.id]: (prev[p.id] || 0) + 1,
                          }))
                        }
                        className="w-8 h-8 rounded-lg bg-purple-700 text-white flex items-center justify-center"
                      >
                        <Plus className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          <button
            type="submit"
            disabled={savingTpl}
            className="w-full py-2.5 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-60 text-white text-sm font-extrabold"
          >
            {savingTpl ? 'שומר בענן...' : 'שמור תבנית קבועה'}
          </button>
        </form>
      </BottomSheet>

      {/* מודאל אישור מחיקת תבנית */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => !deletingTpl && setDeleteTarget(null)}
        >
          <div
            className="max-w-xs w-full bg-white rounded-2xl border border-red-200 p-5 space-y-3 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-extrabold text-slate-900">
              למחוק את &quot;{deleteTarget.recipientName}&quot;?
            </h3>
            <p className="text-xs text-slate-600">
              הרשומה תוסר מרשימת ההזמנות הקבועות המתחדשות ותסונכרן לענן.
            </p>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                disabled={deletingTpl}
                onClick={() => setDeleteTarget(null)}
                className="py-2 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-xs font-bold text-slate-700"
              >
                ביטול
              </button>
              <button
                type="button"
                disabled={deletingTpl}
                onClick={() => void handleConfirmDelete()}
                className="py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-xs font-extrabold"
              >
                {deletingTpl ? 'מוחק...' : 'מחק'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
