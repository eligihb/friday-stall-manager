import React, { useEffect, useMemo, useState } from 'react';
import { getIsraelTodayISO } from '../lib/israelDate';
import {
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
  Plus,
  RefreshCw,
  Trash2,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatFridayLabel, formatILS, PAYMENT_METHOD_LABELS } from '../lib/format';
import { matchProductFromText } from '../lib/freeTextSubsidizedParser';
import { computeOrderCostAndPreorder } from '../lib/pricing';
import { pushLocalStateToCloud } from '../lib/supabaseSync';
import {
  applyNamesToFixedSlots,
  formatSlotCode,
  getSlotDisplayName,
  GROUP_PRICING_LABELS,
  loadSubsidizedGroups,
  resizeGroupSlots,
  saveSubsidizedGroups,
  syncGroupsToLegacyTemplates,
  type GroupPricingMode,
  type SubsidizedPackageGroup,
} from '../lib/subsidizedGroups';
import {
  loadPayerLedgerPayments,
  parsePackageContentsText,
  savePayerLedgerPayments,
  type PayerLedgerPayment,
} from '../lib/subsidizedRecurring';
import type {
  AdminProduct,
  Order,
  PaymentMethod,
  SubsidizedEntity,
  SubsidizedPayment,
  User,
} from '../types';

