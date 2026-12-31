import React, { useMemo, useState } from 'react';
import { Check, FileText, Files, Minus, Pencil, Plus, Search, X } from 'lucide-react';
import { formatILS } from '../lib/format';
import {
  groupCustomerCatalogProducts,
  type CustomerProductGroup,
  type CustomerProductVariant,
} from '../lib/productArtwork';
import type { AdminProduct, Product } from '../types';

export interface ProductMenuCardsProps {
  products: Array<Product | AdminProduct>;
  quantities: Record<number, number>;
  onSetQty: (productId: number, qty: number) => void;
  getPrice: (product: Product | AdminProduct) => number;
}

type MenuCat = 'all' | 'pastries' | 'packs' | 'condiments';

const FRENA_FLAVORS = ['רגיל', 'זעתר', 'שומשום', 'שום'] as const;
const QUICK_QTY_PRESETS = [1, 5, 10, 20, 50, 100] as const;

function formatCompactILS(amount: number): string {
  const num = Number(amount) || 0;
  if (Math.abs(num - Math.round(num)) < 0.005) {
    return `₪${Math.round(num).toLocaleString('he-IL')}`;
  }
  return formatILS(num);
}

function getVariantKind(v: CustomerProductVariant): 'unit' | 'pack' | 'tray' {
  if (v.isTray || v.product.sale_format === 'tray' || /מגש/.test(v.product.name)) return 'tray';
  if (v.isPack || v.product.sale_format === 'pack' || /מארז/.test(v.product.name)) return 'pack';
  return 'unit';
}

function formatKindQtyLabel(kind: 'unit' | 'pack' | 'tray', qty: number): string {
  if (kind === 'tray') return qty === 1 ? 'מגש אחד' : `${qty} מגשים`;
  if (kind === 'pack') return qty === 1 ? 'מארז אחד' : `${qty} מארזים`;
  return qty === 1 ? 'יחידה אחת' : `${qty} יח'`;
}

