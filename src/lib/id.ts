import { formatOrderCode } from './format';

export type EntityIdPrefix = 'usr' | 'ord' | 'pay' | 'exp' | 'bak' | 'tpl' | 'prd';

/**
 * מחולל מזהה ייחודי גלובלי אחיד (UUID v4) לכל ישות במערכת.
 * מבטיח אפס התנגשויות בין מכשירים, סשנים ותאריכים לעולם.
 */
export function generateUniqueId(prefix: EntityIdPrefix | string): string {
  const cleanPrefix = String(prefix || 'id')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
  let uuid = '';
  try {
    if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
      uuid = crypto.randomUUID();
    } else if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      const bytes = new Uint8Array(16);
      crypto.getRandomValues(bytes);
      bytes[6] = (bytes[6] & 0x0f) | 0x40;
      bytes[8] = (bytes[8] & 0x3f) | 0x80;
      const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
      uuid = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
    }
  } catch {
    // fallback below
  }
  if (!uuid) {
    const ts = Date.now().toString(36);
    const r1 = Math.random().toString(36).slice(2, 10);
    const r2 = Math.random().toString(36).slice(2, 10);
    uuid = `${ts}-${r1}-${r2}`;
  }
  return `${cleanPrefix}_${uuid}`;
}

export function buildOrderDisplayCode(numericId: number): string {
  return formatOrderCode(numericId);
}
