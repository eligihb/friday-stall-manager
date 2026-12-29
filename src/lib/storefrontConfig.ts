import { scheduleCloudPush } from './supabaseSync';
import type { SaleFormat } from '../types';

export type CustomerPriceMode = 'auto' | 'preorder' | 'stall';
export type CatalogPricingMode = 'standard_unit' | 'packs';

export const SALE_FORMAT_LABELS: Record<SaleFormat, string> = {
  unit: 'יחידה',
  pack: 'מארז',
  tray: 'מגש',
};

/** תצורת "מגש" קיימת רק עבור ג'חנון */
export function isTrayAllowedForProduct(
  productName: string,
  baseProductName?: string | null
): boolean {
  const combined = `${productName || ''} ${baseProductName || ''}`.trim();
  return combined.includes("ג'חנון") || combined.includes('גחנון');
}

export const DEFAULT_ADMIN_NAME = 'אליאב מנהל';
import { ORDERS_WHATSAPP_LOCAL_PHONE } from './constants';

export const DEFAULT_ADMIN_WHATSAPP = ORDERS_WHATSAPP_LOCAL_PHONE;

export const DEFAULT_MENU_SHARE_TEMPLATE = `*{שם_עסק}*
תפריט יום שישי — מאפים תימניים מהטאבון.
מחירי מכירה מוקדמת תקפים להזמנות עד יום חמישי בשעה 24:00.

לתפריט והזמנה:
{קישור}`;

export const DEFAULT_ELIYAH_HANDOFF_TEMPLATE = `לקוחות יקרים, שלום רב 🙏

ברצוני לעדכן כי החל מהיום דוכן שישי עובר לניהול חדש ויופעל על ידי אליה.

אשמח אם תעדכנו את המספר הנוכחי לשמי הפרטי בלבד או תמחקו אותו מאנשי הקשר.

חדש! הזמנות בקלות ובנוחות דרך הקישור 🎉

מהיום תוכלו להזמין בכמה לחיצות בלבד, לחסוך זמן וליהנות ממבצעים שווים!

פשוט נכנסים לקישור, מקלידים את השם המלא, בוחרים את המוצרים הרצויים וההזמנה תחכה לכם מוכנה לאיסוף.

מומלץ לשמור את הקישור להזמנות הבאות.

👇 להזמנה לחצו כאן:
[קישור להזמנות]

לשאלות ובירורים ניתן לפנות לאליה:
📞 054-336-2775

תודה רבה על האמון והנאמנות לאורך הדרך.
שבת שלום ומבורך לכולם ❤️`;

export const DEFAULT_CUSTOMER_ORDER_TEMPLATE = `🫓 *{שם_עסק} — הזמנה חדשה לאישור (#{מספר})*
👤 שם: *{שם}*
📱 טלפון: {טלפון}
📅 {תאריך}
━━━━━━━━━━━━━━━━
{פריטים}
━━━━━━━━━━━━━━━━
💳 *סה״כ לתשלום: {סהכ}*
{הערות}
⏳ סטטוס: ממתין לאישור מוכר

🔗 לצפייה בהזמנה, תשלום או עדכון/ביטול (עד יום שישי ב-06:00):
{קישור_לקוח}`;

export const DEFAULT_PAYMENT_PHONE = '';

export interface StorefrontConfig {
  customerPriceMode: CustomerPriceMode;
  catalogPricingMode: CatalogPricingMode;
  hiddenProductIds: Record<number, boolean>;
  menuShareTemplate: string;
  eliyahHandoffTemplate: string;
  customerOrderTemplate: string;
  paymentPhone: string;
  bitLink: string;
  payboxLink: string;
  /** פרטי העברה בנקאית אופציונליים — מוגדרים ע"י המנהל (לא מנוחשים בקוד) */
  bankTransferDetails?: string;
}

const CONFIG_KEY = 'fsm_storefront_config_v1';

