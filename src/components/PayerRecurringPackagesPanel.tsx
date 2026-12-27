import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Edit3,
  Package,
  Plus,
  RefreshCw,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatFridayLabel, formatILS, formatShortFriday, getActiveWeekRange } from '../lib/format';
import { pushLocalStateToCloud } from '../lib/supabaseSync';
import {
  addDaysToIso,
  computeRecurrenceEndFriday,
  isFridayCoveredByTemplate,
  loadPayerRecurringPackages,
  parseFreeTextNames,
  PRICING_MODE_LABELS,
  resolvePackageUnitPrice,
  savePayerRecurringPackages,
  type PackageTemplateKind,
  type PayerPackageItem,
  type PayerRecurringPackage,
  type RecurrenceDurationUnit,
} from '../lib/payerRecurring';
import {
  generateFridaySeries,
  getOccurrenceLifecycleStatus,
  OCCURRENCE_STATUS_LABELS,
} from '../lib/orderLifecycle';
import { FridaySelector } from './FridaySelector';
import type { AdminProduct, DefaultPricingMode, Order, User } from '../types';

interface PayerRecurringPackagesPanelProps {
  fridayDate: string;
  products: AdminProduct[];
  users: User[];
  allOrders?: Order[];
  fixedPayer?: { id: number; name: string } | null;
  onRefresh: () => Promise<void> | void;
  onToast?: (msg: string) => void;
  onError?: (msg: string) => void;
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function PayerRecurringPackagesPanel({
  fridayDate,
  products,
  users,
  allOrders = [],
  fixedPayer = null,
  onRefresh,
  onToast,
  onError,
}: PayerRecurringPackagesPanelProps) {
  const activeFriday = getActiveWeekRange().fridayDate;
  const [selectedFriday, setSelectedFriday] = useState<string>(fridayDate || activeFriday);
  const [templates, setTemplates] = useState<PayerRecurringPackage[]>(() =>
    loadPayerRecurringPackages()
  );

  // בחירת משלם (אם אין fixedPayer)
  const [selectedPayerId, setSelectedPayerId] = useState<number>(() => {
    if (fixedPayer?.id) return fixedPayer.id;
    const sharafi = users.find((u) => /יאיר\s*שרפי|שרפי/.test(u.name || ''));
    return sharafi?.id || users[0]?.id || 0;
  });

  useEffect(() => {
    if (fixedPayer?.id) {
      setSelectedPayerId(fixedPayer.id);
    } else if (!selectedPayerId && users.length > 0) {
      const sharafi = users.find((u) => /יאיר\s*שרפי|שרפי/.test(u.name || ''));
      setSelectedPayerId(sharafi?.id || users[0].id);
    }
  }, [fixedPayer?.id, users, selectedPayerId]);

  useEffect(() => {
    if (fridayDate) setSelectedFriday(fridayDate);
  }, [fridayDate]);

  const activePayer = useMemo(
    () =>
      users.find((u) => Number(u.id) === Number(fixedPayer?.id || selectedPayerId)) || null,
    [users, fixedPayer?.id, selectedPayerId]
  );

  const payerDefaultPricing: DefaultPricingMode =
    activePayer?.default_pricing_mode || 'regular';

  const payerTemplates = useMemo(() => {
    const pid = Number(fixedPayer?.id || selectedPayerId);
    if (!pid) return templates;
    return templates.filter((t) => Number(t.payerUserId) === pid);
  }, [templates, fixedPayer?.id, selectedPayerId]);

  const activeProducts = useMemo(
    () => products.filter((p) => p.is_active !== false),
    [products]
  );

  // טיוטת טופס הוספה / עריכה
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [kind, setKind] = useState<PackageTemplateKind>('single');
  const [title, setTitle] = useState('');
  const [packageCount, setPackageCount] = useState('10');
  const [pricingMode, setPricingMode] = useState<DefaultPricingMode>(payerDefaultPricing);
  const prevPayerIdRef = useRef<number>(Number(fixedPayer?.id || selectedPayerId) || 0);
  const pricingTouchedRef = useRef(false);

  useEffect(() => {
    const nextPayerId = Number(activePayer?.id || 0);
    if (nextPayerId && prevPayerIdRef.current !== nextPayerId) {
      prevPayerIdRef.current = nextPayerId;
      if (!pricingTouchedRef.current) {
        setPricingMode(activePayer?.default_pricing_mode || 'regular');
      }
    }
  }, [activePayer?.id, activePayer?.default_pricing_mode]);
  const [quantities, setQuantities] = useState<Record<number, number>>({});
  const [customPrices, setCustomPrices] = useState<Record<number, string>>({});
  const [rawNamesText, setRawNamesText] = useState('');
  const [isRecurring, setIsRecurring] = useState(true);
  const [durationValue, setDurationValue] = useState('4');
  const [durationUnit, setDurationUnit] = useState<RecurrenceDurationUnit>('weeks');
  const [startFriday, setStartFriday] = useState(selectedFriday);
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  // עריכת שמות זמנית בתוך תור האישור השבועי לפני אישור
  const [pendingNamesDraft, setPendingNamesDraft] = useState<Record<string, string>>({});

  const parsedFormNames = useMemo(() => parseFreeTextNames(rawNamesText), [rawNamesText]);

  const openNewForm = (initialKind: PackageTemplateKind) => {
    pricingTouchedRef.current = false;
    prevPayerIdRef.current = Number(activePayer?.id || 0);
    setEditingId(null);
    setKind(initialKind);
    setTitle(initialKind === 'multi' ? 'כולל' : '');
    setPackageCount(initialKind === 'multi' ? '10' : '1');
    setPricingMode(payerDefaultPricing);
    setQuantities({});
    setCustomPrices({});
    setRawNamesText('');
    setIsRecurring(true);
    setDurationValue('4');
    setDurationUnit('weeks');
    setStartFriday(selectedFriday);
    setNotes('');
    setFormOpen(true);
  };

  const openEditForm = (tpl: PayerRecurringPackage) => {
    pricingTouchedRef.current = false;
    prevPayerIdRef.current = Number(activePayer?.id || 0);
    setEditingId(tpl.id);
    setKind(tpl.kind);
    setTitle(tpl.title);
    setPackageCount(String(tpl.packageCount || 1));
    setPricingMode(tpl.pricingMode || payerDefaultPricing);
    const qMap: Record<number, number> = {};
    const cMap: Record<number, string> = {};
    for (const it of tpl.items || []) {
      qMap[it.productId] = it.quantity;
      if (it.customUnitPrice !== undefined) cMap[it.productId] = String(it.customUnitPrice);
    }
    setQuantities(qMap);
    setCustomPrices(cMap);
    setRawNamesText(tpl.rawNamesText || '');
    setIsRecurring(tpl.isRecurring);
    setDurationValue(String(tpl.durationValue || 4));
    setDurationUnit(tpl.durationUnit || 'weeks');
    setStartFriday(tpl.startFriday || selectedFriday);
    setNotes(tpl.notes || '');
    setFormOpen(true);
  };

  const computeItemsCost = (
    items: PayerPackageItem[],
    mode: DefaultPricingMode,
    count: number
  ): { perPackage: number; total: number } => {
    let perPkg = 0;
    for (const it of items) {
      const prod = products.find((p) => p.id === it.productId);
      if (!prod) continue;
      const unit = resolvePackageUnitPrice(
        prod,
        mode,
        activePayer?.custom_prices,
        it.customUnitPrice
      );
      perPkg += unit * it.quantity;
    }
    perPkg = round2(perPkg);
    return { perPackage: perPkg, total: round2(perPkg * Math.max(1, count)) };
  };

  const formItems: PayerPackageItem[] = useMemo(() => {
    const list: PayerPackageItem[] = [];
    for (const p of activeProducts) {
      const q = quantities[p.id] || 0;
      if (q <= 0) continue;
      const rawCp = customPrices[p.id];
      const cp =
        rawCp !== undefined && rawCp.trim() !== '' && !Number.isNaN(Number(rawCp))
          ? Number(rawCp)
          : undefined;
      list.push({
        productId: p.id,
        productName: p.name,
        quantity: q,
        ...(cp !== undefined ? { customUnitPrice: cp } : {}),
      });
    }
    return list;
  }, [activeProducts, quantities, customPrices]);

  const effectiveFormCount =
    kind === 'multi'
      ? Math.max(1, Number(packageCount) || parsedFormNames.length || 1)
      : 1;

  const formSummary = useMemo(
    () => computeItemsCost(formItems, pricingMode, effectiveFormCount),
    [formItems, pricingMode, effectiveFormCount, activePayer, products]
  );

  const [expandedDateMapId, setExpandedDateMapId] = useState<string | null>(null);
  const [namesModalTpl, setNamesModalTpl] = useState<PayerRecurringPackage | null>(null);
  const [namesModalRaw, setNamesModalRaw] = useState('');
  const [namesModalParsed, setNamesModalParsed] = useState<string[]>([]);

  // תבניות הממתינות לאישור ידני לשישי הנבחר (לא כולל ימי שישי שדולגו)
  const pendingForSelectedFriday = useMemo(() => {
    return payerTemplates.filter((tpl) => {
      if (!isFridayCoveredByTemplate(tpl, selectedFriday)) return false;
      if ((tpl.skippedFridays || []).includes(selectedFriday)) return false;
      if ((tpl.approvedFridays || []).includes(selectedFriday)) return false;
      // בדיקה אם כבר קיימת הזמנה פעילה מאושרת לאותה תבנית בשישי זה
      const alreadyCreated = allOrders.some(
        (o) =>
          o.friday_date === selectedFriday &&
          o.status !== 'cancelled' &&
          o.status !== 'deleted_by_vendor' &&
          o.status !== 'awaiting_approval' &&
          String(o.recurring_template_id || '').startsWith(`pr2:${tpl.id}:`)
      );
      return !alreadyCreated;
    });
  }, [payerTemplates, selectedFriday, allOrders]);

  /** יצירת הזמנות בפועל עבור תבנית ביום שישי נתון (אישור שבועי או יצירה מיידית/בדיעבד) */
  const materializeTemplateForFriday = async (
    tpl: PayerRecurringPackage,
    targetFriday: string,
    overrideRawNames?: string
  ): Promise<number> => {
    const payerId = tpl.payerUserId;
    const payerName = tpl.payerName;
    const payerUser = users.find((u) => Number(u.id) === Number(payerId));
    const names = parseFreeTextNames(
      overrideRawNames !== undefined ? overrideRawNames : tpl.rawNamesText
    );
    const count = tpl.kind === 'multi' ? Math.max(1, tpl.packageCount || names.length || 1) : 1;

    const apiItems = tpl.items
      .filter((it) => it.quantity > 0)
      .map((it) => {
        const prod = products.find((p) => p.id === it.productId);
        const unitPrice = prod
          ? resolvePackageUnitPrice(
              prod,
              tpl.pricingMode,
              payerUser?.custom_prices,
              it.customUnitPrice
            )
          : it.customUnitPrice ?? 0;
        return {
          product_id: it.productId,
          quantity: it.quantity,
          unit_price: unitPrice,
        };
      });

    if (apiItems.length === 0) {
      throw new Error('לא הוגדרו מוצרים במארז');
    }

    const recipients: string[] = [];
    if (tpl.kind === 'single') {
      recipients.push(tpl.title.trim() || payerName);
    } else {
      for (let i = 0; i < count; i++) {
        const person = names[i];
        recipients.push(person ? `${tpl.title} — ${person}` : `${tpl.title} #${i + 1}`);
      }
    }

    let created = 0;
    const pricingLabel = PRICING_MODE_LABELS[tpl.pricingMode] || 'מחיר רגיל';
    const extraSubs = tpl.extraSubPackages || [];
    const isBundle = tpl.kind === 'multi' || extraSubs.length > 0;
    const bundleId = isBundle ? `bundle:${tpl.id}:${targetFriday}` : null;
    const bundleName = isBundle ? tpl.title : null;

    for (let i = 0; i < recipients.length; i++) {
      const recName = recipients[i];
      const recId = `pr2:${tpl.id}:${targetFriday}:${i + 1}`;
      await apiFetch('/api/orders', {
        method: 'POST',
        body: JSON.stringify({
          friday_date: targetFriday,
          order_type: payerUser?.role === 'supplier' ? 'supplier' : 'customer',
          price_tier: payerUser?.role === 'supplier' ? 'supplier_price' : 'preorder_price',
          user_id: payerId,
          payer_id: payerId,
          payer_name: payerName,
          recipient_name: recName,
          recurring_template_id: recId,
          bundle_id: bundleId,
          bundle_name: bundleName,
          status: 'pending',
          notes: [tpl.notes?.trim(), `משלם: ${payerName} · ${pricingLabel}`]
            .filter(Boolean)
            .join(' | '),
          items: apiItems,
        }),
      });
      created += 1;
    }

    // תתי-מארזים נוספים באותו אגד (עם תכולה שונה, למשל 2 משפחות)
    for (let j = 0; j < extraSubs.length; j++) {
      const sub = extraSubs[j];
      const subItems = (sub.items || [])
        .filter((it) => it.quantity > 0)
        .map((it) => {
          const prod = products.find((p) => p.id === it.productId);
          const unitPrice = prod
            ? resolvePackageUnitPrice(prod, tpl.pricingMode, payerUser?.custom_prices, it.customUnitPrice)
            : it.customUnitPrice ?? 0;
          return { product_id: it.productId, quantity: it.quantity, unit_price: unitPrice };
        });
      if (subItems.length === 0) continue;
      await apiFetch('/api/orders', {
        method: 'POST',
        body: JSON.stringify({
          friday_date: targetFriday,
          order_type: payerUser?.role === 'supplier' ? 'supplier' : 'customer',
          price_tier: payerUser?.role === 'supplier' ? 'supplier_price' : 'preorder_price',
          user_id: payerId,
          payer_id: payerId,
          payer_name: payerName,
          recipient_name: sub.title.trim() || `${tpl.title} — נוסף ${j + 1}`,
          recurring_template_id: `pr2:${tpl.id}:${targetFriday}:extra:${sub.id}`,
          bundle_id: bundleId,
          bundle_name: bundleName,
          status: 'pending',
          notes: [tpl.notes?.trim(), `משלם: ${payerName} · ${pricingLabel}`]
            .filter(Boolean)
            .join(' | '),
          items: subItems,
        }),
      });
      created += 1;
    }
    return created;
  };

  const handleSaveTemplate = async (alsoCreateForSelectedFriday: boolean) => {
    if (!activePayer) {
      onError?.('יש לבחור משלם');
      return;
    }
    if (!title.trim()) {
      onError?.('יש להזין שם למארז / להזמנה (למשל "שרפי 1 - מעין" או "כולל")');
      return;
    }
    if (formItems.length === 0) {
      onError?.('יש לבחור לפחות מוצר אחד');
      return;
    }

    setBusy(true);
    try {
      const existing = editingId ? templates.find((t) => t.id === editingId) : null;
      const nextTpl: PayerRecurringPackage = {
        id: existing?.id || `pkg_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        payerUserId: activePayer.id,
        payerName: activePayer.name,
        kind,
        title: title.trim(),
        packageCount: kind === 'multi' ? effectiveFormCount : 1,
        pricingMode,
        items: formItems,
        rawNamesText: kind === 'multi' ? rawNamesText : '',
        isRecurring,
        durationValue: Math.max(1, Number(durationValue) || 1),
        durationUnit,
        startFriday: startFriday || selectedFriday,
        approvedFridays: existing?.approvedFridays || [],
        isActive: existing ? existing.isActive : true,
        notes: notes.trim(),
        updatedAt: new Date().toISOString(),
      };

      let createdCount = 0;
      if (alsoCreateForSelectedFriday) {
        createdCount = await materializeTemplateForFriday(nextTpl, selectedFriday);
        if (!nextTpl.approvedFridays.includes(selectedFriday)) {
          nextTpl.approvedFridays = [...nextTpl.approvedFridays, selectedFriday];
        }
      }

      const nextList = existing
        ? templates.map((t) => (t.id === existing.id ? nextTpl : t))
        : [nextTpl, ...templates];
      setTemplates(nextList);
      savePayerRecurringPackages(nextList, true);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
      await onRefresh();

      setFormOpen(false);
      setEditingId(null);
      if (alsoCreateForSelectedFriday) {
        onToast?.(
          `✓ נשמר והוכנסו ${createdCount} הזמנות לשישי ${formatShortFriday(selectedFriday)} תחת כרטסת ${activePayer.name}`
        );
      } else {
        onToast?.('✓ התבנית נשמרה ותמתין לאישור ידני בכל יום שישי');
      }
    } catch (err) {
      onError?.(err instanceof Error ? err.message : 'שגיאה בשמירה');
    } finally {
      setBusy(false);
    }
  };

  const getWeeklyNamesForTemplate = (tpl: PayerRecurringPackage, fri: string): string[] => {
    const saved = tpl.namesByFriday?.[fri];
    if (Array.isArray(saved) && saved.length > 0) return saved;
    if (pendingNamesDraft[tpl.id] !== undefined) return parseFreeTextNames(pendingNamesDraft[tpl.id]);
    return parseFreeTextNames(tpl.rawNamesText);
  };

  const openNamesModal = (tpl: PayerRecurringPackage) => {
    const existing = getWeeklyNamesForTemplate(tpl, selectedFriday);
    setNamesModalTpl(tpl);
    setNamesModalRaw(existing.join('\n'));
    setNamesModalParsed(existing);
  };

  const handleSaveWeeklyNames = () => {
    if (!namesModalTpl) return;
    const cleaned = parseFreeTextNames(namesModalRaw);
    const mapped = cleaned.slice(0, Math.max(1, namesModalTpl.packageCount));
    const nextList = templates.map((t) =>
      t.id === namesModalTpl.id
        ? {
            ...t,
            namesByFriday: { ...(t.namesByFriday || {}), [selectedFriday]: mapped },
            updatedAt: new Date().toISOString(),
          }
        : t
    );
    setTemplates(nextList);
    savePayerRecurringPackages(nextList, true);
    setPendingNamesDraft((prev) => ({ ...prev, [namesModalTpl.id]: mapped.join('\n') }));
    setNamesModalTpl(null);
    onToast?.(`✓ נשמרו ${mapped.length}/${namesModalTpl.packageCount} שמות לשישי ${formatShortFriday(selectedFriday)}`);
  };

  const handleApproveTemplate = async (tpl: PayerRecurringPackage) => {
    setBusy(true);
    try {
      const weeklyNames = getWeeklyNamesForTemplate(tpl, selectedFriday);
      const draftNames = weeklyNames.join('\n');
      const created = await materializeTemplateForFriday(tpl, selectedFriday, draftNames);
      const nextList = templates.map((t) =>
        t.id === tpl.id
          ? {
              ...t,
              rawNamesText: tpl.kind === 'multi' && draftNames ? draftNames : t.rawNamesText,
              namesByFriday:
                tpl.kind === 'multi' && weeklyNames.length > 0
                  ? { ...(t.namesByFriday || {}), [selectedFriday]: weeklyNames }
                  : t.namesByFriday,
              approvedFridays: Array.from(new Set([...(t.approvedFridays || []), selectedFriday])),
              updatedAt: new Date().toISOString(),
            }
          : t
      );
      setTemplates(nextList);
      savePayerRecurringPackages(nextList, true);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
      await onRefresh();
      onToast?.(
        `✓ אושר! ${created} הזמנות נכנסו לייצור ולכרטסת ${tpl.payerName} לשישי ${formatShortFriday(selectedFriday)}`
      );
    } catch (err) {
      onError?.(err instanceof Error ? err.message : 'שגיאה באישור התבנית');
    } finally {
      setBusy(false);
    }
  };

  const handleApproveAllPending = async () => {
    if (pendingForSelectedFriday.length === 0) return;
    setBusy(true);
    try {
      let totalCreated = 0;
      let nextList = [...templates];
      for (const tpl of pendingForSelectedFriday) {
        const weeklyNames = getWeeklyNamesForTemplate(tpl, selectedFriday);
        const draftNames = weeklyNames.join('\n');
        totalCreated += await materializeTemplateForFriday(tpl, selectedFriday, draftNames);
        nextList = nextList.map((t) =>
          t.id === tpl.id
            ? {
                ...t,
                rawNamesText: tpl.kind === 'multi' && draftNames ? draftNames : t.rawNamesText,
                namesByFriday:
                  tpl.kind === 'multi' && weeklyNames.length > 0
                    ? { ...(t.namesByFriday || {}), [selectedFriday]: weeklyNames }
                    : t.namesByFriday,
                approvedFridays: Array.from(new Set([...(t.approvedFridays || []), selectedFriday])),
                updatedAt: new Date().toISOString(),
              }
            : t
        );
      }
      setTemplates(nextList);
      savePayerRecurringPackages(nextList, true);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
      await onRefresh();
      onToast?.(
        `✓ אושרו כל ההזמנות (${totalCreated}) לשישי ${formatShortFriday(selectedFriday)}`
      );
    } catch (err) {
      onError?.(err instanceof Error ? err.message : 'שגיאה באישור הגורף');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleSkipFriday = (tplId: string, friIso: string) => {
    const nextList = templates.map((t) => {
      if (t.id !== tplId) return t;
      const curr = t.skippedFridays || [];
      const nextSkipped = curr.includes(friIso)
        ? curr.filter((d) => d !== friIso)
        : [...curr, friIso];
      return { ...t, skippedFridays: nextSkipped, updatedAt: new Date().toISOString() };
    });
    setTemplates(nextList);
    savePayerRecurringPackages(nextList, true);
  };

  const handleActivateFridayNow = async (tpl: PayerRecurringPackage, friIso: string) => {
    setBusy(true);
    try {
      const created = await materializeTemplateForFriday(tpl, friIso);
      const nextList = templates.map((t) =>
        t.id === tpl.id
          ? {
              ...t,
              skippedFridays: (t.skippedFridays || []).filter((d) => d !== friIso),
              approvedFridays: Array.from(new Set([...(t.approvedFridays || []), friIso])),
              updatedAt: new Date().toISOString(),
            }
          : t
      );
      setTemplates(nextList);
      savePayerRecurringPackages(nextList, true);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: true, force: true }).catch(() => false);
      await onRefresh();
      onToast?.(`✓ הופעלו ${created} הזמנות באגד ל-${formatShortFriday(friIso)} (חיוב בכרטסת עם מסירה או שישי 06:00)`);
    } catch (err) {
      onError?.(err instanceof Error ? err.message : 'שגיאה בהפעלת השישי');
    } finally {
      setBusy(false);
    }
  };

  const handleToggleActive = (id: string) => {
    const nextList = templates.map((t) =>
      t.id === id ? { ...t, isActive: !t.isActive, updatedAt: new Date().toISOString() } : t
    );
    setTemplates(nextList);
    savePayerRecurringPackages(nextList, true);
  };

  const handleDeleteTemplate = (id: string) => {
    const nextList = templates.filter((t) => t.id !== id);
    setTemplates(nextList);
    savePayerRecurringPackages(nextList, true);
    onToast?.('✓ התבנית הוסרה (הזמנות עבר לא נפגעו)');
  };

  return (
    <div className="bg-white rounded-3xl border border-[#E8D5BE] p-4 sm:p-5 space-y-4">
      {/* כותרת + בורר שישי אחד ממורכז + 2 כפתורי הוספה קומפקטיים */}
      <div className="flex flex-col gap-2.5 border-b border-[#F1E6D8] pb-3.5">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h3 className="text-sm sm:text-base font-extrabold text-slate-900 flex items-center gap-2">
            <RefreshCw className="w-4 h-4 text-[#C85A17]" />
            <span>הזמנות קבועות ומארזים {activePayer ? `— ${activePayer.name}` : ''}</span>
          </h3>

          {!fixedPayer && (
            <select
              value={selectedPayerId}
              onChange={(e) => setSelectedPayerId(Number(e.target.value))}
              className="px-3 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold text-slate-800"
            >
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({PRICING_MODE_LABELS[u.default_pricing_mode || 'regular']})
                </option>
              ))}
            </select>
          )}
        </div>

        {/* בורר תאריך אחד ממורכז ברוחב מלא */}
        <div className="w-full flex justify-center bg-[#FAF6F0] rounded-2xl px-3 py-2 border border-[#EFE4D6]">
          <FridaySelector value={selectedFriday} onChange={setSelectedFriday} />
        </div>

        {/* שורת הוספה קומפקטית אחת (2 עמודות שוות) */}
        <div className="grid grid-cols-2 gap-2 w-full">
          <button
            type="button"
            onClick={() => openNewForm('single')}
            className="h-9 w-full inline-flex items-center justify-center gap-1.5 px-3 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white text-xs font-extrabold"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>מארז בודד</span>
          </button>
          <button
            type="button"
            onClick={() => openNewForm('multi')}
            className="h-9 w-full inline-flex items-center justify-center gap-1.5 px-3 rounded-xl bg-[#C85A17] hover:bg-[#B24D12] text-white text-xs font-extrabold"
          >
            <Users className="w-3.5 h-3.5" />
            <span>אגד מארזים</span>
          </button>
        </div>
      </div>

      {/* תור אישור שבועי ידני ("ממתינים לאישור") */}
      {pendingForSelectedFriday.length > 0 && (
        <div className="rounded-2xl border-2 border-amber-300 bg-amber-50/70 p-3 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-xs sm:text-sm font-extrabold text-amber-950">
              <Clock className="w-4 h-4 text-amber-700 shrink-0" />
              <span>ממתינים לאישור ({pendingForSelectedFriday.length})</span>
            </div>
            {pendingForSelectedFriday.length > 1 && (
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleApproveAllPending()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-[11px] font-extrabold shrink-0"
              >
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>אשר הכל</span>
              </button>
            )}
          </div>

          <div className="space-y-2">
            {pendingForSelectedFriday.map((tpl) => {
              const weeklyNames = getWeeklyNamesForTemplate(tpl, selectedFriday);
              const costInfo = computeItemsCost(tpl.items, tpl.pricingMode, tpl.packageCount);
              const isMulti = tpl.kind === 'multi' || tpl.packageCount > 1;

              return (
                <div
                  key={tpl.id}
                  className="bg-white rounded-2xl border border-amber-200 p-3 flex items-center justify-between gap-2 flex-wrap"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <span className="font-extrabold text-sm text-slate-900">{tpl.title}</span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-amber-100 text-amber-900">
                        ממתין לאישור
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 mt-0.5 tabular-nums">
                      {isMulti ? `${tpl.packageCount} מארזים · ` : ''}
                      {tpl.items.map((it) => `${it.quantity}× ${it.productName}`).join(' · ')}
                      {' · '}
                      <strong className="text-slate-800">{formatILS(costInfo.total)}</strong>
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {isMulti && (
                      <button
                        type="button"
                        onClick={() => openNamesModal(tpl)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 text-[11px] font-extrabold tabular-nums"
                      >
                        <span>📋 טען שמות</span>
                        <span className="px-1.5 py-0.5 rounded-md bg-white text-[10px]">
                          {weeklyNames.length}/{tpl.packageCount}
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleApproveTemplate(tpl)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-[11px] font-extrabold"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>אשר לייצור</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* טופס יצירה / עריכה פשוט ונקי למובייל */}
      {formOpen && (
        <div className="rounded-2xl border-2 border-[#C85A17]/40 bg-[#FFFBF7] p-3.5 sm:p-4 space-y-3.5">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-sm font-extrabold text-slate-900">
              {editingId ? 'עריכת תבנית מארז' : 'הגדרת מארז / הזמנה קבועה'}
            </h4>
            <button
              type="button"
              onClick={() => setFormOpen(false)}
              className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {/* בחירת סוג: מארז בודד vs מארזים מרובים */}
          <div className="grid grid-cols-2 gap-2">
            {(
              [
                ['single', 'מארז בודד / ייחודי', 'למשל: שרפי 1 - מעין'],
                ['multi', 'מארזים קבועים מרובים', 'למשל: כולל (10 מארזים + שמות)'],
              ] as const
            ).map(([k, lbl, sub]) => (
              <button
                key={k}
                type="button"
                onClick={() => setKind(k)}
                className={`p-2.5 rounded-xl border text-right transition-colors ${
                  kind === k
                    ? 'border-[#C85A17] bg-orange-50/70 text-slate-900'
                    : 'border-[#E8D5BE] bg-white text-slate-600'
                }`}
              >
                <div className="text-xs font-extrabold">{lbl}</div>
                <div className="text-[10px] text-slate-500 mt-0.5">{sub}</div>
              </button>
            ))}
          </div>

          {/* שם + כמות מארזים */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <div className={kind === 'multi' ? 'sm:col-span-2' : 'sm:col-span-3'}>
              <label className="block text-[11px] font-bold text-slate-600 mb-1">
                {kind === 'multi' ? 'שם הקבוצה (למשל כולל)' : 'שם המארז / מקבל (למשל שרפי 1 - מעין)'}
              </label>
              <input
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder={kind === 'multi' ? 'כולל' : 'שרפי 1 - מעין'}
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-sm font-bold"
              />
            </div>
            {kind === 'multi' && (
              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">כמות מארזים</label>
                <input
                  type="number"
                  min={1}
                  dir="ltr"
                  value={packageCount}
                  onChange={(e) => setPackageCount(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-left text-sm font-extrabold tabular-nums"
                />
              </div>
            )}
          </div>

          {/* סוג תמחור (נמשך אוטומטית מהמשלם עם אפשרות דריסה) */}
          <div className="space-y-1">
            <label className="block text-[11px] font-bold text-slate-600">
              תמחור להזמנה זו (ברירת מחדל מהמשלם: {PRICING_MODE_LABELS[payerDefaultPricing]})
            </label>
            <div className="grid grid-cols-3 gap-1.5">
              {(['regular', 'cost', 'custom'] as const).map((pm) => (
                <button
                  key={pm}
                  type="button"
                  onClick={() => {
                    pricingTouchedRef.current = true;
                    setPricingMode(pm);
                  }}
                  className={`px-2 py-2 rounded-xl text-[11px] font-extrabold border transition-colors ${
                    pricingMode === pm
                      ? 'bg-[#1E242B] text-white border-[#1E242B]'
                      : 'bg-white text-slate-700 border-[#E8D5BE]'
                  }`}
                >
                  {PRICING_MODE_LABELS[pm]}
                </button>
              ))}
            </div>
          </div>

          {/* בחירת מוצרים למארז */}
          <div className="space-y-1.5">
            <label className="block text-[11px] font-bold text-slate-600">
              תכולת המארז (בחר כמויות מהמחירון):
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-56 overflow-y-auto p-2 rounded-xl bg-white border border-[#E8D5BE]">
              {activeProducts.map((p) => {
                const q = quantities[p.id] || 0;
                const unitPrice = resolvePackageUnitPrice(
                  p,
                  pricingMode,
                  activePayer?.custom_prices,
                  customPrices[p.id] !== undefined && customPrices[p.id].trim() !== ''
                    ? Number(customPrices[p.id])
                    : undefined
                );
                return (
                  <div
                    key={p.id}
                    className={`flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-xl border text-xs ${
                      q > 0 ? 'border-[#C85A17]/50 bg-orange-50/40' : 'border-slate-100'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="font-bold text-slate-800 truncate">{p.name}</div>
                      <div className="text-[10px] text-slate-500 tabular-nums">
                        {formatILS(unitPrice)} ליח׳
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      {pricingMode === 'custom' && q > 0 && (
                        <input
                          type="number"
                          min={0}
                          step="any"
                          dir="ltr"
                          placeholder={String(unitPrice)}
                          value={customPrices[p.id] ?? ''}
                          onChange={(e) =>
                            setCustomPrices((prev) => ({ ...prev, [p.id]: e.target.value }))
                          }
                          className="w-14 px-1.5 py-1 rounded-lg border border-[#E8D5BE] text-[11px] text-left tabular-nums"
                          title="מחיר מותאם ליחידה"
                        />
                      )}
                      <button
                        type="button"
                        onClick={() =>
                          setQuantities((prev) => ({
                            ...prev,
                            [p.id]: Math.max(0, (prev[p.id] || 0) - 1),
                          }))
                        }
                        className="w-7 h-7 rounded-lg bg-slate-100 hover:bg-slate-200 font-extrabold text-slate-700"
                      >
                        -
                      </button>
                      <span className="w-6 text-center font-extrabold tabular-nums">{q}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setQuantities((prev) => ({ ...prev, [p.id]: (prev[p.id] || 0) + 1 }))
                        }
                        className="w-7 h-7 rounded-lg bg-[#1E242B] text-white font-extrabold"
                      >
                        +
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* חלון טקסט חופשי להדבקת שמות (במארזים מרובים) */}
          {kind === 'multi' && (
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <label className="text-[11px] font-bold text-slate-600">
                  הדבקת שמות בטקסט חופשי (ירידת שורה או פסיק):
                </label>
                <span className="text-[11px] font-extrabold text-emerald-700 tabular-nums">
                  זוהו {parsedFormNames.length} שמות
                </span>
              </div>
              <textarea
                rows={3}
                value={rawNamesText}
                onChange={(e) => setRawNamesText(e.target.value)}
                placeholder={'ואלה שמות האנשים:\nיונתן שמחי, נועם כהן\nליאור סהור\n...'}
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs min-h-[88px]"
              />
              {parsedFormNames.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {parsedFormNames.map((nm, idx) => (
                    <span
                      key={`${nm}-${idx}`}
                      className="px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-900 text-[11px] font-bold"
                    >
                      {idx + 1}. {nm}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* הרצה קדימה כל שישי + משך (שבועות או חודשים) */}
          <div className="rounded-xl border border-[#E8D5BE] bg-white p-3 space-y-2.5">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={isRecurring}
                onChange={(e) => setIsRecurring(e.target.checked)}
                className="w-4 h-4 accent-[#C85A17]"
              />
              <span className="text-xs font-extrabold text-slate-800">
                רץ כל שישי קדימה (נפתח ב״ממתין לאישור״ בכל שבוע)
              </span>
            </label>

            {isRecurring && (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                <div>
                  <label className="block text-[10px] font-bold text-slate-500 mb-1">משך</label>
                  <div className="flex gap-1.5">
                    <input
                      type="number"
                      min={1}
                      max={52}
                      dir="ltr"
                      value={durationValue}
                      onChange={(e) => setDurationValue(e.target.value)}
                      className="w-16 px-2 py-1.5 rounded-lg border border-[#E8D5BE] text-xs font-extrabold text-left tabular-nums"
                    />
                    <select
                      value={durationUnit}
                      onChange={(e) => setDurationUnit(e.target.value as RecurrenceDurationUnit)}
                      className="flex-1 px-2 py-1.5 rounded-lg border border-[#E8D5BE] text-xs font-bold bg-[#FDFBF7]"
                    >
                      <option value="weeks">שבועות</option>
                      <option value="months">חודשים</option>
                    </select>
                  </div>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-[10px] font-bold text-slate-500 mb-1">
                    החל משישי (כולל עבר בדיעבד):
                  </label>
                  <FridaySelector value={startFriday} onChange={setStartFriday} />
                </div>
              </div>
            )}
          </div>

          {/* סיכום וכפתורי שמירה */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-2 border-t border-[#F1E6D8]">
            <div className="text-xs font-bold text-slate-700 tabular-nums">
              {kind === 'multi'
                ? `${effectiveFormCount} מארזים × ${formatILS(formSummary.perPackage)} = `
                : 'סה״כ למארז: '}
              <strong className="text-slate-900 text-sm">{formatILS(formSummary.total)}</strong>
            </div>
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveTemplate(false)}
                className="px-3.5 py-2 rounded-xl border border-[#1E242B] text-[#1E242B] hover:bg-slate-50 disabled:opacity-50 text-xs font-extrabold"
              >
                שמור כתבנית (ממתין לאישור)
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSaveTemplate(true)}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-extrabold"
              >
                {busy
                  ? 'שומר...'
                  : `שמור והכנס לשישי ${formatShortFriday(selectedFriday)}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* רשימת התבניות השמורות */}
      {payerTemplates.length === 0 ? (
        <div className="text-center py-6 text-xs text-slate-400">
          אין עדיין הזמנות קבועות מוגדרות למשלם זה. לחץ למעלה על ״מארז בודד״ או ״מארזים מרובים + שמות״.
        </div>
      ) : (
        <div className="space-y-2">
          {payerTemplates.map((tpl) => {
            const costInfo = computeItemsCost(tpl.items, tpl.pricingMode, tpl.packageCount);
            const namesCount = parseFreeTextNames(tpl.rawNamesText).length;
            const endFri = tpl.isRecurring
              ? computeRecurrenceEndFriday(tpl.startFriday, tpl.durationValue, tpl.durationUnit)
              : null;
            const isApprovedThisWeek = (tpl.approvedFridays || []).includes(selectedFriday);

            return (
              <div
                key={tpl.id}
                className={`rounded-2xl border p-3 flex flex-col gap-2 ${
                  tpl.isActive
                    ? 'border-[#E8D5BE] bg-[#FDFBF7]'
                    : 'border-slate-200 bg-slate-50 opacity-70'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <Package className="w-3.5 h-3.5 text-[#C85A17] shrink-0" />
                      <span className="font-extrabold text-sm text-slate-900">{tpl.title}</span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-white border border-[#E8D5BE] text-slate-700">
                        {tpl.kind === 'multi' ? `${tpl.packageCount} מארזים` : 'מארז בודד'}
                      </span>
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-blue-50 text-blue-800">
                        {PRICING_MODE_LABELS[tpl.pricingMode]}
                      </span>
                      {isApprovedThisWeek && (
                        <span className="px-2 py-0.5 rounded-full text-[10px] font-extrabold bg-emerald-100 text-emerald-800">
                          ✓ אושר ל-{formatShortFriday(selectedFriday)}
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-slate-600 mt-1">
                      {tpl.items.map((it) => `${it.quantity}× ${it.productName}`).join(' · ')}
                    </div>
                    <div className="flex items-center gap-2 flex-wrap text-[11px] text-slate-500 mt-1 tabular-nums">
                      <strong className="text-slate-900">סה״כ {formatILS(costInfo.total)}</strong>
                      {tpl.kind === 'multi' && namesCount > 0 && (
                        <span>· {namesCount} שמות</span>
                      )}
                      {tpl.isRecurring && endFri && (
                        <span>
                          · כל שישי ({tpl.durationValue}{' '}
                          {tpl.durationUnit === 'months' ? 'חודשים' : 'שבועות'}:{' '}
                          {formatShortFriday(tpl.startFriday)}–{formatShortFriday(endFri)})
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1 shrink-0">
                    {(tpl.kind === 'multi' || tpl.packageCount > 1) && (
                      <button
                        type="button"
                        onClick={() => openNamesModal(tpl)}
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 text-[10px] font-extrabold tabular-nums"
                        title="טען שמות לשישי הנבחר"
                      >
                        <span>📋 טען שמות</span>
                        <span>
                          ({getWeeklyNamesForTemplate(tpl, selectedFriday).length}/{tpl.packageCount})
                        </span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => openEditForm(tpl)}
                      className="p-1.5 rounded-lg text-slate-600 hover:bg-white border border-transparent hover:border-[#E8D5BE]"
                      title="ערוך"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleToggleActive(tpl.id)}
                      className="px-2 py-1 rounded-lg text-[10px] font-bold border border-[#E8D5BE] bg-white text-slate-700"
                    >
                      {tpl.isActive ? 'השהה' : 'הפעל'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteTemplate(tpl.id)}
                      className="p-1.5 rounded-lg text-red-500 hover:bg-red-50"
                      title="מחק תבנית"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* מפת תאריכי שישי של הסדרה (עתידית / פעילה / נמסרה / דולגה) + דלג/החזר/הפעל עכשיו */}
                {tpl.isRecurring && (() => {
                  const seriesDates = generateFridaySeries(
                    tpl.startFriday,
                    tpl.durationValue,
                    tpl.durationUnit
                  );
                  const isMapOpen = expandedDateMapId === tpl.id;
                  return (
                    <div className="pt-2 border-t border-[#EFE4D6] space-y-2">
                      <button
                        type="button"
                        onClick={() => setExpandedDateMapId(isMapOpen ? null : tpl.id)}
                        className="text-[11px] font-extrabold text-[#C85A17] hover:underline"
                      >
                        {isMapOpen
                          ? `הסתר מפת תאריכי שישי (${seriesDates.length})`
                          : `הצג מפת תאריכי שישי (${seriesDates.length} תאריכים בסדרה)`}
                      </button>

                      {isMapOpen && (
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                          {seriesDates.map((friIso) => {
                            const isSkipped = (tpl.skippedFridays || []).includes(friIso);
                            const isManuallyActivated = (tpl.approvedFridays || []).includes(friIso);
                            const matchingOrders = allOrders.filter(
                              (o) =>
                                o.friday_date === friIso &&
                                o.status !== 'cancelled' &&
                                o.status !== 'deleted_by_vendor' &&
                                (String(o.recurring_template_id || '').startsWith(`pr2:${tpl.id}:`) ||
                                  o.bundle_id === `bundle:${tpl.id}:${friIso}`)
                            );
                            const isDelivered =
                              matchingOrders.length > 0 &&
                              matchingOrders.every((o) => o.status === 'delivered');
                            const occStatus = getOccurrenceLifecycleStatus(friIso, {
                              isSkipped,
                              isDelivered,
                              isManuallyActivated: isManuallyActivated || matchingOrders.length > 0,
                            });
                            const badgeCls =
                              occStatus === 'delivered'
                                ? 'bg-emerald-100 text-emerald-800 border-emerald-200'
                                : occStatus === 'active'
                                ? 'bg-blue-100 text-blue-800 border-blue-200'
                                : occStatus === 'skipped'
                                ? 'bg-slate-200 text-slate-600 border-slate-300 line-through'
                                : 'bg-amber-50 text-amber-900 border-amber-200';

                            return (
                              <div
                                key={friIso}
                                className="px-2.5 py-1.5 rounded-xl bg-white border border-[#E8D5BE] flex items-center justify-between gap-2 text-[11px]"
                              >
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-extrabold text-slate-800 tabular-nums">
                                    {formatShortFriday(friIso)}
                                  </span>
                                  <span
                                    className={`px-1.5 py-0.5 rounded-full text-[10px] font-extrabold border ${badgeCls}`}
                                  >
                                    {OCCURRENCE_STATUS_LABELS[occStatus]}
                                  </span>
                                </div>
                                <div className="flex items-center gap-1 shrink-0">
                                  {!isSkipped && !isDelivered && matchingOrders.length === 0 && (
                                    <button
                                      type="button"
                                      disabled={busy}
                                      onClick={() => void handleActivateFridayNow(tpl, friIso)}
                                      className="px-2 py-0.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-extrabold disabled:opacity-50"
                                    >
                                      הפעל עכשיו
                                    </button>
                                  )}
                                  {!isDelivered && (
                                    <button
                                      type="button"
                                      onClick={() => handleToggleSkipFriday(tpl.id, friIso)}
                                      className="px-2 py-0.5 rounded-lg border border-[#E8D5BE] bg-[#FAF6F0] hover:bg-[#F3E9DC] text-slate-700 text-[10px] font-bold"
                                    >
                                      {isSkipped ? 'החזר' : 'דלג'}
                                    </button>
                                  )}
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            );
          })}
        </div>
      )}

      {/* מודאל טעינת שמות שבועית לאגד מארזים */}
      {namesModalTpl && (
        <div className="fixed inset-0 z-50 bg-black/55 flex items-center justify-center p-3">
          <div
            dir="rtl"
            className="w-full max-w-md bg-white rounded-3xl border border-[#E8D5BE] p-4 space-y-3 shadow-xl max-h-[85vh] flex flex-col text-xs"
          >
            <div className="flex items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-extrabold text-slate-900">
                  📋 טעינת שמות — {namesModalTpl.title} ({namesModalTpl.packageCount} מארזים)
                </h4>
                <div className="text-[11px] text-slate-500">
                  לשישי {formatShortFriday(selectedFriday)} בלבד
                </div>
              </div>
              <button
                type="button"
                onClick={() => setNamesModalTpl(null)}
                className="text-slate-500 font-bold px-2"
              >
                ✕
              </button>
            </div>

            <div className="space-y-1.5">
              <textarea
                rows={4}
                value={namesModalRaw}
                onChange={(e) => {
                  setNamesModalRaw(e.target.value);
                  setNamesModalParsed(parseFreeTextNames(e.target.value));
                }}
                placeholder="הדבק רשימת שמות מוואטסאפ (שם בכל שורה או מופרד בפסיקים — מספור ורווחים מנוקים אוטומטית)..."
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs min-h-[92px]"
              />
              <div className="flex items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setNamesModalParsed(parseFreeTextNames(namesModalRaw))}
                  className="px-3 py-1.5 rounded-xl bg-[#C85A17] hover:bg-[#b24d12] text-white font-extrabold inline-flex items-center gap-1"
                >
                  <span>📋 טען שמות</span>
                </button>
                <span className="font-extrabold tabular-nums">
                  {namesModalParsed.length === namesModalTpl.packageCount ? (
                    <span className="text-emerald-700">
                      ✓ התאמה מלאה ({namesModalParsed.length}/{namesModalTpl.packageCount})
                    </span>
                  ) : namesModalParsed.length < namesModalTpl.packageCount ? (
                    <span className="text-amber-700">
                      חסרים {namesModalTpl.packageCount - namesModalParsed.length} שמות ({namesModalParsed.length}/{namesModalTpl.packageCount})
                    </span>
                  ) : (
                    <span className="text-red-600">
                      עודף של {namesModalParsed.length - namesModalTpl.packageCount} שמות (יישמרו {namesModalTpl.packageCount} הראשונים)
                    </span>
                  )}
                </span>
              </div>
            </div>

            {/* תצוגה מקדימה ממוספרת 1..N */}
            <div className="overflow-y-auto flex-1 rounded-2xl border border-[#E8D5BE] bg-[#FAF6F0] p-2.5 space-y-1 max-h-48">
              {Array.from({ length: namesModalTpl.packageCount }, (_, idx) => {
                const name = namesModalParsed[idx] || '';
                return (
                  <div
                    key={idx}
                    className="flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-white border border-[#EFE4D6] text-[11px]"
                  >
                    <span className="font-black text-slate-400 tabular-nums w-5">
                      {idx + 1}.
                    </span>
                    <span className={`flex-1 font-bold truncate ${name ? 'text-slate-900' : 'text-slate-400 italic'}`}>
                      {name || `מארז #${idx + 1} (ללא שם)`}
                    </span>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1 border-t border-[#F1E6D8]">
              <button
                type="button"
                onClick={() => setNamesModalTpl(null)}
                className="px-3 py-2 rounded-xl border border-[#E8D5BE] text-slate-600 font-bold"
              >
                ביטול
              </button>
              <button
                type="button"
                onClick={handleSaveWeeklyNames}
                className="px-5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold"
              >
                שמור שמות לשישי זה
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
