import { createClient, type AuthChangeEvent, type Session, type SupabaseClient } from '@supabase/supabase-js';
import {
  DEFAULT_SUPABASE_ANON_KEY,
  DEFAULT_SUPABASE_URL,
  getSavedCloudConfig,
} from './cloudConfig';

/**
 * כתובת המנהל הראשי (super_admin).
 * חשוב: אימייל זה אינו מהווה הרשאה בפני עצמו!
 * אכיפת ההרשאות מתבצעת אך ורק לפי claim צד-שרת חתום ב-JWT: app_metadata.role.
 */
export const PRIMARY_ADMIN_EMAIL = 'eliav.ye@gmail.com';

export type SupabaseAdminRole = 'super_admin' | 'business_admin';

const SUPABASE_AUTH_STORAGE_KEY = 'fsm_supabase_auth_v1';
const REFRESH_MARGIN_MS = 60_000;

let cachedClient: SupabaseClient | null = null;
let cachedSignature = '';

type AuthSessionInvalidReason = '401' | '403';
type AuthSessionInvalidHandler = (reason: AuthSessionInvalidReason) => void;
let authSessionInvalidHandler: AuthSessionInvalidHandler | null = null;

export function registerAuthSessionInvalidHandler(
  handler: AuthSessionInvalidHandler | null
): void {
  authSessionInvalidHandler = handler;
}

export function notifyAuthSessionInvalid(reason: AuthSessionInvalidReason): void {
  if (authSessionInvalidHandler) {
    try {
      authSessionInvalidHandler(reason);
    } catch {
      // ignore
    }
  }
}

function getAuthSupabaseCredentials(): { url: string; key: string } {
  const cfg = getSavedCloudConfig();
  const url = (cfg.supabaseUrl || '').trim() || DEFAULT_SUPABASE_URL;
  const key = (cfg.supabaseAnonKey || '').trim() || DEFAULT_SUPABASE_ANON_KEY;
  return { url: url.replace(/\/$/, ''), key };
}

/**
 * מחזיר מופע יחיד (singleton) של Supabase Client המשתמש ב-anon/publishable key בלבד.
 * משמש הן ל-Auth והן ל-Realtime (ביטול יצירת לקוח שני ללא אימות).
 */
export function getSupabaseAuthClient(): SupabaseClient {
  const { url, key } = getAuthSupabaseCredentials();
  const signature = `${url}|${key}`;
  if (cachedClient && cachedSignature === signature) {
    return cachedClient;
  }
  cachedClient = createClient(url, key, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      storageKey: SUPABASE_AUTH_STORAGE_KEY,
    },
  });
  cachedSignature = signature;
  return cachedClient;
}

/**
 * מחלץ את תפקיד המנהל המאומת מה-JWT (app_metadata.role בלבד — לעולם לא user_metadata!).
 * - 'super_admin' -> 'super_admin'
 * - 'business_admin' -> 'business_admin'
 * - חריג מעבר זמני T1 (מוגבל אך ורק ל-eliav.ye@gmail.com עם app_metadata.role === 'admin' כדי למנוע נעילה לפני T3):
 *   אינו מאפשר לאף אימייל אחר או ל-business_admin לקבל super_admin!
 */
export function getSupabaseSessionRole(session: Session | null): SupabaseAdminRole | null {
  if (!session?.user || !session.access_token) return null;
  const appMeta = session.user.app_metadata as Record<string, unknown> | undefined;
  const rawRole = typeof appMeta?.role === 'string' ? appMeta.role.trim() : '';

  if (rawRole === 'super_admin') return 'super_admin';
  if (rawRole === 'business_admin') return 'business_admin';

  // חריג מעבר T1 זמני ובלעדי ל-eliav.ye@gmail.com בלבד (יוסר בשלב T5 לאחר אימות JWT חדש)
  if (
    rawRole === 'admin' &&
    String(session.user.email || '').trim().toLowerCase() === PRIMARY_ADMIN_EMAIL
  ) {
    return 'super_admin';
  }

  return null;
}

