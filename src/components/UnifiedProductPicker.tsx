import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, Edit3, LayoutGrid, List, Minus, Plus, RotateCcw, Trash2, Undo2 } from 'lucide-react';
import { formatILS } from '../lib/format';
import {
  groupCustomerCatalogProducts,
  type CustomerMenuCategory,
  type CustomerProductGroup,
} from '../lib/productArtwork';
import { BottomSheet } from './BottomSheet';
import type { Product } from '../types';

const CATEGORY_CHIPS: Array<{ key: CustomerMenuCategory; label: string }> = [
  { key: 'all', label: 'הכל' },
  { key: 'pastries', label: 'מאפים' },
  { key: 'condiments', label: 'חילבה' },
  { key: 'packs', label: 'מארזים' },
];

function formatCompactILS(amount: number): string {
  const num = Number(amount) || 0;
  if (Math.abs(num - Math.round(num)) < 0.005) {
    return `₪${Math.round(num).toLocaleString('he-IL')}`;
  }
  return formatILS(num);
}

function compactVariantLabel(label: string): string {
  return label
    .replace(/\s*יח[׳']?/g, '')
    .replace(/גרם/g, "ג'")
    .trim();
}

export interface UnifiedProductPickerProps {
  products: Product[];
  quantities: Record<number, number>;
  onSetQty: (productId: number, nextQty: number) => void;
  onAddQty?: (productId: number, delta: number, label: string) => void;
  getPrice: (product: Product) => number;
  defaultView?: 'carousel' | 'list';
  showLiveCartChips?: boolean;
  compact?: boolean;
  twoRowCompact?: boolean;
  openQuickQtyForProductId?: number | null;
  onQuickQtyClosed?: () => void;
}

export function UnifiedProductPicker({
  products,
  quantities,
  onSetQty,
  onAddQty,
  getPrice,
  defaultView = 'carousel',
  showLiveCartChips = true,
  compact = false,
  twoRowCompact = false,
  openQuickQtyForProductId = null,
  onQuickQtyClosed,
}: UnifiedProductPickerProps) {
  const [category, setCategory] = useState<CustomerMenuCategory>('all');
  const [viewMode, setViewMode] = useState<'carousel' | 'list'>(defaultView);
  const [selectedVariantByGroup, setSelectedVariantByGroup] = useState<Record<string, number>>({});
  const [recentlyAddedGroups, setRecentlyAddedGroups] = useState<Record<string, boolean>>({});
  const recentTimersRef = useRef<Record<string, number>>({});
  const swipeStartRef = useRef<{ x: number; y: number; groupKey: string; cancelled: boolean } | null>(null);
  const [swipeUpOffsetByGroup, setSwipeUpOffsetByGroup] = useState<Record<string, number>>({});
  const carouselRef = useRef<HTMLDivElement | null>(null);
  const [carouselProgress, setCarouselProgress] = useState(0);
  const [canScrollCarousel, setCanScrollCarousel] = useState(false);

  // טוסט Undo קצר (~3.5 שניות) לאחר הוספה או ניקוי סל
  const [undoToast, setUndoToast] = useState<{ label: string; prevSnapshot: Record<number, number> } | null>(null);
  const undoTimerRef = useRef<number | null>(null);

  // חלונית הוספה מהירה לכמויות (QuickQtySheet)
  const [quickQtyGroupKey, setQuickQtyGroupKey] = useState<string | null>(null);

  const productById = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);
  const allGroups = useMemo(() => groupCustomerCatalogProducts(products), [products]);
  const groupByProductId = useMemo(() => {
    const map = new Map<number, CustomerProductGroup>();
    for (const g of allGroups) {
      for (const v of g.variants) {
        map.set(v.product.id, g);
      }
    }
    return map;
  }, [allGroups]);

  const visibleGroups = useMemo(() => {
    if (category === 'all') return allGroups;
    if (category === 'packs') return allGroups.filter((g) => g.category === 'packs' || g.hasPackVariant);
    return allGroups.filter((g) => g.category === category);
  }, [allGroups, category]);

  useEffect(() => {
    if (openQuickQtyForProductId == null) return;
    const grp = groupByProductId.get(openQuickQtyForProductId);
    if (grp) {
      setQuickQtyGroupKey(grp.key);
    }
  }, [openQuickQtyForProductId, groupByProductId]);

  const closeQuickQtySheet = useCallback(() => {
    setQuickQtyGroupKey(null);
    onQuickQtyClosed?.();
  }, [onQuickQtyClosed]);

  const recomputeCarouselProgress = useCallback(() => {
    const el = carouselRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    if (maxScroll <= 1) {
      setCanScrollCarousel(false);
      setCarouselProgress(1);
      return;
    }
    setCanScrollCarousel(true);
    const ratio = Math.min(1, Math.max(0, Math.abs(el.scrollLeft) / maxScroll));
    setCarouselProgress(ratio);
  }, []);

  useEffect(() => {
    setCarouselProgress(0);
    if (carouselRef.current) {
      carouselRef.current.scrollLeft = 0;
    }
    const rafId = window.requestAnimationFrame(() => {
      recomputeCarouselProgress();
    });
    return () => window.cancelAnimationFrame(rafId);
  }, [category, viewMode, visibleGroups.length, twoRowCompact, recomputeCarouselProgress]);

  useEffect(() => {
    const el = carouselRef.current;
    if (!el || viewMode !== 'carousel' || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      recomputeCarouselProgress();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [viewMode, category, visibleGroups.length, twoRowCompact, recomputeCarouselProgress]);

  const triggerUndoToast = useCallback((label: string, prevSnapshot: Record<number, number>) => {
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
    }
    setUndoToast({ label, prevSnapshot });
    undoTimerRef.current = window.setTimeout(() => {
      setUndoToast(null);
      undoTimerRef.current = null;
    }, 3500);
  }, []);

  const handleApplyUndo = () => {
    if (!undoToast) return;
    const prev = undoToast.prevSnapshot;
    const allIds = new Set<number>([
      ...Object.keys(quantities).map(Number),
      ...Object.keys(prev).map(Number),
    ]);
    for (const pid of allIds) {
      const target = prev[pid] || 0;
      if ((quantities[pid] || 0) !== target) {
        onSetQty(pid, target);
      }
    }
    if (undoTimerRef.current !== null) {
      window.clearTimeout(undoTimerRef.current);
      undoTimerRef.current = null;
    }
    setUndoToast(null);
  };

  const getActiveVariant = useCallback(
    (g: CustomerProductGroup) => {
      const idx = selectedVariantByGroup[g.key] ?? 0;
      return g.variants[idx] || g.variants[0];
    },
    [selectedVariantByGroup]
  );

  const handleDirectAdd = useCallback(
    (product: Product, delta: number, label: string, groupKey: string) => {
      if (delta <= 0) return;
      const snapshot = { ...quantities };
      if (onAddQty) {
        onAddQty(product.id, delta, label);
      } else {
        onSetQty(product.id, Math.max(0, (quantities[product.id] || 0) + delta));
      }
      setRecentlyAddedGroups((prev) => ({ ...prev, [groupKey]: true }));
      if (recentTimersRef.current[groupKey]) {
        window.clearTimeout(recentTimersRef.current[groupKey]);
      }
      recentTimersRef.current[groupKey] = window.setTimeout(() => {
        setRecentlyAddedGroups((prev) => ({ ...prev, [groupKey]: false }));
      }, 2000);
      triggerUndoToast(`נוסף +${delta} ${label}`, snapshot);
      try {
        navigator.vibrate?.(15);
      } catch {
        // ignore
      }
    },
    [onAddQty, onSetQty, quantities, triggerUndoToast]
  );

  const handleClearAllCart = () => {
    const snapshot = { ...quantities };
    const activeIds = Object.entries(quantities)
      .filter(([, q]) => q > 0)
      .map(([id]) => Number(id));
    if (activeIds.length === 0) return;
    for (const pid of activeIds) {
      onSetQty(pid, 0);
    }
    triggerUndoToast('הסל נוקה', snapshot);
  };

  const handleCarouselScroll = () => {
    recomputeCarouselProgress();
  };

  const isAtCarouselEnd = !canScrollCarousel || carouselProgress >= 0.95;
  const displayProgressPct = isAtCarouselEnd
    ? 100
    : Math.min(99, Math.max(0, Math.round(carouselProgress * 100)));

  const remainingProductsInCarousel = useMemo(() => {
    const total = visibleGroups.length;
    if (isAtCarouselEnd) return 0;
    const baseVisible = twoRowCompact ? 4 : 2;
    if (total <= baseVisible) return 0;
    const viewed = Math.min(total, Math.max(baseVisible, Math.round(baseVisible + carouselProgress * (total - baseVisible))));
    return Math.max(1, total - viewed);
  }, [visibleGroups.length, carouselProgress, isAtCarouselEnd, twoRowCompact]);

  const selectedItems = useMemo(() => {
    return Object.entries(quantities)
      .filter(([, q]) => q > 0)
      .map(([pidStr, qty]) => {
        const pid = Number(pidStr);
        const prod = productById.get(pid);
        const unitPrice = prod ? getPrice(prod) : 0;
        return {
          product_id: pid,
          name: prod?.name || `מוצר #${pid}`,
          qty,
          unitPrice,
          lineTotal: Math.round(unitPrice * qty * 100) / 100,
          groupKey: groupByProductId.get(pid)?.key || null,
        };
      });
  }, [quantities, productById, getPrice, groupByProductId]);

  const totalSelectedUnits = useMemo(() => selectedItems.reduce((s, it) => s + it.qty, 0), [selectedItems]);
  const totalSelectedAmount = useMemo(
    () => Math.round(selectedItems.reduce((s, it) => s + it.lineTotal, 0) * 100) / 100,
    [selectedItems]
  );

  const activeQuickQtyGroup = useMemo(
    () => (quickQtyGroupKey ? allGroups.find((g) => g.key === quickQtyGroupKey) || null : null),
    [allGroups, quickQtyGroupKey]
  );

  return (
    <div className={twoRowCompact ? 'space-y-1.5' : 'space-y-2'}>
      {twoRowCompact ? (
        /* בר 3 (מצב מנהל דחוס): 4 קטגוריות + כפתור אייקון יחיד להחלפת תצוגה בשורה דקה אחת */
        <div className="py-0.5 flex items-center gap-1.5">
          <div className="grid grid-cols-4 flex-1 rounded-lg overflow-hidden border border-[#E8D5BE] bg-white h-8 divide-x divide-x-reverse divide-[#E8D5BE]">
            {CATEGORY_CHIPS.map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={() => setCategory(c.key)}
                className={`w-full min-w-0 h-full px-1 text-[11px] whitespace-nowrap truncate transition-colors ${
                  category === c.key
                    ? 'bg-[#1E242B] text-white font-bold'
                    : 'bg-white text-slate-700 font-medium hover:bg-[#FFF7ED]'
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={() => setViewMode((m) => (m === 'carousel' ? 'list' : 'carousel'))}
            aria-label="החלף תצוגת קרוסלה/רשימה"
            title={viewMode === 'carousel' ? 'עבור לתצוגת רשימה' : 'עבור לתצוגת קרוסלה'}
            className="w-8 h-8 shrink-0 rounded-lg border border-[#E8D5BE] bg-white hover:bg-[#FFF7ED] text-slate-700 flex items-center justify-center transition-colors"
          >
            {viewMode === 'carousel' ? (
              <List className="w-4 h-4" />
            ) : (
              <LayoutGrid className="w-4 h-4" />
            )}
          </button>
        </div>
      ) : (
        <>
          {/* שורה 1: 4 קטגוריות בגריד שווה-רוחב (ללא חיתוך של "מארזים") */}
          <div className="grid grid-cols-4 gap-1.5">
            {CATEGORY_CHIPS.map((c) => (
              <button
                key={c.key}
                type="button"
                onClick={() => setCategory(c.key)}
                className={`w-full min-w-0 h-9 px-1.5 rounded-xl text-xs font-extrabold whitespace-nowrap truncate border transition-all ${
                  category === c.key
                    ? 'bg-[#1E242B] text-white border-[#1E242B] shadow-sm'
                    : 'bg-white text-slate-700 border-[#E8D5BE] hover:bg-[#FFF7ED]'
                }`}
              >
                {c.label}
              </button>
            ))}
          </div>

          {/* שורה 2: מתג קרוסלה / רשימה שווה-רוחב + מונה מוצרים */}
          <div className="flex items-center justify-between gap-2">
            <div className="grid grid-cols-2 gap-1 bg-white rounded-xl border border-[#E8D5BE] p-0.5 w-40 shrink-0">
              <button
                type="button"
                onClick={() => setViewMode('carousel')}
                className={`w-full min-w-0 h-7 px-2 rounded-lg text-[11px] font-extrabold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors ${
                  viewMode === 'carousel' ? 'bg-[#C85A17] text-white' : 'text-slate-600'
                }`}
              >
                <LayoutGrid className="w-3 h-3 shrink-0" />
                <span>קרוסלה</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`w-full min-w-0 h-7 px-2 rounded-lg text-[11px] font-extrabold inline-flex items-center justify-center gap-1 whitespace-nowrap transition-colors ${
                  viewMode === 'list' ? 'bg-[#C85A17] text-white' : 'text-slate-600'
                }`}
              >
                <List className="w-3 h-3 shrink-0" />
                <span>רשימה</span>
              </button>
            </div>

            <div className="text-[11px] font-bold text-slate-500 truncate tabular-nums">
              {!compact && viewMode === 'carousel' ? 'החלק למעלה או לחץ + · ' : ''}
              {visibleGroups.length} מוצרים
            </div>
          </div>
        </>
      )}

      {/* טוסט Undo קצר (~3.5 שניות) */}
      {undoToast && (
        <div className="px-2.5 py-1 rounded-xl bg-slate-900 text-white text-xs font-extrabold flex items-center justify-between gap-2 shadow-sm">
          <span className="truncate">{undoToast.label}</span>
          <button
            type="button"
            onClick={handleApplyUndo}
            className="px-2 py-0.5 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 text-[11px] font-black inline-flex items-center gap-1 shrink-0"
          >
            <Undo2 className="w-3 h-3" />
            <span>בטל</span>
          </button>
        </div>
      )}

      {visibleGroups.length === 0 ? (
        <div className="py-8 text-center text-xs font-bold text-slate-500">אין מוצרים בקטגוריה זו.</div>
      ) : viewMode === 'carousel' && twoRowCompact ? (
        /* שתי קרוסלות מסונכרנות בגלילה אופקית אחת (גריד 2 שורות × עמודות קומפקטיות) */
        <div className="space-y-1">
          <div
            ref={carouselRef}
            onScroll={handleCarouselScroll}
            className={`grid ${
              visibleGroups.length <= 2 ? 'grid-rows-1' : 'grid-rows-2'
            } grid-flow-col gap-1.5 auto-cols-[118px] sm:auto-cols-[126px] overflow-x-auto pb-1`}
            style={{ scrollbarWidth: 'none' }}
          >
            {visibleGroups.map((g) => {
              const activeVar = getActiveVariant(g);
              const unitPrice = getPrice(activeVar.product);
              const inCartQty = g.variants.reduce((s, v) => s + (quantities[v.product.id] || 0), 0);
              const isRecentlyAdded = Boolean(recentlyAddedGroups[g.key]);
              const liftY = swipeUpOffsetByGroup[g.key] || 0;

              const triggerAddActive = () => {
                handleDirectAdd(activeVar.product, 1, `${g.title} (${activeVar.label})`, g.key);
              };

              return (
                <div
                  key={g.key}
                  style={{
                    transform: liftY ? `translateY(-${liftY}px)` : undefined,
                    transition: liftY ? 'none' : 'transform 180ms ease, border-color 180ms ease',
                  }}
                  onTouchStart={(e) => {
                    const t = e.touches[0];
                    swipeStartRef.current = { x: t.clientX, y: t.clientY, groupKey: g.key, cancelled: false };
                  }}
                  onTouchMove={(e) => {
                    const st = swipeStartRef.current;
                    if (!st || st.groupKey !== g.key || st.cancelled) return;
                    const dy = st.y - e.touches[0].clientY;
                    const dx = Math.abs(st.x - e.touches[0].clientX);
                    if (dx > 14 && dx >= dy) {
                      st.cancelled = true;
                      setSwipeUpOffsetByGroup((prev) => ({ ...prev, [g.key]: 0 }));
                      return;
                    }
                    if (dy > 18 && dy > dx * 1.8) {
                      setSwipeUpOffsetByGroup((prev) => ({ ...prev, [g.key]: Math.min(44, dy * 0.6) }));
                    }
                  }}
                  onTouchEnd={(e) => {
                    const st = swipeStartRef.current;
                    if (st && st.groupKey === g.key && !st.cancelled) {
                      const endY = e.changedTouches[0]?.clientY ?? st.y;
                      const endX = e.changedTouches[0]?.clientX ?? st.x;
                      const dy = st.y - endY;
                      const dx = Math.abs(st.x - endX);
                      if (dy > 55 && dy > dx * 1.8) {
                        triggerAddActive();
                      }
                    }
                    setSwipeUpOffsetByGroup((prev) => ({ ...prev, [g.key]: 0 }));
                    swipeStartRef.current = null;
                  }}
                  className={`rounded-xl bg-white border shadow-sm overflow-hidden flex flex-col justify-between select-none ${
                    isRecentlyAdded
                      ? 'border-emerald-500 ring-1 ring-emerald-300 bg-emerald-50/25'
                      : inCartQty > 0
                      ? 'border-emerald-400'
                      : 'border-[#E8D5BE]'
                  }`}
                >
                  {/* תמונה נקייה h-14 בלבד (ללא טקסט/אייקון ↑ וללא onClick הוספה) */}
                  <div className="relative w-full h-14 bg-[#FFF7ED] overflow-hidden shrink-0">
                    <img
                      src={g.imageUrl}
                      alt={g.title}
                      className="w-full h-full object-cover pointer-events-none"
                    />
                    {inCartQty > 0 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setQuickQtyGroupKey(g.key);
                        }}
                        aria-label={`ערוך כמות ${g.title}`}
                        title="לחץ לעריכת כמות"
                        className={`absolute top-1 right-1 px-1.5 py-0.5 rounded-full text-white text-[10px] font-black leading-none shadow tabular-nums ${
                          isRecentlyAdded ? 'bg-emerald-600' : 'bg-emerald-600/95 hover:bg-emerald-700'
                        }`}
                      >
                        ×{inCartQty}
                      </button>
                    )}
                  </div>

                  {/* שורת שם + מחיר דקה */}
                  <div className="px-1.5 py-1 flex items-center justify-between gap-1 min-w-0">
                    <span className="text-[11px] font-semibold text-slate-900 truncate min-w-0">
                      {g.title}
                    </span>
                    <span className="text-[11px] font-bold text-[#C85A17] tabular-nums shrink-0">
                      {formatCompactILS(unitPrice)}
                    </span>
                  </div>

                  {/* שורת וריאנטים צמודה אחת בתחתית: לחיצה על וריאנט בוחרת ומוסיפה +1 מיידית */}
                  <div className="px-1 pb-1">
                    <div className="inline-flex w-full rounded-md overflow-hidden border border-[#E8D5BE] h-7 divide-x divide-x-reverse divide-[#E8D5BE]">
                      {g.variants.length > 1 ? (
                        g.variants.map((v, vIdx) => {
                          const isSel = (selectedVariantByGroup[g.key] ?? 0) === vIdx;
                          return (
                            <button
                              key={v.product.id}
                              type="button"
                              onClick={() => {
                                setSelectedVariantByGroup((prev) => ({ ...prev, [g.key]: vIdx }));
                                handleDirectAdd(v.product, 1, `${g.title} (${v.label})`, g.key);
                              }}
                              className={`flex-1 min-w-0 h-full px-1 text-[10px] whitespace-nowrap truncate transition-colors active:scale-95 ${
                                isRecentlyAdded && isSel
                                  ? 'bg-emerald-600 text-white font-bold'
                                  : isSel
                                  ? 'bg-[#FFF7ED] text-[#9A3412] font-bold hover:bg-amber-100'
                                  : 'bg-[#FAF6F0] text-slate-700 font-medium hover:bg-[#FFF7ED]'
                              }`}
                            >
                              {compactVariantLabel(v.label)}
                            </button>
                          );
                        })
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            handleDirectAdd(activeVar.product, 1, g.title, g.key);
                          }}
                          className={`w-full h-full px-1 text-[10px] font-bold whitespace-nowrap truncate transition-colors active:scale-95 ${
                            isRecentlyAdded
                              ? 'bg-emerald-600 text-white'
                              : 'bg-[#FFF7ED] text-[#9A3412] hover:bg-amber-100'
                          }`}
                        >
                          הוסף
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* פס התקדמות תחתון דק ומדויק ב-RTL */}
          {visibleGroups.length > 2 && (
            <div className="px-0.5 space-y-0.5">
              <div className="h-1 w-full rounded-full bg-[#EFE3D2] overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-l from-[#C85A17] via-amber-500 to-emerald-500 transition-all duration-150"
                  style={{
                    width: `${isAtCarouselEnd ? 100 : Math.max(14, displayProgressPct)}%`,
                  }}
                />
              </div>
              <div className="flex items-center justify-between text-[10px] font-bold text-slate-500 tabular-nums leading-none">
                <span>
                  {isAtCarouselEnd
                    ? 'סוף הקטגוריה ✓'
                    : remainingProductsInCarousel > 0
                    ? `עוד ${remainingProductsInCarousel} מוצרים ←`
                    : 'המשך גלילה ←'}
                </span>
                <span>{displayProgressPct}%</span>
              </div>
            </div>
          )}
        </div>
      ) : viewMode === 'carousel' ? (
        <div className="space-y-1.5">
          <div
            ref={carouselRef}
            onScroll={handleCarouselScroll}
            className={`flex gap-2 overflow-x-auto snap-x snap-mandatory pb-1.5 ${compact ? '' : '-mx-3 px-3'}`}
            style={{ scrollbarWidth: 'none' }}
          >
            {visibleGroups.map((g) => {
              const activeVar = getActiveVariant(g);
              const unitPrice = getPrice(activeVar.product);
              const activeVarQty = quantities[activeVar.product.id] || 0;
              const inCartQty = g.variants.reduce((s, v) => s + (quantities[v.product.id] || 0), 0);
              const isRecentlyAdded = Boolean(recentlyAddedGroups[g.key]);
              const liftY = swipeUpOffsetByGroup[g.key] || 0;

              const triggerAddOne = () => {
                handleDirectAdd(activeVar.product, 1, `${g.title} (${activeVar.label})`, g.key);
              };

              return (
                <div
                  key={g.key}
                  style={{
                    transform: liftY ? `translateY(-${liftY}px)` : undefined,
                    transition: liftY ? 'none' : 'transform 200ms ease, border-color 200ms ease',
                  }}
                  onTouchStart={(e) => {
                    const t = e.touches[0];
                    swipeStartRef.current = { x: t.clientX, y: t.clientY, groupKey: g.key, cancelled: false };
                  }}
                  onTouchMove={(e) => {
                    const st = swipeStartRef.current;
                    if (!st || st.groupKey !== g.key || st.cancelled) return;
                    const dy = st.y - e.touches[0].clientY;
                    const dx = Math.abs(st.x - e.touches[0].clientX);
                    // ביטול מיידי אם זו גלילה אופקית
                    if (dx > 14 && dx >= dy) {
                      st.cancelled = true;
                      setSwipeUpOffsetByGroup((prev) => ({ ...prev, [g.key]: 0 }));
                      return;
                    }
                    if (dy > 18 && dy > dx * 1.8) {
                      setSwipeUpOffsetByGroup((prev) => ({ ...prev, [g.key]: Math.min(54, dy * 0.65) }));
                    }
                  }}
                  onTouchEnd={(e) => {
                    const st = swipeStartRef.current;
                    if (st && st.groupKey === g.key && !st.cancelled) {
                      const endY = e.changedTouches[0]?.clientY ?? st.y;
                      const endX = e.changedTouches[0]?.clientX ?? st.x;
                      const dy = st.y - endY;
                      const dx = Math.abs(st.x - endX);
                      // סף אנכי מובהק (> 55px ו-dy > dx * 1.8)
                      if (dy > 55 && dy > dx * 1.8) {
                        triggerAddOne();
                      }
                    }
                    setSwipeUpOffsetByGroup((prev) => ({ ...prev, [g.key]: 0 }));
                    swipeStartRef.current = null;
                  }}
                  className={`snap-start shrink-0 w-[38vw] min-w-[136px] max-w-[162px] rounded-2xl bg-white border-2 shadow-sm overflow-hidden flex flex-col justify-between select-none ${
                    isRecentlyAdded
                      ? 'border-emerald-500 ring-2 ring-emerald-200 bg-emerald-50/20'
                      : inCartQty > 0
                      ? 'border-emerald-300'
                      : 'border-[#E8D5BE]'
                  }`}
                >
                  {/* תמונה נקייה לגלילה בלבד (ללא הוספה בטעות בלחיצה) */}
                  <div className="relative w-full h-24 bg-[#FFF7ED] overflow-hidden">
                    <img src={g.imageUrl} alt={g.title} className="w-full h-full object-cover pointer-events-none" />
                    {isRecentlyAdded ? (
                      <button
                        type="button"
                        onClick={() => setQuickQtyGroupKey(g.key)}
                        className="absolute top-1.5 right-1.5 px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-black shadow"
                      >
                        נוסף ✓ · {inCartQty}
                      </button>
                    ) : inCartQty > 0 ? (
                      <button
                        type="button"
                        onClick={() => setQuickQtyGroupKey(g.key)}
                        title="לחץ לעריכת כמויות"
                        className="absolute top-1.5 right-1.5 px-2 py-0.5 rounded-full bg-emerald-600/95 hover:bg-emerald-700 text-white text-[10px] font-black shadow inline-flex items-center gap-1"
                      >
                        <span>בסל: {inCartQty}</span>
                        <Edit3 className="w-2.5 h-2.5" />
                      </button>
                    ) : (
                      <span
                        className="absolute top-1.5 left-1.5 w-5 h-5 rounded-full bg-black/40 text-white flex items-center justify-center"
                        title="החלק למעלה או לחץ +"
                      >
                        <ArrowUp className="w-3 h-3" />
                      </span>
                    )}
                  </div>

                  <div className="p-2 space-y-1.5 flex-1 flex flex-col justify-between">
                    <div className="flex items-start justify-between gap-1">
                      <span className="font-black text-xs text-slate-900 leading-tight line-clamp-2">{g.title}</span>
                      <span className="font-black text-xs text-[#C85A17] tabular-nums shrink-0">
                        {formatILS(unitPrice)}
                      </span>
                    </div>

                    {g.variants.length > 1 && (
                      <div className="grid grid-cols-2 gap-1">
                        {g.variants.map((v, vIdx) => {
                          const isSel = (selectedVariantByGroup[g.key] ?? 0) === vIdx;
                          return (
                            <button
                              key={v.product.id}
                              type="button"
                              onClick={() => setSelectedVariantByGroup((prev) => ({ ...prev, [g.key]: vIdx }))}
                              className={`w-full min-w-0 py-0.5 px-1 rounded-lg text-[10px] font-extrabold border whitespace-nowrap truncate transition-all ${
                                isSel
                                  ? 'bg-[#FFF7ED] border-[#C85A17] text-[#9A3412]'
                                  : 'bg-[#FAF6F0] border-[#E8D5BE] text-slate-600'
                              }`}
                            >
                              {v.label}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {/* כפתורי − / כמות / + ברורים ונקיים */}
                    <div className="flex items-center justify-between gap-1 pt-0.5">
                      {inCartQty > 0 ? (
                        <button
                          type="button"
                          onClick={() => {
                            const targetPid = activeVarQty > 0
                              ? activeVar.product.id
                              : (g.variants.find((v) => (quantities[v.product.id] || 0) > 0)?.product.id ?? activeVar.product.id);
                            onSetQty(targetPid, Math.max(0, (quantities[targetPid] || 0) - 1));
                          }}
                          className="w-8 h-8 rounded-xl bg-[#FAF6F0] hover:bg-red-50 border border-[#E8D5BE] text-slate-700 hover:text-red-700 flex items-center justify-center shrink-0"
                          aria-label="הפחת 1"
                        >
                          <Minus className="w-3.5 h-3.5" />
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setQuickQtyGroupKey(g.key)}
                          className="h-8 px-2 rounded-xl bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] text-slate-600 text-[10px] font-extrabold inline-flex items-center gap-1"
                          title="כמות מדויקת"
                        >
                          <Edit3 className="w-3 h-3 text-[#C85A17]" />
                          <span>כמות</span>
                        </button>
                      )}

                      {inCartQty > 0 && (
                        <button
                          type="button"
                          onClick={() => setQuickQtyGroupKey(g.key)}
                          className="flex-1 h-8 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-black tabular-nums"
                          title="עריכת כמויות מהירה"
                        >
                          {inCartQty}
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={triggerAddOne}
                        className="w-8 h-8 rounded-xl bg-[#C85A17] hover:bg-[#A64810] active:scale-95 text-white flex items-center justify-center shadow-sm shrink-0"
                        aria-label="הוסף 1 לסל"
                      >
                        <Plus className="w-4 h-4" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* סרגל התקדמות תחתון צבעוני וגמיש */}
          {visibleGroups.length > 2 && (
            <div className="px-0.5 space-y-0.5">
              <div className="h-1.5 w-full rounded-full bg-[#EFE3D2] overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-l from-[#C85A17] via-amber-500 to-emerald-500 transition-all duration-150"
                  style={{ width: `${isAtCarouselEnd ? 100 : Math.max(18, displayProgressPct)}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[10px] font-bold text-slate-500 tabular-nums">
                <span>
                  {isAtCarouselEnd
                    ? 'סוף הקטגוריה ✓'
                    : remainingProductsInCarousel > 0
                    ? `עוד ${remainingProductsInCarousel} מוצרים בהמשך הקרוסלה ←`
                    : 'המשך גלילה ←'}
                </span>
                <span>{displayProgressPct}%</span>
              </div>
            </div>
          )}
        </div>
      ) : (
        /* תצוגת רשימה קומפקטית */
        <div className="space-y-1.5">
          {visibleGroups.map((g) => {
            const activeVar = getActiveVariant(g);
            const unitPrice = getPrice(activeVar.product);
            const currentQty = quantities[activeVar.product.id] || 0;
            const isRecentlyAdded = Boolean(recentlyAddedGroups[g.key]);
            return (
              <div
                key={g.key}
                className={`rounded-2xl bg-white border p-2 flex items-center gap-2.5 shadow-sm transition-colors ${
                  isRecentlyAdded ? 'border-emerald-500 bg-emerald-50/30' : 'border-[#E8D5BE]'
                }`}
              >
                <div className="w-11 h-11 rounded-xl overflow-hidden shrink-0 border border-[#F1E6D8]">
                  <img src={g.imageUrl} alt={g.title} className="w-full h-full object-cover" />
                </div>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-extrabold text-xs text-slate-900 truncate">{g.title}</span>
                    <span className="font-black text-xs text-[#C85A17] tabular-nums shrink-0">
                      {formatILS(unitPrice)}
                    </span>
                  </div>
                  {g.variants.length > 1 && (
                    <div className="flex items-center gap-1 flex-wrap">
                      {g.variants.map((v, vIdx) => {
                        const isSel = (selectedVariantByGroup[g.key] ?? 0) === vIdx;
                        return (
                          <button
                            key={v.product.id}
                            type="button"
                            onClick={() => setSelectedVariantByGroup((prev) => ({ ...prev, [g.key]: vIdx }))}
                            className={`px-1.5 py-0.5 rounded-lg text-[10px] font-extrabold border ${
                              isSel
                                ? 'bg-[#FFF7ED] border-[#C85A17] text-[#9A3412]'
                                : 'bg-[#FAF6F0] border-[#E8D5BE] text-slate-600'
                            }`}
                          >
                            {v.label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {currentQty > 0 && (
                    <button
                      type="button"
                      onClick={() => onSetQty(activeVar.product.id, Math.max(0, currentQty - 1))}
                      className="w-7 h-7 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] flex items-center justify-center text-slate-700"
                    >
                      <Minus className="w-3.5 h-3.5" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setQuickQtyGroupKey(g.key)}
                    className="h-7 px-2 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] text-[11px] font-extrabold text-slate-700 tabular-nums"
                    title="כמות מהירה"
                  >
                    {currentQty > 0 ? currentQty : 'כמות'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDirectAdd(activeVar.product, 1, `${g.title} (${activeVar.label})`, g.key)}
                    className="w-7 h-7 rounded-lg bg-[#C85A17] hover:bg-[#A64810] text-white flex items-center justify-center"
                    title="הוסף 1"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* סיכום חי (צ'יפים קומפקטיים) + כפתור "נקה סל" */}
      {showLiveCartChips && selectedItems.length > 0 && (
        <div className="rounded-2xl bg-white border border-emerald-200 p-2.5 shadow-sm space-y-1.5">
          <div className="flex items-center justify-between gap-2 text-xs font-extrabold text-slate-800 tabular-nums">
            <span>🛒 בסל ({totalSelectedUnits} יח׳) · {formatILS(totalSelectedAmount)}</span>
            <button
              type="button"
              onClick={handleClearAllCart}
              className="px-2 py-0.5 rounded-lg bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-[10px] font-extrabold inline-flex items-center gap-1 shrink-0"
            >
              <Trash2 className="w-3 h-3" />
              <span>נקה סל</span>
            </button>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {selectedItems.map((it) => (
              <div
                key={it.product_id}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-[11px] font-extrabold text-emerald-950 tabular-nums"
              >
                <button
                  type="button"
                  onClick={() => it.groupKey && setQuickQtyGroupKey(it.groupKey)}
                  className="hover:underline"
                  title="לחץ לעריכת כמות"
                >
                  {it.qty}× {it.name} · {formatILS(it.lineTotal)}
                </button>
                <button
                  type="button"
                  onClick={() => onSetQty(it.product_id, Math.max(0, it.qty - 1))}
                  className="w-4 h-4 rounded-full bg-white border border-emerald-300 text-emerald-800 hover:bg-red-50 hover:text-red-600 flex items-center justify-center"
                  title="הפחת יחידה"
                >
                  <Minus className="w-2.5 h-2.5" />
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* חלונית הוספה מהירה לכמויות (QuickQtySheet) */}
      <BottomSheet
        open={Boolean(activeQuickQtyGroup)}
        onClose={closeQuickQtySheet}
        title={activeQuickQtyGroup ? `בחירת כמות — ${activeQuickQtyGroup.title}` : ''}
        subtitle={activeQuickQtyGroup?.subtitle}
        maxWidthClass="md:max-w-md"
      >
        {activeQuickQtyGroup && (() => {
          const groupSubtotal =
            Math.round(
              activeQuickQtyGroup.variants.reduce(
                (sum, v) => sum + (quantities[v.product.id] || 0) * getPrice(v.product),
                0
              ) * 100
            ) / 100;
          return (
            <div className="space-y-3.5">
              {activeQuickQtyGroup.variants.map((v) => {
                const pid = v.product.id;
                const qty = quantities[pid] || 0;
                const price = getPrice(v.product);
                return (
                  <div
                    key={pid}
                    className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] space-y-2.5"
                  >
                    <div className="flex items-center justify-between gap-2 tabular-nums">
                      <div>
                        <div className="font-black text-sm text-slate-900">
                          {activeQuickQtyGroup.variants.length > 1 ? v.label : v.product.name}
                        </div>
                        <div className="text-xs text-slate-500">{formatILS(price)} ליח׳</div>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onSetQty(pid, Math.max(0, qty - 1))}
                          className="w-8 h-8 rounded-xl bg-white border border-[#E8D5BE] flex items-center justify-center text-slate-700 hover:bg-slate-50"
                        >
                          <Minus className="w-4 h-4" />
                        </button>
                        <input
                          type="number"
                          inputMode="numeric"
                          min={0}
                          dir="ltr"
                          value={qty === 0 ? '' : String(qty)}
                          placeholder="0"
                          onChange={(e) => {
                            const val = Math.max(0, Math.floor(Number(e.target.value) || 0));
                            onSetQty(pid, val);
                          }}
                          className="w-16 h-8 rounded-xl border border-[#C85A17] bg-white text-center font-black text-sm tabular-nums"
                        />
                        <button
                          type="button"
                          onClick={() => onSetQty(pid, qty + 1)}
                          className="w-8 h-8 rounded-xl bg-[#C85A17] text-white flex items-center justify-center hover:bg-[#A64810]"
                        >
                          <Plus className="w-4 h-4" />
                        </button>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap">
                      {[1, 2, 5, 10].map((step) => (
                        <button
                          key={step}
                          type="button"
                          onClick={() => onSetQty(pid, qty + step)}
                          className="px-2.5 py-1 rounded-xl bg-white hover:bg-[#FFF7ED] border border-[#E8D5BE] text-xs font-black text-[#9A3412] tabular-nums"
                        >
                          +{step}
                        </button>
                      ))}
                      {qty > 0 && (
                        <button
                          type="button"
                          onClick={() => onSetQty(pid, 0)}
                          className="mr-auto px-2.5 py-1 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-xs font-extrabold inline-flex items-center gap-1"
                        >
                          <RotateCcw className="w-3 h-3" />
                          <span>איפוס</span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}

              <div className="flex items-center justify-between px-3 py-2.5 rounded-2xl bg-emerald-50 border border-emerald-200 text-xs font-extrabold text-emerald-950 tabular-nums">
                <span>סכום ביניים למוצר זה</span>
                <span className="text-base font-black">{formatILS(groupSubtotal)}</span>
              </div>

              <button
                type="button"
                onClick={closeQuickQtySheet}
                className="w-full py-3 rounded-2xl bg-[#1E242B] hover:bg-slate-800 text-white text-sm font-black"
              >
                אישור
              </button>
            </div>
          );
        })()}
      </BottomSheet>
    </div>
  );
}
