import type { OrderPriceTier } from '../types';

/**
 * מקור אמת יחיד למחירי מוצרים בכל המסכים.
 * סדר עדיפויות: מחיר ידני לשורה (בהזמנה בלבד) → מחיר מותאם ללקוח → מחיר המחירון לפי רמת מחיר.
 */
export interface PriceSource {
  cost_price?: number;
  supplier_price?: number;
  preorder_price?: number;
  customer_price?: number;
  subsidized_price?: number;
}

function num(v: unknown): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isNaN(n) ? undefined : n;
}

/** מחיר מחירון (לפני מחיר ידני לשורה) */
export function resolveListPrice(
  product: PriceSource,
  tier: OrderPriceTier,
  customPrices?: Record<number, number> | null,
  productId?: number
): number {
  if (tier === 'charity') return 0;
  const override = productId !== undefined ? num(customPrices?.[productId]) : undefined;
  if (override !== undefined && override >= 0) return override;
  return Number(product[tier]) || 0;
}

/** מחיר יחידה סופי לשורת הזמנה — כולל דריסה ידנית לשורה (נשמרת על פריט ההזמנה בלבד) */
export function resolveUnitPrice(
  product: PriceSource,
  tier: OrderPriceTier,
  customPrices?: Record<number, number> | null,
  productId?: number,
  lineOverride?: number | null
): number {
  const o = num(lineOverride);
  if (tier !== 'charity' && o !== undefined && o >= 0) return Math.round(o * 100) / 100;
  return resolveListPrice(product, tier, customPrices, productId);
}

/** רמת מחיר לפי סוג הזמנה */
export function tierForOrder(
  orderType: string,
  priceTier?: string | null
): OrderPriceTier {
  if (orderType === 'charity') return 'charity';
  if (orderType === 'supplier') return 'supplier_price';
  return priceTier === 'customer_price' ? 'customer_price' : 'preorder_price';
}

/**
 * חישוב כפול מתוך המחירון המרכזי:
 * 1) סה"כ לפי מחיר עלות (החיוב בפועל למשלם מסובסד / עלות סחורה)
 * 2) סה"כ לפי מחיר הזמנה מוקדמת (כמה לקוח רגיל היה משלם על אותה תכולה)
 */
export function computeOrderCostAndPreorder(
  items: Array<{
    product_id: number;
    product_name?: string;
    quantity: number;
    cost_price_snapshot?: number;
    list_price_snapshot?: number;
    unit_price_snapshot?: number;
  }>,
  products: Array<{
    id: number;
    name?: string;
    cost_price: number;
    preorder_price: number;
    customer_price?: number;
  }>
): { costTotal: number; preorderTotal: number } {
  const byId = new Map(products.map((p) => [p.id, p]));
  let cost = 0;
  let preorder = 0;
  for (const it of items || []) {
    const qty = Number(it.quantity) || 0;
    if (qty <= 0) continue;
    const p =
      byId.get(it.product_id) ||
      (it.product_name
        ? products.find((pr) => (pr.name || '').trim() === it.product_name!.trim())
        : undefined);
    const unitCost =
      p && Number(p.cost_price) > 0
        ? Number(p.cost_price)
        : Number(it.cost_price_snapshot) || 0;
    const unitPreorder =
      p && Number(p.preorder_price) > 0
        ? Number(p.preorder_price)
        : p && Number(p.customer_price) > 0
        ? Number(p.customer_price)
        : Number(it.list_price_snapshot) || Number(it.unit_price_snapshot) || 0;
    cost += unitCost * qty;
    preorder += unitPreorder * qty;
  }
  return {
    costTotal: Math.round(cost * 100) / 100,
    preorderTotal: Math.round(preorder * 100) / 100,
  };
}
