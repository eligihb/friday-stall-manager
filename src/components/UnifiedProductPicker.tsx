import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowUp, Edit3, LayoutGrid, List, Minus, Plus, RotateCcw } from 'lucide-react';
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
  { key: 'pastries', label: '🫓 מאפים' },
  { key: 'condiments', label: '🍯 חילבה וסחוג' },
  { key: 'packs', label: '📦 מארזים' },
];

export interface UnifiedProductPickerProps {
  products: Product[];
  quantities: Record<number, number>;
  onSetQty: (productId: number, nextQty: number) => void;
  onAddQty?: (productId: number, delta: number, label: string) => void;
  getPrice: (product: Product) => number;
  defaultView?: 'carousel' | 'list';
  showLiveCartChips?: boolean;
  compact?: boolean;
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
}: UnifiedProductPickerProps) {
  const [category, setCategory] = useState<CustomerMenuCategory>('all');
  const [viewMode, setViewMode] = useState<'carousel' | 'list'>(defaultView);
  const [selectedVariantByGroup, setSelectedVariantByGroup] = useState<Record<string, number>>({});
  const [recentlyAddedGroups, setRecentlyAddedGroups] = useState<Record<string, boolean>>({});
  const recentTimersRef = useRef<Record<string, number>>({});
  const swipeStartRef = useRef<{ x: number; y: number; groupKey: string } | null>(null);
  const swipedUpRef = useRef(false);
  const [swipeUpOffsetByGroup, setSwipeUpOffsetByGroup] = useState<Record<string, number>>({});
  const carouselRef = useRef<HTMLDivElement | null>(null);
  const [carouselProgress, setCarouselProgress] = useState(0);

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
    setCarouselProgress(0);
    if (carouselRef.current) {
      carouselRef.current.scrollLeft = 0;
    }
  }, [category, viewMode]);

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
      try {
        navigator.vibrate?.(15);
      } catch {
        // ignore
      }
    },
    [onAddQty, onSetQty, quantities]
  );

  const handleCarouselScroll = () => {
    const el = carouselRef.current;
    if (!el) return;
    const maxScroll = Math.max(1, el.scrollWidth - el.clientWidth);
    const ratio = Math.min(1, Math.max(0, Math.abs(el.scrollLeft) / maxScroll));
    setCarouselProgress(ratio);
  };

  const remainingProductsInCarousel = useMemo(() => {
    const total = visibleGroups.length;
    if (total <= 2) return 0;
    const viewed = Math.min(total, Math.max(2, Math.round(2 + carouselProgress * (total - 2))));
    return Math.max(0, total - viewed);
  }, [visibleGroups.length, carouselProgress]);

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
    <div className="space-y-2.5">
      {/* קטגוריות + מתג קרוסלה / רשימה */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5">
          {CATEGORY_CHIPS.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => setCategory(c.key)}
              className={`px-2.5 py-1 rounded-full text-[11px] font-extrabold whitespace-nowrap border transition-all ${
                category === c.key
                  ? 'bg-[#1E242B] text-white border-[#1E242B] shadow-sm'
                  : 'bg-white text-slate-700 border-[#E8D5BE] hover:bg-[#FFF7ED]'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
        <div className="flex items-center bg-white rounded-xl border border-[#E8D5BE] p-0.5 shrink-0">
          <button
            type="button"
            onClick={() => setViewMode('carousel')}
            title="תצוגת קרוסלה"
            className={`p-1.5 rounded-lg transition-colors ${
              viewMode === 'carousel' ? 'bg-[#C85A17] text-white' : 'text-slate-500'
            }`}
          >
            <LayoutGrid className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setViewMode('list')}
            title="רשימה קומפקטית"
            className={`p-1.5 rounded-lg transition-colors ${
              viewMode === 'list' ? 'bg-[#C85A17] text-white' : 'text-slate-500'
            }`}
          >
            <List className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {visibleGroups.length === 0 ? (
        <div className="py-8 text-center text-xs font-bold text-slate-500">אין מוצרים בקטגוריה זו.</div>
      ) : viewMode === 'carousel' ? (
        <div className="space-y-2">
          {/* באנר הנחיה ברור ללא שבירת מילה בודדת */}
          <div className="px-3 py-1.5 rounded-2xl bg-amber-50 border border-amber-300 text-amber-950 text-[11px] font-extrabold flex items-center justify-between gap-2">
            <span className="leading-snug">👆 לחיצה על התמונה או החלקה למעלה מכניסה מיד לסל!</span>
            <span className="text-[10px] text-amber-800 whitespace-nowrap tabular-nums shrink-0">
              {visibleGroups.length} מוצרים
            </span>
          </div>

          <div
            ref={carouselRef}
            onScroll={handleCarouselScroll}
            className={`flex gap-2 overflow-x-auto snap-x snap-mandatory pb-1.5 ${compact ? '' : '-mx-3 px-3'}`}
            style={{ scrollbarWidth: 'none' }}
          >
            {visibleGroups.map((g) => {
              const activeVar = getActiveVariant(g);
              const unitPrice = getPrice(activeVar.product);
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
                    swipedUpRef.current = false;
                    swipeStartRef.current = { x: t.clientX, y: t.clientY, groupKey: g.key };
                  }}
                  onTouchMove={(e) => {
                    const st = swipeStartRef.current;
                    if (!st || st.groupKey !== g.key) return;
                    const dy = st.y - e.touches[0].clientY;
                    const dx = Math.abs(st.x - e.touches[0].clientX);
                    if (dy > 12 && dy > dx * 1.3) {
                      setSwipeUpOffsetByGroup((prev) => ({ ...prev, [g.key]: Math.min(44, dy * 0.55) }));
                    }
                  }}
                  onTouchEnd={() => {
                    const lift = swipeUpOffsetByGroup[g.key] || 0;
                    if (lift >= 22) {
                      swipedUpRef.current = true;
                      triggerAddOne();
                    }
                    setSwipeUpOffsetByGroup((prev) => ({ ...prev, [g.key]: 0 }));
                    swipeStartRef.current = null;
                  }}
                  onClick={() => {
                    if (swipedUpRef.current) {
                      swipedUpRef.current = false;
                      return;
                    }
                    triggerAddOne();
                  }}
                  className={`snap-start shrink-0 w-[38vw] min-w-[134px] max-w-[158px] rounded-2xl bg-white border-2 shadow-sm overflow-hidden flex flex-col justify-between cursor-pointer select-none active:scale-[0.97] ${
                    isRecentlyAdded
                      ? 'border-emerald-500 ring-2 ring-emerald-200 bg-emerald-50/20'
                      : inCartQty > 0
                      ? 'border-emerald-300'
                      : 'border-[#E8D5BE]'
                  }`}
                >
                  {/* תמונה נקייה עם תגית אחת בלבד ללא חפיפות */}
                  <div className="relative w-full h-22 bg-[#FFF7ED] overflow-hidden">
                    <img src={g.imageUrl} alt={g.title} className="w-full h-24 object-cover" />
                    {isRecentlyAdded ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setQuickQtyGroupKey(g.key);
                        }}
                        className="absolute top-1.5 right-1.5 px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-black shadow"
                      >
                        נוסף ✓ · בסל: {inCartQty}
                      </button>
                    ) : inCartQty > 0 ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setQuickQtyGroupKey(g.key);
                        }}
                        title="לחץ לעריכת כמויות מהירה"
                        className="absolute top-1.5 right-1.5 px-2 py-0.5 rounded-full bg-emerald-600/95 hover:bg-emerald-700 text-white text-[10px] font-black shadow inline-flex items-center gap-1"
                      >
                        <span>בסל: {inCartQty}</span>
                        <Edit3 className="w-2.5 h-2.5" />
                      </button>
                    ) : (
                      <span
                        className="absolute top-1.5 left-1.5 w-6 h-6 rounded-full bg-black/45 text-white flex items-center justify-center backdrop-blur-sm"
                        title="לחץ או החלק למעלה לסל"
                      >
                        <ArrowUp className="w-3.5 h-3.5" />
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
                      <div className="flex items-center gap-1 flex-wrap" onClick={(e) => e.stopPropagation()}>
                        {g.variants.map((v, vIdx) => {
                          const isSel = (selectedVariantByGroup[g.key] ?? 0) === vIdx;
                          return (
                            <button
                              key={v.product.id}
                              type="button"
                              onClick={() => setSelectedVariantByGroup((prev) => ({ ...prev, [g.key]: vIdx }))}
                              className={`px-1.5 py-0.5 rounded-lg text-[10px] font-extrabold border transition-all ${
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

                    {/* שורת כמות קומפקטית + פתיחת QuickQtySheet (בלי כפתור כתום ענק) */}
                    <div
                      className="flex items-center justify-between gap-1 pt-0.5"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        onClick={() => setQuickQtyGroupKey(g.key)}
                        className="px-2 py-1 rounded-lg bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] text-slate-700 text-[10px] font-extrabold inline-flex items-center gap-1"
                        title="בחירת כמות מדויקת (+1/+2/+5/+10)"
                      >
                        <Edit3 className="w-3 h-3 text-[#C85A17]" />
                        <span>כמות</span>
                      </button>
                      <span className="text-[10px] font-extrabold text-slate-400">+1 בלחיצה</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* סרגל התקדמות תחתון צבעוני וגמיש */}
          {visibleGroups.length > 2 && (
            <div className="px-0.5 space-y-1">
              <div className="h-2 w-full rounded-full bg-[#EFE3D2] overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-l from-[#C85A17] via-amber-500 to-emerald-500 transition-all duration-150"
                  style={{ width: `${Math.max(18, Math.round(18 + carouselProgress * 82))}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[11px] font-bold text-slate-500 tabular-nums">
                <span>
                  {remainingProductsInCarousel > 0
                    ? `עוד ${remainingProductsInCarousel} מוצרים בהמשך הקרוסלה ←`
                    : 'הגעת לסוף הקטגוריה ✓'}
                </span>
                <span>{Math.round(carouselProgress * 100)}%</span>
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
                <button
                  type="button"
                  onClick={() => handleDirectAdd(activeVar.product, 1, `${g.title} (${activeVar.label})`, g.key)}
                  className="w-12 h-12 rounded-xl overflow-hidden shrink-0 border border-[#F1E6D8]"
                  title="לחץ להוספה לסל"
                >
                  <img src={g.imageUrl} alt={g.title} className="w-full h-full object-cover" />
                </button>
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
                  <button
                    type="button"
                    onClick={() => setQuickQtyGroupKey(g.key)}
                    className="px-2 py-1 rounded-lg bg-[#FAF6F0] border border-[#E8D5BE] text-[10px] font-extrabold text-slate-700"
                    title="כמות מהירה"
                  >
                    {currentQty > 0 ? `${currentQty} ✎` : '+ כמות'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDirectAdd(activeVar.product, 1, `${g.title} (${activeVar.label})`, g.key)}
                    className="p-1.5 rounded-lg bg-[#C85A17] hover:bg-[#A64810] text-white"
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

      {/* סיכום חי (צ'יפים קומפקטיים) — לחיצה פותחת QuickQtySheet */}
      {showLiveCartChips && selectedItems.length > 0 && (
        <div className="rounded-2xl bg-white border border-emerald-200 p-2.5 shadow-sm space-y-1.5">
          <div className="flex items-center justify-between text-xs font-extrabold text-slate-800 tabular-nums">
            <span>🛒 בסל כרגע ({totalSelectedUnits} יח׳)</span>
            <span className="text-emerald-700 font-black">סכום ביניים: {formatILS(totalSelectedAmount)}</span>
          </div>
          <div className="flex items-center gap-1.5 flex-wrap">
            {selectedItems.map((it) => (
              <div
                key={it.product_id}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-[11px] font-extrabold text-emerald-950 tabular-nums"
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
        onClose={() => setQuickQtyGroupKey(null)}
        title={activeQuickQtyGroup ? `בחירת כמות — ${activeQuickQtyGroup.title}` : ''}
        subtitle={activeQuickQtyGroup?.subtitle}
        maxWidthClass="md:max-w-md"
      >
        {activeQuickQtyGroup && (() => {
          const groupSubtotal = Math.round(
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
                onClick={() => setQuickQtyGroupKey(null)}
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
