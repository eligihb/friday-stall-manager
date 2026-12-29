import type { Product } from '../types';

export type CustomerMenuCategory = 'all' | 'pastries' | 'condiments' | 'packs';

export interface CustomerProductVariant {
  product: Product;
  label: string;
  isPack: boolean;
  isTray?: boolean;
  unitPrice: number;
  unitsPerPack: number;
}

export interface CustomerProductGroup {
  key: string;
  title: string;
  subtitle: string;
  category: Exclude<CustomerMenuCategory, 'all'>;
  hasPackVariant: boolean;
  imageUrl: string;
  variants: CustomerProductVariant[];
}

function encodeSvgDataUri(svg: string): string {
  return `data:image/svg+xml;charset=UTF-8,${encodeURIComponent(svg.replace(/\s+/g, ' ').trim())}`;
}

function buildWarmCardSvg(params: {
  bg1: string;
  bg2: string;
  accent: string;
  emoji: string;
  tag: string;
  shapeSvg: string;
}): string {
  const { bg1, bg2, accent, emoji, tag, shapeSvg } = params;
  return encodeSvgDataUri(`
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 280" width="400" height="280">
      <defs>
        <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="${bg1}"/>
          <stop offset="100%" stop-color="${bg2}"/>
        </linearGradient>
        <radialGradient id="glow" cx="50%" cy="48%" r="48%">
          <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.65"/>
          <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <rect width="400" height="280" fill="url(#g)"/>
      <circle cx="200" cy="135" r="115" fill="url(#glow)"/>
      ${shapeSvg}
      <text x="200" y="150" text-anchor="middle" font-size="64" font-family="Segoe UI Emoji, Apple Color Emoji, sans-serif">${emoji}</text>
      <rect x="128" y="218" width="144" height="32" rx="16" fill="${accent}" fill-opacity="0.92"/>
      <text x="200" y="239" text-anchor="middle" fill="#FFFFFF" font-size="14" font-weight="800" font-family="Heebo, Arial, sans-serif">${tag}</text>
    </svg>
  `);
}

const ARTWORK_MAP: Array<{ match: RegExp; svg: string }> = [
  {
    match: /לחוח/,
    svg: buildWarmCardSvg({
      bg1: '#FFF3DF',
      bg2: '#F6D3A5',
      accent: '#B45309',
      emoji: '🫓',
      tag: 'לחוח תימני אוורירי',
      shapeSvg:
        '<ellipse cx="200" cy="145" rx="96" ry="52" fill="#E8B978" stroke="#C68B3C" stroke-width="4"/><circle cx="165" cy="135" r="5" fill="#C68B3C" opacity="0.5"/><circle cx="195" cy="122" r="4" fill="#C68B3C" opacity="0.5"/><circle cx="232" cy="142" r="5" fill="#C68B3C" opacity="0.5"/><circle cx="210" cy="158" r="4" fill="#C68B3C" opacity="0.5"/>',
    }),
  },
  {
    match: /סאלוף|סלוף/,
    svg: buildWarmCardSvg({
      bg1: '#FDEBD0',
      bg2: '#F0B27A',
      accent: '#A04000',
      emoji: '🫓',
      tag: 'סאלוף טרי מהטאבון',
      shapeSvg:
        '<circle cx="200" cy="142" r="78" fill="#D98B43" stroke="#9E5216" stroke-width="5"/><circle cx="200" cy="142" r="62" fill="#EBB06A" opacity="0.8"/>',
    }),
  },
  {
    match: /קובנה|קובנית/,
    svg: buildWarmCardSvg({
      bg1: '#FEF5E7',
      bg2: '#F5CBA7',
      accent: '#935116',
      emoji: '🥐',
      tag: 'קובנה זהובה ונימוחה',
      shapeSvg:
        '<circle cx="172" cy="135" r="36" fill="#D48B3B" stroke="#8C4D14" stroke-width="3"/><circle cx="228" cy="135" r="36" fill="#DC9646" stroke="#8C4D14" stroke-width="3"/><circle cx="200" cy="158" r="38" fill="#E3A152" stroke="#8C4D14" stroke-width="3"/>',
    }),
  },
  {
    match: /ג'חנון|גחנון/,
    svg: buildWarmCardSvg({
      bg1: '#FDF2E9',
      bg2: '#EDBB99',
      accent: '#873600',
      emoji: '🥖',
      tag: "ג'חנון מסורתי לשבת",
      shapeSvg:
        '<rect x="118" y="112" width="164" height="58" rx="28" fill="#B96A28" stroke="#7A3D10" stroke-width="4"/><line x1="145" y1="126" x2="255" y2="126" stroke="#E5A264" stroke-width="4" stroke-linecap="round"/>',
    }),
  },
  {
    match: /זלביה/,
    svg: buildWarmCardSvg({
      bg1: '#FFF8E1',
      bg2: '#FFD54F',
      accent: '#B45309',
      emoji: '🍩',
      tag: 'זלביה פריכה וחמה',
      shapeSvg:
        '<circle cx="200" cy="140" r="68" fill="#E09128" stroke="#9C560A" stroke-width="5"/><circle cx="200" cy="140" r="24" fill="#FFF3C4"/>',
    }),
  },
  {
    match: /חילבה/,
    svg: buildWarmCardSvg({
      bg1: '#FEFCE8',
      bg2: '#FDE047',
      accent: '#854D0E',
      emoji: '🍯',
      tag: 'חילבה תימנית מוקצפת',
      shapeSvg:
        '<ellipse cx="200" cy="162" rx="76" ry="38" fill="#FEF08A" stroke="#CA8A04" stroke-width="4"/><ellipse cx="200" cy="146" rx="64" ry="26" fill="#FDE047"/>',
    }),
  },
  {
    match: /סחוג/,
    svg: buildWarmCardSvg({
      bg1: '#ECFDF5',
      bg2: '#86EFAC',
      accent: '#166534',
      emoji: '🌶️',
      tag: 'סחוג ביתי חריף ורענן',
      shapeSvg:
        '<ellipse cx="200" cy="160" rx="74" ry="36" fill="#22C55E" stroke="#15803D" stroke-width="4"/><ellipse cx="200" cy="146" rx="60" ry="24" fill="#4ADE80"/>',
    }),
  },
  {
    match: /זעתר/,
    svg: buildWarmCardSvg({
      bg1: '#F0FDF4',
      bg2: '#BBF7D0',
      accent: '#15803D',
      emoji: '🌿',
      tag: 'פיתה זעתר ושמן זית',
      shapeSvg:
        '<circle cx="200" cy="142" r="72" fill="#D9A05B" stroke="#855823" stroke-width="4"/><circle cx="200" cy="142" r="52" fill="#4D7C0F" opacity="0.65"/>',
    }),
  },
  {
    match: /פרנה|לאפה|פיתה/,
    svg: buildWarmCardSvg({
      bg1: '#FFF7ED',
      bg2: '#FED7AA',
      accent: '#C2410C',
      emoji: '🥙',
      tag: 'מאפה טרי לשבת',
      shapeSvg:
        '<ellipse cx="200" cy="144" rx="88" ry="52" fill="#E6A964" stroke="#A66524" stroke-width="4"/>',
    }),
  },
];