/**
 * בודק האם לסשן ה-Supabase יש הרשאת מנהל מאומתת בצד השרת (super_admin או business_admin).
 */
export function isSupabaseSessionAdmin(session: Session | null): boolean {
  return getSupabaseSessionRole(session) !== null;
}

/**
 * מעדכן את טוקן האימות של ערוץ ה-Realtime של הלקוח היחיד.
 */
export function syncRealtimeAuthToken(accessToken: string | null): void {
  try {
    const client = getSupabaseAuthClient();
    client.realtime.setAuth(accessToken || '');
  } catch {
    // ignore
  }
}

/**
 * מנתק מיידית את כל ערוצי ה-Realtime ומנקה את טוקן ה-Realtime (ב-Logout, החלפת משתמש או 401/403).
 */
export async function disconnectAllRealtimeChannels(): Promise<void> {
  try {
    const client = getSupabaseAuthClient();
    await client.removeAllChannels();
    client.realtime.setAuth('');
  } catch {
    // ignore
  }
}

/**
 * תרגום הודעות שגיאה מ-Supabase Auth לעברית ברורה ללא חשיפת פרטים פנימיים.
 */
export function formatSupabaseAuthError(err: unknown): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err !== null && 'message' in err
        ? String((err as { message?: unknown }).message || '')
        : String(err || '');
  const lower = raw.toLowerCase();

  if (lower.includes('invalid login credentials')) {
    return 'אימייל או סיסמה שגויים';
  }
  if (lower.includes('email not confirmed')) {
    return 'כתובת האימייל עדיין לא אומתה ב-Supabase Auth';
  }
  if (lower.includes('too many requests') || lower.includes('rate limit')) {
    return 'בוצעו יותר מדי ניסיונות התחברות. נסה שוב בעוד מספר דקות';
  }
  if (lower.includes('network') || lower.includes('failed to fetch')) {
    return 'שגיאת תקשורת מול שרת האימות. בדוק חיבור לאינטרנט ונסה שוב';
  }
  if (lower.includes('password should be at least')) {
    return 'הסיסמה החדשה קצרה מדי — יש לבחור סיסמה חזקה של לפחות 10 תווים';
  }
  return raw || 'אירעה שגיאה בהתחברות ל-Supabase Auth';
}

/**
 * התחברות מנהל דרך Supabase Auth (אימייל + סיסמה).
 * מנתק ערוצי Realtime קודמים למניעת זליגת הרשאות ממשתמש קודם,
 * ומאמת app_metadata.role בצד השרת (super_admin / business_admin).
 */
export async function signInAdminWithSupabase(
  email: string,
  password: string
): Promise<{ session: Session; role: SupabaseAdminRole }> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@') || !password) {
    throw new Error('יש להזין כתובת אימייל תקינה וסיסמה');
  }

  await disconnectAllRealtimeChannels();

  const client = getSupabaseAuthClient();
  const { data, error } = await client.auth.signInWithPassword({
    email: cleanEmail,
    password,
  });

  if (error || !data.session) {
    throw new Error(formatSupabaseAuthError(error || 'לא התקבל סשן תקף'));
  }

  const role = getSupabaseSessionRole(data.session);
  if (!role) {
    await disconnectAllRealtimeChannels();
    await client.auth.signOut().catch(() => {});
    throw new Error('חשבון זה אינו מורשה כמנהל מערכת (חסרה הרשאת צד-שרת)');
  }

  syncRealtimeAuthToken(data.session.access_token);
  return { session: data.session, role };
}

/**
 * שחזור סשן קיים לאחר רענון דף (בודק תקינות JWT, מרענן בעת הצורך ומאמת role בצד השרת).
 */
