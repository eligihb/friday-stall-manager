import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Plus,
  Search,
  Table2,
  LayoutGrid,
  Image as ImageIcon,
  Upload,
  Trash2,
  Lock,
  Check,
  AlertTriangle,
  Package,
  History,
  Copy,
  ArrowUp,
  ArrowDown,
  ChevronRight,
  ChevronLeft,
  X,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { downloadCsv } from '../lib/csvExport';
import { formatHebrewDate, formatILS } from '../lib/format';
import { isPackageProduct } from '../lib/productUtils';
import { TableExportActions } from '../components/TableExportActions';
import { getDefaultWastePercentage } from '../lib/stallOpsStore';
import {
  isProductInStock,
  loadStockMap,
  saveStockMap,
  type ProductStockEntry,
} from '../lib/stockState';
import {
  SALE_FORMAT_LABELS,
  isProductActiveForPricingMode,
  isProductVisibleToCustomers,
  isTrayAllowedForProduct,
  loadStorefrontConfig,
  saveStorefrontConfig,
  setProductCustomerVisibility,
  type CatalogPricingMode,
  type StorefrontConfig,
} from '../lib/storefrontConfig';
import { pushLocalStateToCloud } from '../lib/supabaseSync';
import { useAuth } from '../context/AuthContext';
import { BottomSheet } from '../components/BottomSheet';
import type { AdminProduct, ProductPriceHistoryEntry, SaleFormat } from '../types';

type CatalogViewMode = 'excel' | 'cards';
type FormatFilter = 'all' | 'units' | 'packs';

interface ProductFormState {
  sku: string;
  name: string;
  sale_format: SaleFormat;
  base_product_id: string;
  units_per_pack: string;
  waste_percentage: string;
  image_url: string;
  cost_price: string;
  supplier_price: string;
  customer_price: string;
  has_separate_preorder: boolean;
  preorder_price: string;
  subsidized_price: string;
  is_active: boolean;
  visible_to_customers: boolean;
  in_stock: boolean;
  effective_date: string;
}

