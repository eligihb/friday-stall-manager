import React, { useEffect, useMemo, useState } from 'react';
import { getIsraelTodayISO } from '../lib/israelDate';
import {
  Check,
  CheckCheck,
  Copy,
  CreditCard,
  Edit3,
  Plus,
  RefreshCw,
  Trash2,
  UserCheck,
  Wallet,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { computeOrderCostAndPreorder } from '../lib/pricing';
import { formatFridayLabel, formatILS, PAYMENT_METHOD_LABELS } from '../lib/format';
import { matchProductFromText } from '../lib/freeTextSubsidizedParser';
import { pushLocalStateToCloud } from '../lib/supabaseSync';
import {
  formatPackageContentsText,
  kollelNamesOrPlaceholders,
  loadPayerLedgerPayments,
  loadRecurringTemplates,
  parseKollelNamesLines,
  parsePackageContentsText,
  RECURRING_FREQUENCY_LABELS,
  savePayerLedgerPayments,
  saveRecurringTemplates,
  type PayerLedgerPayment,
  type RecurringFrequency,
  type RecurringSubsidizedItem,
  type RecurringSubsidizedTemplate,
} from '../lib/subsidizedRecurring';
import type { AdminProduct, Order, PaymentMethod, SubsidizedEntity, SubsidizedPayment } from '../types';

interface QuickRowDraft {
  id: string;
  recipientName: string;
  overrideText: string;
  skipThisWeek: boolean;
  group: 'kollel' | 'family';
  existingOrderId?: number | null;
}

interface SubsidizedQuickControlPanelProps {
  fridayDate: string;
  products: AdminProduct[];
  orders: Order[];
  allOrders: Order[];
  entities: SubsidizedEntity[];
  overviewPayments: SubsidizedPayment[];
  defaultPayerName: string;
  onRefresh: () => Promise<void> | void;
  onToast: (msg: string) => void;
  onError: (msg: string) => void;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function computeItemsCost(items: RecurringSubsidizedItem[], products: AdminProduct[]): number {
  let sum = 0;
  for (const it of items) {
    const p = matchProductFromText(it.productName, products);
    if (p && it.quantity > 0) sum += p.cost_price * it.quantity;
  }
  return round2(sum);
}

function resolveApiItems(items: RecurringSubsidizedItem[], products: AdminProduct[]) {
  const out: Array<{ product_id: number; quantity: number }> = [];
  for (const it of items) {
    const p = matchProductFromText(it.productName, products);
    if (p && it.quantity > 0) {
      out.push({ product_id: p.id, quantity: it.quantity });
    }
  }
  return out;
}

function getPreviousFridayIso(iso: string): string {
  const d = new Date(`${iso}T12:00:00`);
  if (Number.isNaN(d.getTime())) return '';
  d.setDate(d.getDate() - 7);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function SubsidizedQuickControlPanel({
  fridayDate,
  products,
  orders,
  allOrders,
  entities,
  overviewPayments,
  defaultPayerName,
  onRefresh,
  onToast,
  onError,
}: SubsidizedQuickControlPanelProps) {
  const [activeTab, setActiveTab] = useState<'approval' | 'quick_edit' | 'ledger'>('approval');
  const [templates, setTemplates] = useState<RecurringSubsidizedTemplate[]>(() => loadRecurringTemplates());
  const [ledgerPayments, setLedgerPayments] = useState<PayerLedgerPayment[]>(() => loadPayerLedgerPayments());

  // רשימת משלמים ייחודית (מופרדת מתבניות המארז — לא קשיחה ליאיר שרפי בלבד)
  const payers = useMemo(() => {
    const set = new Set<string>();
    const def = (defaultPayerName || 'יאיר שרפי').trim();
    if (def) set.add(def);
    for (const t of templates) {
      if ((t.orderKind || 'subsidized') === 'subsidized' && t.payerName.trim()) {
        set.add(t.payerName.trim());
      }
    }
    for (const p of ledgerPayments) {
      if (p.payerName.trim()) set.add(p.payerName.trim());
    }
    return Array.from(set);
  }, [templates, ledgerPayments, defaultPayerName]);

  const [selectedPayer, setSelectedPayer] = useState<string>(() => (defaultPayerName || 'יאיר שרפי').trim());
  useEffect(() => {
    if (!payers.includes(selectedPayer) && payers.length > 0) {
      setSelectedPayer(payers[0]);
    }
  }, [payers, selectedPayer]);

  // שכפול/שיוך מארז למשלם אחר בלחיצת כפתור
  const [clonePayerOpen, setClonePayerOpen] = useState(false);
  const [clonePayerName, setClonePayerName] = useState('');

  // שדות העריכה המהירה בשנייה
  const payerTemplates = useMemo(
    () =>
      templates.filter(
        (t) =>
          (t.orderKind || 'subsidized') === 'subsidized' &&
          t.payerName.trim() === selectedPayer.trim()
      ),
    [templates, selectedPayer]
  );

  const [packageText, setPackageText] = useState('5 סאלוף, 5 לחוח');
  const [packageCount, setPackageCount] = useState(10);
  const [frequency, setFrequency] = useState<RecurringFrequency>('weekly');
  const [pasteNamesRaw, setPasteNamesRaw] = useState('');
  const [draftRows, setDraftRows] = useState<QuickRowDraft[]>([]);
  const [savingQuick, setSavingQuick] = useState(false);

  // סנכרון טיוטת העריכה המהירה בעת החלפת משלם / תאריך שישי / תבניות
  useEffect(() => {
    const activeWeekOrders = orders.filter(
      (o) =>
        o.friday_date === fridayDate &&
        o.status !== 'cancelled' &&
        o.status !== 'deleted_by_vendor'
    );
    const kollelTpls = payerTemplates.filter((t) => t.group === 'kollel');
    const baseTpl = kollelTpls[0] || payerTemplates[0];
    const baseText = baseTpl ? formatPackageContentsText(baseTpl.defaultItems) : '5 סאלוף, 5 לחוח';
    setPackageText(baseText);
    setFrequency(baseTpl?.frequency || 'weekly');

    const rows: QuickRowDraft[] = payerTemplates.map((tpl) => {
      const matchedOrder = activeWeekOrders.find(
        (o) =>
          o.recurring_template_id === tpl.id ||
          o.recipient_name.trim().toLowerCase() === tpl.recipientName.trim().toLowerCase()
      );
      const tplText = formatPackageContentsText(tpl.defaultItems);
      const orderText = matchedOrder?.items?.length
        ? matchedOrder.items.map((it) => `${it.quantity} ${it.product_name}`).join(', ')
        : '';
      const diffText =
        orderText && orderText !== baseText
          ? orderText
          : tplText && tplText !== baseText
          ? tplText
          : '';
      return {
        id: tpl.id,
        recipientName: matchedOrder?.recipient_name || tpl.recipientName,
        overrideText: diffText,
        skipThisWeek: !tpl.isActive,
        group: tpl.group,
        existingOrderId: matchedOrder?.id ?? null,
      };
    });
    setDraftRows(rows);
    setPackageCount(rows.length);
  }, [selectedPayer, fridayDate, payerTemplates, orders]);

  const parsedDefaultItems = useMemo(() => parsePackageContentsText(packageText), [packageText]);
  const unitPackageCost = useMemo(
    () => computeItemsCost(parsedDefaultItems, products),
    [parsedDefaultItems, products]
  );
  const unitPackagePreorder = useMemo(() => {
    const resolved = resolveApiItems(parsedDefaultItems, products);
    return computeOrderCostAndPreorder(resolved, products).preorderTotal;
  }, [parsedDefaultItems, products]);

  // שינוי כמות מארזים (יוצר/מקטין שורות 001, 002...)
  const handlePackageCountChange = (nextCountRaw: number) => {
    const nextCount = Math.max(0, Math.min(60, Math.floor(nextCountRaw || 0)));
    setPackageCount(nextCount);
    setDraftRows((prev) => {
      if (nextCount === prev.length) return prev;
      if (nextCount < prev.length) return prev.slice(0, nextCount);
      const added: QuickRowDraft[] = [];
      for (let i = prev.length; i < nextCount; i += 1) {
        const num = String(i + 1).padStart(3, '0');
        added.push({
          id: `${selectedPayer.replace(/\s+/g, '-')}-pkg-${num}-${Date.now()}-${i}`,
          recipientName: num,
          overrideText: '',
          skipThisWeek: false,
          group: 'kollel',
          existingOrderId: null,
        });
      }
      return [...prev, ...added];
    });
  };

  // החלת שמות מודבקים על השורות (מסנן שורות פתיחה; אם ריק — 001, 002...)
  const handleApplyPastedNamesToDraft = () => {
    const parsed = parseKollelNamesLines(pasteNamesRaw);
    const targetCount = Math.max(draftRows.length, parsed.length || packageCount || 1);
    const names = kollelNamesOrPlaceholders(pasteNamesRaw, targetCount);
    const payerNorm = selectedPayer.trim();
    const filtered = names.filter((n) => n.trim() !== payerNorm);

    setDraftRows((prev) => {
      const next: QuickRowDraft[] = [];
      for (let i = 0; i < filtered.length; i += 1) {
        const existing = prev[i];
        next.push(
          existing
            ? { ...existing, recipientName: filtered[i] }
            : {
                id: `${selectedPayer.replace(/\s+/g, '-')}-pkg-${String(i + 1).padStart(3, '0')}-${Date.now()}-${i}`,
                recipientName: filtered[i],
                overrideText: '',
                skipThisWeek: false,
                group: 'kollel',
                existingOrderId: null,
              }
        );
      }
      return next;
    });
    setPackageCount(filtered.length);
    setPasteNamesRaw('');
    onToast(
      parsed.length > 0
        ? `✓ הוזנו ${filtered.length} שמות (שורות פתיחה סוננו אוטומטית)`
        : `✓ נוצרו ${filtered.length} שמות ממוספרים אוטומטית (001–${String(filtered.length).padStart(3, '0')})`
    );
  };

  // שכפול/שיוך תבנית מארז למשלם אחר בלחיצת כפתור
  const handleCloneToPayer = () => {
    const targetPayer = clonePayerName.trim();
    if (!targetPayer) {
      onError('יש להזין שם משלם חדש');
      return;
    }
    const baseItems = parsedDefaultItems.length > 0 ? parsedDefaultItems : [{ productName: 'סאלוף', quantity: 3 }];
    const count = Math.max(1, packageCount || 1);
    const slug = targetPayer.replace(/\s+/g, '-').slice(0, 20);
    const cloned: RecurringSubsidizedTemplate[] = Array.from({ length: count }, (_, i) => {
      const code = String(i + 1).padStart(3, '0');
      return {
        id: `sub-${slug}-${code}-${Date.now()}-${i}`,
        recipientName: code,
        group: 'kollel',
        payerName: targetPayer,
        isRecurring: frequency !== 'once',
        isActive: true,
        billingCycle: 'monthly',
        frequency,
        orderKind: 'subsidized',
        defaultItems: baseItems.map((it) => ({ ...it })),
      };
    });
    const nextAll = [...templates, ...cloned];
    setTemplates(nextAll);
    saveRecurringTemplates(nextAll);
    setSelectedPayer(targetPayer);
    setClonePayerName('');
    setClonePayerOpen(false);
    onToast(`✓ שוכפלו ${count} מארזים עם אותה תכולה ומחיר עלות אל "${targetPayer}"`);
  };

  // כפתורי עדכון בלחיצה אחת: רק קדימה (תבנית) / רק לשבוע הנוכחי / גם לשישי הזה וגם קדימה
  const applyQuickChanges = async (mode: 'this_week_only' | 'future_only' | 'both') => {
    const alsoSaveTemplate = mode === 'future_only' || mode === 'both';
    const updateCurrentFriday = mode === 'this_week_only' || mode === 'both';
    const payerNorm = selectedPayer.trim();
    const defaultApiItems = resolveApiItems(parsedDefaultItems, products);
    if (defaultApiItems.length === 0) {
      onError('לא זוהו מוצרים תקינים בתכולת המארז (לדוגמה: 3 סאלוף, 2 לחוח)');
      return;
    }

    setSavingQuick(true);
    onError('');
    try {
      // 1. אם נבחר "קדימה" או "גם לשישי הזה וגם קדימה" — שמירת תבניות למשלם הנוכחי
      if (alsoSaveTemplate) {
        const otherTemplates = templates.filter(
          (t) =>
            (t.orderKind || 'subsidized') !== 'subsidized' ||
            t.payerName.trim() !== payerNorm
        );
        const updatedForPayer: RecurringSubsidizedTemplate[] = draftRows
          .filter((r) => r.recipientName.trim() && r.recipientName.trim() !== payerNorm)
          .map((r) => {
            const rowItems = r.overrideText.trim()
              ? parsePackageContentsText(r.overrideText)
              : parsedDefaultItems;
            return {
              id: r.id,
              recipientName: r.recipientName.trim(),
              group: r.group,
              payerName: payerNorm,
              isRecurring: frequency !== 'once',
              isActive: !r.skipThisWeek,
              billingCycle: 'monthly',
              frequency,
              orderKind: 'subsidized',
              defaultItems: rowItems.length > 0 ? rowItems : parsedDefaultItems,
            };
          });
        const merged = [...otherTemplates, ...updatedForPayer];
        setTemplates(merged);
        saveRecurringTemplates(merged);
      }

      // 2. עדכון/יצירה/דילוג של הזמנות השבוע הנוכחי (כשנבחר לשישי הזה)
      let touched = 0;
      if (updateCurrentFriday) {
        const matchedEntity =
          entities.find((e) => e.name.includes(payerNorm)) || entities[0] || null;

        for (const row of draftRows) {
          const cleanName = row.recipientName.trim();
          if (!cleanName || cleanName === payerNorm) continue;

          if (row.skipThisWeek) {
            if (row.existingOrderId) {
              await apiFetch(`/api/orders/${row.existingOrderId}`, { method: 'DELETE' });
              touched += 1;
            }
            continue;
          }

          const rowItems = row.overrideText.trim()
            ? resolveApiItems(parsePackageContentsText(row.overrideText), products)
            : defaultApiItems;
          if (rowItems.length === 0) continue;

          if (row.existingOrderId) {
            await apiFetch(`/api/orders/${row.existingOrderId}`, {
              method: 'PUT',
              body: JSON.stringify({
                recipient_name: cleanName,
                payer_name: payerNorm,
                items: rowItems,
                notes: `מסובסד (${payerNorm})`,
              }),
            });
          } else {
            await apiFetch('/api/orders', {
              method: 'POST',
              body: JSON.stringify({
                friday_date: fridayDate,
                order_type: 'charity',
                source: 'manual',
                recurring_template_id: row.id,
                subsidized_entity_id: matchedEntity ? matchedEntity.id : null,
                recipient_name: cleanName,
                payer_name: payerNorm,
                notes: `מסובסד (${payerNorm})`,
                items: rowItems,
              }),
            });
          }
          touched += 1;
        }

        await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
        await onRefresh();
      }
      onToast(
        mode === 'future_only'
          ? '✓ תבנית המארז נשמרה קדימה לשבועות הבאים (הזמנות השבוע הנוכחי לא שונו)'
          : mode === 'both'
          ? `✓ עודכנו ${touched} מארזים לשישי הזה ונשמרו קדימה כתבנית קבועה`
          : `✓ עודכנו ${touched} מארזים לשבוע הנוכחי בלבד (התבנית הקבועה לא שונתה)`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : 'שגיאה בעדכון המארזים');
    } finally {
      setSavingQuick(false);
    }
  };

  // ===== חלק ג': אישור שבועי להזמנות מתחדשות ("הוראת קבע" — גם לקבועים וגם למסובסדות) =====
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [approvingAll, setApprovingAll] = useState(false);
  const [newRegularName, setNewRegularName] = useState('');
  const [newRegularItems, setNewRegularItems] = useState('3 סאלוף, 2 לחוח');
  const [newRegularFreq, setNewRegularFreq] = useState<RecurringFrequency>('weekly');

  const pendingWeeklyTemplates = useMemo(() => {
    const activeWeekAll = allOrders.filter(
      (o) =>
        o.friday_date === fridayDate &&
        o.status !== 'cancelled' &&
        o.status !== 'deleted_by_vendor'
    );
    const existingIds = new Set(
      activeWeekAll.map((o) => o.recurring_template_id).filter(Boolean) as string[]
    );
    const existingNames = new Set(
      activeWeekAll.map((o) => o.recipient_name.trim().toLowerCase())
    );
    return templates.filter((t) => {
      if (!t.isActive || !t.isRecurring || t.frequency === 'once') return false;
      if (t.defaultItems.length === 0) return false;
      // המשלם עצמו אינו מקבל מארז
      if ((t.orderKind || 'subsidized') === 'subsidized' && t.recipientName.trim() === t.payerName.trim()) {
        return false;
      }
      if (existingIds.has(t.id)) return false;
      if (existingNames.has(t.recipientName.trim().toLowerCase())) return false;
      return true;
    });
  }, [templates, allOrders, fridayDate]);

  const approveSingleTemplate = async (tpl: RecurringSubsidizedTemplate, refreshAfter = true) => {
    const items = resolveApiItems(tpl.defaultItems, products);
    if (items.length === 0) {
      onError(`לא נמצאו מוצרים תואמים לתבנית "${tpl.recipientName}"`);
      return false;
    }
    const isRegular = tpl.orderKind === 'regular';
    const matchedEntity = !isRegular
      ? entities.find((e) => e.name.includes(tpl.payerName)) || entities[0] || null
      : null;
    await apiFetch('/api/orders', {
      method: 'POST',
      body: JSON.stringify({
        friday_date: fridayDate,
        order_type: isRegular ? 'customer' : 'charity',
        price_tier: isRegular ? 'preorder_price' : 'charity',
        source: 'auto',
        recurring_template_id: tpl.id,
        subsidized_entity_id: matchedEntity ? matchedEntity.id : null,
        recipient_name: tpl.recipientName,
        notes: isRegular
          ? `הוראת קבע מתחדשת (${RECURRING_FREQUENCY_LABELS[tpl.frequency || 'weekly']})`
          : `הזמנה מתחדשת (${tpl.payerName} · אושר לשבוע)`,
        items,
      }),
    });
    if (refreshAfter) {
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      await onRefresh();
    }
    return true;
  };

  const handleApproveOne = async (tpl: RecurringSubsidizedTemplate) => {
    setApprovingId(tpl.id);
    onError('');
    try {
      const ok = await approveSingleTemplate(tpl, true);
      if (ok) onToast(`✓ "${tpl.recipientName}" אושר והפך להזמנה פעילה לשבוע זה`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'שגיאה באישור ההזמנה המתחדשת');
    } finally {
      setApprovingId(null);
    }
  };

  const handleApproveAll = async () => {
    if (pendingWeeklyTemplates.length === 0) return;
    setApprovingAll(true);
    onError('');
    try {
      let count = 0;
      for (const tpl of pendingWeeklyTemplates) {
        const ok = await approveSingleTemplate(tpl, false);
        if (ok) count += 1;
      }
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      await onRefresh();
      onToast(`✓ אושרו ${count} הזמנות מתחדשות לשבוע זה`);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'שגיאה באישור כל ההזמנות');
    } finally {
      setApprovingAll(false);
    }
  };

  const handleAddRegularStandingOrder = (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = newRegularName.trim();
    const items = parsePackageContentsText(newRegularItems);
    if (!cleanName || items.length === 0) {
      onError('יש להזין שם לקוח קבוע ותכולה (לדוגמה: 3 סאלוף, 2 לחוח)');
      return;
    }
    const tpl: RecurringSubsidizedTemplate = {
      id: `reg-standing-${Date.now()}`,
      recipientName: cleanName,
      group: 'family',
      payerName: cleanName,
      isRecurring: true,
      isActive: true,
      billingCycle: 'monthly',
      frequency: newRegularFreq,
      orderKind: 'regular',
      defaultItems: items,
    };
    const next = [...templates, tpl];
    setTemplates(next);
    saveRecurringTemplates(next);
    setNewRegularName('');
    onToast(`✓ "${cleanName}" נוסף לרשימת הוראות הקבע לאישור שבועי`);
  };

  // ===== חלק ב': כרטסת משלם (לפי מחיר עלות) =====
  const [payAmount, setPayAmount] = useState('');
  const [payDate, setPayDate] = useState(() => getIsraelTodayISO());
  const [payMethod, setPayMethod] = useState<PaymentMethod>('cash');
  const [payNotes, setPayNotes] = useState('');

  const ledgerStats = useMemo(() => {
    const payerNorm = selectedPayer.trim();
    const prevFri = getPreviousFridayIso(fridayDate);

    // סינון כל ההזמנות המסובסדות של המשלם הנבחר (לא כולל את המשלם עצמו כמקבל מארז)
    const payerTplIds = new Set(
      templates
        .filter((t) => (t.orderKind || 'subsidized') === 'subsidized' && t.payerName.trim() === payerNorm)
        .map((t) => t.id)
    );
    const matchingOrders = allOrders.filter((o) => {
      if (o.order_type !== 'charity') return false;
      if (o.status === 'cancelled' || o.status === 'deleted_by_vendor') return false;
      if (o.recipient_name.trim() === payerNorm) return false;
      const byTpl = Boolean(o.recurring_template_id && payerTplIds.has(o.recurring_template_id));
      const byNote = String(o.notes || '').includes(payerNorm);
      const isDefaultPayer = payerNorm === (defaultPayerName || 'יאיר שרפי').trim();
      return byTpl || byNote || (isDefaultPayer && !String(o.notes || '').includes('מסובסד ('));
    });

    // קיבוץ לפי יום שישי (עלות + שווי הזמנה מוקדמת)
    const byWeek = new Map<string, { friday: string; packages: number; cost: number; preorder: number }>();
    for (const o of matchingOrders) {
      const f = o.friday_date || fridayDate;
      const cur = byWeek.get(f) || { friday: f, packages: 0, cost: 0, preorder: 0 };
      const dual = computeOrderCostAndPreorder(o.items || [], products);
      const ordCost =
        dual.costTotal > 0
          ? dual.costTotal
          : typeof o.estimated_cost === 'number' && o.estimated_cost > 0
          ? o.estimated_cost
          : 0;
      cur.packages += 1;
      cur.cost = round2(cur.cost + ordCost);
      cur.preorder = round2(cur.preorder + dual.preorderTotal);
      byWeek.set(f, cur);
    }

    const weeksHistory = Array.from(byWeek.values()).sort((a, b) => b.friday.localeCompare(a.friday));
    const activeDraftCount = draftRows.filter((r) => !r.skipThisWeek).length;
    const currentWeek = byWeek.get(fridayDate) || {
      friday: fridayDate,
      packages: activeDraftCount,
      cost: round2(activeDraftCount * unitPackageCost),
      preorder: round2(activeDraftCount * unitPackagePreorder),
    };
    const prevWeek = prevFri
      ? byWeek.get(prevFri) || { friday: prevFri, packages: 0, cost: 0, preorder: 0 }
      : null;

    // חיוב שבועי צפוי (לפי כמות מארזים × עלות למארז)
    const weeklyChargeEstimate =
      currentWeek.cost > 0
        ? currentWeek.cost
        : round2(Math.max(1, activeDraftCount) * unitPackageCost);

    const totalChargesAllWeeks = round2(weeksHistory.reduce((s, w) => s + w.cost, 0));
    const totalPreorderAllWeeks = round2(weeksHistory.reduce((s, w) => s + w.preorder, 0));

    // תשלומים בפועל (כרטסת משלם + תשלומים קיימים מה-overview שמשויכים למשלם)
    const localPayerPayments = ledgerPayments.filter((p) => p.payerName.trim() === payerNorm);
    const matchingOverviewPayments = overviewPayments.filter((p) => {
      const ent = entities.find((e) => e.id === p.entity_id);
      const isDefaultPayer = payerNorm === (defaultPayerName || 'יאיר שרפי').trim();
      return (
        String(p.notes || '').includes(payerNorm) ||
        (ent && ent.name.includes(payerNorm)) ||
        (isDefaultPayer && ent && (ent.name.includes('כולל') || ent.name.includes('שרפי')))
      );
    });

    const totalPaid = round2(
      localPayerPayments.reduce((s, p) => s + p.amount, 0) +
        matchingOverviewPayments.reduce((s, p) => s + Number(p.amount || 0), 0)
    );
    const rollingBalance = round2(totalPaid - totalChargesAllWeeks);
    const coveredFridaysAhead =
      rollingBalance > 0 && weeklyChargeEstimate > 0
        ? Math.floor(rollingBalance / weeklyChargeEstimate)
        : 0;

    return {
      currentWeek,
      prevWeek,
      weeksHistory,
      weeklyChargeEstimate,
      totalChargesAllWeeks,
      totalPreorderAllWeeks,
      totalPaid,
      rollingBalance,
      coveredFridaysAhead,
      localPayerPayments,
      matchingOverviewPayments,
    };
  }, [
    selectedPayer,
    fridayDate,
    templates,
    allOrders,
    products,
    draftRows,
    unitPackageCost,
    ledgerPayments,
    overviewPayments,
    entities,
    defaultPayerName,
  ]);

  const handleAddLedgerPayment = (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(payAmount);
    if (!amt || amt <= 0) {
      onError('יש להזין סכום תשלום חיובי');
      return;
    }
    const nextItem: PayerLedgerPayment = {
      id: `plp-${Date.now()}`,
      payerName: selectedPayer.trim(),
      amount: round2(amt),
      date: payDate || getIsraelTodayISO(),
      paymentMethod: payMethod,
      notes: payNotes.trim(),
    };
    const next = [nextItem, ...ledgerPayments];
    setLedgerPayments(next);
    savePayerLedgerPayments(next);
    setPayAmount('');
    setPayNotes('');
    onToast(`✓ נקלט תשלום ${formatILS(amt)} בכרטסת ${selectedPayer}`);
  };

  const handleDeleteLedgerPayment = (id: string) => {
    const next = ledgerPayments.filter((p) => p.id !== id);
    setLedgerPayments(next);
    savePayerLedgerPayments(next);
    onToast('✓ רשומת התשלום נמחקה');
  };

  return (
    <div className="bg-white rounded-3xl border border-[#E8D5BE] shadow-soft overflow-hidden">
      {/* סרגל לשוניות עליון */}
      <div className="px-4 py-3 bg-[#FAF6F0] border-b border-[#E8D5BE] flex flex-wrap items-center justify-between gap-2">
        <div className="inline-flex flex-wrap gap-1 p-1 rounded-xl bg-white border border-[#E8D5BE]">
          <button
            type="button"
            onClick={() => setActiveTab('approval')}
            className={`px-3 py-1.5 rounded-lg text-xs font-extrabold inline-flex items-center gap-1.5 ${
              activeTab === 'approval' ? 'bg-[#1E242B] text-white' : 'text-slate-700 hover:bg-[#FAF6F0]'
            }`}
          >
            <UserCheck className="w-3.5 h-3.5" />
            <span>אישור שבועי למתחדשות</span>
            {pendingWeeklyTemplates.length > 0 && (
              <span className="px-1.5 py-0.2 rounded-full bg-amber-500 text-white text-[10px]">
                {pendingWeeklyTemplates.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('quick_edit')}
            className={`px-3 py-1.5 rounded-lg text-xs font-extrabold inline-flex items-center gap-1.5 ${
              activeTab === 'quick_edit' ? 'bg-purple-700 text-white' : 'text-slate-700 hover:bg-[#FAF6F0]'
            }`}
          >
            <Edit3 className="w-3.5 h-3.5" />
            <span>עריכה מהירה למארזים</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('ledger')}
            className={`px-3 py-1.5 rounded-lg text-xs font-extrabold inline-flex items-center gap-1.5 ${
              activeTab === 'ledger' ? 'bg-emerald-700 text-white' : 'text-slate-700 hover:bg-[#FAF6F0]'
            }`}
          >
            <Wallet className="w-3.5 h-3.5" />
            <span>כרטסת משלמים (עלות)</span>
          </button>
        </div>

        {/* בחירת משלם + שכפול למשלם אחר */}
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-[11px] font-bold text-slate-600">משלם:</span>
          <select
            value={selectedPayer}
            onChange={(e) => setSelectedPayer(e.target.value)}
            className="px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-white text-xs font-extrabold text-slate-900"
          >
            {payers.map((p) => (
              <option key={p} value={p}>
                {p}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => setClonePayerOpen((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-purple-300 bg-purple-50 hover:bg-purple-100 text-purple-900 text-[11px] font-extrabold"
          >
            <Copy className="w-3 h-3" />
            <span>שכפל למשלם אחר</span>
          </button>
        </div>
      </div>

      {/* טופס שכפול/שיוך מארז למשלם אחר בלחיצת כפתור */}
      {clonePayerOpen && (
        <div className="px-4 py-3 bg-purple-50/70 border-b border-purple-200 flex flex-wrap items-center gap-2">
          <span className="text-xs font-extrabold text-purple-950">
            שכפל תבנית מארז ({packageText || 'תכולה נוכחית'}, {packageCount} מארזים · עלות {formatILS(unitPackageCost)} למארז) למשלם:
          </span>
          <input
            type="text"
            value={clonePayerName}
            onChange={(e) => setClonePayerName(e.target.value)}
            placeholder="שם המשלם החדש..."
            className="px-2.5 py-1.5 rounded-lg border border-purple-300 bg-white text-xs font-bold flex-1 min-w-[160px]"
          />
          <button
            type="button"
            onClick={handleCloneToPayer}
            className="px-3 py-1.5 rounded-lg bg-purple-700 hover:bg-purple-800 text-white text-xs font-extrabold"
          >
            שייך ושכפל עכשיו
          </button>
        </div>
      )}

      <div className="p-4">
        {/* === טאב 1: אישור שבועי להזמנות מתחדשות ("הוראת קבע") === */}
        {activeTab === 'approval' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900">
                  רשימת המתנה שבועית — הוראות קבע ({formatFridayLabel(fridayDate)})
                </h3>
                <p className="text-xs text-slate-500">
                  הזמנות מתחדשות (מסובסדות ולקוחות קבועים) ממתינות כאן ולא נכנסות אוטומטית עד שתלחץ &quot;אשר לשבוע זה&quot;.
                </p>
              </div>
              {pendingWeeklyTemplates.length > 0 && (
                <button
                  type="button"
                  disabled={approvingAll}
                  onClick={() => void handleApproveAll()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-extrabold"
                >
                  <CheckCheck className="w-4 h-4" />
                  <span>{approvingAll ? 'מאשר...' : `אשר הכל (${pendingWeeklyTemplates.length})`}</span>
                </button>
              )}
            </div>

            {pendingWeeklyTemplates.length === 0 ? (
              <div className="p-4 rounded-2xl bg-emerald-50/70 border border-emerald-200 text-xs font-bold text-emerald-900 text-center">
                ✓ כל הוראות הקבע לשבוע {formatFridayLabel(fridayDate)} כבר אושרו והפכו להזמנות פעילות.
              </div>
            ) : (
              <div className="rounded-2xl border border-[#E8D5BE] divide-y divide-[#F1E6D8] overflow-hidden">
                {pendingWeeklyTemplates.map((tpl) => {
                  const isReg = tpl.orderKind === 'regular';
                  const cost = computeItemsCost(tpl.defaultItems, products);
                  return (
                    <div
                      key={tpl.id}
                      className="px-3 py-2.5 bg-white flex flex-wrap items-center justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-extrabold text-xs text-slate-900">{tpl.recipientName}</span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              isReg
                                ? 'bg-sky-100 text-sky-900'
                                : 'bg-purple-100 text-purple-900'
                            }`}
                          >
                            {isReg ? 'לקוח קבוע' : `מסובסד · ${tpl.payerName}`}
                          </span>
                          <span className="text-[10px] font-bold text-slate-500">
                            {RECURRING_FREQUENCY_LABELS[tpl.frequency || 'weekly']}
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-600 mt-0.5">
                          {formatPackageContentsText(tpl.defaultItems)}
                          {!isReg && cost > 0 ? ` · עלות ${formatILS(cost)}` : ''}
                        </div>
                      </div>
                      <button
                        type="button"
                        disabled={approvingId === tpl.id || approvingAll}
                        onClick={() => void handleApproveOne(tpl)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-[#1E242B] hover:bg-slate-800 disabled:opacity-50 text-white text-xs font-extrabold shrink-0"
                      >
                        <Check className="w-3.5 h-3.5" />
                        <span>{approvingId === tpl.id ? 'מאשר...' : 'אשר לשבוע זה'}</span>
                      </button>
                    </div>
                  );
                })}
              </div>
            )}

            {/* הוספת הוראת קבע מהירה ללקוח קבוע רגיל */}
            <form
              onSubmit={handleAddRegularStandingOrder}
              className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] flex flex-wrap items-center gap-2"
            >
              <span className="text-xs font-extrabold text-slate-800">+ הוראת קבע ללקוח קבוע:</span>
              <input
                type="text"
                value={newRegularName}
                onChange={(e) => setNewRegularName(e.target.value)}
                placeholder="שם לקוח"
                className="px-2.5 py-1.5 rounded-lg border border-[#E8D5BE] bg-white text-xs font-bold w-36"
              />
              <input
                type="text"
                value={newRegularItems}
                onChange={(e) => setNewRegularItems(e.target.value)}
                placeholder="3 סאלוף, 2 לחוח"
                className="px-2.5 py-1.5 rounded-lg border border-[#E8D5BE] bg-white text-xs flex-1 min-w-[150px]"
              />
              <select
                value={newRegularFreq}
                onChange={(e) => setNewRegularFreq(e.target.value as RecurringFrequency)}
                className="px-2 py-1.5 rounded-lg border border-[#E8D5BE] bg-white text-xs font-bold"
              >
                {Object.entries(RECURRING_FREQUENCY_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#C85A17] hover:bg-[#A9440F] text-white text-xs font-extrabold"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>הוסף לרשימת המתנה</span>
              </button>
            </form>
          </div>
        )}

        {/* === טאב 2: אזור עריכה מהיר למארזים מסובסדים === */}
        {activeTab === 'quick_edit' && (
          <div className="space-y-3">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
              <div className="md:col-span-6">
                <label className="block text-xs font-extrabold text-slate-700 mb-1">
                  תכולת מארז (למשל: 3 סאלוף, 2 לחוח, 2 פרנה)
                </label>
                <input
                  type="text"
                  value={packageText}
                  onChange={(e) => setPackageText(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold"
                />
                <div className="text-[11px] text-purple-800 font-bold mt-1 tabular-nums">
                  עלות מחושבת למארז: {formatILS(unitPackageCost)} · סה״כ ל-{draftRows.filter((r) => !r.skipThisWeek).length} מארזים פעילים:{' '}
                  {formatILS(round2(draftRows.filter((r) => !r.skipThisWeek).length * unitPackageCost))}
                </div>
              </div>
              <div className="md:col-span-3">
                <label className="block text-xs font-extrabold text-slate-700 mb-1">כמות מארזים</label>
                <input
                  type="number"
                  min={0}
                  max={60}
                  dir="ltr"
                  value={packageCount}
                  onChange={(e) => handlePackageCountChange(Number(e.target.value))}
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm font-extrabold tabular-nums"
                />
              </div>
              <div className="md:col-span-3">
                <label className="block text-xs font-extrabold text-slate-700 mb-1">תדירות מתחדשת</label>
                <select
                  value={frequency}
                  onChange={(e) => setFrequency(e.target.value as RecurringFrequency)}
                  className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold"
                >
                  {Object.entries(RECURRING_FREQUENCY_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {/* הדבקת שמות מהירה עם סינון שורות פתיחה ויצירת 001, 002... אוטומטית */}
            <div className="p-2.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] flex flex-col sm:flex-row gap-2">
              <textarea
                rows={2}
                value={pasteNamesRaw}
                onChange={(e) => setPasteNamesRaw(e.target.value)}
                placeholder={'הדבק רשימת שמות (שורות כמו "ואלה שמות האברכים:" מסוננות אוטומטית). השאר ריק למספור 001, 002...'}
                className="flex-1 px-2.5 py-1.5 rounded-lg border border-[#E8D5BE] bg-white text-xs"
              />
              <button
                type="button"
                onClick={handleApplyPastedNamesToDraft}
                className="px-3 py-2 rounded-lg bg-[#1E242B] hover:bg-slate-800 text-white text-xs font-extrabold shrink-0"
              >
                {pasteNamesRaw.trim() ? 'טען שמות לשורות' : 'מספר אוטומטית (001...)'}
              </button>
            </div>

            {/* טבלת עריכה ישירה לכל שורה */}
            <div className="rounded-2xl border border-[#E8D5BE] overflow-x-auto">
              <table className="w-full text-xs">
                <thead className="bg-[#FAF6F0] text-slate-600 font-extrabold border-b border-[#E8D5BE]">
                  <tr>
                    <th className="px-2.5 py-2 text-right">#</th>
                    <th className="px-2.5 py-2 text-right">שם / מספר מקבל</th>
                    <th className="px-2.5 py-2 text-right">פריט / כמות חריגה (ריק = תכולת המארז)</th>
                    <th className="px-2.5 py-2 text-center">דילוג לשבוע</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F1E6D8]">
                  {draftRows.map((row, idx) => (
                    <tr key={row.id} className={row.skipThisWeek ? 'opacity-50 bg-slate-50' : 'bg-white'}>
                      <td className="px-2.5 py-1.5 font-bold text-slate-400 tabular-nums">{idx + 1}</td>
                      <td className="px-2.5 py-1.5">
                        <input
                          type="text"
                          value={row.recipientName}
                          onChange={(e) =>
                            setDraftRows((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, recipientName: e.target.value } : r))
                            )
                          }
                          className="w-full min-w-[120px] px-2 py-1 rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] font-bold"
                        />
                      </td>
                      <td className="px-2.5 py-1.5">
                        <input
                          type="text"
                          value={row.overrideText}
                          onChange={(e) =>
                            setDraftRows((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, overrideText: e.target.value } : r))
                            )
                          }
                          placeholder={packageText}
                          className="w-full min-w-[160px] px-2 py-1 rounded-lg border border-[#E8D5BE] bg-white"
                        />
                      </td>
                      <td className="px-2.5 py-1.5 text-center">
                        <input
                          type="checkbox"
                          checked={row.skipThisWeek}
                          onChange={(e) =>
                            setDraftRows((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, skipThisWeek: e.target.checked } : r))
                            )
                          }
                          className="w-4 h-4 accent-purple-700"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* כפתורי החלה ברורים בלחיצה אחת */}
            <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={savingQuick}
                onClick={() => void applyQuickChanges('this_week_only')}
                className="px-3.5 py-2.5 rounded-xl border border-[#E8D5BE] bg-white hover:bg-[#FAF6F0] disabled:opacity-50 text-slate-800 text-xs font-extrabold"
              >
                עדכן רק לשבוע הנוכחי
              </button>
              <button
                type="button"
                disabled={savingQuick}
                onClick={() => void applyQuickChanges('future_only')}
                className="px-3.5 py-2.5 rounded-xl border border-purple-300 bg-purple-50 hover:bg-purple-100 disabled:opacity-50 text-purple-950 text-xs font-extrabold"
              >
                החל רק קדימה (תבנית לשבועות הבאים)
              </button>
              <button
                type="button"
                disabled={savingQuick}
                onClick={() => void applyQuickChanges('both')}
                className="px-4 py-2.5 rounded-xl bg-purple-700 hover:bg-purple-800 disabled:opacity-50 text-white text-xs font-extrabold inline-flex items-center gap-1.5"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${savingQuick ? 'animate-spin' : ''}`} />
                <span>{savingQuick ? 'מעדכן...' : 'החל גם לשישי הזה וגם קדימה'}</span>
              </button>
            </div>
          </div>
        )}

        {/* === טאב 3: כרטסת משלם (לפי מחיר עלות) === */}
        {activeTab === 'ledger' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-extrabold text-slate-900">
                  כרטסת משלם: {selectedPayer} (לפי מחיר עלות)
                </h3>
                <p className="text-[11px] text-slate-500">
                  המשלם עצמו ({selectedPayer}) אינו מקבל מארז · חישוב שבועי: כמות מארזים × מחיר עלות למארז
                </p>
              </div>
            </div>

            {/* כרטיסי סיכום כפולים (עלות מול מוקדמת) + יתרה מתגלגלת */}
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 tabular-nums">
              <div className="p-3 rounded-2xl bg-purple-50/70 border border-purple-200">
                <div className="text-[11px] font-bold text-purple-900">סה״כ לפי מחיר עלות</div>
                <div className="text-lg font-extrabold text-purple-950 mt-0.5">
                  {formatILS(ledgerStats.currentWeek.cost)}
                </div>
                <div className="text-[10px] text-purple-800">
                  השבוע: {ledgerStats.currentWeek.packages} מארזים × {formatILS(unitPackageCost)} · מצטבר {formatILS(ledgerStats.totalChargesAllWeeks)}
                </div>
              </div>

              <div className="p-3 rounded-2xl bg-amber-50/70 border border-amber-200">
                <div className="text-[11px] font-bold text-amber-950">סה״כ לפי מחיר הזמנה מוקדמת</div>
                <div className="text-lg font-extrabold text-amber-900 mt-0.5">
                  {formatILS(ledgerStats.currentWeek.preorder)}
                </div>
                <div className="text-[10px] text-amber-800">
                  שווי ללקוח רגיל השבוע · מצטבר {formatILS(ledgerStats.totalPreorderAllWeeks)}
                </div>
              </div>

              <div className="p-3 rounded-2xl bg-sky-50 border border-sky-200">
                <div className="text-[11px] font-bold text-sky-900">סה״כ תשלומים מול חיובים</div>
                <div className="text-lg font-extrabold text-sky-950 mt-0.5">
                  {formatILS(ledgerStats.totalPaid)} / {formatILS(ledgerStats.totalChargesAllWeeks)}
                </div>
                <div className="text-[10px] text-sky-700">
                  שולם בפועל מתוך סה״כ חיובי שבועות
                </div>
              </div>

              <div
                className={`p-3 rounded-2xl border ${
                  ledgerStats.rollingBalance >= 0
                    ? 'bg-emerald-50 border-emerald-300'
                    : 'bg-red-50 border-red-300'
                }`}
              >
                <div
                  className={`text-[11px] font-extrabold ${
                    ledgerStats.rollingBalance >= 0 ? 'text-emerald-900' : 'text-red-900'
                  }`}
                >
                  {ledgerStats.rollingBalance >= 0 ? 'יתרת זכות מתגלגלת' : 'יתרת חובה מתגלגלת'}
                </div>
                <div
                  className={`text-xl font-extrabold mt-0.5 ${
                    ledgerStats.rollingBalance >= 0 ? 'text-emerald-800' : 'text-red-700'
                  }`}
                >
                  {ledgerStats.rollingBalance >= 0 ? '+' : ''}
                  {formatILS(ledgerStats.rollingBalance)}
                </div>
                <div
                  className={`text-[11px] font-bold ${
                    ledgerStats.rollingBalance >= 0 ? 'text-emerald-800' : 'text-red-700'
                  }`}
                >
                  {ledgerStats.rollingBalance >= 0
                    ? `מכסה כ-${ledgerStats.coveredFridaysAhead} שבתות קדימה`
                    : 'יתרה לתשלום / התחשבנות'}
                </div>
              </div>
            </div>

            {/* היסטוריית שבועות (שבוע שעבר והשבוע הנוכחי + שבועות קודמים) */}
            <div className="rounded-2xl border border-[#E8D5BE] overflow-hidden">
              <div className="px-3 py-2 bg-[#FAF6F0] text-xs font-extrabold text-slate-700 border-b border-[#E8D5BE]">
                היסטוריית שבועות ({selectedPayer})
              </div>
              <div className="divide-y divide-[#F1E6D8] text-xs">
                <div className="px-3 py-2 flex items-center justify-between bg-purple-50/40 font-bold">
                  <span>השבוע הנוכחי ({formatFridayLabel(fridayDate)})</span>
                  <span className="tabular-nums">
                    {ledgerStats.currentWeek.packages} מארזים · עלות {formatILS(ledgerStats.currentWeek.cost)} · מוקדמת {formatILS(ledgerStats.currentWeek.preorder)}
                  </span>
                </div>
                {ledgerStats.prevWeek && (
                  <div className="px-3 py-2 flex items-center justify-between">
                    <span>שבוע שעבר ({formatFridayLabel(ledgerStats.prevWeek.friday)})</span>
                    <span className="tabular-nums font-bold">
                      {ledgerStats.prevWeek.packages} מארזים · עלות {formatILS(ledgerStats.prevWeek.cost)} · מוקדמת {formatILS(ledgerStats.prevWeek.preorder)}
                    </span>
                  </div>
                )}
                {ledgerStats.weeksHistory
                  .filter((w) => w.friday !== fridayDate && w.friday !== ledgerStats.prevWeek?.friday)
                  .slice(0, 6)
                  .map((w) => (
                    <div key={w.friday} className="px-3 py-2 flex items-center justify-between text-slate-600">
                      <span>{formatFridayLabel(w.friday)}</span>
                      <span className="tabular-nums font-semibold">
                        {w.packages} מארזים · עלות {formatILS(w.cost)} · מוקדמת {formatILS(w.preorder)}
                      </span>
                    </div>
                  ))}
              </div>
            </div>

            {/* רישום תשלום בפועל ("על החשבון" / שבתות קדימה) */}
            <form
              onSubmit={handleAddLedgerPayment}
              className="p-3 rounded-2xl bg-emerald-50/60 border border-emerald-200 flex flex-wrap items-center gap-2"
            >
              <CreditCard className="w-4 h-4 text-emerald-700 shrink-0" />
              <span className="text-xs font-extrabold text-emerald-950">רשום תשלום בפועל:</span>
              <input
                type="number"
                min="1"
                step="any"
                dir="ltr"
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                placeholder="סכום ₪"
                className="w-24 px-2.5 py-1.5 rounded-lg border border-emerald-300 bg-white text-left text-xs font-extrabold tabular-nums"
              />
              <input
                type="date"
                value={payDate}
                onChange={(e) => setPayDate(e.target.value)}
                className="px-2 py-1.5 rounded-lg border border-emerald-300 bg-white text-xs"
              />
              <select
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}
                className="px-2 py-1.5 rounded-lg border border-emerald-300 bg-white text-xs font-bold"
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
                placeholder="הערה (למשל: על החשבון / 4 שבתות קדימה)"
                className="flex-1 min-w-[160px] px-2.5 py-1.5 rounded-lg border border-emerald-300 bg-white text-xs"
              />
              <button
                type="submit"
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-extrabold"
              >
                קלוט תשלום
              </button>
            </form>

            {/* רשימת תשלומים רשומים למשלם */}
            {(ledgerStats.localPayerPayments.length > 0 ||
              ledgerStats.matchingOverviewPayments.length > 0) && (
              <div className="rounded-2xl border border-[#E8D5BE] divide-y divide-[#F1E6D8] bg-white text-xs">
                {ledgerStats.localPayerPayments.map((p) => (
                  <div key={p.id} className="px-3 py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <span className="font-bold text-slate-900">{p.date}</span>
                      <span className="text-slate-500 mx-1.5">·</span>
                      <span className="text-slate-700">
                        {PAYMENT_METHOD_LABELS[p.paymentMethod as PaymentMethod] || p.paymentMethod}
                      </span>
                      {p.notes && <span className="text-slate-500 mr-1.5">({p.notes})</span>}
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="font-extrabold text-emerald-700 tabular-nums">
                        +{formatILS(p.amount)}
                      </span>
                      <button
                        type="button"
                        onClick={() => handleDeleteLedgerPayment(p.id)}
                        className="p-1 rounded hover:bg-red-50 text-red-600"
                        title="מחק תשלום"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ))}
                {ledgerStats.matchingOverviewPayments.map((p) => (
                  <div key={`ov-${p.id}`} className="px-3 py-2 flex items-center justify-between gap-2 bg-[#FDFBF7]">
                    <div className="min-w-0">
                      <span className="font-bold text-slate-900">{p.date}</span>
                      <span className="text-slate-500 mx-1.5">·</span>
                      <span className="text-slate-600">יומן תקבולים ({p.notes || 'תשלום חודשי'})</span>
                    </div>
                    <span className="font-extrabold text-emerald-700 tabular-nums">
                      +{formatILS(Number(p.amount || 0))}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
