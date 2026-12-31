import React, { useMemo, useState } from 'react';
import { Check, Minus, Plus, Search, X } from 'lucide-react';
import { formatILS } from '../lib/format';
import { groupCustomerCatalogProducts } from '../lib/productArtwork';
import type { AdminProduct, Product } from '../types';

export interface ProductMenuCardsProps {
  products: Array<Product | AdminProduct>;
  quantities: Record<number, number>;
  onSetQty: (productId: number, qty: number) => void;
  getPrice: (product: Product | AdminProduct) => number;
}

type MenuCat = 'all' | 'pastries' | 'packs' | 'condiments';

const FRENA_FLAVORS = ['רגיל', 'זעתר', 'שומשום', 'שום'] as const;

export function ProductMenuCards({
  products,
  quantities,
  onSetQty,
  getPrice,
}: ProductMenuCardsProps) {
  const [cat, setCat] = useState<MenuCat>('all');
  const [query, setQuery] = useState('');
  const [frenaCounts, setFrenaCounts] = useState<Record<number, Record<string, number>>>({});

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

      {/* כרטיסי מוצרים מקובצים ונקיים (יחידה + מארז / חילבה 250+500 / 4 טעמי פרנה באותו כרטיס — ללא שורות כפולות) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
        {visibleGroups.map((g) => {
          const baseVar = g.variants.find((v) => !v.isPack && !v.isTray) || g.variants[0];
          const packVar = g.variants.find((v) => v.isPack || v.isTray) || null;
          const altSizeVar =
            !packVar && g.variants.length > 1
              ? g.variants.find((v) => v.product.id !== baseVar.product.id) || null
              : null;
          const isHilbe = g.key === 'group_hilbe';
          const isFrena = /פרנה\s*(קטנה|גדולה)/.test(g.title);

          const baseQty = Number(quantities[baseVar.product.id] || 0);
          const secondVar = packVar || altSizeVar;
          const secondQty = secondVar ? Number(quantities[secondVar.product.id] || 0) : 0;
          const totalGrpQty = baseQty + secondQty;

          return (
            <div
              key={g.key}
              className={`rounded-2xl border p-2.5 space-y-2 transition-all ${
                totalGrpQty > 0
                  ? 'border-[#C85A17] bg-[#FFF7ED]/70 ring-1 ring-[#C85A17]/25 shadow-xs'
                  : 'border-[#E8D5BE] bg-white'
              }`}
            >
              <div className="flex items-center gap-2.5">
                <img
                  src={g.imageUrl}
                  alt={g.title}
                  className="w-12 h-12 rounded-xl object-cover bg-[#FFF7ED] border border-[#F1E6D8] shrink-0"
                />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-xs font-black text-slate-900 leading-snug">
                      {g.title}
                    </span>
                    <span className="px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[9.5px] font-extrabold">
                      במלאי
                    </span>
                  </div>
                  <div className="text-[11px] font-extrabold text-[#C85A17] tabular-nums mt-0.5">
                    {formatILS(getPrice(baseVar.product))}
                    {secondVar && (
                      <span className="text-slate-500 font-bold mr-1.5">
                        · {isHilbe ? "גדול 500 ג'" : secondVar.label}: {formatILS(getPrice(secondVar.product))}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* 4 טעמים לפרנה קטנה/גדולה */}
              {isFrena && (
                <div className="grid grid-cols-2 gap-1 pt-1 border-t border-[#F3E9DC]">
                  {FRENA_FLAVORS.map((fl) => {
                    const flQty = frenaCounts[baseVar.product.id]?.[fl] || 0;
                    const bumpFl = (delta: number) => {
                      const curr = frenaCounts[baseVar.product.id] || {};
                      const nextMap = { ...curr, [fl]: Math.max(0, (curr[fl] || 0) + delta) };
                      const sum = Object.values(nextMap).reduce((s, n) => s + (Number(n) || 0), 0);
                      setFrenaCounts((prev) => ({ ...prev, [baseVar.product.id]: nextMap }));
                      onSetQty(baseVar.product.id, sum);
                    };
                    return (
                      <div
                        key={fl}
                        className={`px-1.5 py-1 rounded-lg border flex items-center justify-between text-[11px] ${
                          flQty > 0
                            ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                            : 'bg-[#FAF6F0] border-[#E8D5BE] text-slate-700'
                        }`}
                      >
                        <span className="font-extrabold">{fl}</span>
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            disabled={flQty <= 0}
                            onClick={() => bumpFl(-1)}
                            className="w-5 h-5 rounded bg-white border border-[#E8D5BE] disabled:opacity-35 inline-flex items-center justify-center"
                          >
                            <Minus className="w-2.5 h-2.5" />
                          </button>
                          <span className="w-3.5 text-center font-black tabular-nums">{flQty}</span>
                          <button
                            type="button"
                            onClick={() => bumpFl(1)}
                            className="w-5 h-5 rounded bg-[#C85A17] text-white inline-flex items-center justify-center"
                          >
                            <Plus className="w-2.5 h-2.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {/* שורת בחירה מהירה: יחידה (או 250 ג') + מארז (או גדול 500 ג') */}
              <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-[#F3E9DC]">
                <div className="flex items-center justify-between gap-1 px-2 py-1 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE]">
                  <span className="text-[10.5px] font-extrabold text-slate-700 truncate">
                    {isHilbe ? baseVar.label : 'יחידה'}
                  </span>
                  <div className="inline-flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      disabled={baseQty <= 0}
                      onClick={() => onSetQty(baseVar.product.id, Math.max(0, baseQty - 1))}
                      className="w-6 h-6 rounded-lg bg-white border border-[#E8D5BE] disabled:opacity-35 inline-flex items-center justify-center"
                    >
                      <Minus className="w-3 h-3" />
                    </button>
                    <span className="w-4 text-center text-xs font-black tabular-nums">{baseQty}</span>
                    <button
                      type="button"
                      onClick={() => onSetQty(baseVar.product.id, baseQty + 1)}
                      className="w-6 h-6 rounded-lg bg-[#172554] text-white inline-flex items-center justify-center"
                    >
                      <Plus className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                {secondVar ? (
                  <div className="flex items-center justify-between gap-1 px-2 py-1 rounded-xl bg-[#FFF7ED] border border-[#C85A17]/40">
                    <span className="text-[10.5px] font-extrabold text-[#9A3412] truncate">
                      {isHilbe ? "גדול 500 ג'" : secondVar.isTray ? 'מגש' : 'מארז'}
                    </span>
                    <div className="inline-flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={secondQty <= 0}
                        onClick={() => onSetQty(secondVar.product.id, Math.max(0, secondQty - 1))}
                        className="w-6 h-6 rounded-lg bg-white border border-[#E8D5BE] disabled:opacity-35 inline-flex items-center justify-center"
                      >
                        <Minus className="w-3 h-3" />
                      </button>
                      <span className="w-4 text-center text-xs font-black tabular-nums">{secondQty}</span>
                      <button
                        type="button"
                        onClick={() => onSetQty(secondVar.product.id, secondQty + 1)}
                        className="w-6 h-6 rounded-lg bg-[#C85A17] text-white inline-flex items-center justify-center"
                      >
                        <Plus className="w-3 h-3" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-center text-[10px] font-bold text-slate-400">
                    {totalGrpQty > 0 ? (
                      <span className="inline-flex items-center gap-1 text-emerald-700 font-extrabold">
                        <Check className="w-3 h-3" />
                        <span>נבחר</span>
                      </span>
                    ) : (
                      <span>יחידה בלבד</span>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