interface SubsidizedGroupsWorkspaceProps {
  fridayDate: string;
  products: AdminProduct[];
  users: User[];
  orders: Order[];
  allOrders: Order[];
  entities: SubsidizedEntity[];
  overviewPayments: SubsidizedPayment[];
  /** כשמוטמע בתוך תיק משלם ספציפי — נועל את המשלם ומציג רק את הקבוצות שלו */
  fixedPayer?: { id: number; name: string } | null;
  onRefresh: () => Promise<void> | void;
  onToast: (msg: string) => void;
  onError: (msg: string) => void;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function resolveItemsForApi(text: string, products: AdminProduct[]) {
  const parsed = parsePackageContentsText(text);
  const out: Array<{ product_id: number; product_name: string; quantity: number }> = [];
  for (const it of parsed) {
    const p = matchProductFromText(it.productName, products);
    if (p && it.quantity > 0) {
      out.push({ product_id: p.id, product_name: p.name, quantity: it.quantity });
    }
  }
  return out;
}

export function SubsidizedGroupsWorkspace({
  fridayDate,
  products,
  users,
  orders,
  allOrders,
  entities,
  overviewPayments,
  fixedPayer = null,
  onRefresh,
  onToast,
  onError,
}: SubsidizedGroupsWorkspaceProps) {
  const [groups, setGroups] = useState<SubsidizedPackageGroup[]>(() => loadSubsidizedGroups());
  const [subTab, setSubTab] = useState<'groups' | 'approval' | 'ledger'>('groups');
  const [expandedGroupIds, setExpandedGroupIds] = useState<Record<string, boolean>>({});
  const [pasteByGroup, setPasteByGroup] = useState<Record<string, string>>({});
  const [applying, setApplying] = useState(false);

  // בחירת משלם מתוך מאגר הלקוחות והספקים הקיים
  const selectableUsers = useMemo(
    () =>
      users
        .filter((u) => u.role !== 'admin' && u.role !== 'staff')
        .sort((a, b) => {
          const aScore = /יאיר\s*שרפי|שרפי\s*יאיר/.test(a.name) ? 0 : a.role === 'supplier' ? 1 : 2;
          const bScore = /יאיר\s*שרפי|שרפי\s*יאיר/.test(b.name) ? 0 : b.role === 'supplier' ? 1 : 2;
          if (aScore !== bScore) return aScore - bScore;
          return a.name.localeCompare(b.name, 'he');
        }),
    [users]
  );

  const [selectedPayerKey, setSelectedPayerKey] = useState<string>(() => {
    if (fixedPayer) return fixedPayer.name.trim();
    const initial = loadSubsidizedGroups()[0]?.payerName || 'יאיר שרפי';
    return initial.trim();
  });

  useEffect(() => {
    if (fixedPayer?.name) setSelectedPayerKey(fixedPayer.name.trim());
  }, [fixedPayer?.id, fixedPayer?.name]);

  const activePayerUser = useMemo(() => {
    if (fixedPayer) {
      return selectableUsers.find((u) => u.id === fixedPayer.id) || null;
    }
    const norm = selectedPayerKey.trim().toLowerCase();
    return (
      selectableUsers.find((u) => u.name.trim().toLowerCase() === norm) ||
      selectableUsers.find((u) => u.name.trim().toLowerCase().includes(norm)) ||
      null
    );
  }, [fixedPayer, selectableUsers, selectedPayerKey]);

  const activePayerName = fixedPayer?.name || activePayerUser?.name || selectedPayerKey || 'יאיר שרפי';
  const activePayerId = fixedPayer?.id ?? activePayerUser?.id ?? null;

  const payerGroups = useMemo(
    () => groups.filter((g) => g.payerName.trim().toLowerCase() === activePayerName.trim().toLowerCase()),
    [groups, activePayerName]
  );

  const updateGroup = (groupId: string, updater: (g: SubsidizedPackageGroup) => SubsidizedPackageGroup) => {
    setGroups((prev) => prev.map((g) => (g.id === groupId ? updater(g) : g)));
  };

  const handleAddGroup = () => {
    const nextNum = payerGroups.length + 1;
    const newGrp: SubsidizedPackageGroup = {
      id: `grp-${Date.now()}`,
      payerId: activePayerId,
      payerName: activePayerName,
      groupName: `קבוצה ${nextNum}`,
      pricingMode: 'cost',
      packageText: '3 סאלוף, 2 לחוח, 2 פרנה',
      quota: 2,
      slots: resizeGroupSlots([], 2),
      isRecurring: true,
    };
    setGroups((prev) => [...prev, newGrp]);
    setExpandedGroupIds((prev) => ({ ...prev, [newGrp.id]: true }));
  };

  const handleDeleteGroup = (groupId: string) => {
    if (!window.confirm('להסיר קבוצת מארזים זו מהתבנית? (הזמנות עבר לא יימחקו)')) return;
    setGroups((prev) => prev.filter((g) => g.id !== groupId));
  };

  const handlePasteNamesForGroup = (groupId: string) => {
    const raw = pasteByGroup[groupId] || '';
    const target = groups.find((g) => g.id === groupId);
    if (!target) return;
    const { group: updated, filledCount, ignoredOverflow } = applyNamesToFixedSlots(target, raw);
    setGroups((prev) => prev.map((g) => (g.id === groupId ? updated : g)));
    setPasteByGroup((prev) => ({ ...prev, [groupId]: '' }));
    if (filledCount === 0) {
      onToast(`✓ אופס למספור אוטומטי 001–${formatSlotCode(target.quota)} (לפי המכסה הקבועה)`);
    } else if (ignoredOverflow > 0) {
      onToast(
        `✓ מולאו ${filledCount} מתוך ${target.quota} משבצות (${ignoredOverflow} שמות עודפים לא נוספו — המכסה נשארה ${target.quota})`
      );
    } else {
      onToast(
        `✓ מולאו משבצות 001–${formatSlotCode(filledCount)} (משבצות פנויות נשארו ממוספרות עד ${formatSlotCode(target.quota)})`
      );
    }
  };

  // החלה: רק קדימה (תבנית) OR גם לשישי הזה וגם קדימה — תמיד לפי המכסה הקשיחה!
  const handleApplyGroups = async (includeCurrentFriday: boolean) => {
    const normalizedGroups = groups.map((g) =>
      g.payerName.trim().toLowerCase() === activePayerName.trim().toLowerCase()
        ? {
            ...g,
            payerId: activePayerId ?? g.payerId,
            payerName: activePayerName,
            slots: resizeGroupSlots(g.slots, g.quota),
          }
        : g
    );

    setApplying(true);
    onError('');
    try {
      setGroups(normalizedGroups);
      saveSubsidizedGroups(normalizedGroups, true);
      syncGroupsToLegacyTemplates(normalizedGroups);

      if (!includeCurrentFriday) {
        onToast('✓ הקבוצות והמכסות נשמרו קדימה כתבנית (הזמנות שישי הנוכחי לא שונו)');
        return;
      }

      // החלה גם לשישי הזה: ממלא/מעדכן בדיוק עד המכסה (quota) לכל קבוצה — לעולם לא מוסיף הזמנות מיותרות!
      const targetPayerGroups = normalizedGroups.filter(
        (g) => g.payerName.trim().toLowerCase() === activePayerName.trim().toLowerCase()
      );
      const matchedEntity =
        entities.find((e) => e.name.includes(activePayerName)) || entities[0] || null;

      const activeFridayOrders = orders.filter(
        (o) =>
          o.friday_date === fridayDate &&
          o.status !== 'cancelled' &&
          o.status !== 'deleted_by_vendor'
      );

      let updatedCount = 0;
      let createdCount = 0;

      for (const grp of targetPayerGroups) {
        const defaultApiItems = resolveItemsForApi(grp.packageText, products);
        if (defaultApiItems.length === 0) continue;

        const fixedSlots = resizeGroupSlots(grp.slots, grp.quota);

        // מאתר הזמנות קיימות של קבוצה זו (או לפי slot id או לפי kollel-* קיים)
        const groupMatchedPool = activeFridayOrders.filter((o) => {
          const tplId = String(o.recurring_template_id || '');
          if (tplId.startsWith(`${grp.id}::slot-`)) return true;
          if (
            grp.id.endsWith('-kollel') &&
            (tplId.startsWith('kollel-') || /^\d{3}$/.test(o.recipient_name.trim()))
          ) {
            return true;
          }
          if (grp.id.endsWith('-family') && tplId.startsWith('sharafi-')) return true;
          return false;
        });

        for (let idx = 0; idx < fixedSlots.length; idx += 1) {
          const slot = fixedSlots[idx];
          const slotId = `${grp.id}::slot-${formatSlotCode(slot.slotNumber)}`;
          const displayName = getSlotDisplayName(slot);
          if (displayName === activePayerName.trim()) continue;

          const existingOrder =
            activeFridayOrders.find((o) => o.recurring_template_id === slotId) ||
            groupMatchedPool[idx] ||
            null;

          if (slot.skipThisWeek) {
            if (existingOrder) {
              await apiFetch(`/api/orders/${existingOrder.id}`, { method: 'DELETE' });
              updatedCount += 1;
            }
            continue;
          }

          const rowApiItems = slot.overrideText?.trim()
            ? resolveItemsForApi(slot.overrideText, products)
            : defaultApiItems;
          if (rowApiItems.length === 0) continue;

          const itemsPayload = rowApiItems.map((r) => ({
            product_id: r.product_id,
            quantity: r.quantity,
          }));

          if (existingOrder) {
            await apiFetch(`/api/orders/${existingOrder.id}`, {
              method: 'PUT',
              body: JSON.stringify({
                recipient_name: displayName,
                payer_id: activePayerId,
                payer_name: activePayerName,
                notes: `${grp.groupName} (${activePayerName})`,
                items: itemsPayload,
              }),
            });
            updatedCount += 1;
          } else {
            await apiFetch('/api/orders', {
              method: 'POST',
              body: JSON.stringify({
                friday_date: fridayDate,
                order_type: 'charity',
                source: 'manual',
                recurring_template_id: slotId,
                subsidized_entity_id: matchedEntity ? matchedEntity.id : null,
                payer_id: activePayerId,
                payer_name: activePayerName,
                recipient_name: displayName,
                notes: `${grp.groupName} (${activePayerName})`,
                items: itemsPayload,
              }),
            });
            createdCount += 1;
          }
        }
      }

      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      await onRefresh();
      onToast(
        `✓ הוחל לשישי ${formatFridayLabel(fridayDate)} וגם קדימה (${updatedCount} עודכנו, ${createdCount} נוצרו — בדיוק לפי המכסה)`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'שגיאה בהחלת קבוצות המארזים');
    } finally {
      setApplying(false);
    }
  };

  // === לשונית אישור שבועי למתחדשות ===
  const [approvingAll, setApprovingAll] = useState(false);
  const pendingApprovalGroups = useMemo(() => {
    const activeWeekIds = new Set(
      orders
        .filter((o) => o.friday_date === fridayDate && o.status !== 'cancelled' && o.status !== 'deleted_by_vendor')
        .map((o) => o.recurring_template_id)
        .filter(Boolean) as string[]
    );
    const pending: Array<{ group: SubsidizedPackageGroup; pendingSlots: number }> = [];
    for (const g of groups) {
      if (!g.isRecurring || g.quota <= 0) continue;
      const slots = resizeGroupSlots(g.slots, g.quota).filter((s) => !s.skipThisWeek);
      const missingCount = slots.filter((s) => {
        const slotId = `${g.id}::slot-${formatSlotCode(s.slotNumber)}`;
        return !activeWeekIds.has(slotId);
      }).length;
      if (missingCount > 0) pending.push({ group: g, pendingSlots: missingCount });
    }
    return pending;
  }, [groups, orders, fridayDate]);

  const handleApproveGroupForWeek = async (grp: SubsidizedPackageGroup) => {
    setApprovingAll(true);
    try {
      const prevPayer = selectedPayerKey;
      setSelectedPayerKey(grp.payerName);
      const defaultApiItems = resolveItemsForApi(grp.packageText, products);
      if (defaultApiItems.length === 0) return;
      const matchedEntity =
        entities.find((e) => e.name.includes(grp.payerName)) || entities[0] || null;
      const activeWeekOrders = orders.filter(
        (o) => o.friday_date === fridayDate && o.status !== 'cancelled' && o.status !== 'deleted_by_vendor'
      );
      let created = 0;
      for (const slot of resizeGroupSlots(grp.slots, grp.quota)) {
        if (slot.skipThisWeek) continue;
        const slotId = `${grp.id}::slot-${formatSlotCode(slot.slotNumber)}`;
        if (activeWeekOrders.some((o) => o.recurring_template_id === slotId)) continue;
        const displayName = getSlotDisplayName(slot);
        if (displayName === grp.payerName.trim()) continue;
        const rowApiItems = slot.overrideText?.trim()
          ? resolveItemsForApi(slot.overrideText, products)
          : defaultApiItems;
        if (rowApiItems.length === 0) continue;
        await apiFetch('/api/orders', {
          method: 'POST',
          body: JSON.stringify({
            friday_date: fridayDate,
            order_type: 'charity',
            source: 'auto',
            recurring_template_id: slotId,
            subsidized_entity_id: matchedEntity ? matchedEntity.id : null,
            payer_id: grp.payerId,
            payer_name: grp.payerName,
            recipient_name: displayName,
            notes: `${grp.groupName} (${grp.payerName})`,
            items: rowApiItems.map((r) => ({ product_id: r.product_id, quantity: r.quantity })),
          }),
        });
        created += 1;
      }
      setSelectedPayerKey(prevPayer);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      await onRefresh();
      onToast(`✓ אושרו ${created} משבצות של "${grp.groupName}" (${grp.payerName}) לשבוע זה`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'שגיאה באישור השבועי');
    } finally {
      setApprovingAll(false);
    }
  };

  // === לשונית כרטסת משלם (תשלומים + עלות מול מוקדמת) ===
  const [ledgerPayments, setLedgerPayments] = useState<PayerLedgerPayment[]>(() => loadPayerLedgerPayments());
  const [payAmount, setPayAmount] = useState('');
  const [payDate, setPayDate] = useState(() => getIsraelTodayISO());
  const [payMethod, setPayMethod] = useState<PaymentMethod>('cash');
  const [payNotes, setPayNotes] = useState('');

  const payerLedger = useMemo(() => {
    const norm = activePayerName.trim().toLowerCase();
    const matchingOrders = allOrders.filter((o) => {
      if (o.order_type !== 'charity') return false;
      if (o.status === 'cancelled' || o.status === 'deleted_by_vendor') return false;
      if (o.recipient_name.trim().toLowerCase() === norm) return false;
      if (activePayerId && o.payer_id === activePayerId) return true;
      if (String(o.payer_name || '').trim().toLowerCase() === norm) return true;
      if (String(o.notes || '').toLowerCase().includes(norm)) return true;
      if (/יאיר\s*שרפי/.test(norm)) return true;
      return false;
    });

    let totalCost = 0;
    let totalPreorder = 0;
    let weekCost = 0;
    let weekPreorder = 0;
    for (const o of matchingOrders) {
      const dual = computeOrderCostAndPreorder(o.items || [], products);
      totalCost += dual.costTotal;
      totalPreorder += dual.preorderTotal;
      if (o.friday_date === fridayDate) {
        weekCost += dual.costTotal;
        weekPreorder += dual.preorderTotal;
      }
    }

    const localPays = ledgerPayments.filter((p) => p.payerName.trim().toLowerCase() === norm);
    const ovPays = overviewPayments.filter((p) => {
      const ent = entities.find((e) => e.id === p.entity_id);
      return (
        String(p.notes || '').toLowerCase().includes(norm) ||
        (ent && ent.name.toLowerCase().includes(norm)) ||
        (/יאיר\s*שרפי/.test(norm) && ent && (ent.name.includes('כולל') || ent.name.includes('שרפי')))
      );
    });
    const totalPaid = round2(
      localPays.reduce((s, p) => s + p.amount, 0) +
        ovPays.reduce((s, p) => s + Number(p.amount || 0), 0)
    );
    const balance = round2(totalPaid - totalCost);
    const coveredWeeks = balance > 0 && weekCost > 0 ? Math.floor(balance / weekCost) : 0;

    return {
      totalCost: round2(totalCost),
      totalPreorder: round2(totalPreorder),
      weekCost: round2(weekCost),
      weekPreorder: round2(weekPreorder),
      totalPaid,
      balance,
      coveredWeeks,
      localPays,
    };
  }, [activePayerName, activePayerId, allOrders, products, fridayDate, ledgerPayments, overviewPayments, entities]);

  const handleAddPayment = (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(payAmount);
    if (!amt || amt <= 0) return;
    const next: PayerLedgerPayment[] = [
      {
        id: `plp-${Date.now()}`,
        payerName: activePayerName,
        amount: round2(amt),
        date: payDate,
        paymentMethod: payMethod,
        notes: payNotes.trim(),
      },
      ...ledgerPayments,
    ];
    setLedgerPayments(next);
    savePayerLedgerPayments(next);
    setPayAmount('');
    setPayNotes('');
    onToast(`✓ נרשם תשלום ${formatILS(amt)} ל-${activePayerName}`);
  };

  return (
    <div className="bg-white rounded-3xl border border-[#E8D5BE] shadow-soft overflow-hidden">
      {/* כותרת נקייה: בחירת משלם מהמאגר הקיים + לשוניות (כשלא מוטמע) */}
      <div className="px-4 py-3.5 bg-[#FAF6F0] border-b border-[#E8D5BE] flex flex-wrap items-center justify-between gap-3">
        {!fixedPayer ? (
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-extrabold text-slate-600">משלם (מהמאגר הקיים):</span>
            <select
              value={activePayerName}
              onChange={(e) => setSelectedPayerKey(e.target.value)}
              className="px-3 py-1.5 rounded-xl border border-[#E8D5BE] bg-white text-sm font-extrabold text-slate-900"
            >
              {!selectableUsers.some((u) => u.name.trim() === activePayerName.trim()) && (
                <option value={activePayerName}>{activePayerName}</option>
              )}
              {selectableUsers.map((u) => (
                <option key={u.id} value={u.name}>
                  {u.name} {u.phone ? `(${u.phone})` : ''}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <div className="text-xs font-extrabold text-slate-800">
            קבוצות מארזים מסובסדים — {activePayerName}
          </div>
        )}

        {!fixedPayer && (
          <div className="inline-flex p-1 rounded-xl bg-white border border-[#E8D5BE] gap-1">
            {(
              [
                ['groups', 'קבוצות ומארזים'],
                ['approval', `אישור שבועי (${pendingApprovalGroups.length})`],
                ['ledger', 'כרטסת משלם'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setSubTab(key)}
                className={`px-3 py-1.5 rounded-lg text-xs font-extrabold transition-colors ${
                  subTab === key
                    ? 'bg-[#1E242B] text-white'
                    : 'text-slate-600 hover:bg-[#FAF6F0]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="p-4 space-y-4">
        {/* === קבוצות מארזים תחת המשלם === */}
        {(fixedPayer || subTab === 'groups') && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-slate-600">
                כל קבוצה שומרת על <strong>מכסה קשיחה</strong> של משבצות (<code>001</code>..<code>N</code>) — הדבקת שמות ממלאת משבצות קיימות בלבד ולעולם אינה מוסיפה הזמנות מעבר למכסה.
              </div>
              <button
                type="button"
                onClick={handleAddGroup}
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] hover:bg-[#F3E9DC] text-slate-800 text-xs font-extrabold"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>הוסף קבוצת מארזים</span>
              </button>
            </div>

            {payerGroups.length === 0 ? (
              <div className="p-6 rounded-2xl border border-dashed border-[#E8D5BE] text-center text-xs text-slate-500">
                אין עדיין קבוצות מארזים תחת <strong>{activePayerName}</strong>. לחץ על &quot;הוסף קבוצת מארזים&quot;.
              </div>
            ) : (
              <div className="space-y-3">
                {payerGroups.map((grp) => {
                  const apiItems = resolveItemsForApi(grp.packageText, products);
                  const unitDual = computeOrderCostAndPreorder(apiItems, products);
                  const activeSlotsCount = grp.slots.filter((s) => !s.skipThisWeek).length;
                  const isOpen = expandedGroupIds[grp.id] !== false;

                  return (
                    <div
                      key={grp.id}
                      className="rounded-2xl border border-[#E8D5BE] bg-[#FDFBF7] overflow-hidden"
                    >
                      {/* כותרת קבוצה — 2 שורות נקיות במובייל ללא התנגשות */}
                      <div className="px-3.5 py-3 bg-white border-b border-[#F1E6D8] flex flex-col gap-2">
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 min-w-0 flex-1">
                            <button
                              type="button"
                              onClick={() =>
                                setExpandedGroupIds((prev) => ({ ...prev, [grp.id]: !isOpen }))
                              }
                              className="p-1 rounded-lg hover:bg-slate-100 text-slate-500 shrink-0"
                            >
                              {isOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                            </button>
                            <input
                              type="text"
                              value={grp.groupName}
                              onChange={(e) =>
                                updateGroup(grp.id, (g) => ({ ...g, groupName: e.target.value }))
                              }
                              className="font-extrabold text-sm text-slate-900 bg-transparent border-b border-transparent focus:border-[#C85A17] focus:outline-none min-w-0 flex-1"
                            />
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <span className="px-2 py-0.5 rounded-full bg-slate-100 text-slate-700 text-[11px] font-bold tabular-nums whitespace-nowrap">
                              מכסה: {grp.quota} משבצות
                            </span>
                            <button
                              type="button"
                              onClick={() => handleDeleteGroup(grp.id)}
                              className="p-1 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 shrink-0"
                              title="הסר קבוצה"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums pr-7">
                          <span className="text-slate-700 font-bold">
                            עלות: <strong className="text-slate-950">{formatILS(round2(activeSlotsCount * unitDual.costTotal))}</strong>
                          </span>
                          <span className="text-slate-500">
                            מוקדמת: <strong>{formatILS(round2(activeSlotsCount * unitDual.preorderTotal))}</strong>
                          </span>
                        </div>
                      </div>

                      {isOpen && (
                        <div className="p-3.5 space-y-3">
                          {/* הגדרות קבוצה בשורה אחת נקייה */}
                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                            <div className="sm:col-span-6">
                              <label className="block text-[11px] font-bold text-slate-500 mb-1">
                                תכולת המארז (למשל: 3 סאלוף, 2 לחוח, 2 פרנה)
                              </label>
                              <input
                                type="text"
                                value={grp.packageText}
                                onChange={(e) =>
                                  updateGroup(grp.id, (g) => ({ ...g, packageText: e.target.value }))
                                }
                                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs font-bold"
                              />
                              <div className="text-[10px] text-slate-500 mt-1 tabular-nums">
                                למארז אחד: עלות {formatILS(unitDual.costTotal)} · מוקדמת {formatILS(unitDual.preorderTotal)}
                              </div>
                            </div>

                            <div className="sm:col-span-3">
                              <label className="block text-[11px] font-bold text-slate-500 mb-1">
                                סוג תמחור
                              </label>
                              <select
                                value={grp.pricingMode}
                                onChange={(e) =>
                                  updateGroup(grp.id, (g) => ({
                                    ...g,
                                    pricingMode: e.target.value as GroupPricingMode,
                                  }))
                                }
                                className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs font-bold"
                              >
                                {Object.entries(GROUP_PRICING_LABELS).map(([k, v]) => (
                                  <option key={k} value={k}>
                                    {v}
                                  </option>
                                ))}
                              </select>
                            </div>

                            <div className="sm:col-span-3">
                              <label className="block text-[11px] font-bold text-slate-500 mb-1">
                                מכסת מארזים (קשיחה)
                              </label>
                              <input
                                type="number"
                                min={0}
                                max={100}
                                dir="ltr"
                                value={grp.quota}
                                onChange={(e) => {
                                  const nextQ = Math.max(0, Math.min(100, Math.floor(Number(e.target.value) || 0)));
                                  updateGroup(grp.id, (g) => ({
                                    ...g,
                                    quota: nextQ,
                                    slots: resizeGroupSlots(g.slots, nextQ),
                                  }));
                                }}
                                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-left text-sm font-extrabold tabular-nums"
                              />
                            </div>
                          </div>

                          {/* הדבקת שמות למשבצות הקיימות (ללא הגדלת המכסה!) */}
                          <div className="flex flex-col sm:flex-row gap-2">
                            <textarea
                              rows={3}
                              value={pasteByGroup[grp.id] || ''}
                              onChange={(e) =>
                                setPasteByGroup((prev) => ({ ...prev, [grp.id]: e.target.value }))
                              }
                              placeholder={`הדבק שמות למילוי משבצות \u2066001–${formatSlotCode(grp.quota)}\u2069 (שורות פתיחה כמו "ואלה שמות..." מסוננות אוטומטית).`}
                              className="flex-1 min-h-[88px] px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs leading-relaxed"
                            />
                            <button
                              type="button"
                              onClick={() => handlePasteNamesForGroup(grp.id)}
                              className="px-3.5 py-2.5 rounded-xl border border-[#E8D5BE] bg-white hover:bg-[#FAF6F0] text-slate-800 text-xs font-extrabold shrink-0"
                            >
                              {(pasteByGroup[grp.id] || '').trim() ? (
                                `מלא משבצות (עד ${grp.quota})`
                              ) : (
                                <span>
                                  מספר{' '}
                                  <span dir="ltr" className="inline-block" style={{ unicodeBidi: 'isolate' }}>
                                    001–{formatSlotCode(grp.quota)}
                                  </span>
                                </span>
                              )}
                            </button>
                          </div>

                          {/* רשימת המשבצות הקבועות 001..quota */}
                          <div className="rounded-xl border border-[#E8D5BE] bg-white divide-y divide-[#F3E9DC] max-h-64 overflow-y-auto">
                            {grp.slots.map((slot, idx) => (
                              <div
                                key={slot.slotNumber}
                                className={`px-3 py-1.5 flex items-center gap-2 text-xs ${
                                  slot.skipThisWeek ? 'opacity-45 bg-slate-50' : ''
                                }`}
                              >
                                <span className="w-9 font-mono font-extrabold text-slate-400 shrink-0">
                                  {formatSlotCode(slot.slotNumber)}
                                </span>
                                <input
                                  type="text"
                                  value={slot.name}
                                  placeholder={formatSlotCode(slot.slotNumber)}
                                  onChange={(e) =>
                                    updateGroup(grp.id, (g) => ({
                                      ...g,
                                      slots: g.slots.map((s, i) =>
                                        i === idx ? { ...s, name: e.target.value } : s
                                      ),
                                    }))
                                  }
                                  className="flex-1 min-w-[110px] px-2 py-1 rounded-lg border border-transparent hover:border-[#E8D5BE] focus:border-[#C85A17] focus:bg-[#FDFBF7] focus:outline-none font-bold text-slate-900"
                                />
                                <input
                                  type="text"
                                  value={slot.overrideText || ''}
                                  placeholder="תכולת הקבוצה"
                                  onChange={(e) =>
                                    updateGroup(grp.id, (g) => ({
                                      ...g,
                                      slots: g.slots.map((s, i) =>
                                        i === idx ? { ...s, overrideText: e.target.value } : s
                                      ),
                                    }))
                                  }
                                  className="w-36 sm:w-48 px-2 py-1 rounded-lg border border-transparent hover:border-[#E8D5BE] focus:border-[#C85A17] focus:outline-none text-slate-600"
                                />
                                <label className="inline-flex items-center gap-1 text-[11px] text-slate-500 shrink-0 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(slot.skipThisWeek)}
                                    onChange={(e) =>
                                      updateGroup(grp.id, (g) => ({
                                        ...g,
                                        slots: g.slots.map((s, i) =>
                                          i === idx ? { ...s, skipThisWeek: e.target.checked } : s
                                        ),
                                      }))
                                    }
                                    className="w-3.5 h-3.5 accent-slate-800"
                                  />
                                  <span>דלג</span>
                                </label>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            {/* 2 כפתורי פעולה נקיים בלבד */}
            {payerGroups.length > 0 && (
              <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#F1E6D8]">
                <button
                  type="button"
                  disabled={applying}
                  onClick={() => void handleApplyGroups(false)}
                  className="px-4 py-2.5 rounded-xl border border-[#E8D5BE] bg-white hover:bg-[#FAF6F0] disabled:opacity-50 text-slate-800 text-xs font-extrabold"
                >
                  החל רק קדימה (תבנית)
                </button>
                <button
                  type="button"
                  disabled={applying}
                  onClick={() => void handleApplyGroups(true)}
                  className="px-4 py-2.5 rounded-xl bg-[#1E242B] hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center gap-1.5"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${applying ? 'animate-spin' : ''}`} />
                  <span>{applying ? 'מחיל...' : 'החל גם לשישי הזה וגם קדימה'}</span>
                </button>
              </div>
            )}
          </div>
        )}

        {/* === אישור שבועי למתחדשות === */}
        {!fixedPayer && subTab === 'approval' && (
          <div className="space-y-3">
            {pendingApprovalGroups.length === 0 ? (
              <div className="p-6 rounded-2xl bg-emerald-50/60 border border-emerald-200 text-center text-xs font-bold text-emerald-900">
                ✓ כל הקבוצות המתחדשות ל-{formatFridayLabel(fridayDate)} כבר אושרו והופעלו.
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-600">
                    קבוצות מתחדשות הממתינות לאישור לשישי {formatFridayLabel(fridayDate)}:
                  </span>
                  <button
                    type="button"
                    disabled={approvingAll}
                    onClick={async () => {
                      for (const item of pendingApprovalGroups) {
                        await handleApproveGroupForWeek(item.group);
                      }
                    }}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-extrabold"
                  >
                    <CheckCheck className="w-4 h-4" />
                    <span>אשר הכל</span>
                  </button>
                </div>
                <div className="rounded-2xl border border-[#E8D5BE] divide-y divide-[#F1E6D8]">
                  {pendingApprovalGroups.map(({ group, pendingSlots }) => (
                    <div key={group.id} className="px-4 py-3 flex items-center justify-between gap-3">
                      <div>
                        <div className="font-extrabold text-sm text-slate-900">
                          {group.payerName} — {group.groupName}
                        </div>
                        <div className="text-xs text-slate-500">
                          {pendingSlots} משבצות מתוך {group.quota} · {group.packageText}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={approvingAll}
                        onClick={() => void handleApproveGroupForWeek(group)}
                        className="inline-flex items-center gap-1 px-3.5 py-2 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white text-xs font-extrabold"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>אשר לשבוע זה</span>
                      </button>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {/* === כרטסת משלם === */}
        {!fixedPayer && subTab === 'ledger' && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 tabular-nums">
              <div className="p-3.5 rounded-2xl border border-[#E8D5BE] bg-[#FAF6F0]">
                <div className="text-xs text-slate-500 font-bold">עלות בפועל (השבוע / מצטבר)</div>
                <div className="text-lg font-extrabold text-slate-900 mt-0.5">
                  {formatILS(payerLedger.weekCost)}
                </div>
                <div className="text-[11px] text-slate-500">מצטבר: {formatILS(payerLedger.totalCost)}</div>
              </div>
              <div className="p-3.5 rounded-2xl border border-[#E8D5BE] bg-white">
                <div className="text-xs text-slate-500 font-bold">מחיר הזמנה מוקדמת</div>
                <div className="text-lg font-extrabold text-slate-900 mt-0.5">
                  {formatILS(payerLedger.weekPreorder)}
                </div>
                <div className="text-[11px] text-slate-500">מצטבר: {formatILS(payerLedger.totalPreorder)}</div>
              </div>
              <div
                className={`p-3.5 rounded-2xl border ${
                  payerLedger.balance >= 0
                    ? 'bg-emerald-50/70 border-emerald-200'
                    : 'bg-red-50/70 border-red-200'
                }`}
              >
                <div className="text-xs font-bold text-slate-600">יתרה מתגלגלת</div>
                <div
                  className={`text-lg font-extrabold mt-0.5 ${
                    payerLedger.balance >= 0 ? 'text-emerald-700' : 'text-red-700'
                  }`}
                >
                  {payerLedger.balance >= 0 ? `זכות ${formatILS(payerLedger.balance)}` : `חובה ${formatILS(Math.abs(payerLedger.balance))}`}
                </div>
                <div className="text-[11px] text-slate-600">
                  {payerLedger.balance >= 0
                    ? `מכסה כ-${payerLedger.coveredWeeks} שבתות קדימה`
                    : `שולם עד כה: ${formatILS(payerLedger.totalPaid)}`}
                </div>
              </div>
            </div>

            <form
              onSubmit={handleAddPayment}
              className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] flex flex-wrap items-center gap-2"
            >
              <input
                type="number"
                min="1"
                step="any"
                dir="ltr"
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                placeholder="סכום ₪"
                className="w-24 px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-white text-left text-xs font-extrabold tabular-nums"
              />
              <input
                type="date"
                value={payDate}
                onChange={(e) => setPayDate(e.target.value)}
                className="px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-white text-xs"
              />
              <select
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}
                className="px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-white text-xs font-bold"
              >
                {Object.entries(PAYMENT_METHOD_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={payNotes}
                onChange={(e) => setPayNotes(e.target.value)}
                placeholder="הערה (על החשבון / שבתות קדימה)"
                className="flex-1 min-w-[150px] px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-white text-xs"
              />
              <button
                type="submit"
                className="px-3.5 py-1.5 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white text-xs font-extrabold"
              >
                + תיעוד תשלום
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