const FALLBACK_ARTWORK = buildWarmCardSvg({
  bg1: '#FFF7ED',
  bg2: '#FDE6C4',
  accent: '#C85A17',
  emoji: '🧺',
  tag: 'תוצרת הדוכן התימני',
  shapeSvg: '<circle cx="200" cy="140" r="74" fill="#F4C58A" stroke="#C85A17" stroke-width="4"/>',
});

export function resolveProductImage(product: Pick<Product, 'name' | 'image_url'>): string {
  const raw = String(product.image_url || '').trim();
  if (raw && (raw.startsWith('data:') || raw.startsWith('http://') || raw.startsWith('https://') || raw.startsWith('/'))) {
    return raw;
  }
  const nm = String(product.name || '');
  const matched = ARTWORK_MAP.find((item) => item.match.test(nm));
  return matched ? matched.svg : FALLBACK_ARTWORK;
}

function classifyProductCategory(name: string, isPackOnly: boolean): Exclude<CustomerMenuCategory, 'all'> {
  if (/חילבה|סחוג/.test(name)) return 'condiments';
  if (isPackOnly || /מארז/.test(name)) return 'packs';
  return 'pastries';
}

function deriveVariantLabel(product: Product, isPack: boolean, baseName?: string): string {
  const nm = String(product.name || '').trim();
  if (/250\s*ג/.test(nm)) return "250 ג'";
  if (/500\s*ג/.test(nm)) return "500 ג'";
  const isTray = product.sale_format === 'tray' || /מגש/.test(nm);
  if (isTray) {
    const upp = Math.max(1, Number(product.units_per_pack) || 1);
    if (upp > 1) return `מגש ${upp} יח'`;
    const m = nm.match(/מגש\s*(\d+)/);
    if (m) return `מגש ${m[1]} יח'`;
    return 'מגש';
  }
  if (isPack) {
    const upp = Math.max(1, Number(product.units_per_pack) || 1);
    if (upp > 1) return `מארז ${upp} יח'`;
    const m = nm.match(/מארז\s*(\d+)/);
    if (m) return `מארז ${m[1]} יח'`;
    return 'מארז';
  }
  if (baseName && nm !== baseName) {
    const stripped = nm.replace(baseName, '').replace(/^[\s\-–—]+/, '').trim();
    if (stripped) return stripped;
  }
  return 'יחידה';
}

