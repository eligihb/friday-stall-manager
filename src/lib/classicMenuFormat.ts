import type { SaleFormat } from '../types';

export interface ClassicMenuProductInput {
  id: number;
  sku?: string;
  name: string;
  sale_format?: SaleFormat;
  base_product_id?: number | null;
  units_per_pack?: number;
  sort_order?: number;
  preorder_price: number;
  customer_price: number;
  is_active: boolean;
}

export interface ClassicMenuRow {
  key: string;
  /** עמודה 1: שם המוצר (כולל איחוד זוגות זהים ב-"/") */
  label: string;
  /** עמודה 2: מחיר יחידה בדוכן (או "—" אם נמכר במארז בלבד) */
  unitPrice: string;
  /** עמודה 3: מחיר מארז/מגש בדוכן (או "—" אם יחידה בלבד) */
  packPrice: string;
  /** עמודה 4: מחיר הזמנה מוקדמת (יח' / מארז בהתאם) */
  preorderPrice: string;
  /** תצוגה מקוצרת לטקסט וואטסאפ */
  whatsappSummary: string;
}

function decorateProductMenuLabel(rawName: string): string {
  const nm = rawName.trim();
  if (nm === 'פרנה קטנה') return 'פרנה קטנה (רגיל / זעתר / שומשום / שום)';
  if (nm === 'פרנה גדולה') return 'פרנה גדולה (רגיל / זעתר / שומשום / שום)';
  return nm;
}

function fmtNum(n: number): string {
  const r = Math.round((Number(n) || 0) * 100) / 100;
  return Number.isInteger(r) ? String(r) : r.toFixed(2);
}

/**
 * בונה מחירון מעוצב קומפקטי בפורמט 4 עמודות קבוע:
 * מוצר | יח' | מארז | הזמנה מוקדמת
 * לפי סדר המוצרים הקבוע (sort_order) ועם איחוד זוגות זהים לשורה אחת נקייה.
 */
