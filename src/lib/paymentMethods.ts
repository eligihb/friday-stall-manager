import type { BusinessSettings, PaymentMethod } from '../types';
import { ORDERS_WHATSAPP_LOCAL_PHONE } from './constants';
import { loadStorefrontConfig } from './storefrontConfig';

export type CorePaymentMethod = 'cash' | 'bit' | 'paybox' | 'transfer';

export const CORE_PAYMENT_METHODS: readonly CorePaymentMethod[] = [
  'cash',
  'bit',
  'paybox',
  'transfer',
] as const;

export interface PaymentMethodMeta {
  key: CorePaymentMethod;
  label: string;
  shortLabel: string;
  description: string;
  isDigital: boolean;
}

export const CORE_PAYMENT_METHOD_OPTIONS: readonly PaymentMethodMeta[] = [
  {
    key: 'cash',
    label: 'מזומן',
    shortLabel: 'מזומן',
    description: 'תשלום במזומן בעת האיסוף בדוכן או במסירה',
    isDigital: false,
  },
  {
    key: 'bit',
    label: 'ביט',
    shortLabel: 'Bit',
    description: 'העברה מהירה באפליקציית Bit למספר הנייד',
    isDigital: true,
  },
  {
    key: 'paybox',
    label: 'פייבוקס',
    shortLabel: 'PayBox',
    description: 'העברה באפליקציית PayBox למספר הנייד',
    isDigital: true,
  },
  {
    key: 'transfer',
    label: 'העברה בנקאית',
    shortLabel: 'העברה',
    description: 'העברה בנקאית ישירה בצירוף אסמכתא',
    isDigital: true,
  },
] as const;

export const ALL_PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  cash: 'מזומן',
  bit: 'ביט',
  paybox: 'פייבוקס',
  transfer: 'העברה בנקאית',
  credit_card: 'אשראי',
  check: 'צ׳ק',
  other: 'אחר',
};

export function isCorePaymentMethod(value: unknown): value is CorePaymentMethod {
  return value === 'cash' || value === 'bit' || value === 'paybox' || value === 'transfer';
}

/**
 * נורמליזציה בטוחה של אמצעי תשלום מערכים באנגלית, עברית או מפתחות היסטוריים.
 */
export function normalizePaymentMethod(
  raw: unknown,
  fallback: PaymentMethod = 'cash'
): PaymentMethod {
  const s = String(raw || '').trim().toLowerCase();
  if (!s) return fallback;
  if (s === 'cash' || s === 'מזומן' || s === 'cash_pickup') return 'cash';
  if (s === 'bit' || s === 'ביט' || s === 'ביט (bit)') return 'bit';
  if (s === 'paybox' || s === 'פייבוקס' || s === 'פייבוקס (paybox)') return 'paybox';
  if (
    s === 'transfer' ||
    s === 'bank_transfer' ||
    s === 'העברה' ||
    s === 'העברה בנקאית'
  ) {
    return 'transfer';
  }
  if (s === 'credit_card' || s === 'אשראי' || s === 'כרטיס אשראי') return 'credit_card';
  if (s === 'check' || s === "צ'ק" || s === 'צ׳ק') return 'check';
  if (s === 'other' || s === 'אחר') return 'other';
  return fallback;
}

export function getPaymentMethodLabel(method: PaymentMethod | string | null | undefined): string {
  const norm = normalizePaymentMethod(method, 'other');
  return ALL_PAYMENT_METHOD_LABELS[norm] || String(method || '');
}

export interface PaymentChannelConfig {
  paymentPhoneRaw: string;
  paymentPhoneDisplay: string;
  paymentPhoneClean: string;
  bitLink: string;
  hasCustomBitLink: boolean;
  payboxLink: string;
  hasCustomPayboxLink: boolean;
  bankTransferDetails: string;
}

function formatLocalPhone(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (digits.length === 10 && digits.startsWith('05')) {
    return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  }
  return raw;
}

/**
 * טוען את פרטי ערוצי התשלום אך ורק מהתצורה הקיימת בקוד וב-localStorage — ללא ניחוש פרטים עסקיים.
 */
export function loadPaymentChannelConfig(
  bizSettings?: BusinessSettings | null
): PaymentChannelConfig {
  const cfg = loadStorefrontConfig();
  const paymentPhoneRaw = (
    cfg.paymentPhone ||
    bizSettings?.order_phone ||
    bizSettings?.admin_whatsapp_phone ||
    ORDERS_WHATSAPP_LOCAL_PHONE
  ).trim();
  const paymentPhoneClean = paymentPhoneRaw.replace(/\D/g, '');
  const customBit = cfg.bitLink.trim();
  const customPaybox = cfg.payboxLink.trim();
  return {
    paymentPhoneRaw,
    paymentPhoneDisplay: formatLocalPhone(paymentPhoneRaw),
    paymentPhoneClean,
    bitLink: customBit || 'https://www.bitpay.co.il/app',
    hasCustomBitLink: Boolean(customBit),
    payboxLink: customPaybox || 'https://payboxapp.page.link',
    hasCustomPayboxLink: Boolean(customPaybox),
    bankTransferDetails: (cfg.bankTransferDetails || '').trim(),
  };
}
