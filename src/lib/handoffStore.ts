import { scheduleCloudPush } from './supabaseSync';

export const HANDOFF_STORAGE_KEY = 'fsm_handoff_v1';

export interface NormalizedPhone {
  /** פורמט מקומי אחיד ללא מקפים, למשל 0543362775 */
  local: string;
  /** פורמט בינלאומי לוואטסאפ, למשל 972543362775 */
  wa: string;
}

export interface HandoffContactRecord {
  phone: string;
  waPhone: string;
  name: string;
  handoffSentAt?: string;
  addedAt: string;
  source: 'manual' | 'import' | 'system';
}

export type HandoffStoreMap = Record<string, HandoffContactRecord>;

/**
 * מנרמל מספר טלפון ישראלי לפורמט מקומי (05XXXXXXXX) ובינלאומי (9725XXXXXXXX).
 * מחזיר null אם המספר לא תקין.
 */
export function normalizeIsraeliPhone(raw: string): NormalizedPhone | null {
  let digits = String(raw || '').replace(/\D/g, '');
  if (!digits) return null;

  // הסרת קידומת 00972
  if (digits.startsWith('00972')) {
    digits = digits.slice(2);
  }

  // 9725XXXXXXXX -> 05XXXXXXXX
  if (digits.startsWith('972')) {
    const rest = digits.slice(3);
    if (rest.length === 9 && rest.startsWith('5')) {
      return { local: `0${rest}`, wa: `972${rest}` };
    }
    if (rest.length === 8 && /^[23489]/.test(rest)) {
      return { local: `0${rest}`, wa: `972${rest}` };
    }
    if (rest.length === 10 && rest.startsWith('05')) {
      return { local: rest, wa: `972${rest.slice(1)}` };
    }
  }

  // 5XXXXXXXX (חסר 0 מוביל) -> 05XXXXXXXX
  if (digits.length === 9 && digits.startsWith('5')) {
    return { local: `0${digits}`, wa: `972${digits}` };
  }

  // 05XXXXXXXX
  if (digits.length === 10 && digits.startsWith('05')) {
    return { local: digits, wa: `972${digits.slice(1)}` };
  }

  // קווי ישראלי 02/03/04/08/09 (9 ספרות)
  if (digits.length === 9 && /^0[23489]/.test(digits)) {
    return { local: digits, wa: `972${digits.slice(1)}` };
  }

  // מספרי 07X (10 ספרות)
  if (digits.length === 10 && digits.startsWith('07')) {
    return { local: digits, wa: `972${digits.slice(1)}` };
  }

  return null;
}

export function formatDisplayPhone(localPhone: string): string {
  const digits = String(localPhone || '').replace(/\D/g, '');
  if (digits.length === 10 && (digits.startsWith('05') || digits.startsWith('07'))) {
    return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
  }
  if (digits.length === 9 && digits.startsWith('0')) {
    return `${digits.slice(0, 2)}-${digits.slice(2, 5)}-${digits.slice(5)}`;
  }
  return localPhone;
}

export interface ParsedBulkLine {
  phone: NormalizedPhone;
  name: string;
}

export interface BulkParseResult {
  valid: ParsedBulkLine[];
  invalidLines: string[];
}

/**
 * מפענח טקסט חופשי של שורות (טלפון בלבד, שם + טלפון, או טלפון + שם)
 * ומסיר כפילויות בתוך ההדבקה לפי מספר טלפון מנורמל.
 */