export async function getActiveSupabaseAdminSession(options?: {
  forceRefresh?: boolean;
}): Promise<{ session: Session; role: SupabaseAdminRole } | null> {
  try {
    const client = getSupabaseAuthClient();
    const { data, error } = await client.auth.getSession();
    if (error || !data.session) return null;

    let activeSession: Session | null = data.session;
    const expiresAtMs =
      typeof activeSession.expires_at === 'number' ? activeSession.expires_at * 1000 : null;
    const isNearExpiry = expiresAtMs !== null && expiresAtMs - Date.now() < REFRESH_MARGIN_MS;

    if (options?.forceRefresh || isNearExpiry) {
      const { data: refreshed, error: refreshErr } = await client.auth.refreshSession();
      if (refreshErr || !refreshed.session) {
        return null;
      }
      activeSession = refreshed.session;
    }

    const role = getSupabaseSessionRole(activeSession);
    if (!role) return null;

    syncRealtimeAuthToken(activeSession.access_token);
    return { session: activeSession, role };
  } catch {
    return null;
  }
}

/**
 * מחזיר JWT Access Token תקף עבור מנהל מאומת (כולל רענון יזום לפני פקיעה או forceRefresh ב-401).
 */
export async function getValidAdminAccessToken(options?: {
  forceRefresh?: boolean;
}): Promise<string | null> {
  const active = await getActiveSupabaseAdminSession(options);
  return active?.session.access_token ?? null;
}

/** תאימות לשם הפונקציה הקודם */
export async function getActiveSupabaseAccessToken(): Promise<string | null> {
  return getValidAdminAccessToken();
}

/**
 * התנתקות מסודרת מ-Supabase Auth, ניתוק מיידי של Realtime וניקוי סשן מקומי.
 */
export async function signOutSupabaseAuth(): Promise<void> {
  await disconnectAllRealtimeChannels();
  try {
    const client = getSupabaseAuthClient();
    await client.auth.signOut();
  } catch {
    // ממשיכים לניקוי גם במקרה של שגיאת רשת
  } finally {
    try {
      window.localStorage.removeItem(SUPABASE_AUTH_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
}

/**
 * האזנה לשינויי מצב אימות (רענון טוקן, התנתקות, כניסה מקישור איפוס סיסמה).
 */
export function onSupabaseAuthStateChange(
  callback: (event: AuthChangeEvent, session: Session | null) => void
): () => void {
  const client = getSupabaseAuthClient();
  const { data } = client.auth.onAuthStateChange(callback);
  return () => {
    data.subscription.unsubscribe();
  };
}

/**
 * שליחת קישור איפוס סיסמה מאובטח למנהל דרך Supabase Auth (ללא העברת סיסמאות ישנות).
 */
export async function requestAdminPasswordReset(email: string): Promise<void> {
  const cleanEmail = email.trim().toLowerCase();
  if (!cleanEmail || !cleanEmail.includes('@')) {
    throw new Error('יש להזין כתובת אימייל תקינה');
  }
  const client = getSupabaseAuthClient();
  const redirectTo =
    typeof window !== 'undefined'
      ? `${window.location.origin}${window.location.pathname}`
      : undefined;
  const { error } = await client.auth.resetPasswordForEmail(cleanEmail, {
    redirectTo,
  });
  if (error) {
    throw new Error(formatSupabaseAuthError(error));
  }
}

/**
 * השלמת הגדרת סיסמה חדשה בעת הגעה מקישור הזמנה או איפוס סיסמה של Supabase Auth.
 */
export async function completeAdminPasswordRecovery(
  newPassword: string
): Promise<{ session: Session; role: SupabaseAdminRole }> {
  const clean = newPassword.trim();
  if (clean.length < 10) {
    throw new Error('הסיסמה החדשה חייבת להכיל לפחות 10 תווים');
  }
  const client = getSupabaseAuthClient();
  const { data, error } = await client.auth.updateUser({ password: clean });
  if (error || !data.user) {
    throw new Error(formatSupabaseAuthError(error || 'שגיאה בעדכון הסיסמה'));
  }
  const active = await getActiveSupabaseAdminSession({ forceRefresh: true });
  if (!active) {
    await signOutSupabaseAuth();
    throw new Error('הסיסמה עודכנה, אך לחשבון חסרה הרשאת מנהל בצד השרת');
  }
  return active;
}
