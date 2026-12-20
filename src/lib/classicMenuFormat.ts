import { SALE_FORMAT_LABELS } from './storefrontConfig';
import type { SaleFormat } from '../types';

export interface ClassicMenuProductInput {
  id: number;
  sku?: string;
  name: string;
  sale_format?: SaleFormat;
  base_product_id?: number | null;
  units_per_pack?: number;
  preorder_price: number;
  customer_price: number;
  is_active: boolean;
}

export interface ClassicMenuRow {
  key: string;
  label: string;
  priceText: string;
  preorderNote?: string;
}

function fmtPriceNum(n: number): string {
  const r = Math.round((Number(n) || 0) * 100) / 100;
  return Number.isInteger(r) ? String(r) : r.toFixed(2);
}

/**
 * בונה שורות מחירון קלאסי עם איחוד חכם ב-"/" (למשל לחוח / סאלוף, חילבה 250 ג' / 500 ג')
 * עבור הדפסה ושליחה בוואטסאפ.
 */
export function buildClassicMenuRows(products: ClassicMenuProductInput[]): ClassicMenuRow[] {
  const active = products.filter((p) => p.is_active);
  const usedIds = new Set<number>();
  const rows: ClassicMenuRow[] = [];

  const findByPred = (pred: (p: ClassicMenuProductInput) => boolean) =>
    active.find((p) => !usedIds.has(p.id) && pred(p)) || null;

  // 1. איחוד לחוח / סאלוף — יחידה, מארז 3, מארז 5 (אם המחיר זהה)
  const lahohUnit = findByPred((p) => !p.base_product_id && p.name.trim() === 'לחוח');
  const salufUnit = findByPred((p) => !p.base_product_id && (p.name.trim() === 'סאלוף' || p.name.trim() === 'סלוף'));
  if (lahohUnit && salufUnit && lahohUnit.customer_price === salufUnit.customer_price) {
    usedIds.add(lahohUnit.id);
    usedIds.add(salufUnit.id);
    rows.push({
      key: 'lahoh-saluf-unit',
      label: "לחוח / סאלוף יח'",
      priceText: `${fmtPriceNum(lahohUnit.customer_price)} ₪`,
      preorderNote:
        lahohUnit.preorder_price < lahohUnit.customer_price
          ? `מוקדמת ${fmtPriceNum(lahohUnit.preorder_price)} ₪`
          : undefined,
    });
  }

  const lahohP3 = findByPred((p) => p.sku === 'LAH-P3' || (p.name.includes('לחוח') && p.units_per_pack === 3));
  const salufP3 = findByPred((p) => p.sku === 'SAL-P3' || (p.name.includes('סאלוף') && p.units_per_pack === 3));
  if (lahohP3 && salufP3 && lahohP3.customer_price === salufP3.customer_price) {
    usedIds.add(lahohP3.id);
    usedIds.add(salufP3.id);
    rows.push({
      key: 'lahoh-saluf-p3',
      label: "לחוח / סאלוף מארז 3 יח'",
      priceText: `${fmtPriceNum(lahohP3.customer_price)} ₪`,
      preorderNote:
        lahohP3.preorder_price < lahohP3.customer_price
          ? `מוקדמת ${fmtPriceNum(lahohP3.preorder_price)} ₪`
          : undefined,
    });
  }

  const lahohP5 = findByPred((p) => p.sku === 'LAH-P5' || (p.name.includes('לחוח') && p.units_per_pack === 5));
  const salufP5 = findByPred((p) => p.sku === 'SAL-P5' || (p.name.includes('סאלוף') && p.units_per_pack === 5));
  if (lahohP5 && salufP5 && lahohP5.customer_price === salufP5.customer_price) {
    usedIds.add(lahohP5.id);
    usedIds.add(salufP5.id);
    rows.push({
      key: 'lahoh-saluf-p5',
      label: "לחוח / סאלוף מארז 5 יח'",
      priceText: `${fmtPriceNum(lahohP5.customer_price)} ₪`,
      preorderNote:
        lahohP5.preorder_price < lahohP5.customer_price
          ? `מוקדמת ${fmtPriceNum(lahohP5.preorder_price)} ₪`
          : undefined,
    });
  }

  // 2. איחוד חילבה 250 ג' / 500 ג' בשורה אחת
  const hilbe250 = findByPred((p) => p.name.includes('חילבה') && p.name.includes('250'));
  const hilbe500 = findByPred((p) => p.name.includes('חילבה') && p.name.includes('500'));
  if (hilbe250 && hilbe500) {
    usedIds.add(hilbe250.id);
    usedIds.add(hilbe500.id);
    rows.push({
      key: 'hilbe-250-500',
      label: "חילבה 250 ג' / 500 ג'",
      priceText: `${fmtPriceNum(hilbe250.customer_price)} / ${fmtPriceNum(hilbe500.customer_price)} ₪`,
    });
  }

  // 3. שאר המוצרים הפעילים
  for (const p of active) {
    if (usedIds.has(p.id)) continue;
    usedIds.add(p.id);
    const fmt = p.sale_format || 'unit';
    const units = p.units_per_pack || 1;
    const label =
      fmt !== 'unit' && units > 1 && !p.name.includes(String(units))
        ? `${p.name} (${SALE_FORMAT_LABELS[fmt]} ${units} יח')`
        : p.name;
    rows.push({
      key: `prod-${p.id}`,
      label,
      priceText: `${fmtPriceNum(p.customer_price)} ₪`,
      preorderNote:
        p.preorder_price > 0 && p.preorder_price < p.customer_price
          ? `מוקדמת ${fmtPriceNum(p.preorder_price)} ₪`
          : undefined,
    });
  }

  return rows;
}

/**
 * פורמט טקסט מעוצב עם נקודות להעתקה ושליחה בוואטסאפ.
 */
export function formatClassicMenuWhatsAppText(
  rows: ClassicMenuRow[],
  opts?: {
    businessName?: string;
    address?: string;
    pickupHours?: string;
    menuUrl?: string;
  }
): string {
  const biz = opts?.businessName || 'דוכן שישי תימני';
  const hours = opts?.pickupHours || '08:00–13:00';
  const lines: string[] = [
    `*${biz} — מחירון חדש מעודכן*`,
    `🕒 שעות איסוף ביום שישי: ${hours}`,
  ];
  if (opts?.address) {
    lines.push(`📍 כתובת: ${opts.address}`);
  }
  lines.push('━━━━━━━━━━━━━━━━━━');

  for (const r of rows) {
    const targetLen = 30;
    const dotCount = Math.max(4, targetLen - r.label.length);
    const dots = '.'.repeat(dotCount);
    const note = r.preorderNote ? ` (${r.preorderNote})` : '';
    lines.push(`${r.label} ${dots} ${r.priceText}${note}`);
  }

  lines.push('━━━━━━━━━━━━━━━━━━');
  if (opts?.menuUrl) {
    lines.push(`להזמנה מהירה אונליין:`);
    lines.push(opts.menuUrl);
  }
  return lines.join('\n');
}