export function ProductMenuCards({
  products,
  quantities,
  onSetQty,
  getPrice,
}: ProductMenuCardsProps) {
  const [cat, setCat] = useState<MenuCat>('all');
  const [query, setQuery] = useState('');
  const [frenaCounts, setFrenaCounts] = useState<Record<number, Record<string, number>>>({});

  // חלונית "סוג כמות" (בחירת וריאנט + הקלדת כמויות גדולות כגון 130 / 200)
  const [qtyModalGroupKey, setQtyModalGroupKey] = useState<string | null>(null);
  const [qtyModalVariantId, setQtyModalVariantId] = useState<number | null>(null);
  const [qtyModalInput, setQtyModalInput] = useState<string>('1');

  const activeProducts = useMemo(
    () => products.filter((p) => p.is_active !== false),
    [products]
  );

  const grouped = useMemo(
    () => groupCustomerCatalogProducts(activeProducts),
    [activeProducts]
  );

  const visibleGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return grouped.filter((g) => {
      if (q) {
        return (
          g.title.toLowerCase().includes(q) ||
          g.variants.some((v) => v.product.name.toLowerCase().includes(q))
        );
      }
      if (cat === 'all') return true;
      if (cat === 'packs') {
        return (
          g.category === 'packs' ||
          g.variants.some((v) => v.isPack || v.isTray)
        );
      }
      return g.category === cat;
    });
  }, [grouped, cat, query]);

  const activeModalGroup: CustomerProductGroup | null = useMemo(
    () => (qtyModalGroupKey ? grouped.find((g) => g.key === qtyModalGroupKey) || null : null),
    [grouped, qtyModalGroupKey]
  );

  const activeModalVariant: CustomerProductVariant | null = useMemo(() => {
    if (!activeModalGroup) return null;
    return (
      activeModalGroup.variants.find((v) => v.product.id === qtyModalVariantId) ||
      activeModalGroup.variants[0] ||
      null
    );
  }, [activeModalGroup, qtyModalVariantId]);

  const openQtyModal = (g: CustomerProductGroup) => {
    const selectedVar =
      g.variants.find((v) => (quantities[v.product.id] || 0) > 0) ||
      g.variants.find((v) => !v.isPack && !v.isTray) ||
      g.variants[0];
    const currentQty = selectedVar ? Number(quantities[selectedVar.product.id] || 0) : 0;
    setQtyModalGroupKey(g.key);
    setQtyModalVariantId(selectedVar ? selectedVar.product.id : null);
    setQtyModalInput(String(currentQty > 0 ? currentQty : 1));
  };

  const selectModalVariant = (v: CustomerProductVariant) => {
    setQtyModalVariantId(v.product.id);
    const cur = Number(quantities[v.product.id] || 0);
    setQtyModalInput(String(cur > 0 ? cur : 1));
  };

  const applyModalQty = () => {
    if (!activeModalVariant) return;
    const parsed = Math.max(0, Math.floor(Number(qtyModalInput) || 0));
    onSetQty(activeModalVariant.product.id, parsed);
    setQtyModalGroupKey(null);
  };

  return (
    <div dir="rtl" className="space-y-2.5">
      {/* סרגל קטגוריות + חיפוש מהיר */}
      <div className="flex flex-wrap items-center gap-1.5">
        {(
          [
            ['all', 'הכל'],
            ['pastries', 'מאפים'],
            ['packs', 'מארזים'],
            ['condiments', 'חילבה וסחוג'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setCat(key)}
            className={`px-2.5 py-1.5 rounded-xl text-xs font-extrabold transition-colors ${
              cat === key
                ? 'bg-[#172554] text-white shadow-xs'
                : 'bg-white border border-[#E8D5BE] text-slate-700 hover:bg-[#FAF6F0]'
            }`}
          >
            {label}
          </button>
        ))}

        <div className="relative flex-1 min-w-[130px]">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute right-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="חיפוש מוצר..."
            className="w-full h-8 pr-8 pl-7 rounded-xl border border-[#E8D5BE] bg-white text-xs font-bold focus:outline-none focus:border-[#C85A17]"
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery('')}
              aria-label="נקה חיפוש"
              className="absolute left-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>

      {/* כרטיסי מוצרים נקיים במבנה תפריט הלקוח (בחר יחידה / בחר מארז כתום / סוג כמות עם עיפרון) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {visibleGroups.map((g) => {
          const baseVar = g.variants.find((v) => !v.isPack && !v.isTray) || g.variants[0];
          const packVar = g.variants.find((v) => v.isPack || v.isTray) || null;
          const altSizeVar =
            !packVar && g.variants.length > 1
              ? g.variants.find((v) => v.product.id !== baseVar.product.id) || null
              : null;
          const hasPackOption = Boolean(packVar);
          const isHilbeCard = g.key === 'group_hilbe';
          const isFrena = /פרנה\s*(קטנה|גדולה)/.test(g.title);

          const unitPrice = getPrice(baseVar.product);
          const pkPrice = packVar ? getPrice(packVar.product) : 0;
          const altSizePrice = altSizeVar ? getPrice(altSizeVar.product) : 0;
          const isTray = Boolean(
            packVar &&
              (packVar.isTray ||
                packVar.product.sale_format === 'tray' ||
                /מגש/.test(packVar.product.name))
          );

          const grpCounts = { units: 0, packs: 0, trays: 0 };
          let totalGroupQty = 0;
          for (const v of g.variants) {
            const q = Number(quantities[v.product.id] || 0);
            if (q <= 0) continue;
            totalGroupQty += q;
            const kind = getVariantKind(v);
            if (kind === 'tray') grpCounts.trays += q;
            else if (kind === 'pack') grpCounts.packs += q;
            else grpCounts.units += q;
          }

          const packSavingsPct =
            packVar && packVar.unitsPerPack > 1 && unitPrice > 0 && pkPrice > 0
              ? Math.round((1 - pkPrice / (unitPrice * packVar.unitsPerPack)) * 100)
              : 0;

          const packSubLine = packVar
            ? packVar.unitsPerPack > 1
              ? `${packVar.unitsPerPack} יח' · ${formatCompactILS(pkPrice)}`
              : formatCompactILS(pkPrice)
            : '';

          return (
            <div
              key={g.key}
              className={`rounded-2xl border p-2.5 space-y-2 transition-all ${
                totalGroupQty > 0
                  ? 'border-[#C85A17] ring-1 ring-[#C85A17]/25 bg-gradient-to-l from-[#FFF7ED]/70 to-white shadow-sm'
                  : hasPackOption
                  ? 'border-[#C85A17]/45 bg-gradient-to-l from-[#FFF7ED]/70 to-white'
                  : 'border-[#E8D5BE] bg-white'
              }`}
            >
              {/* חלק עליון: תמונה, כותרת, תגית במלאי, מחיר ליחידה ובלוק נבחרו */}
              <div className="flex items-start gap-2.5">
                <div className="relative w-16 h-16 rounded-xl overflow-hidden bg-[#FFF7ED] shrink-0 border border-[#F1E6D8]">
                  <img
                    src={g.imageUrl}
                    alt={g.title}
                    className="w-full h-full object-cover pointer-events-none"
                  />
                </div>

                <div className="flex-1 min-w-0 flex items-start justify-between gap-2">
                  <div className="min-w-0 space-y-1">
                    <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                      <span className="text-sm font-black text-slate-900 truncate">{g.title}</span>
                      {baseVar.product.is_active !== false && (
                        <span className="px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-extrabold shrink-0">
                          במלאי
                        </span>
                      )}
                    </div>
                    {!hasPackOption && (
                      <div className="text-[11px] font-semibold text-slate-500 truncate">
                        {g.variants.length > 1
                          ? g.variants.map((v) => v.label).join(' / ')
                          : g.subtitle}
                      </div>
                    )}
                    <div className="text-sm font-black text-[#C85A17] tabular-nums">
                      {formatCompactILS(unitPrice)}
                      {hasPackOption && (
                        <span className="text-[10px] font-bold text-slate-500 mr-1">ליחידה</span>
                      )}
                    </div>

                    {totalGroupQty > 0 && (
                      <div className="mt-1 px-2 py-1 rounded-xl bg-emerald-50/90 border border-emerald-200/80 space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-[10px] font-extrabold text-emerald-900">נבחרו</span>
                          <button
                            type="button"
                            onClick={() => {
                              for (const v of g.variants) {
                                if ((quantities[v.product.id] || 0) > 0) {
                                  onSetQty(v.product.id, 0);
                                }
                              }
                            }}
                            className="text-[10px] font-extrabold text-red-600 hover:underline"
                          >
                            אפס
                          </button>
                        </div>
                        {grpCounts.units > 0 && (
                          <div className="flex items-center gap-1 text-[11px] font-extrabold text-emerald-800 tabular-nums">
                            <Check className="w-3 h-3 text-emerald-600 shrink-0" />
                            <span>{formatKindQtyLabel('unit', grpCounts.units)}</span>
                          </div>
                        )}
                        {grpCounts.packs > 0 && (
                          <div className="flex items-center gap-1 text-[11px] font-extrabold text-emerald-800 tabular-nums">
                            <Check className="w-3 h-3 text-emerald-600 shrink-0" />
                            <span>{formatKindQtyLabel('pack', grpCounts.packs)}</span>
                          </div>
                        )}
                        {grpCounts.trays > 0 && (
                          <div className="flex items-center gap-1 text-[11px] font-extrabold text-emerald-800 tabular-nums">
                            <Check className="w-3 h-3 text-emerald-600 shrink-0" />
                            <span>{formatKindQtyLabel('tray', grpCounts.trays)}</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {packSavingsPct >= 5 && (
                    <span className="px-1.5 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-extrabold tabular-nums whitespace-nowrap shrink-0">
                      חיסכון של {packSavingsPct}%
                    </span>
                  )}
                </div>
              </div>

              {/* 4 טעמים לפרנה קטנה / גדולה */}
              {isFrena && (
                <div className="pt-1.5 border-t border-[#F3E9DC]/70 space-y-1">
                  <div className="text-[10.5px] font-extrabold text-slate-600">
                    טעמים (רגיל / זעתר / שומשום / שום):
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {FRENA_FLAVORS.map((fl) => {
                      const flQty = frenaCounts[baseVar.product.id]?.[fl] || 0;
                      const updateFl = (delta: number) => {
                        const curr = frenaCounts[baseVar.product.id] || {};
                        const nextVal = Math.max(0, (curr[fl] || 0) + delta);
                        const nextMap = { ...curr, [fl]: nextVal };
                        const totalFl = Object.values(nextMap).reduce(
                          (s, v) => s + (Number(v) || 0),
                          0
                        );
                        setFrenaCounts((prev) => ({ ...prev, [baseVar.product.id]: nextMap }));
                        onSetQty(baseVar.product.id, totalFl);
                      };
                      return (
                        <div
                          key={fl}
                          className={`px-2 py-1 rounded-xl border flex items-center justify-between gap-1 text-xs ${
                            flQty > 0
                              ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                              : 'bg-[#FAF6F0] border-[#E8D5BE] text-slate-800'
                          }`}
                        >
                          <span className="font-extrabold truncate">{fl}</span>
                          <div className="inline-flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              aria-label={`הפחת ${g.title} ${fl}`}
                              onClick={() => updateFl(-1)}
                              disabled={flQty <= 0}
                              className="w-6 h-6 rounded-lg bg-white border border-[#E8D5BE] disabled:opacity-35 inline-flex items-center justify-center font-black"
                            >
                              <Minus className="w-3 h-3" />
                            </button>
                            <span className="w-4 text-center font-black tabular-nums">{flQty}</span>
                            <button
                              type="button"
                              aria-label={`הוסף ${g.title} ${fl}`}
                              onClick={() => updateFl(1)}
                              className="w-6 h-6 rounded-lg bg-[#C85A17] text-white inline-flex items-center justify-center font-black"
                            >
                              <Plus className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* שורת 3 כפתורים נוחים בתחתית הכרטיס: בחר יחידה | בחר מארז כתום | סוג כמות (עיפרון) */}
              <div className="flex items-stretch justify-between gap-1.5 pt-1.5 border-t border-[#F3E9DC]/70">
                {/* ימין: בחר יחידה / גודל רגיל (250 ג' בחילבה) */}
                <button
                  type="button"
                  onClick={() =>
                    onSetQty(baseVar.product.id, Number(quantities[baseVar.product.id] || 0) + 1)
                  }
                  aria-label={
                    isHilbeCard ? `בחר ${baseVar.label} ${g.title}` : `בחר יחידה ${g.title}`
                  }
                  className="flex-1 min-w-0 min-h-[48px] px-2 py-1 rounded-xl bg-white hover:bg-[#FFF7ED] border border-[#E8D5BE] text-slate-900 flex flex-col items-center justify-center leading-tight active:scale-[0.98] shadow-2xs transition-transform"
                >
                  <span className="inline-flex items-center gap-1 text-[11px] font-extrabold text-[#9A3412] whitespace-nowrap">
                    <FileText className="w-3.5 h-3.5 shrink-0" />
                    <span>{isHilbeCard ? baseVar.label : 'בחר יחידה'}</span>
                  </span>
                  <span className="text-xs font-black text-slate-900 tabular-nums">
                    {formatCompactILS(unitPrice)}
                  </span>
                </button>

                {/* אמצע: בחר מארז / מגש כתום או חילבה גדול 500 ג' */}
                <div className="flex-1 min-w-0">
                  {packVar ? (
                    <button
                      type="button"
                      aria-label={isTray ? `בחר מגש ${g.title}` : `בחר מארז ${g.title}`}
                      onClick={() =>
                        onSetQty(packVar.product.id, Number(quantities[packVar.product.id] || 0) + 1)
                      }
                      className="w-full h-full min-h-[48px] px-2 py-1 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white flex flex-col items-center justify-center leading-tight shadow-sm active:scale-[0.98] transition-transform"
                    >
                      <span className="inline-flex items-center gap-1 text-[11px] font-extrabold whitespace-nowrap">
                        <Files className="w-3.5 h-3.5 shrink-0" />
                        <span>{isTray ? 'בחר מגש' : 'בחר מארז'}</span>
                      </span>
                      <span className="text-[11px] font-black tabular-nums truncate max-w-full">
                        {packSubLine}
                      </span>
                    </button>
                  ) : altSizeVar ? (
                    <button
                      type="button"
                      aria-label={`בחר ${altSizeVar.label} ${g.title}`}
                      onClick={() =>
                        onSetQty(
                          altSizeVar.product.id,
                          Number(quantities[altSizeVar.product.id] || 0) + 1
                        )
                      }
                      className="w-full h-full min-h-[48px] px-2 py-1 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white flex flex-col items-center justify-center leading-tight shadow-sm active:scale-[0.98] transition-transform"
                    >
                      <span className="inline-flex items-center gap-1 text-[11px] font-extrabold whitespace-nowrap">
                        <Files className="w-3.5 h-3.5 shrink-0" />
                        <span>{isHilbeCard ? `גדול ${altSizeVar.label}` : altSizeVar.label}</span>
                      </span>
                      <span className="text-[11px] font-black tabular-nums truncate max-w-full">
                        {formatCompactILS(altSizePrice)}
                      </span>
                    </button>
                  ) : (
                    <div className="w-full h-full" aria-hidden="true" />
                  )}
                </div>

                {/* שמאל: סוג כמות (עיפרון) לפתיחת חלונית בחירת וריאנט והקלדת כמויות גדולות */}
                <button
                  type="button"
                  aria-label={`סוג כמות עבור ${g.title}`}
                  onClick={() => openQtyModal(g)}
                  className="shrink-0 min-w-[74px] min-h-[48px] px-2 py-1 rounded-xl bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] text-slate-800 flex flex-col items-center justify-center gap-0.5 leading-tight active:scale-[0.98] transition-transform"
                >
                  <Pencil className="w-3.5 h-3.5 text-[#C85A17] shrink-0" />
                  <span className="text-[10.5px] font-extrabold whitespace-nowrap">סוג כמות</span>
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {visibleGroups.length === 0 && (
        <div className="py-6 text-center text-xs font-bold text-slate-400 bg-white rounded-2xl border border-[#E8D5BE]">
          לא נמצאו מוצרים תואמים לחיפוש
        </div>
      )}

      {/* חלונית "סוג כמות" — מאפשרת למנהל להקליד כמות מדויקת גדולה (130 / 200) או לבחור מארז/יחידה */}
      {activeModalGroup && activeModalVariant && (
        <div
          className="fixed inset-0 z-[95] bg-black/55 backdrop-blur-[1px] flex items-center justify-center p-3"
          onClick={() => setQtyModalGroupKey(null)}
        >
          <div
            className="w-full max-w-sm bg-white rounded-3xl border border-[#E8D5BE] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 bg-[#172554] text-white flex items-center justify-between gap-2">
              <div className="min-w-0">
                <h4 className="text-sm font-black truncate">{activeModalGroup.title}</h4>
                <p className="text-[11px] text-blue-200 font-semibold">בחירת סוג וכמות מדויקת</p>
              </div>
              <button
                type="button"
                onClick={() => setQtyModalGroupKey(null)}
                aria-label="סגור חלונית כמות"
                className="w-8 h-8 rounded-xl bg-white/15 hover:bg-white/25 text-white flex items-center justify-center shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-4 space-y-3.5">
              {activeModalGroup.variants.length > 1 && (
                <div className="space-y-1.5">
                  <div className="text-xs font-extrabold text-slate-700">סוג / אריזה:</div>
                  <div className="grid grid-cols-2 gap-1.5">
                    {activeModalGroup.variants.map((v) => {
                      const selected = v.product.id === activeModalVariant.product.id;
                      const vPrice = getPrice(v.product);
                      const existing = Number(quantities[v.product.id] || 0);
                      return (
                        <button
                          key={v.product.id}
                          type="button"
                          onClick={() => selectModalVariant(v)}
                          className={`p-2 rounded-xl border text-right transition-colors ${
                            selected
                              ? 'bg-[#FFF7ED] border-[#C85A17] ring-1 ring-[#C85A17]/30'
                              : 'bg-[#FAF6F0] border-[#E8D5BE] hover:bg-amber-50/50'
                          }`}
                        >
                          <div className="text-xs font-black text-slate-900 truncate">{v.label}</div>
                          <div className="text-[11px] font-bold text-[#C85A17] tabular-nums">
                            {formatCompactILS(vPrice)}
                            {existing > 0 ? ` · נבחרו ${existing}` : ''}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              <div className="space-y-1.5">
                <label className="block text-xs font-extrabold text-slate-700">
                  כמות ({activeModalVariant.label} · {formatCompactILS(getPrice(activeModalVariant.product))})
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setQtyModalInput(String(Math.max(0, (Number(qtyModalInput) || 0) - 1)))
                    }
                    className="w-11 h-11 rounded-xl bg-[#FAF6F0] hover:bg-amber-50 border border-[#E8D5BE] text-slate-800 flex items-center justify-center shrink-0"
                  >
                    <Minus className="w-4 h-4" />
                  </button>
                  <input
                    type="number"
                    min="0"
                    step="1"
                    inputMode="numeric"
                    dir="ltr"
                    autoFocus
                    value={qtyModalInput}
                    onChange={(e) => setQtyModalInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        applyModalQty();
                      }
                    }}
                    className="flex-1 h-11 px-3 rounded-xl border-2 border-[#C85A17] bg-white text-center text-lg font-black text-slate-900 tabular-nums focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setQtyModalInput(String(Math.max(0, (Number(qtyModalInput) || 0) + 1)))
                    }
                    className="w-11 h-11 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white flex items-center justify-center shrink-0"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>

                {/* קיצורי דרך לכמויות גדולות */}
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {QUICK_QTY_PRESETS.map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => setQtyModalInput(String(n))}
                      className={`px-2.5 py-1 rounded-lg text-xs font-extrabold tabular-nums border transition-colors ${
                        Number(qtyModalInput) === n
                          ? 'bg-[#172554] text-white border-[#172554]'
                          : 'bg-[#FAF6F0] text-slate-700 border-[#E8D5BE] hover:bg-amber-50'
                      }`}
                    >
                      {n}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between pt-2 border-t border-[#F3E9DC] text-xs font-extrabold text-slate-700 tabular-nums">
                <span>סה״כ שורה:</span>
                <span className="text-base font-black text-[#C85A17]">
                  {formatCompactILS(
                    Math.max(0, Math.floor(Number(qtyModalInput) || 0)) *
                      getPrice(activeModalVariant.product)
                  )}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    onSetQty(activeModalVariant.product.id, 0);
                    setQtyModalGroupKey(null);
                  }}
                  className="h-10 rounded-xl bg-red-50 hover:bg-red-100 border border-red-200 text-red-700 text-xs font-extrabold"
                >
                  אפס כמות
                </button>
                <button
                  type="button"
                  onClick={applyModalQty}
                  className="h-10 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-xs font-black shadow-sm"
                >
                  עדכן כמות
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
