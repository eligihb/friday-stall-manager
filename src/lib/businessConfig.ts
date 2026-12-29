import type { BusinessSettings, Order, PaymentMethod } from '../types';

export const SELLER_WHATSAPP_MISSING_ERROR =
  'לא הוגדר מספר וואטסאפ תקין למוכר בהגדרות העסק';

export const DEFAULT_EARLY_BIRD_CUTOFF_LABEL = 'חמישי 23:59 (שעון ישראל)';

export const DEFAULT_ENABLED_PAYMENT_METHODS: PaymentMethod[] = [
  'cash',
  'bit',
  'paybox',
  'transfer',
  'other',
];

export type VisibleAdminCancelReason =
  | 'customer_changed_mind'
  | 'wrong_order'
  | 'test_order'
  | 'duplicate_order';

export const VISIBLE_ADMIN_CANCEL_REASONS: Array<{
  key: VisibleAdminCancelReason;
  label: string;
}> = [
  { key: 'customer_changed_mind', label: 'לקוח התחרט' },
  { key: 'wrong_order', label: 'הזמנה שגויה' },
  { key: 'test_order', label: 'הזמנה לבדיקה' },
  { key: 'duplicate_order', label: 'הזמנה כפולה' },
];

export const CANCELLATION_REASON_LABELS: Record<string, string> = {
  customer_request: 'בוטלה על ידי הלקוח',
  customer_changed_mind: 'לקוח התחרט',
  wrong_order: 'הזמנה שגויה',
  test_order: 'הזמנה לבדיקה',
  duplicate_order: 'הזמנה כפולה',
  admin_delete: 'מחיקת מנהל',
};

/**
 * ממיר מספר טלפון ישראלי לפורמט 9725XXXXXXXX תקין עבור wa.me.
 * מחזיר null לכל ערך ריק או לא תקין (ללא ניחוש וללא fallback).
 */
export function normalizeIsraeliPhoneTo972(raw?: string | null): string | null {
  const digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return null;
  if (/^9725\d{8}$/.test(digits)) return digits;
  if (/^05\d{8}$/.test(digits)) return `972${digits.slice(1)}`;
  if (/^5\d{8}$/.test(digits)) return `972${digits}`;
  return null;
}

export function format972PhoneDisplay(phone972: string | null): string {
  if (!phone972 || !/^9725\d{8}$/.test(phone972)) return '';
  return `+972-${phone972.slice(3, 5)}-${phone972.slice(5)}`;
}

/**
 * מקור אמת יחיד למספר הוואטסאפ של המוכר לקבלת הזמנות לקוחות (אליה).
 * קורא אך ורק מ-db.settings (seller_whatsapp_phone / admin_whatsapp_phone).
 * לעולם אינו מבצע fallback ל-currentUser.phone, phoneInput, משתמש admin או קבוע קשיח.
 */
export function getSellerWhatsappPhone(
  settings?: Partial<BusinessSettings> | null
): string | null {
  if (!settings) return null;
  const raw = settings.seller_whatsapp_phone || settings.admin_whatsapp_phone || '';
  return normalizeIsraeliPhoneTo972(raw);
}

/**
 * בונה קישור wa.me למוכר אך ורק אם הוגדר מספר תקין ב-db.settings.
 * אחרת מחזיר null (על הממשק לחסום פתיחה ולהציג SELLER_WHATSAPP_MISSING_ERROR).
 */
export function buildSellerOrderWhatsAppUrl(
  settings: Partial<BusinessSettings> | null | undefined,
  message: string
): string | null {
  const phone = getSellerWhatsappPhone(settings);
  if (!phone) return null;
  return `https://wa.me/${phone}?text=${encodeURIComponent(message)}`;
}

export interface ResolvedBusinessConfig {
  businessName: string;
  pickupAddress: string;
  pickupHours: string;
  sellerWhatsapp972: string | null;
  sellerWhatsappDisplay: string;
  earlyBirdCutoffLabel: string;
  enabledPaymentMethods: PaymentMethod[];
  health: {
    hasValidSellerWhatsapp: boolean;
    hasBusinessName: boolean;
    hasPickupAddress: boolean;
    hasPickupHours: boolean;
    isAllCriticalValid: boolean;
  };
}

export function getBusinessConfig(
  settings?: Partial<BusinessSettings> | null
): ResolvedBusinessConfig {
  const businessName = String(settings?.business_name || '').trim();
  const pickupAddress = String(settings?.business_address || '').trim();
  const pickupHours = String(settings?.pickup_hours || '').trim();
  const sellerWhatsapp972 = getSellerWhatsappPhone(settings);
  const sellerWhatsappDisplay = format972PhoneDisplay(sellerWhatsapp972);
  const enabledPaymentMethods =
    Array.isArray(settings?.enabled_payment_methods) && settings.enabled_payment_methods.length > 0
      ? settings.enabled_payment_methods
      : DEFAULT_ENABLED_PAYMENT_METHODS;

  const hasValidSellerWhatsapp = Boolean(sellerWhatsapp972);
  const hasBusinessName = Boolean(businessName);
  const hasPickupAddress = Boolean(pickupAddress);
  const hasPickupHours = Boolean(pickupHours);

  return {
    businessName: businessName || 'דוכן שישי תימני',
    pickupAddress,
    pickupHours,
    sellerWhatsapp972,
    sellerWhatsappDisplay,
    earlyBirdCutoffLabel: DEFAULT_EARLY_BIRD_CUTOFF_LABEL,
    enabledPaymentMethods,
    health: {
      hasValidSellerWhatsapp,
      hasBusinessName,
      hasPickupAddress,
      hasPickupHours,
      isAllCriticalValid: hasValidSellerWhatsapp && hasBusinessName,
    },
  };
}

/**
 * תווית ביטול מדויקת להזמנה מבוטלת הגלויה ללקוח.
 */
export function formatCustomerCancellationLabel(order: Partial<Order>): {
  headline: string;
  detail: string | null;
} {
  const reasonCode = String(order.cancellationReason || '').trim();
  if (reasonCode === 'customer_request' || order.cancelled_by === 'customer') {
    return { headline: 'בוטלה על ידי הלקוח', detail: null };
  }
  if (reasonCode && CANCELLATION_REASON_LABELS[reasonCode]) {
    return { headline: 'בוטלה', detail: CANCELLATION_REASON_LABELS[reasonCode] };
  }
  const legacyText = String(order.cancellation_reason || '').trim();
  if (legacyText) {
    const cleaned = legacyText
      .replace(/בוטלה ע["״']י הלקוחה/g, 'בוטלה על ידי הלקוח')
      .replace(/הלקוחה/g, 'הלקוח');
    if (cleaned.includes('בוטלה על ידי הלקוח')) {
      return { headline: 'בוטלה על ידי הלקוח', detail: null };
    }
    return { headline: 'בוטלה', detail: cleaned };
  }
  return { headline: 'בוטלה', detail: null };
}

/**
 * האם ההזמנה מוסתרת מצפייה כלקוח (מחיקת מנהל / deleted_by_vendor).
 */
export function isOrderHiddenFromCustomer(order: Partial<Order>): boolean {
  if (order.status === 'deleted_by_vendor') return true;
  if (order.cancellationVisibility === 'hidden') return true;
  return false;
}