export function buildClassicMenuRows(products: ClassicMenuProductInput[]): ClassicMenuRow[] {
  const active = [...products]
    .filter((p) => p.is_active)
    .sort((a, b) => (a.sort_order ?? a.id) - (b.sort_order ?? b.id) || a.id - b.id);

  const usedIds = new Set<number>();
  const rows: ClassicMenuRow[] = [];

  const childrenByBaseId = new Map<number, ClassicMenuProductInput[]>();
  for (const p of active) {
    if (p.base_product_id) {
      const arr = childrenByBaseId.get(p.base_product_id) || [];
      arr.push(p);
      childrenByBaseId.set(p.base_product_id, arr);
    }
  }

  for (const p of active) {
    if (usedIds.has(p.id)) continue;
    if (p.base_product_id) continue; // מטופל תחת מוצר הבסיס שלו

    // 1. איחוד סאלוף / לחוח לשורה אחת נקייה (אם המחירים זהים)
    if (p.sku === 'SAL-1' || p.name.trim() === 'סאלוף') {
      const lahoh = active.find(
        (x) => !usedIds.has(x.id) && !x.base_product_id && (x.sku === 'LAH-1' || x.name.trim() === 'לחוח')
      );
      const salPack = (childrenByBaseId.get(p.id) || [])[0];
      const lahPack = lahoh ? (childrenByBaseId.get(lahoh.id) || [])[0] : undefined;

      if (
        lahoh &&
        lahoh.customer_price === p.customer_price &&
        lahoh.preorder_price === p.preorder_price &&
        (!salPack || !lahPack || (salPack.customer_price === lahPack.customer_price && salPack.preorder_price === lahPack.preorder_price))
      ) {
        usedIds.add(p.id);
        usedIds.add(lahoh.id);
        if (salPack) usedIds.add(salPack.id);
        if (lahPack) usedIds.add(lahPack.id);

        const unitTxt = `${fmtNum(p.customer_price)} ₪`;
        const packTxt = salPack ? `${fmtNum(salPack.customer_price)} ₪` : '—';
        const preTxt = salPack
          ? `${fmtNum(p.preorder_price)} / ${fmtNum(salPack.preorder_price)} ₪`
          : `${fmtNum(p.preorder_price)} ₪`;
        rows.push({
          key: 'saluf-lahoh',
          label: salPack ? `סאלוף / לחוח (מארז ${salPack.units_per_pack || 5})` : 'סאלוף / לחוח',
          unitPrice: unitTxt,
          packPrice: packTxt,
          preorderPrice: preTxt,
          whatsappSummary: salPack
            ? `יח' ${fmtNum(p.customer_price)} ₪ (מוקדמת ${fmtNum(p.preorder_price)} ₪) | מארז ${salPack.units_per_pack || 5}: ${fmtNum(salPack.customer_price)} ₪ (מוקדמת ${fmtNum(salPack.preorder_price)} ₪)`
            : `${fmtNum(p.customer_price)} ₪ (מוקדמת ${fmtNum(p.preorder_price)} ₪)`,
        });
        continue;
      }
    }

    // 2. איחוד חילבה 250 ג' / 500 ג' לשורה אחת
    if (p.name.includes('חילבה')) {
      const otherHilbe = active.find(
        (x) => !usedIds.has(x.id) && x.id !== p.id && x.name.includes('חילבה')
      );
      if (otherHilbe) {
        const h250 = p.name.includes('250') ? p : otherHilbe;
        const h500 = p.name.includes('500') ? p : otherHilbe;
        usedIds.add(h250.id);
        usedIds.add(h500.id);
        const dual = `${fmtNum(h250.customer_price)} / ${fmtNum(h500.customer_price)} ₪`;
        const dualPre = `${fmtNum(h250.preorder_price)} / ${fmtNum(h500.preorder_price)} ₪`;
        rows.push({
          key: 'hilbe-dual',
          label: "חילבה 250 / 500 ג'",
          unitPrice: dual,
          packPrice: '—',
          preorderPrice: dualPre,
          whatsappSummary: `250 ג' ${fmtNum(h250.customer_price)} ₪ | 500 ג' ${fmtNum(h500.customer_price)} ₪`,
        });
        continue;
      }
    }

    usedIds.add(p.id);
    const children = (childrenByBaseId.get(p.id) || []).sort(
      (a, b) => (b.units_per_pack || 1) - (a.units_per_pack || 1)
    );
    const primaryPack = children[0];
    for (const ch of children) usedIds.add(ch.id);

    const isPackOnly = (p.sale_format === 'pack' || p.sale_format === 'tray') && (p.units_per_pack || 1) > 1 && !primaryPack;

    if (isPackOnly) {
      const packTxt = `${fmtNum(p.customer_price)} ₪`;
      const preTxt = `${fmtNum(p.preorder_price)} ₪`;
      rows.push({
        key: `prod-${p.id}`,
        label: p.name,
        unitPrice: '—',
        packPrice: packTxt,
        preorderPrice: preTxt,
        whatsappSummary:
          p.preorder_price < p.customer_price
            ? `${packTxt} (מוקדמת ${preTxt})`
            : packTxt,
      });
    } else if (primaryPack) {
      const packKind = primaryPack.sale_format === 'tray' ? 'מגש' : 'מארז';
      const unitTxt = `${fmtNum(p.customer_price)} ₪`;
      const packTxt = `${fmtNum(primaryPack.customer_price)} ₪`;
      const preTxt = `${fmtNum(p.preorder_price)} / ${fmtNum(primaryPack.preorder_price)} ₪`;
      rows.push({
        key: `prod-${p.id}`,
        label: `${decorateProductMenuLabel(p.name)} (${packKind} ${primaryPack.units_per_pack || 3})`,
        unitPrice: unitTxt,
        packPrice: packTxt,
        preorderPrice: preTxt,
        whatsappSummary: `יח' ${fmtNum(p.customer_price)} ₪ (מוקדמת ${fmtNum(p.preorder_price)} ₪) | ${packKind} ${primaryPack.units_per_pack || 3}: ${fmtNum(primaryPack.customer_price)} ₪ (מוקדמת ${fmtNum(primaryPack.preorder_price)} ₪)`,
      });
    } else {
      const unitTxt = `${fmtNum(p.customer_price)} ₪`;
      const preTxt = `${fmtNum(p.preorder_price)} ₪`;
      rows.push({
        key: `prod-${p.id}`,
        label: decorateProductMenuLabel(p.name),
        unitPrice: unitTxt,
        packPrice: '—',
        preorderPrice: preTxt,
        whatsappSummary:
          p.preorder_price < p.customer_price
            ? `${unitTxt} (מוקדמת ${preTxt})`
            : unitTxt,
      });
    }
  }

  return rows;
}

/**
 * פורמט טקסט מעוצב ונקי לשליחה בוואטסאפ.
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
    lines.push(`• *${r.label}*: ${r.whatsappSummary}`);
  }

  lines.push('━━━━━━━━━━━━━━━━━━');
  lines.push('מחירי הזמנה מוקדמת תקפים עד יום חמישי 23:59 (שעון ישראל).');
  if (opts?.menuUrl) {
    lines.push('');
    lines.push('להזמנה מהירה אונליין:');
    lines.push(opts.menuUrl);
  }
  return lines.join('\n');
}
