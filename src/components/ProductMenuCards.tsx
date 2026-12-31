import React, { useMemo, useState } from 'react';
import { Minus, Plus, Search, X } from 'lucide-react';
import { formatILS } from '../lib/format';
import { resolveProductImage } from '../lib/productArtwork';
import type { AdminProduct, Product } from '../types';

export interface ProductMenuCardsProps {
  products: Array<Product | AdminProduct>;
  quantities: Record<number, number>;
  onSetQty: (productId: number, qty: number) => void;
  getPrice: (product: Product | AdminProduct) => number;
}

type MenuCat = 'all' | 'pastries' | 'packs' | 'condiments';

function classifyCat(p: Product | AdminProduct): Exclude<MenuCat, 'all'> {
  const nm = String(p.name || '');
  if (/חילבה|סחוג/.test(nm)) return 'condiments';
  if (p.sale_format === 'pack' || p.sale_format === 'tray' || /מארז|מגש/.test(nm)) return 'packs';
  return 'pastries';
}

export function ProductMenuCards({
  products,
  quantities,
  onSetQty,
  getPrice,
}: ProductMenuCardsProps) {
  const [cat, setCat] = useState<MenuCat>('all');
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return products.filter((p) => {
      if (p.is_active === false) return false;
      if (cat !== 'all' && classifyCat(p) !== cat) return false;
      if (q && !String(p.name || '').toLowerCase().includes(q)) return false;
      return true;
    });
  }, [products, cat, query]);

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

      {/* כרטיסי מוצרים נקיים בעמודה/2 עמודות (ללא גלילה צידית צפופה וללא חיתוך טקסט) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {filtered.map((p) => {
          const qty = Number(quantities[p.id] || 0);
          const price = getPrice(p);
          const imgSrc = resolveProductImage(p);
          return (
            <div
              key={p.id}
              className={`rounded-2xl border p-2.5 flex items-center gap-2.5 transition-all ${
                qty > 0
                  ? 'border-[#C85A17] bg-[#FFF7ED]/70 ring-1 ring-[#C85A17]/25 shadow-xs'
                  : 'border-[#E8D5BE] bg-white'
              }`}
            >
              <img
                src={imgSrc}
                alt={p.name}
                className="w-12 h-12 rounded-xl object-cover bg-[#FFF7ED] border border-[#F1E6D8] shrink-0"
              />
              <div className="flex-1 min-w-0">
                <div className="text-xs font-black text-slate-900 leading-snug break-words">
                  {p.name}
                </div>
                <div className="text-xs font-extrabold text-[#C85A17] tabular-nums mt-0.5">
                  {formatILS(price)}
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <button
                  type="button"
                  aria-label={`הפחת ${p.name}`}
                  disabled={qty <= 0}
                  onClick={() => onSetQty(p.id, Math.max(0, qty - 1))}
                  className="w-8 h-8 rounded-xl bg-[#FAF6F0] hover:bg-stone-200 border border-[#E8D5BE] disabled:opacity-35 inline-flex items-center justify-center text-slate-800"
                >
                  <Minus className="w-3.5 h-3.5" />
                </button>
                <span className="w-6 text-center text-xs font-black text-slate-900 tabular-nums">
                  {qty}
                </span>
                <button
                  type="button"
                  aria-label={`הוסף ${p.name}`}
                  onClick={() => onSetQty(p.id, qty + 1)}
                  className="w-8 h-8 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white inline-flex items-center justify-center shadow-xs"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
