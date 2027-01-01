import {
  DEFAULT_SUPABASE_ANON_KEY,
  DEFAULT_SUPABASE_URL,
  getSavedCloudConfig,
} from './cloudConfig';
import { getValidAdminAccessToken } from './supabaseAuth';

const PORTAL_SESSION_STORAGE_KEY = 'fsm_portal_session_v1';
const ORDER_RECEIPT_TOKEN_PREFIX = 'fsm_order_receipt_tok_v1_';

export function saveOrderReceiptToken(orderId: number, token: string): void {
  try {
    if (orderId > 0 && token) {
      window.sessionStorage.setItem(`${ORDER_RECEIPT_TOKEN_PREFIX}${orderId}`, token);
    }
  } catch {
    // ignore
  }
}

export function getOrderReceiptToken(orderId: number): string | null {
  try {
    return orderId > 0 ? window.sessionStorage.getItem(`${ORDER_RECEIPT_TOKEN_PREFIX}${orderId}`) : null;
  } catch {
    return null;
  }
}

function getEdgeBaseUrl(): { baseUrl: string; anonKey: string } {
  const cfg = getSavedCloudConfig();
  const url = ((cfg.supabaseUrl || '').trim() || DEFAULT_SUPABASE_URL).replace(/\/$/, '');
  const anonKey = (cfg.supabaseAnonKey || '').trim() || DEFAULT_SUPABASE_ANON_KEY;
  return { baseUrl: `${url}/functions/v1`, anonKey };
}

export function getStoredPortalSessionToken(): string | null {
  try {
    return window.sessionStorage.getItem(PORTAL_SESSION_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function setStoredPortalSessionToken(token: string | null): void {
  try {
    if (token) {
      window.sessionStorage.setItem(PORTAL_SESSION_STORAGE_KEY, token);
    } else {
      window.sessionStorage.removeItem(PORTAL_SESSION_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
}

/** מנקה מיד את הטוקן מ-URL (#/p/<token> -> #/portal) כדי שלא יישאר בהיסטוריה או בצילומי מסך */
export function scrubPortalTokenFromUrl(): void {
  try {
    if (window.location.hash.startsWith('#/p/')) {
      window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}#/portal`);
    }
  } catch {
    // ignore
  }
}

export interface PublicCatalogResponse {
  products: Array<{
    id: number;
    name: string;
    sale_format?: 'unit' | 'pack' | 'tray';
    base_product_id?: number | null;
    units_per_pack?: number | null;
    preorder_price: number;
    customer_price: number;
    image_url?: string | null;
    sort_order?: number;
    is_active: boolean;
    flavors?: string[];
  }>;
  businessPublic: {
    businessName?: string;
    pickupHours?: string;
    cutoffLabel?: string;
    customerPriceMode?: string;
    catalogPricingMode?: string;
  };
  updatedAt?: string;
}

export async function fetchPublicCatalog(): Promise<PublicCatalogResponse> {
  const { baseUrl, anonKey } = getEdgeBaseUrl();
  const res = await fetch(`${baseUrl}/public-catalog`, {
    method: 'GET',
    headers: { apikey: anonKey },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'שגיאה בטעינת הקטלוג הציבורי');
  return data as PublicCatalogResponse;
}

export async function submitPublicOrder(payload: {
  fridayDate: string;
  customer: { name: string; phone?: string };
  items: Array<{ productId: number; qty: number; flavor?: string }>;
  paymentPreference: 'bit' | 'pay_at_stall';
  notes?: string;
  idempotencyKey?: string;
}): Promise<{
  orderId: number;
  customerId?: number;
  fridayDate: string;
  serverCalculatedTotal: number;
  status: string;
  createdAt: string;
  orderReceiptToken?: string;
  paymentDetails?: {
    paymentPhone?: string;
    bitLink?: string;
    payboxLink?: string;
  };
}> {
  const { baseUrl, anonKey } = getEdgeBaseUrl();
  const idemKey =
    payload.idempotencyKey ||
    (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `ord_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`);

  const res = await fetch(`${baseUrl}/public-create-order`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      'Content-Type': 'application/json',
      'Idempotency-Key': idemKey,
    },
    body: JSON.stringify({
      fridayDate: payload.fridayDate,
      customer: {
        name: payload.customer.name,
        phone: (payload.customer.phone || '').trim(),
      },
      items: payload.items,
      paymentPreference: payload.paymentPreference,
      notes: payload.notes || '',
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'שגיאה בשליחת ההזמנה');
  return data;
}

export async function authenticateCustomerPortal(rawToken: string): Promise<string> {
  scrubPortalTokenFromUrl();
  const { baseUrl, anonKey } = getEdgeBaseUrl();
  const res = await fetch(`${baseUrl}/customer-portal?action=auth`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ token: rawToken }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.sessionToken) {
    setStoredPortalSessionToken(null);
    throw new Error(data.error || 'הקישור האישי אינו תקין או שבוטל');
  }
  setStoredPortalSessionToken(String(data.sessionToken));
  return String(data.sessionToken);
}

export interface CustomerPortalProofMeta {
  id: string;
  order_id: number;
  status: string;
  uploaded_at: string;
}

export async function fetchCustomerPortalData(): Promise<{
  customer: {
    id: number;
    customerNumber?: number;
    name: string;
    phone: string;
    notes?: string;
    balance: number;
  };
  orders: unknown[];
  transactions: unknown[];
  proofs: CustomerPortalProofMeta[];
}> {
  const token = getStoredPortalSessionToken();
  if (!token) throw new Error('נדרשת כניסה דרך הקישור האישי שלך');
  const { baseUrl, anonKey } = getEdgeBaseUrl();
  const res = await fetch(`${baseUrl}/customer-portal?action=data`, {
    method: 'GET',
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${token}`,
    },
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) {
    setStoredPortalSessionToken(null);
  }
  if (!res.ok) throw new Error(data.error || 'שגיאה בטעינת נתוני הפורטל');
  return data;
}

export async function logoutCustomerPortal(): Promise<void> {
  const token = getStoredPortalSessionToken();
  setStoredPortalSessionToken(null);
  if (!token) return;
  try {
    const { baseUrl, anonKey } = getEdgeBaseUrl();
    await fetch(`${baseUrl}/customer-portal?action=logout`, {
      method: 'POST',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${token}`,
      },
    });
  } catch {
    // ignore
  }
}

export async function checkCustomerNameCollisionEdge(
  name: string,
  phone: string
): Promise<{ conflict: boolean }> {
  const token = getStoredPortalSessionToken();
  if (!token) throw new Error('נדרש סשן פורטל מאומת לבדיקת שם');
  const { baseUrl, anonKey } = getEdgeBaseUrl();
  const res = await fetch(`${baseUrl}/customer-portal?action=check-name`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ name, phone }),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) setStoredPortalSessionToken(null);
  if (!res.ok) throw new Error(data.error || 'שגיאה בבדיקת השם');
  return { conflict: Boolean(data.conflict) };
}

export async function updateCustomerProfileEdge(payload: {
  name: string;
  phone: string;
  notes?: string;
}): Promise<{
  ok: boolean;
  customer: { id: number; customerNumber?: number; name: string; phone: string; notes: string };
}> {
  const token = getStoredPortalSessionToken();
  if (!token) throw new Error('נדרש סשן פורטל מאומת לעדכון פרטים');
  const { baseUrl, anonKey } = getEdgeBaseUrl();
  const res = await fetch(`${baseUrl}/customer-portal?action=update-profile`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) setStoredPortalSessionToken(null);
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || 'שגיאה בעדכון פרטי הלקוח');
  }
  return data;
}