function resizeImageFileToDataUrl(file: File, maxDim = 320): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('שגיאה בקריאת קובץ התמונה'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('קובץ התמונה אינו תקין'));
      img.onload = () => {
        let w = img.width;
        let h = img.height;
        if (w > maxDim || h > maxDim) {
          if (w >= h) {
            h = Math.round((h * maxDim) / w);
            w = maxDim;
          } else {
            w = Math.round((w * maxDim) / h);
            h = maxDim;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, w);
        canvas.height = Math.max(1, h);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(String(reader.result || ''));
          return;
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        resolve(canvas.toDataURL('image/jpeg', 0.78));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

function suggestSku(name: string, format: SaleFormat, units: number, fallbackId: number): string {
  const clean = name.trim();
  let prefix = 'PRD';
  if (clean.includes('לחוח')) prefix = 'LAH';
  else if (clean.includes('סאלוף') || clean.includes('סלוף')) prefix = 'SAL';
  else if (clean.includes('לאפה')) prefix = 'LAF';
  else if (clean.includes('קובנית') || clean.includes('כובנית')) prefix = 'KUBN';
  else if (clean.includes('קובנה')) prefix = 'KUB';
  else if (clean.includes('זלביה')) prefix = 'ZAL';
  else if (clean.includes("ג'חנון") || clean.includes('גחנון')) prefix = 'JAC';
  else if (clean.includes('פרנה גדולה')) prefix = 'FRN-L';
  else if (clean.includes('פרנה')) prefix = 'FRN-S';
  else if (clean.includes('פלאפל')) prefix = 'FAL';
  else if (clean.includes('זעתר')) prefix = 'PITA-Z';
  else if (clean.includes('שום')) prefix = 'PITA-G';
  else if (clean.includes('שומשום')) prefix = 'PITA-S';
  else if (clean.includes('סחוג')) prefix = 'SHUG';
  else if (clean.includes('חילבה')) prefix = 'HIL';

  const suffix =
    format === 'tray'
      ? `T${Math.max(1, units)}`
      : format === 'pack'
      ? `P${Math.max(1, units)}`
      : `${fallbackId}`;
  return `${prefix}-${suffix}`;
}

export function ProductsCatalog() {
  const { user } = useAuth();
  const canEditCatalog = user?.role === 'admin' || Boolean(user?.permissions?.editBusinessSettings);

  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [viewMode, setViewMode] = useState<CatalogViewMode>('excel');
  const [formatFilter, setFormatFilter] = useState<FormatFilter>('all');
  const [onlyActiveFilter, setOnlyActiveFilter] = useState(true);
  const [search, setSearch] = useState('');
  const [draggedProductId, setDraggedProductId] = useState<number | null>(null);

  const [storefrontCfg, setStorefrontCfg] = useState<StorefrontConfig>(() => loadStorefrontConfig());
  const [stockMap, setStockMap] = useState<Record<number, ProductStockEntry>>(() => loadStockMap());
  const [stockSheetOpen, setStockSheetOpen] = useState(false);

  // חלונית עריכה / יצירה / מחיקה בלחיצה על שורה או כרטיס
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingProduct, setEditingProduct] = useState<AdminProduct | null>(null);
  const [form, setForm] = useState<ProductFormState>({
    sku: '',
    name: '',
    sale_format: 'unit',
    base_product_id: '',
    units_per_pack: '1',
    waste_percentage: '50',
    image_url: '',
    cost_price: '',
    supplier_price: '',
    customer_price: '',
    has_separate_preorder: false,
    preorder_price: '',
    subsidized_price: '',
    is_active: true,
    visible_to_customers: true,
    in_stock: true,
    effective_date: new Date().toISOString().slice(0, 10),
  });
  const [saving, setSaving] = useState(false);
  const [confirmDeleteStep, setConfirmDeleteStep] = useState(false);
  const [deleteBlockedMsg, setDeleteBlockedMsg] = useState('');
  const [reordering, setReordering] = useState(false);

  // היסטוריית מחירים
  const [historyProduct, setHistoryProduct] = useState<AdminProduct | null>(null);
  const [historyRows, setHistoryRows] = useState<ProductPriceHistoryEntry[]>([]);
  const [loadingHistory, setLoadingHistory] = useState(false);

  const [toast, setToast] = useState('');
  const [error, setError] = useState('');
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 3000);
  };

  const loadProducts = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ products: AdminProduct[] }>('/api/products');
      setProducts(res.products || []);
      setStorefrontCfg(loadStorefrontConfig());
      setStockMap(loadStockMap());
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת קטלוג המוצרים');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProducts();
  }, [loadProducts]);

  const baseUnitProducts = useMemo(
    () => products.filter((p) => !p.base_product_id),
    [products]
  );

  const productById = useMemo(
    () => new Map(products.map((p) => [p.id, p])),
    [products]
  );

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (onlyActiveFilter && !p.is_active) return false;
      const isPackOrTray = isPackageProduct(p);
      if (formatFilter === 'units' && isPackOrTray) return false;
      if (formatFilter === 'packs' && !isPackOrTray) return false;
      if (q) {
        const skuMatch = (p.sku || '').trim().toLowerCase().includes(q);
        const nameMatch = (p.name || '').trim().toLowerCase().includes(q);
        const baseName = p.base_product_id
          ? (productById.get(p.base_product_id)?.name || '').trim().toLowerCase()
          : '';
        if (!skuMatch && !nameMatch && !baseName.includes(q)) return false;
      }
      return true;
    });
  }, [products, onlyActiveFilter, formatFilter, search, productById]);

  const handleSwitchCatalogMode = async (nextMode: CatalogPricingMode) => {
    if (!canEditCatalog) return;
    const nextCfg: StorefrontConfig = {
      ...storefrontCfg,
      catalogPricingMode: nextMode,
    };
    setStorefrontCfg(nextCfg);
    saveStorefrontConfig(nextCfg);
    await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
    notify(
      nextMode === 'standard_unit'
        ? '✓ המערכת הוגדרה למחירון רגיל (מחיר אחיד ליחידה)'
        : '✓ המערכת הוגדרה למחירון מארזים (יחידות + מארזים ומגשים)'
    );
  };

  const openCreateModal = (presetFromBase?: AdminProduct) => {
    setEditingProduct(null);
    setConfirmDeleteStep(false);
    setDeleteBlockedMsg('');
    setError('');
    const nextNum = products.reduce((m, p) => Math.max(m, p.id), 0) + 1;

    if (presetFromBase) {
      const defUnits = 3;
      const baseCost = Number(presetFromBase.cost_price) || 0;
      const baseSup = Number(presetFromBase.supplier_price) || 0;
      const baseCust = Number(presetFromBase.customer_price) || 0;
      const baseSub = Number(presetFromBase.subsidized_price ?? baseCost) || 0;
      setForm({
        sku: suggestSku(presetFromBase.name, 'pack', defUnits, nextNum),
        name: `${presetFromBase.name} — מארז ${defUnits}`,
        sale_format: 'pack',
        base_product_id: String(presetFromBase.id),
        units_per_pack: String(defUnits),
        waste_percentage: String(
          presetFromBase.waste_percentage ?? getDefaultWastePercentage(presetFromBase.name)
        ),
        image_url: presetFromBase.image_url || '',
        cost_price: String(Math.round(baseCost * defUnits * 100) / 100),
        supplier_price: String(Math.round(baseSup * defUnits * 100) / 100),
        customer_price: String(Math.round(baseCust * defUnits * 100) / 100),
        has_separate_preorder: false,
        preorder_price: String(Math.round(baseCust * defUnits * 100) / 100),
        subsidized_price: String(Math.round(baseSub * defUnits * 100) / 100),
        is_active: true,
        visible_to_customers: true,
        in_stock: true,
        effective_date: new Date().toISOString().slice(0, 10),
      });
    } else {
      setForm({
        sku: `PRD-${nextNum}`,
        name: '',
        sale_format: 'unit',
        base_product_id: '',
        units_per_pack: '1',
        waste_percentage: '50',
        image_url: '',
        cost_price: '',
        supplier_price: '',
        customer_price: '',
        has_separate_preorder: false,
        preorder_price: '',
        subsidized_price: '',
        is_active: true,
        visible_to_customers: true,
        in_stock: true,
        effective_date: new Date().toISOString().slice(0, 10),
      });
    }
    setEditorOpen(true);
  };

  const openDuplicateModal = (p: AdminProduct) => {
    setEditingProduct(null);
    setConfirmDeleteStep(false);
    setDeleteBlockedMsg('');
    setError('');
    const nextNum = products.reduce((m, x) => Math.max(m, x.id), 0) + 1;
    const baseSku = (p.sku || `PRD-${p.id}`).replace(/-COPY\d*$/i, '');
    setForm({
      sku: `${baseSku}-${nextNum}`,
      name: `${p.name} (עותק)`,
      sale_format: p.sale_format || (p.base_product_id ? 'pack' : 'unit'),
      base_product_id: p.base_product_id ? String(p.base_product_id) : '',
      units_per_pack: String(p.units_per_pack || 1),
      waste_percentage: String(p.waste_percentage ?? getDefaultWastePercentage(p.name)),
      image_url: p.image_url || '',
      cost_price: String(p.cost_price ?? ''),
      supplier_price: String(p.supplier_price ?? ''),
      customer_price: String(p.customer_price ?? ''),
      has_separate_preorder: p.preorder_price !== p.customer_price,
      preorder_price: String(p.preorder_price ?? ''),
      subsidized_price: String(p.subsidized_price ?? p.cost_price ?? ''),
      is_active: true,
      visible_to_customers: isProductVisibleToCustomers(p.id, storefrontCfg),
      in_stock: isProductInStock(p.id, stockMap),
      effective_date: new Date().toISOString().slice(0, 10),
    });
    setEditorOpen(true);
    notify(`שוכפל מ-"${p.name}" — עדכן שם/מחיר ושמור`);
  };

  const openEditModal = (p: AdminProduct) => {
    setEditingProduct(p);
    setConfirmDeleteStep(false);
    setDeleteBlockedMsg('');
    setError('');
    const subPrice = p.subsidized_price ?? p.cost_price;
    const separatePre = Math.abs((p.preorder_price ?? p.customer_price) - p.customer_price) > 0.005;
    setForm({
      sku: p.sku || `PRD-${p.id}`,
      name: p.name,
      sale_format: p.sale_format || 'unit',
      base_product_id: p.base_product_id ? String(p.base_product_id) : '',
      units_per_pack: String(p.units_per_pack || 1),
      waste_percentage: String(p.waste_percentage ?? getDefaultWastePercentage(p.name)),
      image_url: p.image_url || '',
      cost_price: String(p.cost_price),
      supplier_price: String(p.supplier_price),
      customer_price: String(p.customer_price),
      has_separate_preorder: separatePre,
      preorder_price: String(p.preorder_price),
      subsidized_price: String(subPrice),
      is_active: p.is_active,
      visible_to_customers: isProductVisibleToCustomers(p.id, storefrontCfg),
      in_stock: isProductInStock(p.id, stockMap),
      effective_date: new Date().toISOString().slice(0, 10),
    });
    setEditorOpen(true);
  };

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await resizeImageFileToDataUrl(file, 320);
      setForm((prev) => ({ ...prev, image_url: dataUrl }));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת התמונה');
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleAutoCalcFromBase = () => {
    const baseId = Number(form.base_product_id);
    const base = productById.get(baseId);
    if (!base) return;
    const mult = Math.max(1, Math.round(Number(form.units_per_pack) || 1));
    setForm((prev) => ({
      ...prev,
      cost_price: String(Math.round(base.cost_price * mult * 100) / 100),
      supplier_price: String(Math.round(base.supplier_price * mult * 100) / 100),
      subsidized_price: String(
        Math.round((base.subsidized_price ?? base.cost_price) * mult * 100) / 100
      ),
      waste_percentage: String(
        base.waste_percentage ?? getDefaultWastePercentage(base.name)
      ),
    }));
  };

  const priceMargins = useMemo(() => {
    const cost = Math.max(0, Number(form.cost_price) || 0);
    const sup = Math.max(0, Number(form.supplier_price) || 0);
    const cust = Math.max(0, Number(form.customer_price) || 0);
    const pre =
      form.preorder_price.trim() !== ''
        ? Math.max(0, Number(form.preorder_price) || 0)
        : cust;
    const sub = Math.max(0, Number(form.subsidized_price) || 0);

    const warnings: string[] = [];
    if (cost > 0 && sup > 0 && sup < cost) {
      warnings.push(`מחיר לקוח גדול (${formatILS(sup)}) נמוך ממחיר העלות (${formatILS(cost)})`);
    }
    if (cost > 0 && cust > 0 && cust < cost) {
      warnings.push(`מחיר רגיל (${formatILS(cust)}) נמוך ממחיר העלות (${formatILS(cost)})`);
    }
    if (cost > 0 && pre > 0 && pre < cost) {
      warnings.push(`מחיר מוקדמת (${formatILS(pre)}) נמוך ממחיר העלות (${formatILS(cost)})`);
    }

    const custProfit = Math.round((cust - cost) * 100) / 100;
    const custPct = cust > 0 ? Math.round(((cust - cost) / cust) * 100) : 0;
    const supProfit = Math.round((sup - cost) * 100) / 100;
    const supPct = sup > 0 ? Math.round(((sup - cost) / sup) * 100) : 0;
    const subGap = Math.round((cost - sub) * 100) / 100;

    return { custProfit, custPct, supProfit, supPct, subGap, warnings };
  }, [form]);

  const saveProductCore = async (closeAfterSave: boolean): Promise<boolean> => {
    if (!canEditCatalog) return true;
    const cleanName = form.name.trim();
    if (!cleanName) {
      setError('יש להזין שם מוצר');
      return false;
    }

    setSaving(true);
    setError('');
    try {
      const custVal = Math.max(0, Number(form.customer_price) || 0);
      const preVal =
        form.has_separate_preorder && form.preorder_price.trim() !== ''
          ? Math.max(0, Number(form.preorder_price) || 0)
          : custVal;
      const costVal = Math.max(0, Number(form.cost_price) || 0);
      const subVal = costVal;
      const baseProdObj = form.base_product_id ? productById.get(Number(form.base_product_id)) : null;
      if (form.sale_format === 'tray' && !isTrayAllowedForProduct(cleanName, baseProdObj?.name)) {
        setError('תצורת "מגש" קיימת רק עבור ג\'חנון');
        setSaving(false);
        return false;
      }
      const unitsVal =
        form.sale_format === 'unit'
          ? 1
          : Math.max(1, Math.round(Number(form.units_per_pack) || 1));
      const baseIdVal =
        form.sale_format !== 'unit' && form.base_product_id
          ? Number(form.base_product_id)
          : null;

      const payload = {
        sku:
          form.sku.trim().toUpperCase() ||
          suggestSku(cleanName, form.sale_format, unitsVal, editingProduct?.id || products.length + 1),
        name: cleanName,
        sale_format: form.sale_format,
        base_product_id: baseIdVal,
        units_per_pack: unitsVal,
        waste_percentage: Math.max(0, Math.min(100, Math.round(Number(form.waste_percentage) || 0))),
        image_url: form.image_url.trim() || null,
        cost_price: costVal,
        supplier_price: Math.max(0, Number(form.supplier_price) || 0),
        customer_price: custVal,
        preorder_price: preVal,
        subsidized_price: subVal,
        is_active: form.is_active,
        effective_date: form.effective_date || new Date().toISOString().slice(0, 10),
      };

      let savedProduct: AdminProduct;
      if (editingProduct) {
        const res = await apiFetch<{ product: AdminProduct }>(
          `/api/products/${editingProduct.id}`,
          {
            method: 'PUT',
            body: JSON.stringify(payload),
          }
        );
        savedProduct = res.product;
      } else {
        const res = await apiFetch<{ product: AdminProduct }>('/api/products', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        savedProduct = res.product;
      }

      const nextCfg = setProductCustomerVisibility(savedProduct.id, form.visible_to_customers);
      setStorefrontCfg(nextCfg);

      const nextStock: Record<number, ProductStockEntry> = {
        ...stockMap,
        [savedProduct.id]: { ...(stockMap[savedProduct.id] || {}), in_stock: form.in_stock },
      };
      setStockMap(nextStock);
      saveStockMap(nextStock);

      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      await loadProducts();
      if (closeAfterSave) {
        setEditorOpen(false);
      }
      notify(editingProduct ? `✓ "${savedProduct.name}" עודכן במחירון` : `✓ "${savedProduct.name}" נוסף למחירון`);
      return true;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת המוצר');
      return false;
    } finally {
      setSaving(false);
    }
  };

  const handleSaveProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveProductCore(true);
  };

  const editingIndex = useMemo(() => {
    if (!editingProduct) return -1;
    return filteredProducts.findIndex((p) => p.id === editingProduct.id);
  }, [editingProduct, filteredProducts]);

  const handleNavigateEditor = async (delta: -1 | 1) => {
    if (editingIndex < 0) return;
    const nextIdx = editingIndex + delta;
    if (nextIdx < 0 || nextIdx >= filteredProducts.length) return;
    const targetProduct = filteredProducts[nextIdx];
    if (canEditCatalog) {
      const ok = await saveProductCore(false);
      if (!ok) return;
    }
    openEditModal(targetProduct);
  };

  const handleConfirmDelete = async () => {
    if (!editingProduct || !canEditCatalog) return;
    setSaving(true);
    setDeleteBlockedMsg('');
    setError('');
    try {
      await apiFetch(`/api/products/${editingProduct.id}`, { method: 'DELETE' });
      await loadProducts();
      setEditorOpen(false);
      notify(`✓ המוצר "${editingProduct.name}" נמחק מהמחירון`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'שגיאה במחיקת המוצר';
      if (msg.includes('היסטוריות')) {
        setDeleteBlockedMsg(msg);
      } else {
        setError(msg);
      }
    } finally {
      setSaving(false);
    }
  };

  const handleDeactivateInsteadOfDelete = async () => {
    if (!editingProduct || !canEditCatalog) return;
    setSaving(true);
    try {
      await apiFetch(`/api/products/${editingProduct.id}`, {
        method: 'PUT',
        body: JSON.stringify({ is_active: false }),
      });
      const nextCfg = setProductCustomerVisibility(editingProduct.id, false);
      setStorefrontCfg(nextCfg);
      await loadProducts();
      setEditorOpen(false);
      notify(`✓ המוצר "${editingProduct.name}" הושבת והוסתר מהתפריט`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בהשבתת המוצר');
    } finally {
      setSaving(false);
    }
  };

  const persistProductOrder = async (nextFullList: AdminProduct[]) => {
    setProducts(nextFullList);
    setReordering(true);
    try {
      await apiFetch('/api/products/reorder', {
        method: 'PUT',
        body: JSON.stringify({ ordered_ids: nextFullList.map((p) => p.id) }),
      });
    } finally {
      setReordering(false);
    }
  };

  const stepProductOrder = async (productId: number, delta: -1 | 1) => {
    if (!canEditCatalog || reordering) return;
    const visible = [...filteredProducts];
    const visIdx = visible.findIndex((p) => p.id === productId);
    const nextVisIdx = visIdx + delta;
    if (visIdx < 0 || nextVisIdx < 0 || nextVisIdx >= visible.length) return;
    const [moved] = visible.splice(visIdx, 1);
    visible.splice(nextVisIdx, 0, moved);
    const visibleIds = new Set(visible.map((p) => p.id));
    const hiddenRest = products.filter((p) => !visibleIds.has(p.id));
    await persistProductOrder([...visible, ...hiddenRest]);
  };

  const handleDropOnProduct = async (targetProductId: number) => {
    if (!canEditCatalog || reordering || !draggedProductId || draggedProductId === targetProductId) {
      setDraggedProductId(null);
      return;
    }
    const visible = [...filteredProducts];
    const fromIdx = visible.findIndex((p) => p.id === draggedProductId);
    const toIdx = visible.findIndex((p) => p.id === targetProductId);
    setDraggedProductId(null);
    if (fromIdx < 0 || toIdx < 0) return;
    const [moved] = visible.splice(fromIdx, 1);
    visible.splice(toIdx, 0, moved);
    const visibleIds = new Set(visible.map((p) => p.id));
    const hiddenRest = products.filter((p) => !visibleIds.has(p.id));
    await persistProductOrder([...visible, ...hiddenRest]);
  };

  const openPriceHistory = async (p: AdminProduct) => {
    setHistoryProduct(p);
    setLoadingHistory(true);
    try {
      const res = await apiFetch<{ history: ProductPriceHistoryEntry[] }>(
        `/api/products/${p.id}/history`
      );
      setHistoryRows(res.history || []);
    } finally {
      setLoadingHistory(false);
    }
  };

  const toggleProductStockQuick = (productId: number) => {
    const cur = isProductInStock(productId, stockMap);
    const next = {
      ...stockMap,
      [productId]: { ...(stockMap[productId] || {}), in_stock: !cur },
    };
    setStockMap(next);
    saveStockMap(next);
  };

  const formatSaleBadgeText = (p: AdminProduct): string => {
    const fmt = p.sale_format || 'unit';
    const units = p.units_per_pack || 1;
    if (fmt === 'unit' && units <= 1) return 'יחידה';
    return `${SALE_FORMAT_LABELS[fmt]} ×${units}`;
  };

  const activeMode = storefrontCfg.catalogPricingMode || 'standard_unit';
  const activeInCurrentModeCount = useMemo(
    () => products.filter((p) => isProductActiveForPricingMode(p, activeMode)).length,
    [products, activeMode]
  );

  return (
    <div className="space-y-3">
      {/* כותרת עליונה + פעולות */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg sm:text-xl font-extrabold text-slate-900">
            מחירון מוצרים (מקור אמת יחיד)
          </h1>
          <p className="text-xs text-slate-500">
            {products.length} פריטים ומארזים במאגר · {activeInCurrentModeCount} פעילים במחירון הנוכחי
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <TableExportActions
            onExportExcel={() => {
              const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
              downloadCsv(
                `מחירון-מוצרים-${new Date().toISOString().slice(0, 10)}.csv`,
                [
                  'שם מוצר',
                  'מק״ט',
                  'מחיר עלות',
                  'מחיר לספק',
                  'מחיר לקוח מזדמן',
                  'מחיר הזמנה מוקדמת',
                  'רווח ממכירה לספק',
                  'רווח ממכירה ללקוח מזדמן',
                  'רווח ממכירה הזמנה מוקדמת',
                  'סטטוס',
                ],
                filteredProducts.map((p) => [
                  p.name,
                  p.sku || '',
                  r2(p.cost_price),
                  r2(p.supplier_price),
                  r2(p.customer_price),
                  r2(p.preorder_price),
                  r2(p.supplier_price - p.cost_price),
                  r2(p.customer_price - p.cost_price),
                  r2(p.preorder_price - p.cost_price),
                  p.is_active ? 'פעיל' : 'מושבת',
                ])
              );
            }}
          />
          <button
            type="button"
            onClick={() => setStockSheetOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white border border-[#E8D5BE] hover:bg-[#FAF6F0] text-xs font-extrabold text-slate-700"
          >
            <Package className="w-3.5 h-3.5 text-emerald-700" />
            <span>מלאי</span>
          </button>

          {canEditCatalog && (
            <button
              type="button"
              onClick={() => openCreateModal()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-xs font-extrabold"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>מוצר / מארז חדש</span>
            </button>
          )}
        </div>
      </div>

      {!canEditCatalog && (
        <div className="px-3.5 py-2 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-bold flex items-center gap-2">
          <Lock className="w-3.5 h-3.5 shrink-0 text-amber-700" />
          <span>המחירון במצב צפייה בלבד — עריכת מחירים ומוצרים מותרת למנהל ראשי בלבד.</span>
        </div>
      )}

      {toast && (
        <div className="px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-extrabold flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5">
            <Check className="w-4 h-4 shrink-0" />
            <span>{toast}</span>
          </span>
          <button type="button" onClick={() => setToast('')} className="opacity-80 hover:opacity-100">
            ✕
          </button>
        </div>
      )}

      {error && !editorOpen && (
        <div className="px-3.5 py-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
          {error}
        </div>
      )}

      {/* בורר סוג המחירון הפעיל בכל המערכת: מחירון רגיל (יחידות) מול מחירון מארזים */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] p-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
        <div>
          <div className="text-xs font-extrabold text-slate-900">סוג מחירון פעיל במערכת</div>
          <div className="text-[11px] text-slate-500">
            קובע אילו פריטים ומארזים מוצגים בתפריט הלקוחות ובטופסי ההזמנות
          </div>
        </div>
        <div className="inline-flex p-0.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-xs font-extrabold">
          <button
            type="button"
            disabled={!canEditCatalog}
            onClick={() => void handleSwitchCatalogMode('standard_unit')}
            className={`px-3 py-1.5 rounded-lg transition-colors ${
              activeMode === 'standard_unit'
                ? 'bg-[#1E242B] text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            מחירון רגיל (יחידות)
          </button>
          <button
            type="button"
            disabled={!canEditCatalog}
            onClick={() => void handleSwitchCatalogMode('packs')}
            className={`px-3 py-1.5 rounded-lg transition-colors ${
              activeMode === 'packs'
                ? 'bg-[#C85A17] text-white'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            מחירון מארזים (יחידות + מארזים)
          </button>
        </div>
      </div>

      {/* סרגל חיפוש, סינון תצורה, ומתג 2 תצוגות: טבלה (אקסל) / טבעית (כרטיסים) */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] p-2.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="relative flex-1 min-w-[180px] max-w-xs">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="חיפוש לפי שם מוצר או SKU..."
              className="w-full pr-8 pl-7 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-semibold focus:bg-white focus:border-[#C85A17] focus:outline-none"
            />
            {search && (
              <button
                type="button"
                onClick={() => setSearch('')}
                className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* מתג 2 תצוגות: טבלה (אקסל) | טבעית (כרטיסים) */}
          <div className="inline-flex items-center p-0.5 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE]">
            <button
              type="button"
              onClick={() => setViewMode('excel')}
              className={`px-3 py-1.5 rounded-lg text-xs font-extrabold inline-flex items-center gap-1.5 transition-colors ${
                viewMode === 'excel'
                  ? 'bg-[#C85A17] text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Table2 className="w-3.5 h-3.5" />
              <span>טבלה (אקסל)</span>
            </button>
            <button
              type="button"
              onClick={() => setViewMode('cards')}
              className={`px-3 py-1.5 rounded-lg text-xs font-extrabold inline-flex items-center gap-1.5 transition-colors ${
                viewMode === 'cards'
                  ? 'bg-[#C85A17] text-white'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
              <span>טבעית (כרטיסים)</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-[#F1E6D8]">
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                ['all', `הכל (${products.length})`],
                ['units', 'יחידות בסיס'],
                ['packs', 'מארזים ומגשים'],
              ] as Array<[FormatFilter, string]>
            ).map(([fKey, label]) => (
              <button
                key={fKey}
                type="button"
                onClick={() => setFormatFilter(fKey)}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold border transition-colors ${
                  formatFilter === fKey
                    ? 'bg-[#1E242B] text-white border-[#1E242B]'
                    : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE] hover:bg-[#FFF7ED]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <label className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={onlyActiveFilter}
              onChange={(e) => setOnlyActiveFilter(e.target.checked)}
              className="w-3.5 h-3.5 rounded accent-[#C85A17]"
            />
            <span>פעילים בלבד</span>
          </label>
        </div>
      </div>

      {/* תוכן המחירון */}
      {loading ? (
        <div className="bg-white rounded-2xl p-10 text-center text-xs text-slate-400 border border-[#E8D5BE]">
          טוען קטלוג מוצרים...
        </div>
      ) : filteredProducts.length === 0 ? (
        <div className="bg-white rounded-2xl p-10 text-center text-xs text-slate-500 border border-[#E8D5BE]">
          לא נמצאו מוצרים התואמים לחיפוש.
        </div>
      ) : viewMode === 'excel' ? (
        /* ==================== תצוגה 1: טבלה (אקסל) עם שורות דקות ולחיצה לעריכה/מחיקה ==================== */
        <div className="bg-white rounded-2xl border border-[#E8D5BE] overflow-hidden">
          <div className="px-3 py-1.5 bg-[#FAF6F0] border-b border-[#E8D5BE] flex items-center justify-between text-[11px] text-slate-500">
            <span>לחץ על כל שורה לפתיחת חלונית עריכה או מחיקה</span>
            <span className="tabular-nums font-bold text-slate-700">{filteredProducts.length} שורות</span>
          </div>

          <div className="max-h-[70vh] overflow-auto">
            <table className="w-full text-right text-xs border-collapse">
              <thead>
                <tr className="bg-[#F3E9DC] text-slate-700 border-b border-[#E8D5BE] divide-x divide-x-reverse divide-[#E8D5BE]/70">
                  <th className="sticky top-0 right-0 z-30 bg-[#F3E9DC] py-2 px-2.5 font-extrabold border-l border-[#E8D5BE]">
                    שם מוצר
                  </th>
                  <th className="sticky top-0 z-20 bg-[#F3E9DC] py-2 px-2.5 font-extrabold whitespace-nowrap">SKU</th>
                  <th className="sticky top-0 z-20 bg-[#F3E9DC] py-2 px-2.5 font-extrabold whitespace-nowrap">תצורת מכירה</th>
                  <th className="sticky top-0 z-20 bg-[#F3E9DC] py-2 px-2 text-center font-extrabold whitespace-nowrap">פחת %</th>
                  <th className="sticky top-0 z-20 bg-slate-100 py-2 px-2.5 font-extrabold whitespace-nowrap">
                    <span className="inline-flex items-center gap-1">
                      <Lock className="w-3 h-3 text-slate-500" />
                      <span>עלות (חסוי)</span>
                    </span>
                  </th>
                  <th className="sticky top-0 z-20 bg-[#F3E9DC] py-2 px-2.5 font-extrabold whitespace-nowrap">
                    ספק (לקוח גדול)
                  </th>
                  <th className="sticky top-0 z-20 bg-[#F3E9DC] py-2 px-2.5 font-extrabold whitespace-nowrap">מזדמן (דוכן)</th>
                  <th className="sticky top-0 z-20 bg-[#F3E9DC] py-2 px-2.5 font-extrabold whitespace-nowrap">הזמנה מוקדמת</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFE4D6] tabular-nums">
                {filteredProducts.map((p, rowIdx) => {
                  const baseProd = p.base_product_id ? productById.get(p.base_product_id) : null;
                  const inStock = isProductInStock(p.id, stockMap);
                  const visibleCust = isProductVisibleToCustomers(p.id, storefrontCfg);
                  const wastePct = p.waste_percentage ?? getDefaultWastePercentage(p.name);
                  const canReorderNow = !search.trim() && formatFilter === 'all' && canEditCatalog;

                  return (
                    <tr
                      key={p.id}
                      draggable={canReorderNow}
                      onDragStart={() => setDraggedProductId(p.id)}
                      onDragOver={(e) => {
                        if (canReorderNow) e.preventDefault();
                      }}
                      onDrop={() => void handleDropOnProduct(p.id)}
                      onDragEnd={() => setDraggedProductId(null)}
                      onClick={() => openEditModal(p)}
                      className={`group cursor-pointer transition-colors divide-x divide-x-reverse divide-[#F3E9DC] ${
                        draggedProductId === p.id
                          ? 'opacity-50 bg-amber-50'
                          : !p.is_active
                          ? 'bg-slate-50 text-slate-400 hover:bg-slate-100'
                          : 'bg-white hover:bg-[#FFF7ED]'
                      }`}
                    >
                      <td
                        className={`sticky right-0 z-10 py-1.5 px-2 min-w-[185px] border-l border-[#E8D5BE] transition-colors ${
                          !p.is_active
                            ? 'bg-slate-50 group-hover:bg-slate-100'
                            : 'bg-white group-hover:bg-[#FFF7ED]'
                        }`}
                      >
                        <div className="flex items-center gap-1.5">
                          {canReorderNow && (
                            <div
                              className="flex flex-col items-center justify-center shrink-0 border-l border-[#EFE4D6] pl-1 ml-0.5 print:hidden"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                disabled={reordering || rowIdx === 0}
                                onClick={() => void stepProductOrder(p.id, -1)}
                                className="p-0.5 text-slate-400 hover:text-[#C85A17] disabled:opacity-20"
                                title="הזז למעלה"
                              >
                                <ArrowUp className="w-3 h-3" />
                              </button>
                              <button
                                type="button"
                                disabled={reordering || rowIdx === filteredProducts.length - 1}
                                onClick={() => void stepProductOrder(p.id, 1)}
                                className="p-0.5 text-slate-400 hover:text-[#C85A17] disabled:opacity-20"
                                title="הזז למטה"
                              >
                                <ArrowDown className="w-3 h-3" />
                              </button>
                            </div>
                          )}
                          {p.image_url ? (
                            <img
                              src={p.image_url}
                              alt={p.name}
                              className="w-6 h-6 rounded object-cover border border-[#E8D5BE] shrink-0"
                            />
                          ) : (
                            <div className="w-6 h-6 rounded bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center text-slate-400 shrink-0">
                              <ImageIcon className="w-3 h-3" />
                            </div>
                          )}
                          <span className="font-extrabold text-slate-900 truncate">{p.name}</span>
                          {!p.is_active && (
                            <span className="px-1.5 py-0.2 rounded bg-slate-200 text-slate-600 text-[10px] font-bold">
                              מושבת
                            </span>
                          )}
                          {p.is_active && !inStock && (
                            <span className="px-1.5 py-0.2 rounded bg-red-100 text-red-700 text-[10px] font-bold">
                              אזל
                            </span>
                          )}
                          {p.is_active && !visibleCust && (
                            <span className="px-1.5 py-0.2 rounded bg-amber-100 text-amber-900 text-[10px] font-bold">
                              מוסתר מתפריט
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-1.5 px-2.5 font-mono text-[11px] font-bold text-slate-600 whitespace-nowrap">
                        {p.sku || `PRD-${p.id}`}
                      </td>

                      <td className="py-1.5 px-2.5 whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 rounded-md text-[11px] font-bold ${
                            (p.sale_format || 'unit') === 'unit' && (p.units_per_pack || 1) <= 1
                              ? 'bg-slate-100 text-slate-700'
                              : 'bg-amber-50 border border-amber-200 text-[#8A330B]'
                          }`}
                        >
                          {formatSaleBadgeText(p)}
                        </span>
                        {baseProd && (
                          <span className="text-[10px] text-slate-500 mr-1.5">
                            ({baseProd.name})
                          </span>
                        )}
                      </td>

                      <td className="py-1.5 px-2 text-center font-bold text-slate-700">
                        {wastePct}%
                      </td>

                      <td className="py-1.5 px-2.5 font-bold text-slate-700 bg-slate-50/80 whitespace-nowrap">
                        {formatILS(p.cost_price)}
                      </td>

                      <td className="py-1.5 px-2.5 font-bold text-[#8A330B] whitespace-nowrap">
                        {formatILS(p.supplier_price)}
                      </td>

                      <td className="py-1.5 px-2.5 font-extrabold text-emerald-800 whitespace-nowrap">
                        {formatILS(p.customer_price)}
                        {(p.units_per_pack || 1) > 1 && (
                          <span className="text-[10px] font-semibold text-slate-400 mr-1">
                            ({formatILS(p.customer_price / (p.units_per_pack || 1))}/יח׳)
                          </span>
                        )}
                      </td>

                      <td className="py-1.5 px-2.5 font-extrabold text-teal-800 whitespace-nowrap">
                        {formatILS(p.preorder_price)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        /* ==================== תצוגה 2: טבעית (כרטיסים) ==================== */
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          {filteredProducts.map((p) => {
            const baseProd = p.base_product_id ? productById.get(p.base_product_id) : null;
            const inStock = isProductInStock(p.id, stockMap);
            const wastePct = p.waste_percentage ?? getDefaultWastePercentage(p.name);
            const subPrice = p.subsidized_price ?? p.cost_price;

            return (
              <div
                key={p.id}
                onClick={() => openEditModal(p)}
                className={`bg-white rounded-2xl border p-3.5 space-y-3 cursor-pointer transition-all hover:border-[#C85A17] ${
                  !p.is_active ? 'border-slate-200 opacity-65 bg-slate-50' : 'border-[#E8D5BE]'
                }`}
              >
                <div className="flex items-start gap-3">
                  {p.image_url ? (
                    <img
                      src={p.image_url}
                      alt={p.name}
                      className="w-14 h-14 rounded-xl object-cover border border-[#E8D5BE] shrink-0"
                    />
                  ) : (
                    <div className="w-14 h-14 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center text-slate-400 shrink-0">
                      <ImageIcon className="w-6 h-6" />
                    </div>
                  )}

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                      <span className="font-mono text-[10px] font-bold px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">
                        {p.sku || `PRD-${p.id}`}
                      </span>
                      <span
                        className={`text-[10px] font-extrabold px-2 py-0.5 rounded-full ${
                          !p.is_active
                            ? 'bg-slate-200 text-slate-600'
                            : inStock
                            ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                            : 'bg-red-50 text-red-700 border border-red-200'
                        }`}
                      >
                        {!p.is_active ? 'מושבת' : inStock ? 'פעיל · במלאי' : 'אזל מהמלאי'}
                      </span>
                    </div>

                    <h3 className="font-extrabold text-sm text-slate-900 mt-1 truncate">
                      {p.name}
                    </h3>

                    <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[11px]">
                      <span className="px-2 py-0.5 rounded-md bg-[#FAF6F0] border border-[#E8D5BE] font-bold text-slate-700">
                        {formatSaleBadgeText(p)}
                      </span>
                      {baseProd && (
                        <span className="text-slate-500">בסיס: {baseProd.name}</span>
                      )}
                      <span className="text-slate-500 tabular-nums">· פחת {wastePct}%</span>
                    </div>
                  </div>
                </div>

                {/* רמות המחיר בכרטיס (מופרד במפורש: רגיל מול הזמנה מוקדמת) */}
                <div className="grid grid-cols-2 gap-1.5 pt-2 border-t border-[#F1E6D8] text-xs tabular-nums">
                  <div className="px-2.5 py-1.5 rounded-xl bg-slate-100/80 border border-slate-200">
                    <div className="text-[10px] font-bold text-slate-500 flex items-center gap-1">
                      <Lock className="w-2.5 h-2.5" />
                      <span>מחיר עלות (חסוי)</span>
                    </div>
                    <div className="font-extrabold text-slate-800 mt-0.5">
                      {formatILS(p.cost_price)}
                    </div>
                  </div>

                  <div className="px-2.5 py-1.5 rounded-xl bg-[#FFF7ED] border border-[#E8D5BE]">
                    <div className="text-[10px] font-bold text-[#8A330B] truncate">
                      לקוח גדול (פרדס חנה/נחמה)
                    </div>
                    <div className="font-extrabold text-[#8A330B] mt-0.5">
                      {formatILS(p.supplier_price)}
                    </div>
                  </div>

                  <div className="px-2.5 py-1.5 rounded-xl bg-emerald-50/70 border border-emerald-200">
                    <div className="text-[10px] font-bold text-emerald-900">מחיר רגיל (דוכן)</div>
                    <div className="font-extrabold text-emerald-800 mt-0.5">
                      {formatILS(p.customer_price)}
                      {(p.units_per_pack || 1) > 1 && (
                        <span className="text-[10px] font-semibold text-emerald-700/75 mr-1">
                          ({formatILS(p.customer_price / (p.units_per_pack || 1))}/יח׳)
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="px-2.5 py-1.5 rounded-xl bg-teal-50/70 border border-teal-200">
                    <div className="text-[10px] font-bold text-teal-900">הזמנה מוקדמת</div>
                    <div className="font-extrabold text-teal-800 mt-0.5">
                      {formatILS(p.preorder_price)}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* ==================== חלונית עריכה / יצירה / מחיקה ==================== */}
      <BottomSheet
        open={editorOpen}
        onClose={() => !saving && setEditorOpen(false)}
        title={
          editingProduct
            ? `עריכת מוצר — ${editingProduct.name}`
            : 'הוספת מוצר / מארז חדש למחירון'
        }
        subtitle="כל שינוי נשמר כמקור אמת יחיד לכל מסכי ההזמנות, התפריט, הספקים והמאפייה"
        maxWidthClass="md:max-w-xl"
      >
        <form onSubmit={handleSaveProduct} className="space-y-3.5">
          {/* כפתורי שמירה וביטול נגישים בראש החלונית */}
          {canEditCatalog && (
            <div className="flex items-center justify-between gap-2 pb-2 border-b border-[#EFE4D6]">
              <button
                type="submit"
                disabled={saving}
                className="flex-1 py-2 px-4 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-60 text-white text-xs font-extrabold shadow-sm"
              >
                {saving ? 'שומר...' : editingProduct ? 'שמור שינויים' : 'הוסף מוצר'}
              </button>
              <button
                type="button"
                onClick={() => setEditorOpen(false)}
                className="py-2 px-3.5 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] hover:bg-[#F3E9DC] text-slate-700 text-xs font-bold"
              >
                ביטול
              </button>
            </div>
          )}

          {/* סרגל ניווט רציף בין מוצרים (אחורה / מיקום / הבא) עם שמירה אוטומטית */}
          {editingProduct && editingIndex >= 0 && filteredProducts.length > 1 && (
            <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-xs">
              <button
                type="button"
                disabled={saving || editingIndex <= 0}
                onClick={() => void handleNavigateEditor(-1)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-[#E8D5BE] hover:bg-[#FFF7ED] disabled:opacity-40 font-extrabold text-slate-800"
              >
                <ChevronRight className="w-3.5 h-3.5" />
                <span>אחורה</span>
              </button>
              <span className="font-extrabold text-slate-700 tabular-nums">
                {editingIndex + 1} / {filteredProducts.length}
              </span>
              <button
                type="button"
                disabled={saving || editingIndex >= filteredProducts.length - 1}
                onClick={() => void handleNavigateEditor(1)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#1E242B] hover:bg-slate-800 disabled:opacity-40 font-extrabold text-white"
              >
                <span>הבא</span>
                <ChevronLeft className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {error && (
            <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
              {error}
            </div>
          )}

          {/* שורה 1: SKU + שם מוצר */}
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
            <div className="sm:col-span-4">
              <label className="block text-xs font-bold text-slate-600 mb-1">
                מזהה מוצר (SKU)
              </label>
              <input
                type="text"
                dir="ltr"
                disabled={!canEditCatalog}
                value={form.sku}
                onChange={(e) => setForm({ ...form, sku: e.target.value.toUpperCase() })}
                placeholder="SAL-1"
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] font-mono text-xs font-bold text-left uppercase"
              />
            </div>
            <div className="sm:col-span-8">
              <label className="block text-xs font-bold text-slate-600 mb-1">שם המוצר *</label>
              <input
                type="text"
                required
                disabled={!canEditCatalog}
                value={form.name}
                onChange={(e) => {
                  const nextName = e.target.value;
                  const baseP = form.base_product_id ? productById.get(Number(form.base_product_id)) : null;
                  setForm((prev) => ({
                    ...prev,
                    name: nextName,
                    sale_format:
                      prev.sale_format === 'tray' && !isTrayAllowedForProduct(nextName, baseP?.name)
                        ? 'pack'
                        : prev.sale_format,
                  }));
                }}
                placeholder="לדוגמה: סאלוף — מארז 5"
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-bold"
              />
            </div>
          </div>

          {/* שורה 2: תצורת מכירה (יחידה / מארז / מגש — מגש לג'חנון בלבד) + מוצר בסיס + יחידות במארז + אחוז פחת */}
          {(() => {
            const selectedBase = form.base_product_id ? productById.get(Number(form.base_product_id)) : null;
            const trayAllowed = isTrayAllowedForProduct(form.name, selectedBase?.name);
            return (
          <div className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-end">
              <div className="sm:col-span-8">
                <label className="block text-xs font-bold text-slate-700 mb-1">תצורת מכירה</label>
                <div className="grid grid-cols-3 gap-1.5">
                  {(['unit', 'pack', 'tray'] as SaleFormat[]).map((fmt) => {
                    const isTrayBlocked = fmt === 'tray' && !trayAllowed;
                    return (
                    <button
                      key={fmt}
                      type="button"
                      disabled={!canEditCatalog || isTrayBlocked}
                      title={isTrayBlocked ? 'תצורת "מגש" קיימת רק עבור ג\'חנון' : undefined}
                      onClick={() =>
                        setForm((prev) => ({
                          ...prev,
                          sale_format: fmt,
                          units_per_pack:
                            fmt === 'unit'
                              ? '1'
                              : fmt === 'tray'
                              ? prev.units_per_pack === '1'
                                ? '5'
                                : prev.units_per_pack
                              : prev.units_per_pack === '1'
                              ? '3'
                              : prev.units_per_pack,
                        }))
                      }
                      className={`py-2 rounded-xl border text-xs font-extrabold transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                        form.sale_format === fmt
                          ? 'bg-[#1E242B] text-white border-[#1E242B]'
                          : 'bg-white text-slate-700 border-[#E8D5BE]'
                      }`}
                    >
                      {SALE_FORMAT_LABELS[fmt]}
                      {fmt === 'tray' ? " (ג'חנון)" : ''}
                    </button>
                    );
                  })}
                </div>
                {!trayAllowed && (
                  <p className="text-[10px] text-slate-500 mt-1">
                    תצורת &quot;מגש&quot; זמינה רק עבור ג&apos;חנון.
                  </p>
                )}
              </div>

              <div className="sm:col-span-4">
                <label className="block text-xs font-bold text-slate-700 mb-1">אחוז פחת (%)</label>
                <input
                  type="number"
                  min="0"
                  max="100"
                  dir="ltr"
                  disabled={!canEditCatalog}
                  value={form.waste_percentage}
                  onChange={(e) => setForm({ ...form, waste_percentage: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-left text-xs font-extrabold tabular-nums"
                />
              </div>
            </div>

            {form.sale_format !== 'unit' && (
              <div className="pt-2 border-t border-[#E8D5BE] space-y-2">
                <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
                  <div className="sm:col-span-7">
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      מוצר בסיס (לסיכום יחידות אוטומטי למאפייה)
                    </label>
                    <select
                      disabled={!canEditCatalog}
                      value={form.base_product_id}
                      onChange={(e) => {
                        const nextBaseId = e.target.value;
                        const nextBase = nextBaseId ? productById.get(Number(nextBaseId)) : null;
                        setForm((prev) => ({
                          ...prev,
                          base_product_id: nextBaseId,
                          sale_format:
                            prev.sale_format === 'tray' && !isTrayAllowedForProduct(prev.name, nextBase?.name)
                              ? 'pack'
                              : prev.sale_format,
                        }));
                      }}
                      className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs font-bold"
                    >
                      <option value="">ללא מוצר בסיס (פריט עצמאי)</option>
                      {baseUnitProducts
                        .filter((bp) => bp.id !== editingProduct?.id)
                        .map((bp) => (
                          <option key={bp.id} value={bp.id}>
                            {bp.name} ({bp.sku || `#${bp.id}`} · עלות {formatILS(bp.cost_price)})
                          </option>
                        ))}
                    </select>
                  </div>

                  <div className="sm:col-span-5">
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      כמות יחידות ב{SALE_FORMAT_LABELS[form.sale_format]}
                    </label>
                    <input
                      type="number"
                      min="1"
                      max="100"
                      dir="ltr"
                      disabled={!canEditCatalog}
                      value={form.units_per_pack}
                      onChange={(e) => setForm({ ...form, units_per_pack: e.target.value })}
                      className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-left text-xs font-extrabold tabular-nums"
                    />
                  </div>
                </div>

                {form.base_product_id && canEditCatalog && (
                  <button
                    type="button"
                    onClick={handleAutoCalcFromBase}
                    className="text-[11px] font-extrabold text-[#C85A17] hover:underline"
                  >
                    חשב אוטומטית מחיר עלות, לקוח גדול וסבסוד לפי מוצר הבסיס (×{form.units_per_pack || 1})
                  </button>
                )}
              </div>
            )}
          </div>
            );
          })()}

          {/* שורה 3: 4 רמות מחיר בלבד (עלות, ספק, מזדמן, הזמנה מוקדמת — ללא סבסוד גלובלי) */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-extrabold text-slate-800">4 רמות מחיר במחירון הראשי (₪)</span>
              <span className="text-[10px] font-bold text-slate-500">סבסוד מוגדר דינמית ברמת ההזמנה בלבד</span>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <div className="p-2.5 rounded-xl bg-slate-100 border border-slate-300">
                <label className="block text-[11px] font-extrabold text-slate-700 mb-1 flex items-center gap-1">
                  <Lock className="w-3 h-3 text-slate-600" />
                  <span>1. מחיר עלות (חסוי)</span>
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  dir="ltr"
                  disabled={!canEditCatalog}
                  value={form.cost_price}
                  onChange={(e) => setForm({ ...form, cost_price: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-left text-sm font-extrabold tabular-nums"
                />
              </div>

              <div className="p-2.5 rounded-xl bg-[#FFF7ED] border border-[#E8D5BE]">
                <label className="block text-[11px] font-extrabold text-[#8A330B] mb-1 truncate">
                  2. מחיר ספק (לקוח גדול)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  dir="ltr"
                  disabled={!canEditCatalog}
                  value={form.supplier_price}
                  onChange={(e) => setForm({ ...form, supplier_price: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-[#E8D5BE] bg-white text-left text-sm font-extrabold tabular-nums"
                />
              </div>

              <div className="p-2.5 rounded-xl bg-emerald-50/70 border border-emerald-200">
                <label className="block text-[11px] font-extrabold text-emerald-900 mb-1">
                  3. מחיר מזדמן (דוכן)
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  dir="ltr"
                  disabled={!canEditCatalog}
                  value={form.customer_price}
                  onChange={(e) => setForm({ ...form, customer_price: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-emerald-300 bg-white text-left text-sm font-extrabold tabular-nums"
                />
              </div>

              <div className="p-2.5 rounded-xl bg-teal-50/70 border border-teal-200">
                <label className="block text-[11px] font-extrabold text-teal-900 mb-1">
                  4. מחיר הזמנה מוקדמת
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  required
                  dir="ltr"
                  disabled={!canEditCatalog}
                  value={form.preorder_price}
                  onChange={(e) => setForm({ ...form, preorder_price: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded-lg border border-teal-300 bg-white text-left text-sm font-extrabold tabular-nums"
                />
              </div>
            </div>

            {/* שורת רווחיות ואזהרות */}
            <div className="px-3 py-2 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] flex flex-wrap items-center justify-between gap-2 text-[11px] font-bold text-slate-700 tabular-nums">
              <span>
                רווח מזדמן: <strong className="text-emerald-700">{formatILS(priceMargins.custProfit)}</strong> ({priceMargins.custPct}%)
              </span>
              <span>
                רווח ספק: <strong className="text-[#8A330B]">{formatILS(priceMargins.supProfit)}</strong> ({priceMargins.supPct}%)
              </span>
            </div>

            {priceMargins.warnings.length > 0 && (
              <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-bold space-y-0.5">
                {priceMargins.warnings.map((w, i) => (
                  <div key={i} className="flex items-center gap-1.5">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" />
                    <span>{w}</span>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* שורה 4: תמונת מוצר (העלאה מהמכשיר או קישור) */}
          <div className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-700">תמונת מוצר</span>
              {canEditCatalog && (
                <div className="flex items-center gap-1.5">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    onChange={handleImageUpload}
                    className="hidden"
                  />
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-[#E8D5BE] hover:bg-[#FFF7ED] text-xs font-bold text-slate-700"
                  >
                    <Upload className="w-3.5 h-3.5 text-[#C85A17]" />
                    <span>העלה תמונה</span>
                  </button>
                  {form.image_url && (
                    <button
                      type="button"
                      onClick={() => setForm({ ...form, image_url: '' })}
                      className="px-2 py-1 rounded-lg text-xs font-bold text-red-600 hover:bg-red-50"
                    >
                      הסר
                    </button>
                  )}
                </div>
              )}
            </div>

            <div className="flex items-center gap-2.5">
              {form.image_url ? (
                <img
                  src={form.image_url}
                  alt={form.name || 'תצוגה מקדימה'}
                  className="w-12 h-12 rounded-xl object-cover border border-[#E8D5BE] shrink-0"
                />
              ) : (
                <div className="w-12 h-12 rounded-xl bg-white border border-[#E8D5BE] flex items-center justify-center text-slate-400 shrink-0">
                  <ImageIcon className="w-5 h-5" />
                </div>
              )}
              <input
                type="text"
                dir="ltr"
                disabled={!canEditCatalog}
                value={form.image_url.startsWith('data:') ? '' : form.image_url}
                onChange={(e) => setForm({ ...form, image_url: e.target.value })}
                placeholder={
                  form.image_url.startsWith('data:')
                    ? 'נטענה תמונה מהמכשיר ✓ (או הדבק קישור להחלפה)'
                    : 'https://... קישור לתמונה'
                }
                className="flex-1 px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-left text-xs"
              />
            </div>
          </div>

          {/* שורה 5: מתגי מצב (פעיל / מוצג בתפריט / במלאי) */}
          <div className="grid grid-cols-3 gap-2 text-xs font-bold">
            <label className="flex items-center gap-1.5 px-2.5 py-2 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] cursor-pointer select-none">
              <input
                type="checkbox"
                disabled={!canEditCatalog}
                checked={form.is_active}
                onChange={(e) => setForm({ ...form, is_active: e.target.checked })}
                className="w-4 h-4 rounded accent-[#C85A17]"
              />
              <span>מוצר פעיל</span>
            </label>

            <label className="flex items-center gap-1.5 px-2.5 py-2 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] cursor-pointer select-none">
              <input
                type="checkbox"
                disabled={!canEditCatalog}
                checked={form.visible_to_customers}
                onChange={(e) => setForm({ ...form, visible_to_customers: e.target.checked })}
                className="w-4 h-4 rounded accent-[#C85A17]"
              />
              <span>מוצג ללקוחות</span>
            </label>

            <label className="flex items-center gap-1.5 px-2.5 py-2 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] cursor-pointer select-none">
              <input
                type="checkbox"
                disabled={!canEditCatalog}
                checked={form.in_stock}
                onChange={(e) => setForm({ ...form, in_stock: e.target.checked })}
                className="w-4 h-4 rounded accent-emerald-600"
              />
              <span>במלאי כעת</span>
            </label>
          </div>

          {/* פעולות שמירה / יצירת מארז / היסטוריה / מחיקה */}
          {canEditCatalog && (
            <div className="space-y-2.5 pt-1">
              <button
                type="submit"
                disabled={saving}
                className="w-full py-3 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-60 text-white text-sm font-extrabold"
              >
                {saving ? 'שומר ומסנכרן לענן...' : editingProduct ? 'שמור שינויים במחירון' : 'הוסף מוצר למחירון'}
              </button>

              {editingProduct && (
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#F1E6D8]">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      type="button"
                      onClick={() => openDuplicateModal(editingProduct)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-sky-50 hover:bg-sky-100 border border-sky-300 text-xs font-extrabold text-sky-900"
                    >
                      <Copy className="w-3.5 h-3.5 text-sky-700" />
                      <span>שכפל מוצר</span>
                    </button>
                    {!editingProduct.base_product_id && (
                      <button
                        type="button"
                        onClick={() => openCreateModal(editingProduct)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#FAF6F0] hover:bg-[#FFF7ED] border border-[#E8D5BE] text-xs font-bold text-slate-700"
                      >
                        <Package className="w-3.5 h-3.5 text-[#C85A17]" />
                        <span>+ צור מארז למוצר זה</span>
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void openPriceHistory(editingProduct)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#FAF6F0] hover:bg-slate-100 border border-[#E8D5BE] text-xs font-bold text-slate-700"
                    >
                      <History className="w-3.5 h-3.5" />
                      <span>היסטוריית מחירים</span>
                    </button>
                  </div>

                  {!confirmDeleteStep && (
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmDeleteStep(true);
                        setDeleteBlockedMsg('');
                      }}
                      className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-red-50 hover:bg-red-100 border border-red-200 text-xs font-extrabold text-red-700"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>מחק מוצר</span>
                    </button>
                  )}
                </div>
              )}

              {/* אישור מחיקה מובנה (ללא window.confirm) */}
              {editingProduct && confirmDeleteStep && (
                <div className="p-3 rounded-xl bg-red-50 border border-red-200 space-y-2">
                  {deleteBlockedMsg ? (
                    <>
                      <div className="text-xs font-bold text-red-800">{deleteBlockedMsg}</div>
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmDeleteStep(false);
                            setDeleteBlockedMsg('');
                          }}
                          className="px-3 py-1.5 rounded-lg bg-white border border-[#E8D5BE] text-xs font-bold text-slate-700"
                        >
                          ביטול
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void handleDeactivateInsteadOfDelete()}
                          className="px-3 py-1.5 rounded-lg bg-slate-800 text-white text-xs font-extrabold"
                        >
                          השבת והסתר מוצר
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <div className="text-xs font-extrabold text-red-900">
                        למחוק לצמיתות את &quot;{editingProduct.name}&quot; ({editingProduct.sku})?
                      </div>
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => setConfirmDeleteStep(false)}
                          className="px-3 py-1.5 rounded-lg bg-white border border-[#E8D5BE] text-xs font-bold text-slate-700"
                        >
                          ביטול
                        </button>
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void handleConfirmDelete()}
                          className="px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-xs font-extrabold"
                        >
                          {saving ? 'מוחק...' : 'כן, מחק לצמיתות'}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </form>
      </BottomSheet>

      {/* חלונית עדכון מלאי מהיר */}
      <BottomSheet
        open={stockSheetOpen}
        onClose={() => setStockSheetOpen(false)}
        title="ניהול זמינות במלאי"
        subtitle="סימון מוצר כ״אזל״ חוסם הזמנה שלו בתפריט הלקוחות"
        maxWidthClass="md:max-w-md"
      >
        <div className="divide-y divide-[#F1E6D8] border border-[#E8D5BE] rounded-xl max-h-96 overflow-y-auto">
          {products
            .filter((p) => p.is_active)
            .map((p) => {
              const inStock = isProductInStock(p.id, stockMap);
              return (
                <div
                  key={p.id}
                  className="px-3.5 py-2.5 flex items-center justify-between gap-2 bg-white text-xs"
                >
                  <div>
                    <div className="font-bold text-slate-900">{p.name}</div>
                    <div className="text-[10px] font-mono text-slate-400">{p.sku}</div>
                  </div>
                  <button
                    type="button"
                    onClick={() => toggleProductStockQuick(p.id)}
                    className={`px-3 py-1 rounded-lg font-extrabold border ${
                      inStock
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                        : 'bg-red-50 border-red-300 text-red-700'
                    }`}
                  >
                    {inStock ? 'במלאי ✓' : 'אזל מהמלאי'}
                  </button>
                </div>
              );
            })}
        </div>
      </BottomSheet>

      {/* חלונית היסטוריית מחירים */}
      <BottomSheet
        open={Boolean(historyProduct)}
        onClose={() => setHistoryProduct(null)}
        title={historyProduct ? `היסטוריית מחירים — ${historyProduct.name}` : ''}
        maxWidthClass="md:max-w-lg"
      >
        {loadingHistory ? (
          <div className="py-8 text-center text-xs text-slate-400">טוען היסטוריה...</div>
        ) : historyRows.length === 0 ? (
          <div className="py-8 text-center text-xs text-slate-500">אין רשומות היסטוריה.</div>
        ) : (
          <div className="overflow-x-auto border border-[#E8D5BE] rounded-xl">
            <table className="w-full text-right text-xs tabular-nums">
              <thead className="bg-[#FAF6F0] border-b border-[#E8D5BE] font-bold text-slate-600">
                <tr>
                  <th className="py-2 px-2.5">מתאריך</th>
                  <th className="py-2 px-2">עלות</th>
                  <th className="py-2 px-2">ספק</th>
                  <th className="py-2 px-2">מזדמן (דוכן)</th>
                  <th className="py-2 px-2">מוקדמת</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F1E6D8]">
                {historyRows.map((h) => (
                  <tr key={h.id}>
                    <td className="py-2 px-2.5 font-semibold text-slate-700">
                      {h.effective_date === '2020-01-01' ? 'מחיר בסיס' : formatHebrewDate(h.effective_date)}
                    </td>
                    <td className="py-2 px-2 text-slate-600">{formatILS(h.cost_price)}</td>
                    <td className="py-2 px-2 text-[#8A330B] font-bold">{formatILS(h.supplier_price)}</td>
                    <td className="py-2 px-2 text-emerald-800 font-bold">{formatILS(h.customer_price)}</td>
                    <td className="py-2 px-2 text-teal-800 font-bold">{formatILS(h.preorder_price)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </BottomSheet>
    </div>
  );
}