export function loadStorefrontConfig(): StorefrontConfig {
  try {
    const raw = localStorage.getItem(CONFIG_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StorefrontConfig>;
      let shareTpl = parsed.menuShareTemplate || DEFAULT_MENU_SHARE_TEMPLATE;
      // שדרוג אוטומטי מהתבנית הישנה שכללה רשימת מחירים ארוכה ({פריטים}) להודעה קצרה ומזמינה
      if (shareTpl.includes('{פריטים}') && shareTpl.includes('להזמנה מהירה אונליין')) {
        shareTpl = DEFAULT_MENU_SHARE_TEMPLATE;
      }
      const normalizeCutoffPhrase = (txt: string) =>
        txt
          .replace(/א[׳']?\s*(?:עד|[–-])\s*ו[׳']?(?:\s*(?:עד)?\s*06:00)?/g, 'מחירי מכירה מוקדמת תקפים להזמנות עד יום חמישי בשעה 24:00')
          .replace(/ניתן להזמין עד ליום חמישי בשעה 24:00/g, 'מחירי מכירה מוקדמת תקפים להזמנות עד יום חמישי בשעה 24:00');
      shareTpl = normalizeCutoffPhrase(shareTpl);
      const orderTpl = normalizeCutoffPhrase(
        (parsed.customerOrderTemplate || DEFAULT_CUSTOMER_ORDER_TEMPLATE)
          .replace(/ממתין לאישור מנהל/g, 'ממתין לאישור מוכר')
          .replace(/\n*✅\s*\*?אישור מיידי להזמנה:?\*?\s*\n\{קישור_אישור\}/g, '')
          .replace(/\n*👁️\s*\*?צפייה ועריכה ביישומון:?\*?\s*\n\{קישור_צפייה\}/g, '')
          .replace(/\n*\{קישור_אישור\}\n*/g, '\n')
          .replace(/\n*\{קישור_צפייה\}\n*/g, '\n')
          .trim()
      );
      return {
        customerPriceMode: parsed.customerPriceMode || 'auto',
        catalogPricingMode: parsed.catalogPricingMode === 'packs' ? 'packs' : 'standard_unit',
        hiddenProductIds: parsed.hiddenProductIds || {},
        menuShareTemplate: shareTpl,
        eliyahHandoffTemplate:
          typeof parsed.eliyahHandoffTemplate === 'string' && parsed.eliyahHandoffTemplate.trim()
            ? parsed.eliyahHandoffTemplate
            : DEFAULT_ELIYAH_HANDOFF_TEMPLATE,
        customerOrderTemplate: orderTpl,
        paymentPhone: typeof parsed.paymentPhone === 'string' ? parsed.paymentPhone.trim() : '',
        bitLink: parsed.bitLink || '',
        payboxLink: parsed.payboxLink || '',
        bankTransferDetails: typeof parsed.bankTransferDetails === 'string' ? parsed.bankTransferDetails : '',
      };
    }
  } catch {
    // ignore
  }
  return {
    customerPriceMode: 'auto',
    catalogPricingMode: 'standard_unit',
    hiddenProductIds: {},
    menuShareTemplate: DEFAULT_MENU_SHARE_TEMPLATE,
    eliyahHandoffTemplate: DEFAULT_ELIYAH_HANDOFF_TEMPLATE,
    customerOrderTemplate: DEFAULT_CUSTOMER_ORDER_TEMPLATE,
    paymentPhone: DEFAULT_PAYMENT_PHONE,
    bitLink: '',
    payboxLink: '',
  };
}

export function saveStorefrontConfig(cfg: StorefrontConfig): void {
  try {
    localStorage.setItem(CONFIG_KEY, JSON.stringify(cfg));
    scheduleCloudPush();
  } catch {
    // ignore
  }
}

export function isProductVisibleToCustomers(
  productId: number,
  cfg?: StorefrontConfig
): boolean {
  const c = cfg || loadStorefrontConfig();
  return !c.hiddenProductIds[productId];
}

export function setProductCustomerVisibility(productId: number, visible: boolean): StorefrontConfig {
  const cfg = loadStorefrontConfig();
  const nextHidden = { ...cfg.hiddenProductIds };
  if (visible) delete nextHidden[productId];
  else nextHidden[productId] = true;
  const next: StorefrontConfig = { ...cfg, hiddenProductIds: nextHidden };
  saveStorefrontConfig(next);
  return next;
}

export function isProductActiveForPricingMode(
  p: { is_active: boolean; base_product_id?: number | null; sale_format?: SaleFormat },
  mode?: CatalogPricingMode
): boolean {
  if (!p.is_active) return false;
  const effectiveMode = mode || loadStorefrontConfig().catalogPricingMode;
  if (effectiveMode === 'packs') return true;
  return !p.base_product_id;
}

/**
 * חלון הזמנה מוקדמת אוטומטי: מיום ראשון (00:00) עד יום שישי בשעה 06:00 בבוקר.
 * ניתן לעקיפה מלאה דרך הגדרות המנהל (preorder / stall).
 */
export function isCustomerPreorderActive(
  fridayIso: string,
  mode?: CustomerPriceMode,
  now = new Date()
): boolean {
  const effectiveMode = mode || loadStorefrontConfig().customerPriceMode;
  if (effectiveMode === 'preorder') return true;
  if (effectiveMode === 'stall') return false;

  // במצב אוטומטי: פתוח מיום ראשון 00:00 עד שישי 06:00
  const cleanDate = fridayIso.slice(0, 10);
  const fridayCutoff = new Date(`${cleanDate}T06:00:00`);
  const day = now.getDay(); // 0=ראשון ... 5=שישי, 6=שבת
  if (day === 6) return false; // שבת — עדיין לא נפתח חלון ראשון-שישי
  return now.getTime() < fridayCutoff.getTime();
}