/**
 * מקבץ את מוצרי התפריט לכרטיסים חכמים עם בורר וריאנטים (בודד / מארז, חילבה 250/500 ג')
 * תוך שמירה על ה-product_id האמיתי של כל וריאנט בסל ובהזמנה.
 */
export function groupCustomerCatalogProducts(products: Product[]): CustomerProductGroup[] {
  const byId = new Map<number, Product>(products.map((p) => [p.id, p]));
  const consumed = new Set<number>();
  const groups: CustomerProductGroup[] = [];

  // 1. איסוף כל המארזים שמקושרים ל-base_product_id
  const packsByBaseId = new Map<number, Product[]>();
  for (const p of products) {
    if (p.base_product_id && byId.has(p.base_product_id) && p.base_product_id !== p.id) {
      const list = packsByBaseId.get(p.base_product_id) || [];
      list.push(p);
      packsByBaseId.set(p.base_product_id, list);
    }
  }

  // 2. איסוף קבוצת חילבה (250 ג' + 500 ג')
  const hilbeProducts = products.filter((p) => /חילבה/.test(p.name));

  for (const p of products) {
    if (consumed.has(p.id)) continue;

    // אם זה מארז שמקושר למוצר בסיס פעיל — ידולג ויוצמד למוצר הבסיס
    if (p.base_product_id && byId.has(p.base_product_id) && p.base_product_id !== p.id) {
      continue;
    }

    // קיבוץ חילבה 250 / 500 ג' לכרטיס אחד
    if (/חילבה/.test(p.name) && hilbeProducts.length > 1) {
      for (const hp of hilbeProducts) consumed.add(hp.id);
      const variants: CustomerProductVariant[] = hilbeProducts.map((hp) => ({
        product: hp,
        label: deriveVariantLabel(hp, false, 'חילבה'),
        isPack: false,
        unitPrice: Number(hp.preorder_price || hp.customer_price || 0),
        unitsPerPack: 1,
      }));
      groups.push({
        key: 'group_hilbe',
        title: 'חילבה תימנית',
        subtitle: 'מוקצפת וטרייה · בחר גודל קופסה',
        category: 'condiments',
        hasPackVariant: false,
        imageUrl: resolveProductImage(hilbeProducts[0]),
        variants,
      });
      continue;
    }

    // מוצר בסיס + כל המארזים שלו
    consumed.add(p.id);
    const linkedPacks = (packsByBaseId.get(p.id) || []).filter((pk) => !consumed.has(pk.id));
    for (const pk of linkedPacks) consumed.add(pk.id);

    const isBaseTray = p.sale_format === 'tray' || /מגש/.test(p.name);
    const isBasePack = p.sale_format === 'pack' || (!isBaseTray && (Number(p.units_per_pack) || 1) > 1);
    const variants: CustomerProductVariant[] = [
      {
        product: p,
        label: linkedPacks.length > 0 ? 'יחידה' : deriveVariantLabel(p, isBasePack),
        isPack: isBasePack,
        isTray: isBaseTray,
        unitPrice: Number(p.preorder_price || p.customer_price || 0),
        unitsPerPack: Math.max(1, Number(p.units_per_pack) || 1),
      },
      ...linkedPacks.map((pk) => {
        const pkTray = pk.sale_format === 'tray' || /מגש/.test(pk.name);
        return {
          product: pk,
          label: deriveVariantLabel(pk, !pkTray, p.name),
          isPack: !pkTray,
          isTray: pkTray,
          unitPrice: Number(pk.preorder_price || pk.customer_price || 0),
          unitsPerPack: Math.max(1, Number(pk.units_per_pack) || 1),
        };
      }),
    ];

    const hasPackVariant = variants.some((v) => v.isPack || v.isTray);
    const hasTrayVariant = variants.some((v) => v.isTray);
    groups.push({
      key: `prod_${p.id}`,
      title: p.name,
      subtitle:
        hasTrayVariant
          ? 'זמין ביחידה או במגש'
          : linkedPacks.length > 0
          ? 'זמין ביחידה או במארז'
          : isBasePack
          ? `מארז מוכן (${Math.max(1, Number(p.units_per_pack) || 1)} יח')`
          : 'טרי ומוכן לכבוד שבת',
      category: classifyProductCategory(p.name, isBasePack && linkedPacks.length === 0),
      hasPackVariant,
      imageUrl: resolveProductImage(p),
      variants,
    });
  }

  return groups;
}
