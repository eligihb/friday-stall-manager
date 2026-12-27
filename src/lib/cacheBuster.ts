import { APP_VERSION } from './version';
import { ORDERS_WHATSAPP_LOCAL_PHONE } from './constants';

const APP_VERSION_STORAGE_KEY = 'fsm_app_version_v1';

/**
 * מפתחות UI/מטמון זמניים בלבד שמותר לנקות בעליית גרסה.
 * לעולם לא נוגע במפתחות העסק (orders, customers, settings, products, stall_ops, cash_register, storefront_config וכו').
 */
const STALE_UI_KEY_PREFIXES = ['fsm_ui_cache_', 'fsm_temp_', 'fsm_stale_'];

/** דריסה בטוחה של מספר וואטסאפ ישן בלבד בתוך הגדרות מקומיות (ללא שום נגיעה בהזמנות/לקוחות/מחירון) */
function enforceOrdersWhatsappPhoneInLocalCache(): void {
  try {
    const raw = localStorage.getItem('ht_static_db_v1');
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || !parsed.settings) return;
    const curDigits = String(parsed.settings.admin_whatsapp_phone || '').replace(/\D/g, '');
    if (
      !curDigits ||
      curDigits.endsWith('542452100') ||
      curDigits.endsWith('505551000')
    ) {
      parsed.settings.admin_whatsapp_phone = ORDERS_WHATSAPP_LOCAL_PHONE;
      localStorage.setItem('ht_static_db_v1', JSON.stringify(parsed));
    }
  } catch {
    // ignore parse/storage errors
  }
}

export function runSafeCacheCleanup(): void {
  try {
    // תמיד ודא שמספר וואטסאפ ישן בהגדרות המקומיות נדרס למספר של אליה כהן
    enforceOrdersWhatsappPhoneInLocalCache();

    const prevVersion = localStorage.getItem(APP_VERSION_STORAGE_KEY);
    if (prevVersion === APP_VERSION) return;

    // 1. ניקוי Service Workers ישנים (אם נרשמו בעבר) כדי שהקוד החדש ייטען מיד
    if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
      navigator.serviceWorker
        .getRegistrations()
        .then((regs) => {
          for (const reg of regs) {
            void reg.unregister().catch(() => {});
          }
        })
        .catch(() => {});
    }

    // 2. ניקוי מטמון נכסים/קוד ב-Cache Storage (ללא כל נגיעה ב-localStorage העסקי)
    if (typeof window !== 'undefined' && 'caches' in window && window.caches?.keys) {
      window.caches
        .keys()
        .then((keys) => {
          for (const key of keys) {
            void window.caches.delete(key).catch(() => {});
          }
        })
        .catch(() => {});
    }

    // 3. ניקוי מפתחות UI זמניים בלבד (ללא נגיעה בנתוני עסק)
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && STALE_UI_KEY_PREFIXES.some((prefix) => k.startsWith(prefix))) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      localStorage.removeItem(k);
    }

    localStorage.setItem(APP_VERSION_STORAGE_KEY, APP_VERSION);
  } catch {
    // ignore storage errors in restricted browsing modes
  }
}
