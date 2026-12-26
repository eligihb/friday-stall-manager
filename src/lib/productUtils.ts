export interface PackageDetectableProduct {
  isPackage?: boolean;
  isBundle?: boolean;
  category?: string;
  type?: string;
  name?: string;
  items?: unknown[];
  base_product_id?: number | null;
  sale_format?: string;
  units_per_pack?: number;
}

/**
 * בודק בצורה אמינה אם מוצר הוא מארז / מגש / חבילה — ללא תלות בהשוואה מדויקת לשדה קטגוריה.
 */
export function isPackageProduct(product: PackageDetectableProduct): boolean {
  if (!product) return false;
  if (product.isPackage === true || product.isBundle === true) return true;

  const norm = (v?: string) => String(v || '').trim().toLowerCase();
  if (
    norm(product.category).includes('מארז') ||
    norm(product.type).includes('מארז') ||
    norm(product.name).includes('מארז')
  ) {
    return true;
  }

  if (Array.isArray(product.items) && product.items.length > 0) return true;

  if (
    Boolean(product.base_product_id) ||
    product.sale_format === 'pack' ||
    product.sale_format === 'tray' ||
    (Number(product.units_per_pack) || 1) > 1
  ) {
    return true;
  }

  return false;
}

/**
 * כלל הזמנה למאפייה: מוצרים לפי יחידות בלבד (כולל חילבה, סחוג וכו'),
 * למעט חבילת פיתות פלאפל שמוזמנת כחבילה.
 */
export function isFalafelPitaPack(product: { name?: string }): boolean {
  const n = String(product?.name || '').trim();
  return n.includes('פלאפל') || (n.includes('פיתות') && n.includes('חביל'));
}

export function isBakeryOrderProduct(
  product: PackageDetectableProduct & { is_active?: boolean }
): boolean {
  if (!product || product.is_active === false) return false;
  const n = String(product.name || '').trim();
  if (isFalafelPitaPack(product)) return true;
  if (n.includes('חילבה') || n.includes('סחוג')) return true;
  if (product.base_product_id) return false;
  if (product.sale_format === 'pack' || product.sale_format === 'tray') return false;
  if (n.includes('מארז') || n.includes('מגש')) {
    return false;
  }
  return true;
}
