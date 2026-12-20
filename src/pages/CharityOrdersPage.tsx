import React, { useEffect, useState, useMemo, useCallback } from 'react';
import {
  HeartHandshake,
  Plus,
  Minus,
  Edit3,
  Trash2,
  Banknote,
  CheckCircle2,
  Building2,
  Receipt,
  PackagePlus,
  Package,
  Search,
  ClipboardPaste,
  RefreshCw,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { downloadCsv } from '../lib/csvExport';
import { TableExportActions } from '../components/TableExportActions';
import {
  formatHebrewDate,
  formatILS,
  getActiveWeekRange,
  PAYMENT_METHOD_LABELS,
} from '../lib/format';
import {
  computeSubsidySettlement,
  loadRecurringTemplates,
  loadSubsidyPricingConfig,
  parseKollelNamesLines,
  saveRecurringTemplates,
  type RecurringSubsidizedTemplate,
  type SubsidyPricingConfig,
} from '../lib/subsidizedRecurring';
import {
  matchProductFromText,
  parseFreeTextSubsidizedList,
} from '../lib/freeTextSubsidizedParser';
import { pushLocalStateToCloud } from '../lib/supabaseSync';
import { useFriday } from '../context/FridayContext';
import { FridaySelector } from '../components/FridaySelector';
import { OrderCard } from '../components/OrderCard';
import { BottomSheet } from '../components/BottomSheet';
import type {
  AdminProduct,
  Order,
  OrderStatus,
  PaymentMethod,
  SubsidizedEntity,
  SubsidizedOverviewResponse,
} from '../types';

interface CharityBundleTemplate {
  id: string;
  name: string;
  items: Record<number, number>;
}

const BUNDLE_TEMPLATES_KEY = 'fsm_charity_bundle_templates';
const RECIPIENTS_POOL_KEY = 'fsm_charity_recipients_pool';

function loadBundleTemplates(): CharityBundleTemplate[] {
  try {
    const raw = localStorage.getItem(BUNDLE_TEMPLATES_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveBundleTemplates(list: CharityBundleTemplate[]) {
  try {
    localStorage.setItem(BUNDLE_TEMPLATES_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

function loadRecipientsPool(): string[] {
  try {
    const raw = localStorage.getItem(RECIPIENTS_POOL_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

function saveRecipientsPool(list: string[]) {
  try {
    localStorage.setItem(RECIPIENTS_POOL_KEY, JSON.stringify(list));
  } catch {
    // ignore
  }
}

export function CharityOrdersPage() {
  const { fridayDate: globalFriday, refreshTick } = useFriday();
  const [fridayDate, setFridayDate] = useState(globalFriday);
  const [orders, setOrders] = useState<Order[]>([]);
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [overview, setOverview] = useState<SubsidizedOverviewResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  useEffect(() => {
    setFridayDate(globalFriday);
  }, [globalFriday]);

  // חלונית יצירה / עריכת חבילה לשישי
  const [orderModalOpen, setOrderModalOpen] = useState(false);
  const [editingOrder, setEditingOrder] = useState<Order | null>(null);
  const [formFriday, setFormFriday] = useState(() => getActiveWeekRange().fridayDate);
  const [selectedEntityId, setSelectedEntityId] = useState<string>('');
  const [recipientName, setRecipientName] = useState('');
  const [notes, setNotes] = useState('');
  const [quantities, setQuantities] = useState<Record<number, number>>({});
  const [savingOrder, setSavingOrder] = useState(false);

  // תבניות קבועות (מתחדשות שבועית) + תעריף סבסוד + חלון הדבקת רשימה חופשית
  const [recurringTemplates, setRecurringTemplates] = useState<RecurringSubsidizedTemplate[]>(() =>
    loadRecurringTemplates()
  );
  const [subsidyPricing, setSubsidyPricing] = useState<SubsidyPricingConfig>(() =>
    loadSubsidyPricingConfig()
  );
  const [allCharityOrders, setAllCharityOrders] = useState<Order[]>([]);
  const [settlementScope, setSettlementScope] = useState<'week' | 'month'>('week');
  const [seedingRecurring, setSeedingRecurring] = useState(false);
  const [kollelNamesInput, setKollelNamesInput] = useState('');
  const [applyingKollelNames, setApplyingKollelNames] = useState(false);
  const [showRecurringList, setShowRecurringList] = useState(false);
  const [freeTextModalOpen, setFreeTextModalOpen] = useState(() => {
    try {
      if (sessionStorage.getItem('fsm_open_charity_paste') === '1') {
        sessionStorage.removeItem('fsm_open_charity_paste');
        return true;
      }
    } catch {
      // ignore
    }
    return false;
  });
  const [freeTextInput, setFreeTextInput] = useState('');
  const [importingFreeText, setImportingFreeText] = useState(false);

  // תבניות מארז מסובסד ומאגר שמות מקבלים קבוע (סבב)
  const [bundleTemplates, setBundleTemplates] = useState<CharityBundleTemplate[]>(() => loadBundleTemplates());
  const [recipientsPool, setRecipientsPool] = useState<string[]>(() => loadRecipientsPool());
  const [bundleModalOpen, setBundleModalOpen] = useState(false);
  const [newBundleName, setNewBundleName] = useState('');
  const [newBundleItems, setNewBundleItems] = useState<Record<number, number>>({});
  const [selectedTemplateId, setSelectedTemplateId] = useState('');
  const [bundleCount, setBundleCount] = useState(1);
  const [bundleRecipients, setBundleRecipients] = useState<string[]>(['']);
  const [recipientSearch, setRecipientSearch] = useState('');

  // חלונית קליטת תשלום חודשי מגוף מסובסד (מקזז עלות סבסוד)
  const [payEntity, setPayEntity] = useState<SubsidizedEntity | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payDate, setPayDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [payMethod, setPayMethod] = useState<PaymentMethod>('cash');
  const [payNotes, setPayNotes] = useState('');
  const [savingPay, setSavingPay] = useState(false);

  // חלונית הוספה / עריכה של גוף מסובסד ("הכולל", "משפחה 1", "משפחה 2" וכו')
  const [entityModalOpen, setEntityModalOpen] = useState(false);
  const [editingEntity, setEditingEntity] = useState<SubsidizedEntity | null>(null);
  const [entityName, setEntityName] = useState('');
  const [entityPhone, setEntityPhone] = useState('');
  const [entityNotes, setEntityNotes] = useState('');
  const [savingEntity, setSavingEntity] = useState(false);

  const showToast = (msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(''), 2600);
  };

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ order_type: 'charity' });
      if (fridayDate) qs.set('friday_date', fridayDate);

      const [ordRes, allOrdRes, prodRes, subRes] = await Promise.all([
        apiFetch<{ orders: Order[] }>(`/api/orders?${qs.toString()}`),
        apiFetch<{ orders: Order[] }>('/api/orders?order_type=charity'),
        apiFetch<{ products: AdminProduct[] }>('/api/products'),
        apiFetch<SubsidizedOverviewResponse>('/api/subsidized'),
      ]);
      setOrders(ordRes.orders);
      setAllCharityOrders(allOrdRes.orders || []);
      setProducts(prodRes.products.filter((p) => p.is_active));
      setOverview(subRes);
      setRecurringTemplates(loadRecurringTemplates());
      setSubsidyPricing(loadSubsidyPricingConfig());
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת נתוני ההזמנות המסובסדות');
    } finally {
      setLoading(false);
    }
  }, [fridayDate]);

  useEffect(() => {
    loadData();
  }, [loadData, refreshTick]);

  const seedRecurringOrdersForDate = useCallback(
    async (targetFriday: string, notifyUser = false) => {
      if (!targetFriday || products.length === 0 || !overview) return 0;
      const activeTemplatesWithItems = recurringTemplates.filter(
        (t) => t.isRecurring && t.isActive && t.defaultItems.length > 0
      );
      if (activeTemplatesWithItems.length === 0) {
        if (notifyUser) showToast('אין תבניות קבועות פעילות עם מוצרים מוגדרים מראש');
        return 0;
      }

      const activeForFriday = orders.filter(
        (o) =>
          o.friday_date === targetFriday &&
          o.status !== 'cancelled' &&
          o.status !== 'deleted_by_vendor'
      );
      const existingTplIds = new Set(
        activeForFriday
          .map((o) => o.recurring_template_id)
          .filter((id): id is string => Boolean(id))
      );
      const existingNames = new Set(
        activeForFriday.map((o) => o.recipient_name.trim().toLowerCase())
      );

      const missing = activeTemplatesWithItems.filter(
        (t) =>
          !existingTplIds.has(t.id) &&
          !existingNames.has(t.recipientName.trim().toLowerCase())
      );

      if (missing.length === 0) {
        if (notifyUser) showToast('כל ההזמנות הקבועות כבר נטענו לשבוע זה (ללא כפילויות)');
        return 0;
      }

      let createdCount = 0;
      for (const tpl of missing) {
        const items: Array<{ product_id: number; quantity: number }> = [];
        for (const di of tpl.defaultItems) {
          const matchedProd = matchProductFromText(di.productName, products);
          if (matchedProd && di.quantity > 0) {
            items.push({ product_id: matchedProd.id, quantity: di.quantity });
          }
        }
        if (items.length === 0) continue;
        const matchedEntity =
          overview.entities.find((e) => e.name.includes(tpl.payerName)) ||
          overview.entities[0] ||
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
            notes: `הזמנה קבועה (${tpl.payerName} · חיוב חודשי)`,
            items,
          }),
        });
        createdCount += 1;
      }

      if (createdCount > 0) {
        await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
        await loadData();
        if (notifyUser) showToast(`✓ נטענו ${createdCount} הזמנות קבועות לשבוע זה`);
      }
      return createdCount;
    },
    [products, overview, recurringTemplates, orders, loadData]
  );

  const handleApplyKollelNamesInPlace = async () => {
    const parsedNames = parseKollelNamesLines(kollelNamesInput);
    if (parsedNames.length === 0) {
      setError('יש להדביק לפחות שם אחד (שורה מתחת לשורה)');
      return;
    }
    // איתור 10 משבצות הכולל (001..010) בשבוע הנבחר — החלפת שמות במקום בלי לשכפל הזמנות ובלי לשנות כמויות!
    const kollelOrders = orders
      .filter(
        (o) =>
          o.status !== 'cancelled' &&
          o.status !== 'deleted_by_vendor' &&
          (String(o.recurring_template_id || '').startsWith('kollel-') ||
            /^\d{3}$/.test(String(o.recipient_name || '').trim()))
      )
      .sort((a, b) =>
        String(a.recurring_template_id || a.recipient_name).localeCompare(
          String(b.recurring_template_id || b.recipient_name)
        )
      );

    if (kollelOrders.length === 0) {
      setError('לא נמצאו משבצות כולל (001–010) לשבוע זה — לחץ קודם על "טען הזמנות קבועות לשבוע זה"');
      return;
    }

    setApplyingKollelNames(true);
    setError('');
    try {
      const countToUpdate = Math.min(parsedNames.length, kollelOrders.length);
      for (let i = 0; i < countToUpdate; i++) {
        const ord = kollelOrders[i];
        const realName = parsedNames[i];
        await apiFetch(`/api/orders/${ord.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            recipient_name: realName,
          }),
        });
      }
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      setKollelNamesInput('');
      await loadData();
      showToast(`✓ עודכנו ${countToUpdate} שמות אברכים במקום (ללא שכפול וללא שינוי כמויות למאפייה)`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בעדכון שמות הכולל');
    } finally {
      setApplyingKollelNames(false);
    }
  };

  // חידוש אוטומטי בכל מעבר לתאריך יום שישי חדש (ללא כפילויות)
  useEffect(() => {
    if (loading || !fridayDate || products.length === 0 || !overview) return;
    const activeFriday = getActiveWeekRange().fridayDate;
    if (fridayDate < activeFriday) return;
    const seededKey = `fsm_recurring_seeded_${fridayDate}`;
    try {
      if (localStorage.getItem(seededKey) === '1') return;
      localStorage.setItem(seededKey, '1');
    } catch {
      return;
    }
    void seedRecurringOrdersForDate(fridayDate, false);
  }, [loading, fridayDate, products.length, overview, seedRecurringOrdersForDate]);

  const handleLoadRecurringButton = async () => {
    const targetFri = fridayDate || getActiveWeekRange().fridayDate;
    setSeedingRecurring(true);
    try {
      await seedRecurringOrdersForDate(targetFri, true);
    } finally {
      setSeedingRecurring(false);
    }
  };

  const settlementSummary = useMemo(() => {
    const refFriday = fridayDate || getActiveWeekRange().fridayDate;
    const monthPrefix = refFriday.slice(0, 7);
    if (settlementScope === 'week') {
      const targetOrders = allCharityOrders.filter(
        (o) =>
          o.friday_date === refFriday &&
          o.status !== 'cancelled' &&
          o.status !== 'deleted_by_vendor'
      );
      return computeSubsidySettlement(targetOrders, products, subsidyPricing, 1);
    }
    const monthOrders = allCharityOrders.filter(
      (o) =>
        (o.friday_date || '').startsWith(monthPrefix) &&
        o.status !== 'cancelled' &&
        o.status !== 'deleted_by_vendor'
    );
    const weeks = Math.max(1, new Set(monthOrders.map((o) => o.friday_date)).size);
    return computeSubsidySettlement(monthOrders, products, subsidyPricing, weeks);
  }, [settlementScope, fridayDate, allCharityOrders, products, subsidyPricing]);

  const parsedFreeTextOrders = useMemo(
    () => parseFreeTextSubsidizedList(freeTextInput, products, recurringTemplates),
    [freeTextInput, products, recurringTemplates]
  );

  const toggleRecurringTemplateActive = (id: string) => {
    const next = recurringTemplates.map((t) =>
      t.id === id ? { ...t, isActive: !t.isActive } : t
    );
    setRecurringTemplates(next);
    saveRecurringTemplates(next, true);
  };

  const handleImportFreeText = async () => {
    const validEntries = parsedFreeTextOrders.filter((e) => e.items.length > 0);
    if (validEntries.length === 0) {
      setError('לא זוהו פריטים תקינים בטקסט שהודבק');
      return;
    }
    const targetFriday = fridayDate || getActiveWeekRange().fridayDate;
    setImportingFreeText(true);
    setError('');
    try {
      let updatedCount = 0;
      let createdCount = 0;

      for (const entry of validEntries) {
        const itemsPayload = entry.items.map((it) => ({
          product_id: it.productId,
          quantity: it.quantity,
        }));
        const existingOrd = orders.find(
          (o) =>
            o.status !== 'cancelled' &&
            o.status !== 'deleted_by_vendor' &&
            o.recipient_name.trim().toLowerCase() === entry.recipientName.trim().toLowerCase()
        );

        if (existingOrd) {
          await apiFetch(`/api/orders/${existingOrd.id}`, {
            method: 'PUT',
            body: JSON.stringify({
              friday_date: targetFriday,
              recipient_name: entry.recipientName,
              notes: existingOrd.notes || `עודכן מייבוא רשימה (${entry.payerName})`,
              items: itemsPayload,
            }),
          });
          updatedCount += 1;
        } else {
          const matchedEntity =
            overview?.entities.find((e) => e.name.includes(entry.payerName)) ||
            overview?.entities.find((e) => e.name.includes('כולל')) ||
            overview?.entities[0] ||
            null;
          await apiFetch('/api/orders', {
            method: 'POST',
            body: JSON.stringify({
              friday_date: targetFriday,
              order_type: 'charity',
              subsidized_entity_id: matchedEntity ? matchedEntity.id : null,
              recipient_name: entry.recipientName,
              notes: `יובא מרשימה חופשית (${entry.payerName})`,
              items: itemsPayload,
            }),
          });
          createdCount += 1;
        }
      }

      const pushed = await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      if (!pushed) {
        throw new Error('ההזמנות נשמרו מקומית אך השמירה ל-Supabase נכשלה. נסה שוב.');
      }

      setFreeTextModalOpen(false);
      setFreeTextInput('');
      await loadData();
      showToast(
        `✓ יובאו ונשמרו בענן: ${createdCount} חדשות, ${updatedCount} עודכנו`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בייבוא הרשימה החופשית');
    } finally {
      setImportingFreeText(false);
    }
  };

  const fridayStats = useMemo(() => {
    const packages = orders.length;
    const totalUnits = orders.reduce(
      (s, o) => s + o.items.reduce((is, it) => is + it.quantity, 0),
      0
    );
    const totalCost = orders.reduce((s, o) => s + (o.estimated_cost ?? 0), 0);
    return { packages, totalUnits, totalCost };
  }, [orders]);

  const draftCost = useMemo(() => {
    return products.reduce((sum, p) => sum + (quantities[p.id] || 0) * p.cost_price, 0);
  }, [products, quantities]);

  const openCreateOrder = (presetEntity?: SubsidizedEntity) => {
    setEditingOrder(null);
    setFormFriday(fridayDate || getActiveWeekRange().fridayDate);
    const targetEnt = presetEntity || overview?.entities[0] || null;
    setSelectedEntityId(targetEnt ? String(targetEnt.id) : '');
    setRecipientName(targetEnt ? targetEnt.name : '');
    setNotes('');
    setQuantities({});
    setSelectedTemplateId('');
    setBundleCount(1);
    setBundleRecipients(['']);
    setRecipientSearch('');
    setOrderModalOpen(true);
  };

  const applyBundleTemplate = (templateId: string, count: number) => {
    setSelectedTemplateId(templateId);
    const tpl = bundleTemplates.find((t) => t.id === templateId);
    if (!tpl) return;
    const nextQty: Record<number, number> = {};
    for (const [pid, q] of Object.entries(tpl.items)) {
      if (q > 0) nextQty[Number(pid)] = q * count;
    }
    setQuantities(nextQty);
  };

  const handleBundleCountChange = (nextCount: number) => {
    const safeCount = Math.max(1, Math.min(30, nextCount));
    setBundleCount(safeCount);
    setBundleRecipients((prev) => {
      const copy = [...prev];
      while (copy.length < safeCount) copy.push('');
      return copy.slice(0, safeCount);
    });
    if (selectedTemplateId) {
      applyBundleTemplate(selectedTemplateId, safeCount);
    }
  };

  const handleSaveBundleTemplate = (e: React.FormEvent) => {
    e.preventDefault();
    const name = newBundleName.trim();
    if (!name) return;
    const cleaned: Record<number, number> = {};
    for (const [pid, q] of Object.entries(newBundleItems)) {
      if (q > 0) cleaned[Number(pid)] = q;
    }
    if (Object.keys(cleaned).length === 0) return;
    const next = [...bundleTemplates, { id: String(Date.now()), name, items: cleaned }];
    setBundleTemplates(next);
    saveBundleTemplates(next);
    setNewBundleName('');
    setNewBundleItems({});
    showToast(`תבנית המארז "${name}" נשמרה!`);
  };

  const handleDeleteBundleTemplate = (id: string) => {
    const next = bundleTemplates.filter((t) => t.id !== id);
    setBundleTemplates(next);
    saveBundleTemplates(next);
  };

  const togglePoolRecipient = (name: string) => {
    setBundleRecipients((prev) => {
      const idx = prev.indexOf(name);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = '';
        return copy;
      }
      const emptyIdx = prev.findIndex((r) => !r.trim());
      if (emptyIdx >= 0) {
        const copy = [...prev];
        copy[emptyIdx] = name;
        return copy;
      }
      const next = [...prev, name];
      setBundleCount(next.length);
      if (selectedTemplateId) applyBundleTemplate(selectedTemplateId, next.length);
      return next;
    });
  };

  const openEditOrder = (o: Order) => {
    setEditingOrder(o);
    setFormFriday(o.friday_date);
    setSelectedEntityId(o.subsidized_entity_id ? String(o.subsidized_entity_id) : '');
    setRecipientName(o.recipient_name);
    setNotes(o.notes);
    const qMap: Record<number, number> = {};
    for (const it of o.items) {
      qMap[it.product_id] = it.quantity;
    }
    setQuantities(qMap);
    setOrderModalOpen(true);
  };

  const handleSelectOrderEntity = (idStr: string) => {
    setSelectedEntityId(idStr);
    const ent = overview?.entities.find((e) => String(e.id) === idStr);
    if (ent) setRecipientName(ent.name);
  };

  const handleSaveOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    const items = Object.entries(quantities)
      .filter(([, q]) => q > 0)
      .map(([product_id, quantity]) => ({ product_id: Number(product_id), quantity }));

    if (items.length === 0) {
      setError('יש לבחור לפחות מוצר אחד לחבילה המסובסדת');
      return;
    }

    setSavingOrder(true);
    setError('');
    try {
      const assignedNames = bundleRecipients.map((r) => r.trim()).filter(Boolean);
      if (assignedNames.length > 0) {
        const mergedPool = Array.from(new Set([...recipientsPool, ...assignedNames]));
        setRecipientsPool(mergedPool);
        saveRecipientsPool(mergedPool);
      }
      const bundleSummary =
        assignedNames.length > 0
          ? `מארזים (${bundleCount}): ${bundleRecipients
              .map((r, i) => (r.trim() ? `#${i + 1} ${r.trim()}` : null))
              .filter(Boolean)
              .join(', ')}`
          : bundleCount > 1
          ? `${bundleCount} מארזים`
          : '';
      const combinedNotes = [notes.trim(), bundleSummary].filter(Boolean).join(' | ');

      const payload = {
        friday_date: formFriday,
        subsidized_entity_id: selectedEntityId ? Number(selectedEntityId) : null,
        recipient_name: recipientName.trim(),
        notes: combinedNotes,
        items,
      };
      if (editingOrder) {
        await apiFetch(`/api/orders/${editingOrder.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        showToast('החבילה המסובסדת עודכנה!');
      } else {
        await apiFetch('/api/orders', {
          method: 'POST',
          body: JSON.stringify({ ...payload, order_type: 'charity' }),
        });
        showToast('החבילה המסובסדת נוספה לסיכום הרכש מהמאפייה ולדוח הסבסוד!');
      }
      setOrderModalOpen(false);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת החבילה המסובסדת');
    } finally {
      setSavingOrder(false);
    }
  };

  const handleCycleStatus = async (order: Order, nextStatus: OrderStatus) => {
    setOrders((prev) => prev.map((o) => (o.id === order.id ? { ...o, status: nextStatus } : o)));
    await apiFetch(`/api/orders/${order.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ status: nextStatus }),
    });
  };

  const handleDeleteOrder = async (id: number) => {
    setOrders((prev) => prev.filter((o) => String(o.id) !== String(id)));
    await apiFetch(`/api/orders/${id}`, { method: 'DELETE' });
    await loadData();
  };

  // ניהול גופים מסובסדים (עריכה / הוספה / מחיקה)
  const openCreateEntity = () => {
    setEditingEntity(null);
    setEntityName('');
    setEntityPhone('');
    setEntityNotes('');
    setEntityModalOpen(true);
  };

  const openEditEntity = (ent: SubsidizedEntity) => {
    setEditingEntity(ent);
    setEntityName(ent.name);
    setEntityPhone(ent.phone);
    setEntityNotes(ent.notes);
    setEntityModalOpen(true);
  };

  const handleSaveEntity = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingEntity(true);
    setError('');
    try {
      const payload = {
        name: entityName.trim(),
        phone: entityPhone.trim(),
        notes: entityNotes.trim(),
      };
      if (editingEntity) {
        await apiFetch(`/api/subsidized/entities/${editingEntity.id}`, {
          method: 'PUT',
          body: JSON.stringify(payload),
        });
        showToast('פרטי הגוף המסובסד עודכנו!');
      } else {
        await apiFetch('/api/subsidized/entities', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        showToast('נוסף גוף מסובסד חדש!');
      }
      setEntityModalOpen(false);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת הגוף המסובסד');
    } finally {
      setSavingEntity(false);
    }
  };

  const handleDeleteEntity = async (ent: SubsidizedEntity) => {
    if (!window.confirm(`למחוק את "${ent.name}" ואת היסטוריית התקבולים שלו?`)) return;
    await apiFetch(`/api/subsidized/entities/${ent.id}`, { method: 'DELETE' });
    await loadData();
  };

  // קליטת תשלום חודשי מגוף מסובסד
  const openPaymentModal = (ent: SubsidizedEntity) => {
    setPayEntity(ent);
    setPayAmount(ent.net_subsidy_gap > 0 ? String(Math.round(ent.net_subsidy_gap)) : '');
    setPayDate(new Date().toISOString().slice(0, 10));
    setPayMethod('cash');
    setPayNotes('');
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payEntity) return;
    setSavingPay(true);
    setError('');
    try {
      await apiFetch('/api/subsidized/payments', {
        method: 'POST',
        body: JSON.stringify({
          entity_id: payEntity.id,
          amount: Number(payAmount),
          date: payDate,
          payment_method: payMethod,
          notes: payNotes.trim(),
        }),
      });
      setPayEntity(null);
      showToast(`תשלום חודשי מאת "${payEntity.name}" נקלט וקיזז את הוצאת הסבסוד!`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בקליטת התשלום');
    } finally {
      setSavingPay(false);
    }
  };

  const handleDeletePayment = async (id: number) => {
    if (!window.confirm('למחוק רשומת תשלום מסובסד זו?')) return;
    await apiFetch(`/api/subsidized/payments/${id}`, { method: 'DELETE' });
    await loadData();
  };

  return (
    <div className="space-y-6">
      {/* כותרת עליונה */}
      <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-purple-100 text-purple-900 text-xs font-bold mb-1.5">
            <HeartHandshake className="w-3.5 h-3.5" />
            <span>סעיף חשבונאי נפרד — לא נכלל בהכנסות וברווח המסחרי</span>
          </div>
          <h2 className="hidden md:block font-serif text-3xl font-bold text-slateink-800">
            הזמנות מסובסדות (הכולל ומשפחות)
          </h2>
          <p className="text-xs sm:text-sm text-slate-600 mt-0.5">
            הכמויות נסכמות אוטומטית בסיכום הרכש מהמאפייה ובליקוט. התשלומים החודשיים מקזזים את עלות הסחורה ומציגים את פער הסבסוד המדויק.
          </p>
        </div>

        <div className="flex flex-wrap items-center justify-between md:justify-end gap-2">
          <TableExportActions
            compact
            onExportExcel={() =>
              downloadCsv(
                `הזמנות-מסובסדות-${fridayDate}.csv`,
                ['מספר הזמנה', 'תאריך', 'שם מוטב', 'פריטים', 'עלות משוערת', 'סטטוס'],
                orders.map((o) => [
                  o.id,
                  o.friday_date,
                  o.recipient_name,
                  (o.items || []).map((i) => `${i.quantity}x ${i.product_name}`).join(' | '),
                  o.estimated_cost ?? 0,
                  o.status,
                ])
              )
            }
          />
          <button
            type="button"
            onClick={() => setFreeTextModalOpen(true)}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[46px] md:min-h-[42px] rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white font-extrabold text-xs sm:text-sm shadow-sm"
          >
            <ClipboardPaste className="w-4 h-4 shrink-0" />
            <span>📋 הדבק רשימה חופשית</span>
          </button>
          <button
            type="button"
            onClick={() => setBundleModalOpen(true)}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[46px] md:min-h-[42px] rounded-xl bg-purple-50 border border-purple-300 hover:bg-purple-100 text-purple-900 font-bold text-xs sm:text-sm"
          >
            <Package className="w-4 h-4 text-purple-700" />
            <span>הגדר מארז</span>
          </button>
          <button
            type="button"
            onClick={openCreateEntity}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3.5 min-h-[46px] md:min-h-[42px] rounded-xl bg-white border border-[#E8D5BE] hover:border-purple-400 text-slate-800 font-bold text-xs sm:text-sm"
          >
            <Building2 className="w-4 h-4 text-purple-700" />
            <span>הוסף גוף</span>
          </button>
          <button
            type="button"
            onClick={() => openCreateOrder()}
            className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-4 min-h-[46px] md:min-h-[42px] rounded-xl bg-purple-700 hover:bg-purple-800 text-white font-bold text-xs sm:text-sm shadow-sm"
          >
            <Plus className="w-4 h-4" />
            <span>הוסף חבילה לשישי</span>
          </button>
        </div>
      </div>

      {/* סיכום סבסוד וקיזוז מול אליה (שבוע פעיל / סיכום חודשי) + כפתור טעינת הזמנות קבועות */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-extrabold text-slate-900">
              מודל יאיר שרפי — משלם מרוכז אחד (כולל + משפחות)
            </div>
            <div className="text-xs text-slate-500">
              10 מארזי כולל מראש (001–010) + משפחות מתחדשות · תקבולים מופרדים מהרווח הרגיל
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            <div className="inline-flex p-0.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-xs font-bold">
              <button
                type="button"
                onClick={() => setSettlementScope('week')}
                className={`px-2.5 py-1 rounded-lg ${
                  settlementScope === 'week' ? 'bg-[#1E242B] text-white' : 'text-slate-600'
                }`}
              >
                שבוע נבחר
              </button>
              <button
                type="button"
                onClick={() => setSettlementScope('month')}
                className={`px-2.5 py-1 rounded-lg ${
                  settlementScope === 'month' ? 'bg-[#1E242B] text-white' : 'text-slate-600'
                }`}
              >
                תקציר חודשי
              </button>
            </div>

            <button
              type="button"
              disabled={seedingRecurring}
              onClick={() => void handleLoadRecurringButton()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-purple-700 hover:bg-purple-800 disabled:opacity-60 text-white text-xs font-extrabold"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${seedingRecurring ? 'animate-spin' : ''}`} />
              <span>{seedingRecurring ? 'טוען...' : 'טען הזמנות קבועות לשבוע זה'}</span>
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 tabular-nums">
          <div className="rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] p-3">
            <div className="text-[11px] font-bold text-slate-500">סה״כ עלות</div>
            <div className="text-xl font-extrabold text-slate-900 mt-0.5">
              {formatILS(settlementSummary.totalCost)}
            </div>
            <div className="text-[10px] text-slate-500">{settlementSummary.totalUnits} יח׳ לפי מחיר עלות</div>
          </div>

          <div className="rounded-xl bg-emerald-50/70 border border-emerald-200 p-3">
            <div className="text-[11px] font-bold text-emerald-900">
              סה״כ לחיוב מ{subsidyPricing.defaultPayerName || 'יאיר שרפי'}
            </div>
            <div className="text-xl font-extrabold text-emerald-800 mt-0.5">
              {formatILS(settlementSummary.billedToPayer)}
            </div>
            <div className="text-[10px] text-emerald-700">לפי תעריף הסבסוד המוגדר בהגדרות</div>
          </div>

          <div className="rounded-xl bg-purple-50 border border-purple-300 p-3">
            <div className="text-[11px] font-extrabold text-purple-900">
              עלות סבסוד מופרדת בדו״ח רווח והפסד
            </div>
            <div className="text-xl font-extrabold text-purple-900 mt-0.5">
              {formatILS(settlementSummary.totalCost)}
            </div>
            <div className="text-[10px] text-purple-700">מופחתת בנפרד — לא מעוותת רווח מכירות רגיל</div>
          </div>
        </div>

        {/* תיבת הדבקת שמות לכולל (001..010) — מחליפה שמות זמניים במקום בלי לשכפל הזמנות ובלי לשנות כמויות */}
        <div className="pt-3 border-t border-[#F1E6D8] space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-xs font-extrabold text-slate-900">
                החלפת שמות זמניים לכולל (001–010) — שורה מתחת לשורה
              </div>
              <div className="text-[11px] text-slate-500">
                הדבק רשימת שמות (למשל יעקב פרטוש, אברהם אבהר, ניסן רחמים) — השמות יחליפו את 001–010 במקום בלי לשכפל הזמנות ובלי לשנות כמויות למאפייה.
              </div>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
            <textarea
              rows={3}
              value={kollelNamesInput}
              onChange={(e) => setKollelNamesInput(e.target.value)}
              placeholder={'יעקב פרטוש\nאברהם אבהר\nניסן רחמים'}
              className="sm:col-span-9 px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-semibold leading-relaxed"
            />
            <button
              type="button"
              disabled={applyingKollelNames || !kollelNamesInput.trim()}
              onClick={() => void handleApplyKollelNamesInPlace()}
              className="sm:col-span-3 py-2.5 px-3 rounded-xl bg-[#1E242B] hover:bg-slate-800 disabled:opacity-45 text-white text-xs font-extrabold"
            >
              {applyingKollelNames ? 'מעדכן...' : 'החלף שמות (001–010)'}
            </button>
          </div>
        </div>
      </div>

      {/* תבניות הזמנות קבועות (מתחדשות שבועית אוטומטית — שרפי 1, שרפי 2 ו-10 אברכי הכולל) */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] overflow-hidden">
        <button
          type="button"
          onClick={() => setShowRecurringList((v) => !v)}
          className="w-full px-4 py-3 flex items-center justify-between gap-2 hover:bg-[#FFFBF5] text-right transition-colors"
        >
          <div className="flex items-center gap-2 min-w-0">
            <RefreshCw className="w-4 h-4 text-purple-700 shrink-0" />
            <div className="min-w-0">
              <div className="text-sm font-extrabold text-slate-900">
                הזמנות קבועות ({recurringTemplates.filter((t) => t.isActive).length}/{recurringTemplates.length} פעילות)
              </div>
              <div className="text-xs text-slate-500 truncate">
                שרפי 1 - מעיין, שרפי 2 - בן שלמה ו-10 אברכי הכולל (חיוב חודשי)
              </div>
            </div>
          </div>
          {showRecurringList ? (
            <ChevronUp className="w-4 h-4 text-slate-400 shrink-0" />
          ) : (
            <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
          )}
        </button>

        {showRecurringList && (
          <div className="border-t border-[#F1E6D8] divide-y divide-[#F1E6D8]">
            {recurringTemplates.map((tpl) => (
              <div
                key={tpl.id}
                className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-bold text-slate-900">{tpl.recipientName}</span>
                    <span className="px-2 py-0.5 rounded-md bg-purple-50 text-purple-800 font-bold text-[10px]">
                      משלם: {tpl.payerName}
                    </span>
                    <span className="text-[10px] text-slate-500">חיוב חודשי</span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {tpl.defaultItems.length > 0
                      ? tpl.defaultItems.map((it) => `${it.quantity} × ${it.productName}`).join(' · ')
                      : 'תבנית בסיסית — הכמויות מתעדכנות בהדבקת רשימה שבועית'}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => toggleRecurringTemplateActive(tpl.id)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border shrink-0 ${
                    tpl.isActive
                      ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                      : 'bg-slate-100 border-slate-300 text-slate-500'
                  }`}
                >
                  {tpl.isActive ? 'פעיל' : 'מושהה'}
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      {toast && (
        <div className="p-3.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-bold flex items-center gap-2">
          <CheckCircle2 className="w-5 h-5 shrink-0" />
          <span>{toast}</span>
        </div>
      )}
      {error && (
        <div className="p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm font-bold">
          {error}
        </div>
      )}

      {/* סיכום סעיף "הוצאות הזמנות מסובסדות" (מצטבר) */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 sm:gap-4 tabular-nums">
        <div className="bg-white rounded-2xl p-4 sm:p-5 border border-[#E8D5BE]/80 shadow-soft">
          <div className="text-xs font-bold text-slate-500">סה״כ עלות חבילות מסובסדות</div>
          <div className="text-2xl font-extrabold text-slate-900 mt-1">
            {formatILS(overview?.totals.total_cost ?? 0)}
          </div>
          <div className="text-[11px] text-slate-400 mt-0.5">
            {overview?.totals.total_units ?? 0} יח׳ שנמסרו לפי מחיר עלות
          </div>
        </div>
        <div className="bg-white rounded-2xl p-4 sm:p-5 border border-emerald-200 shadow-soft">
          <div className="text-xs font-bold text-emerald-800">בניכוי: תקבולים חודשיים שהתקבלו</div>
          <div className="text-2xl font-extrabold text-emerald-700 mt-1">
            -{formatILS(overview?.totals.total_paid ?? 0)}
          </div>
          <div className="text-[11px] text-emerald-700/80 mt-0.5">
            מקטין את מאזן הוצאת הסבסוד (לא נספר כהכנסה מסחרית)
          </div>
        </div>
        <div className="bg-purple-50 rounded-2xl p-4 sm:p-5 border-2 border-purple-300 shadow-soft">
          <div className="text-xs font-extrabold text-purple-900">נטו הוצאת סבסוד (פער סבסוד)</div>
          <div className="text-2xl font-extrabold text-purple-900 mt-1">
            {formatILS(overview?.totals.net_subsidy_expense ?? 0)}
          </div>
          <div className="text-[11px] text-purple-700 mt-0.5">
            העלות הנקייה שהעסק סופג בפועל
          </div>
        </div>
      </div>

      {/* כרטיסיות הגופים המסובסדים ("הכולל", "משפחה 1", "משפחה 2" וכל גוף נוסף) */}
      <div className="space-y-3">
        <h3 className="font-serif text-xl sm:text-2xl font-bold text-slate-900">
          גופים מסובסדים וכרטסת סבסוד
        </h3>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          {(overview?.entities ?? []).map((ent) => (
            <div
              key={ent.id}
              className="bg-white rounded-2xl border border-[#E8D5BE] shadow-soft p-4 flex flex-col justify-between gap-3"
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h4 className="font-extrabold text-lg text-slate-900">{ent.name}</h4>
                    {ent.phone && (
                      <div className="text-xs text-slate-500 tabular-nums" dir="ltr">
                        {ent.phone}
                      </div>
                    )}
                    {ent.notes && <p className="text-xs text-slate-500 mt-0.5">{ent.notes}</p>}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => openEditEntity(ent)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-slate-800 hover:bg-slate-100"
                      title="ערוך שם / פרטים"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteEntity(ent)}
                      className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                      title="מחק גוף"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="mt-3 space-y-1.5 text-xs tabular-nums bg-[#FAF6F0] rounded-xl p-3 border border-[#F3E9DC]">
                  <div className="flex justify-between text-slate-600">
                    <span>עלות חבילות ({ent.total_orders} משלוחים · {ent.total_units} יח׳):</span>
                    <span className="font-bold text-slate-900">{formatILS(ent.total_cost)}</span>
                  </div>
                  <div className="flex justify-between text-emerald-700">
                    <span>תקבולים שהתקבלו:</span>
                    <span className="font-bold">-{formatILS(ent.total_paid)}</span>
                  </div>
                  <div className="pt-1.5 border-t border-[#E8D5BE] flex justify-between font-extrabold text-sm text-purple-900">
                    <span>נטו פער סבסוד:</span>
                    <span>{formatILS(ent.net_subsidy_gap)}</span>
                  </div>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => openCreateOrder(ent)}
                  className="min-h-[48px] px-2.5 rounded-xl bg-purple-700 hover:bg-purple-800 text-white font-bold text-xs flex items-center justify-center gap-1.5"
                >
                  <PackagePlus className="w-4 h-4 shrink-0" />
                  <span>חבילה לשישי</span>
                </button>
                <button
                  type="button"
                  onClick={() => openPaymentModal(ent)}
                  className="min-h-[48px] px-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs flex items-center justify-center gap-1.5"
                >
                  <Banknote className="w-4 h-4 shrink-0" />
                  <span>קלוט תשלום חודשי</span>
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* חבילות מסובסדות ליום שישי הנבחר */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div>
            <h3 className="font-serif text-xl sm:text-2xl font-bold text-slate-900">
              חבילות מסובסדות ליום שישי
            </h3>
            <p className="text-xs text-slate-500 tabular-nums">
              {fridayStats.packages} חבילות · {fridayStats.totalUnits} יח׳ · עלות סחורה:{' '}
              <strong className="text-purple-900">{formatILS(fridayStats.totalCost)}</strong>
            </p>
          </div>
          <FridaySelector value={fridayDate} onChange={setFridayDate} allowAll />
        </div>

        {loading ? (
          <div className="bg-white rounded-2xl p-10 text-center text-slate-400 border border-[#E8D5BE]">
            טוען הזמנות מסובסדות...
          </div>
        ) : orders.length === 0 ? (
          <div className="bg-white rounded-2xl p-10 text-center text-slate-500 border border-[#E8D5BE]">
            אין עדיין הזמנות מסובסדות רשומות לתאריך הנבחר.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
            {orders.map((o) => (
              <OrderCard
                key={o.id}
                order={o}
                showFridayDate={!fridayDate}
                onCycleStatus={handleCycleStatus}
                onEdit={openEditOrder}
                onDelete={handleDeleteOrder}
              />
            ))}
          </div>
        )}
      </div>

      {/* יומן תקבולים חודשיים מהזמנות מסובסדות */}
      <div className="bg-white rounded-3xl border border-[#E8D5BE] shadow-soft overflow-hidden">
        <div className="px-5 py-4 border-b border-[#F3E9DC] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Receipt className="w-5 h-5 text-purple-700" />
            <div>
              <h3 className="font-bold text-lg text-slate-900">יומן תקבולים חודשיים (קיזוז סבסוד)</h3>
              <p className="text-xs text-slate-500">
                תקבולים מהכולל והמשפחות המופחתים ישירות מהוצאות ההזמנות המסובסדות.
              </p>
            </div>
          </div>
          <span className="text-xs font-bold text-slate-500 tabular-nums">
            {overview?.payments.length ?? 0} רשומות
          </span>
        </div>

        {(overview?.payments.length ?? 0) === 0 ? (
          <div className="p-8 text-center text-slate-400 text-sm">
            טרם נקלטו תשלומים חודשיים. לחץ על ״קלוט תשלום חודשי״ בכרטיסיית הגוף למעלה.
          </div>
        ) : (
          <div className="divide-y divide-[#F3E9DC]">
            {overview!.payments.map((p) => (
              <div key={p.id} className="p-4 flex items-center justify-between gap-3 hover:bg-[#FDFBF7]">
                <div>
                  <div className="font-bold text-sm text-slate-900">{p.entity_name}</div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs text-slate-500 mt-0.5">
                    <span>{formatHebrewDate(p.date)}</span>
                    <span>·</span>
                    <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-800 font-bold text-[11px]">
                      {PAYMENT_METHOD_LABELS[p.payment_method]}
                    </span>
                    {p.notes && <span>· {p.notes}</span>}
                  </div>
                </div>
                <div className="flex items-center gap-2.5 shrink-0">
                  <span className="font-extrabold text-emerald-700 tabular-nums text-sm">
                    -{formatILS(p.amount)} מהסבסוד
                  </span>
                  <button
                    type="button"
                    onClick={() => handleDeletePayment(p.id)}
                    className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                    title="מחק תשלום"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* חלונית יצירה / עריכת חבילה מסובסדת לשישי */}
      <BottomSheet
        open={orderModalOpen}
        onClose={() => setOrderModalOpen(false)}
        title={editingOrder ? 'עריכת הזמנה מסובסדת' : 'תיעוד הזמנה מסובסדת לשישי'}
        subtitle="מתווסף אוטומטית לסיכום הרכש מהמאפייה · עלות הסחורה נרשמת בסעיף סבסוד נפרד"
        maxWidthClass="md:max-w-xl"
      >
        <form onSubmit={handleSaveOrder} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">תאריך שישי</label>
              <input
                type="date"
                required
                value={formFriday}
                onChange={(e) => setFormFriday(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-[#E8D5BE]"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">בחר גוף מסובסד</label>
              <select
                value={selectedEntityId}
                onChange={(e) => handleSelectOrderEntity(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-white font-semibold"
              >
                <option value="">אחר (הזנה ידנית)</option>
                {(overview?.entities ?? []).map((ent) => (
                  <option key={ent.id} value={ent.id}>
                    {ent.name}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">שם מקבל החבילה / גוף</label>
            <input
              type="text"
              required
              value={recipientName}
              onChange={(e) => setRecipientName(e.target.value)}
              placeholder="לדוגמה: הכולל / משפחה 1"
              className="w-full px-3 py-2.5 rounded-xl border border-[#E8D5BE]"
            />
          </div>

          {/* בחירת תבנית מארז, כמות מארזים ושיוך שמות מקבלים (סבב) */}
          {!editingOrder && (
            <div className="p-3.5 rounded-2xl bg-purple-50/60 border border-purple-200 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-bold text-purple-900 mb-1">טען תבנית מארז</label>
                  <select
                    value={selectedTemplateId}
                    onChange={(e) => applyBundleTemplate(e.target.value, bundleCount)}
                    className="w-full px-3 py-2 rounded-xl border border-purple-200 bg-white text-xs font-bold"
                  >
                    <option value="">ללא תבנית (בחירה ידנית למטה)</option>
                    {bundleTemplates.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-bold text-purple-900 mb-1">כמות מארזים</label>
                  <input
                    type="number"
                    min="1"
                    max="30"
                    value={bundleCount}
                    onChange={(e) => handleBundleCountChange(Number(e.target.value) || 1)}
                    className="w-full px-3 py-2 rounded-xl border border-purple-200 bg-white text-center font-bold text-sm tabular-nums"
                  />
                </div>
              </div>

              {/* שיוך שם מקבל ספציפי לכל מארז */}
              <div className="space-y-1.5">
                <div className="text-[11px] font-bold text-purple-900">
                  שיוך שם מקבל לכל מארז (אופציונלי — נשמר אוטומטית לסבב השבועות הבאים):
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 max-h-32 overflow-y-auto">
                  {bundleRecipients.map((nameVal, idx) => (
                    <input
                      key={idx}
                      type="text"
                      value={nameVal}
                      onChange={(e) => {
                        const copy = [...bundleRecipients];
                        copy[idx] = e.target.value;
                        setBundleRecipients(copy);
                      }}
                      placeholder={`שם מקבל למארז #${idx + 1}`}
                      className="px-2.5 py-1.5 rounded-xl border border-purple-200 bg-white text-xs"
                    />
                  ))}
                </div>
              </div>

              {/* מאגר שמות קבוע לסבב עם חיפוש ו-Checkboxes */}
              {recipientsPool.length > 0 && (
                <div className="pt-2 border-t border-purple-200 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-purple-900">
                      בחירה מהירה ממאגר המקבלים ({recipientsPool.length}):
                    </span>
                    <div className="relative w-44">
                      <Search className="w-3 h-3 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={recipientSearch}
                        onChange={(e) => setRecipientSearch(e.target.value)}
                        placeholder="חיפוש שם..."
                        className="w-full pr-7 pl-2 py-1 rounded-lg border border-purple-200 bg-white text-[11px]"
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
                    {recipientsPool
                      .filter((n) => !recipientSearch.trim() || n.includes(recipientSearch.trim()))
                      .map((name) => {
                        const checked = bundleRecipients.includes(name);
                        return (
                          <label
                            key={name}
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-xs font-bold cursor-pointer select-none ${
                              checked
                                ? 'bg-purple-700 text-white border-purple-700'
                                : 'bg-white text-slate-700 border-purple-200 hover:bg-purple-50'
                            }`}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => togglePoolRecipient(name)}
                              className="w-3.5 h-3.5 accent-purple-600"
                            />
                            <span>{name}</span>
                          </label>
                        );
                      })}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="max-h-60 overflow-y-auto border border-[#E8D5BE] rounded-2xl divide-y divide-[#F3E9DC]">
            {products.map((p) => {
              const q = quantities[p.id] || 0;
              return (
                <div
                  key={p.id}
                  className={`flex items-center justify-between px-3.5 py-2.5 ${
                    q > 0 ? 'bg-purple-50/60' : 'bg-white'
                  }`}
                >
                  <div>
                    <div className="font-bold text-sm">{p.name}</div>
                    <div className="text-xs text-slate-500 tabular-nums">
                      מחיר עלות: {formatILS(p.cost_price)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        setQuantities((prev) => ({
                          ...prev,
                          [p.id]: Math.max(0, (prev[p.id] || 0) - 1),
                        }))
                      }
                      className="w-12 h-12 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center active:scale-95"
                    >
                      <Minus className="w-4 h-4" />
                    </button>
                    <span className="min-w-[30px] text-center font-extrabold tabular-nums">{q}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setQuantities((prev) => ({ ...prev, [p.id]: (prev[p.id] || 0) + 1 }))
                      }
                      className="w-12 h-12 rounded-xl bg-purple-700 text-white flex items-center justify-center active:scale-95"
                    >
                      <Plus className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="הערות לחלוקה"
            className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE]"
          />

          <div className="bg-purple-50 rounded-2xl p-4 border border-purple-200 flex items-center justify-between tabular-nums">
            <div>
              <div className="text-xs font-bold text-purple-900">הזמנה מסובסדת (מוחרגת מרווח מסחרי)</div>
              <div className="text-[11px] text-purple-700">עלות סחורה שתירשם בסעיף הוצאות הסבסוד:</div>
            </div>
            <span className="font-extrabold text-xl text-purple-900">{formatILS(draftCost)}</span>
          </div>

          <button
            type="submit"
            disabled={savingOrder}
            className="w-full min-h-[50px] rounded-2xl bg-purple-700 hover:bg-purple-800 text-white font-extrabold text-base"
          >
            {savingOrder ? 'שומר...' : editingOrder ? 'עדכן חבילה מסובסדת' : 'שמור חבילה מסובסדת'}
          </button>
        </form>
      </BottomSheet>

      {/* חלונית קליטת תשלום חודשי (מקזז את פער הסבסוד) */}
      <BottomSheet
        open={Boolean(payEntity)}
        onClose={() => setPayEntity(null)}
        title={payEntity ? `קליטת תשלום חודשי — ${payEntity.name}` : ''}
        subtitle={
          payEntity
            ? `פער סבסוד נוכחי: ${formatILS(payEntity.net_subsidy_gap)} · מקזז את הוצאת הסבסוד בלבד`
            : undefined
        }
        maxWidthClass="md:max-w-md"
      >
        {payEntity && (
          <form onSubmit={handleRecordPayment} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">סכום שהתקבל (₪)</label>
                <input
                  type="number"
                  inputMode="decimal"
                  min="0.01"
                  step="0.01"
                  required
                  dir="ltr"
                  value={payAmount}
                  onChange={(e) => setPayAmount(e.target.value)}
                  className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left tabular-nums font-extrabold text-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">תאריך תשלום</label>
                <input
                  type="date"
                  required
                  value={payDate}
                  onChange={(e) => setPayDate(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-semibold"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1.5">אמצעי תשלום</label>
              <div className="grid grid-cols-3 gap-2">
                {(['cash', 'paybox', 'transfer'] as const).map((pm) => (
                  <button
                    key={pm}
                    type="button"
                    onClick={() => setPayMethod(pm)}
                    className={`min-h-[48px] rounded-xl border text-xs font-bold ${
                      payMethod === pm
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-[#FDFBF7] text-slate-700 border-[#E8D5BE]'
                    }`}
                  >
                    {PAYMENT_METHOD_LABELS[pm]}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">הערה</label>
              <input
                type="text"
                value={payNotes}
                onChange={(e) => setPayNotes(e.target.value)}
                placeholder="לדוגמה: תשלום חודשי במזומן לחודש נובמבר"
                className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE]"
              />
            </div>

            <button
              type="submit"
              disabled={savingPay}
              className="w-full min-h-[50px] rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-base"
            >
              {savingPay ? 'שומר...' : 'קלוט תשלום וקזז מהוצאת הסבסוד'}
            </button>
          </form>
        )}
      </BottomSheet>

      {/* חלונית הוספה / עריכת גוף מסובסד */}
      <BottomSheet
        open={entityModalOpen}
        onClose={() => setEntityModalOpen(false)}
        title={editingEntity ? `עריכת "${editingEntity.name}"` : 'הוספת גוף מסובסד חדש'}
        subtitle="הגופים מופיעים בכרטיסיות הסבסוד ובבחירת הזמנה מסובסדת"
        maxWidthClass="md:max-w-md"
      >
        <form onSubmit={handleSaveEntity} className="space-y-3.5">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">שם הגוף / המשפחה</label>
            <input
              type="text"
              required
              value={entityName}
              onChange={(e) => setEntityName(e.target.value)}
              placeholder="לדוגמה: הכולל / משפחה 3"
              className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE]"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">טלפון (אופציונלי)</label>
            <input
              type="tel"
              inputMode="tel"
              dir="ltr"
              value={entityPhone}
              onChange={(e) => setEntityPhone(e.target.value)}
              placeholder="050-0000000"
              className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE] text-left"
            />
          </div>
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">הערות</label>
            <input
              type="text"
              value={entityNotes}
              onChange={(e) => setEntityNotes(e.target.value)}
              placeholder="פרטי חלוקה / הסדר תשלום חודשי"
              className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE]"
            />
          </div>
          <button
            type="submit"
            disabled={savingEntity}
            className="w-full min-h-[50px] rounded-2xl bg-purple-700 hover:bg-purple-800 text-white font-extrabold text-base"
          >
            {savingEntity ? 'שומר...' : editingEntity ? 'עדכן פרטים' : 'הוסף גוף מסובסד'}
          </button>
        </form>
      </BottomSheet>

      {/* חלונית הגדרת תבניות מארז מסובסד */}
      <BottomSheet
        open={bundleModalOpen}
        onClose={() => setBundleModalOpen(false)}
        title="הגדרת תבניות מארז מסובסד"
        subtitle="הגדר תכולת מארז קבועה כדי לטעון אותה במהירות בכל יום שישי"
        maxWidthClass="md:max-w-xl"
      >
        <div className="space-y-4">
          {bundleTemplates.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-extrabold text-slate-700">תבניות שמורות ({bundleTemplates.length})</div>
              {bundleTemplates.map((tpl) => (
                <div
                  key={tpl.id}
                  className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="font-bold text-sm text-slate-900">{tpl.name}</div>
                    <div className="text-xs text-slate-500 truncate">
                      {Object.entries(tpl.items)
                        .map(([pid, q]) => {
                          const pr = products.find((x) => x.id === Number(pid));
                          return `${q}× ${pr ? pr.name : `#${pid}`}`;
                        })
                        .join(' · ')}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteBundleTemplate(tpl.id)}
                    className="p-2 rounded-xl text-slate-400 hover:text-red-600 hover:bg-red-50"
                    title="מחק תבנית"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <form onSubmit={handleSaveBundleTemplate} className="space-y-3 pt-2 border-t border-[#F3E9DC]">
            <div className="text-xs font-extrabold text-purple-900">יצירת תבנית מארז חדשה</div>
            <input
              type="text"
              required
              value={newBundleName}
              onChange={(e) => setNewBundleName(e.target.value)}
              placeholder="שם התבנית (לדוגמה: מארז שבת משפחתי)"
              className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE] text-sm"
            />
            <div className="max-h-52 overflow-y-auto border border-[#E8D5BE] rounded-2xl divide-y divide-[#F3E9DC]">
              {products.map((p) => {
                const q = newBundleItems[p.id] || 0;
                return (
                  <div key={p.id} className="flex items-center justify-between px-3 py-2 bg-white">
                    <span className="text-xs font-bold text-slate-800">{p.name}</span>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() =>
                          setNewBundleItems((prev) => ({
                            ...prev,
                            [p.id]: Math.max(0, (prev[p.id] || 0) - 1),
                          }))
                        }
                        className="w-8 h-8 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center"
                      >
                        <Minus className="w-3.5 h-3.5" />
                      </button>
                      <span className="w-7 text-center text-xs font-extrabold tabular-nums">{q}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setNewBundleItems((prev) => ({ ...prev, [p.id]: (prev[p.id] || 0) + 1 }))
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
            <button
              type="submit"
              className="w-full py-2.5 rounded-xl bg-purple-700 hover:bg-purple-800 text-white font-extrabold text-sm"
            >
              שמור תבנית מארז
            </button>
          </form>
        </div>
      </BottomSheet>
      {/* חלון הדבקת רשימת הזמנות חופשית + תצוגה מקדימה */}
      <BottomSheet
        open={freeTextModalOpen}
        onClose={() => !importingFreeText && setFreeTextModalOpen(false)}
        title="📋 הדבק רשימת הזמנות חופשית"
        subtitle="מתעלם אוטומטית ממחירים, סה״כ ו-ש״ח ומזהה שמות ומוצרים מהמחירון"
        maxWidthClass="md:max-w-2xl"
      >
        <div className="space-y-3.5">
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">
              הדבק כאן את הרשימה (שם בשורה ומתחתיו כמויות ומוצרים)
            </label>
            <textarea
              rows={7}
              value={freeTextInput}
              onChange={(e) => setFreeTextInput(e.target.value)}
              placeholder={`דוגמה:\nיוסף חיים שרעבי\n5 סלוף 25\n4 גחנונים 36\nסה"כ 61 שח\n\nשרפי 2 - בן שלמה\n2 שלישיות זעתר 20\n1 פרנה קטנה 5`}
              className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-mono focus:bg-white focus:border-[#C85A17] focus:outline-none"
            />
          </div>

          {/* תצוגה מקדימה של מה שזוהה */}
          {freeTextInput.trim() && (
            <div className="space-y-2">
              <div className="flex items-center justify-between text-xs font-extrabold text-slate-700">
                <span>תצוגה מקדימה ({parsedFreeTextOrders.filter((e) => e.items.length > 0).length} הזמנות זוהו)</span>
                <span className="text-slate-500">לשישי: {fridayDate}</span>
              </div>

              {parsedFreeTextOrders.length === 0 ? (
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 text-xs font-semibold">
                  לא זוהו פריטים מהמחירון בטקסט שהודבק. בדוק ששם המוצר והכמות מופיעים באותה שורה.
                </div>
              ) : (
                <div className="max-h-60 overflow-y-auto border border-[#E8D5BE] rounded-xl divide-y divide-[#F1E6D8]">
                  {parsedFreeTextOrders.map((entry, idx) => (
                    <div key={`${entry.recipientName}-${idx}`} className="p-3 bg-white space-y-1">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-1.5">
                          <span className="font-extrabold text-sm text-slate-900">
                            {entry.recipientName}
                          </span>
                          {entry.isMatched && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-bold">
                              זוהה אוטומטית
                            </span>
                          )}
                        </div>
                        <span className="text-[11px] font-bold text-purple-800 bg-purple-50 px-2 py-0.5 rounded-md">
                          משלם: {entry.payerName}
                        </span>
                      </div>

                      {entry.items.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-0.5">
                          {entry.items.map((it) => (
                            <span
                              key={it.productId}
                              className="px-2 py-0.5 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] text-xs font-bold text-slate-800 tabular-nums"
                            >
                              {it.quantity} × {it.productName}
                            </span>
                          ))}
                        </div>
                      )}

                      {entry.unrecognizedLines.length > 0 && (
                        <div className="text-[11px] text-amber-800 bg-amber-50 px-2 py-1 rounded-lg">
                          שורות שלא זוהו: {entry.unrecognizedLines.join(' | ')}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              disabled={importingFreeText}
              onClick={() => setFreeTextModalOpen(false)}
              className="px-4 py-2 rounded-xl border border-[#E8D5BE] text-xs font-bold text-slate-700"
            >
              ביטול
            </button>
            <button
              type="button"
              disabled={
                importingFreeText ||
                parsedFreeTextOrders.filter((e) => e.items.length > 0).length === 0
              }
              onClick={handleImportFreeText}
              className="px-5 py-2.5 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-50 text-white text-xs font-extrabold"
            >
              {importingFreeText ? 'שומר בענן...' : 'עדכן ושמור בענן'}
            </button>
          </div>
        </div>
      </BottomSheet>
    </div>
  );
}