export async function markOrderWhatsAppSentEdge(
  orderId: number,
  overrideToken?: string
): Promise<{ ok: boolean; whatsapp_sent_at?: string; order_status?: string }> {
  const token = overrideToken || getStoredPortalSessionToken();
  if (!token) throw new Error('נדרש טוקן מאומת לסימון שליחה בוואטסאפ');
  const { baseUrl, anonKey } = getEdgeBaseUrl();
  const res = await fetch(`${baseUrl}/customer-portal?action=whatsapp-sent`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ orderId }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || 'שגיאה בסימון שליחת ההודעה בוואטסאפ');
  }
  return data;
}

export async function requestOrderCancelEdge(
  orderId: number,
  reason?: string
): Promise<{ ok: boolean; order_status?: string; customer_message?: string }> {
  const token = getStoredPortalSessionToken();
  if (!token) throw new Error('נדרש סשן פורטל מאומת לשליחת בקשת ביטול');
  const { baseUrl, anonKey } = getEdgeBaseUrl();
  const res = await fetch(`${baseUrl}/customer-portal?action=request-cancel`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ orderId, reason: reason || 'בוטלה על ידי הלקוח' }),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) setStoredPortalSessionToken(null);
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || 'לא ניתן לשלוח בקשת ביטול להזמנה זו');
  }
  return data;
}

export async function uploadPaymentProofToEdge(
  orderId: number,
  file: File,
  overrideToken?: string
): Promise<{ proofId: string; orderId: number; status: 'pending_approval'; uploadedAt: string }> {
  const token = overrideToken || getStoredPortalSessionToken();
  if (!token) throw new Error('נדרש טוקן מאומת להעלאת אסמכתא');
  const { baseUrl, anonKey } = getEdgeBaseUrl();
  const form = new FormData();
  form.append('orderId', String(orderId));
  form.append('file', file);

  const res = await fetch(`${baseUrl}/customer-upload-proof`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${token}`,
    },
    body: form,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'שגיאה בהעלאת האסמכתא');
  return data;
}

export async function fetchProofSignedUrl(
  proofId: string,
  asAdmin = false
): Promise<{ signedUrl: string; expiresIn: number }> {
  const token = asAdmin ? await getValidAdminAccessToken() : getStoredPortalSessionToken();
  if (!token) throw new Error('נדרש אימות לצפייה באסמכתא');
  const { baseUrl, anonKey } = getEdgeBaseUrl();
  const res = await fetch(`${baseUrl}/get-proof-signed-url`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ proofId }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'אין הרשאה לצפות באסמכתא');
  return data;
}

export async function manageCustomerPortalToken(payload: {
  action: 'issue' | 'reissue' | 'revoke';
  customerId: number;
  customerUid?: string;
}): Promise<{ ok: boolean; action: string; customerId: number; portalHashPath?: string; tokenPrefix?: string }> {
  const adminToken = await getValidAdminAccessToken();
  if (!adminToken) throw new Error('נדרשת התחברות מנהל מאומתת');
  const { baseUrl, anonKey } = getEdgeBaseUrl();
  const res = await fetch(`${baseUrl}/admin-manage-portal-token`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${adminToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'שגיאה בניהול הקישור האישי');
  return data;
}