export function parseBulkHandoffLines(rawText: string): BulkParseResult {
  const lines = String(rawText || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const seen = new Set<string>();
  const valid: ParsedBulkLine[] = [];
  const invalidLines: string[] = [];

  const phoneRegex = /(?:\+?972[-\s.]?|00972[-\s.]?|0)?(?:5\d|[234789])[-\s.]?\d{3}[-\s.]?\d{4}|(?:\+?972[-\s.]?|0)?[23489][-\s.]?\d{3}[-\s.]?\d{4}/;

  for (const line of lines) {
    const match = line.match(phoneRegex);
    if (!match) {
      invalidLines.push(line);
      continue;
    }
    const normalized = normalizeIsraeliPhone(match[0]);
    if (!normalized) {
      invalidLines.push(line);
      continue;
    }
    const cleanedName = line
      .replace(match[0], ' ')
      .replace(/^[\s\-–—,:;|•*]+|[\s\-–—,:;|•*]+$/g, '')
      .replace(/\s{2,}/g, ' ')
      .trim();

    if (seen.has(normalized.local)) {
      // אם יש כבר את המספר אבל הפעם הגיע עם שם, נעדכן את השם
      if (cleanedName) {
        const existing = valid.find((v) => v.phone.local === normalized.local);
        if (existing && !existing.name) {
          existing.name = cleanedName;
        }
      }
      continue;
    }

    seen.add(normalized.local);
    valid.push({ phone: normalized, name: cleanedName });
  }

  return { valid, invalidLines };
}

export function loadHandoffStore(): HandoffStoreMap {
  try {
    const raw = localStorage.getItem(HANDOFF_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, Partial<HandoffContactRecord>>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: HandoffStoreMap = {};
    for (const [key, val] of Object.entries(parsed)) {
      if (!val || typeof val !== 'object') continue;
      const norm = normalizeIsraeliPhone(val.phone || key);
      if (!norm) continue;
      out[norm.local] = {
        phone: norm.local,
        waPhone: val.waPhone || norm.wa,
        name: String(val.name || '').trim(),
        handoffSentAt: typeof val.handoffSentAt === 'string' && val.handoffSentAt ? val.handoffSentAt : undefined,
        addedAt: typeof val.addedAt === 'string' && val.addedAt ? val.addedAt : new Date().toISOString(),
        source: val.source === 'import' || val.source === 'system' ? val.source : 'manual',
      };
    }
    return out;
  } catch {
    return {};
  }
}

export function saveHandoffStore(map: HandoffStoreMap): void {
  try {
    localStorage.setItem(HANDOFF_STORAGE_KEY, JSON.stringify(map));
    scheduleCloudPush();
  } catch {
    // ignore storage quota errors
  }
}

export function upsertHandoffContact(
  rawPhone: string,
  name = '',
  source: 'manual' | 'import' | 'system' = 'manual'
): { ok: boolean; isNew: boolean; record?: HandoffContactRecord } {
  const norm = normalizeIsraeliPhone(rawPhone);
  if (!norm) return { ok: false, isNew: false };
  const store = loadHandoffStore();
  const existing = store[norm.local];
  const cleanName = String(name || '').trim();
  const record: HandoffContactRecord = existing
    ? {
        ...existing,
        name: cleanName || existing.name,
      }
    : {
        phone: norm.local,
        waPhone: norm.wa,
        name: cleanName,
        addedAt: new Date().toISOString(),
        source,
      };
  store[norm.local] = record;
  saveHandoffStore(store);
  return { ok: true, isNew: !existing, record };
}

export function markHandoffSent(rawPhone: string, fallbackName = ''): HandoffContactRecord | null {
  const norm = normalizeIsraeliPhone(rawPhone);
  if (!norm) return null;
  const store = loadHandoffStore();
  const existing = store[norm.local];
  const now = new Date().toISOString();
  const record: HandoffContactRecord = existing
    ? {
        ...existing,
        name: existing.name || String(fallbackName || '').trim(),
        handoffSentAt: now,
      }
    : {
        phone: norm.local,
        waPhone: norm.wa,
        name: String(fallbackName || '').trim(),
        handoffSentAt: now,
        addedAt: now,
        source: 'system',
      };
  store[norm.local] = record;
  saveHandoffStore(store);
  return record;
}

export function clearHandoffSent(rawPhone: string): void {
  const norm = normalizeIsraeliPhone(rawPhone);
  if (!norm) return;
  const store = loadHandoffStore();
  if (!store[norm.local]) return;
  delete store[norm.local].handoffSentAt;
  saveHandoffStore(store);
}

export function renderHandoffMessage(template: string, orderUrl: string): string {
  return String(template || '')
    .replace(/\[קישור להזמנות\]/g, orderUrl)
    .replace(/\{קישור\}/g, orderUrl)
    .trim();
}

export function buildHandoffWhatsAppUrl(waPhone: string, message: string): string {
  const cleanDigits = String(waPhone || '').replace(/\D/g, '');
  return `https://wa.me/${cleanDigits}?text=${encodeURIComponent(message)}`;
}

export function formatHandoffTimestamp(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const dd = String(d.getDate()).padStart(2, '0');
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${dd}/${mm} · ${hh}:${min}`;
}
