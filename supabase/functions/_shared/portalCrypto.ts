// Shared cryptographic, CORS, magic-bytes, and Supabase Admin client utilities for Edge Functions
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2.49.1';

export const ALLOWED_ORIGINS = [
  'https://eligihb.github.io',
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

export function buildCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('origin') || '';
  const allowOrigin = ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, idempotency-key',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    Vary: 'Origin',
  };
}

export function jsonResponse(req: Request, status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...buildCorsHeaders(req), 'Content-Type': 'application/json; charset=utf-8' },
  });
}

export function getServiceClient(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!url || !serviceKey) throw new Error('Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY');
  return createClient(url, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
}

export async function sha256Hex(input: string | Uint8Array): Promise<string> {
  const data = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function generateRandomToken256(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64UrlEncode(input: Uint8Array | string): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64UrlDecode(str: string): Uint8Array {
  const pad = str.length % 4 === 0 ? '' : '='.repeat(4 - (str.length % 4));
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + pad;
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function getHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

export interface SignedPortalClaims {
  iss: 'fsm-portal';
  aud: 'customer-portal' | 'order-receipt';
  scope: string[];
  sub: number; // customer_id
  tid?: string; // customer_portal_tokens.id (for customer-portal)
  oid?: number; // order_id (for order-receipt)
  jti: string;
  iat: number;
  exp: number;
}

export async function signScopedToken(claims: SignedPortalClaims): Promise<string> {
  const secret = Deno.env.get('PORTAL_SESSION_SECRET') || '';
  if (secret.length < 32) throw new Error('PORTAL_SESSION_SECRET must be set (>= 32 chars)');
  const header = b64UrlEncode(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const payload = b64UrlEncode(JSON.stringify(claims));
  const key = await getHmacKey(secret);
  const sig = new Uint8Array(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${header}.${payload}`))
  );
  return `${header}.${payload}.${b64UrlEncode(sig)}`;
}

export async function verifyScopedToken(
  token: string,
  expectedAud: 'customer-portal' | 'order-receipt'
): Promise<SignedPortalClaims | null> {
  try {
    const secret = Deno.env.get('PORTAL_SESSION_SECRET') || '';
    if (secret.length < 32) return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const key = await getHmacKey(secret);
    const ok = await crypto.subtle.verify(
      'HMAC',
      key,
      b64UrlDecode(parts[2]),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`)
    );
    if (!ok) return null;
    const claims = JSON.parse(new TextDecoder().decode(b64UrlDecode(parts[1]))) as SignedPortalClaims;
    const now = Math.floor(Date.now() / 1000);
    if (claims.iss !== 'fsm-portal' || claims.aud !== expectedAud || claims.exp <= now) {
      return null;
    }
    return claims;
  } catch {
    return null;
  }
}

/** Verify Admin Supabase JWT + live app_user_roles row (super_admin / business_admin) */
export async function verifyAdminRequest(
  req: Request,
  serviceClient: SupabaseClient
): Promise<{ authUid: string; role: 'super_admin' | 'business_admin' } | null> {
  const authHeader = req.headers.get('authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const jwt = authHeader.slice(7).trim();
  if (!jwt) return null;

  const { data, error } = await serviceClient.auth.getUser(jwt);
  if (error || !data.user) return null;

  const jwtRole = String((data.user.app_metadata as Record<string, unknown> | undefined)?.role || '');
  const { data: roleRow } = await serviceClient
    .from('app_user_roles')
    .select('app_role, is_active')
    .eq('auth_uid', data.user.id)
    .eq('is_active', true)
    .maybeSingle();

  if (!roleRow) return null;
  const dbRole = String(roleRow.app_role || '');
  const isT1Eliav =
    dbRole === 'super_admin' &&
    jwtRole === 'admin' &&
    String(data.user.email || '').toLowerCase() === 'eliav.ye@gmail.com';

  if (
    (dbRole === 'super_admin' || dbRole === 'business_admin') &&
    (dbRole === jwtRole || isT1Eliav)
  ) {
    return { authUid: data.user.id, role: dbRole };
  }
  return null;
}

/** Validate real image Magic Bytes (JPEG / PNG / WebP only) */
export function detectImageMimeFromMagicBytes(
  bytes: Uint8Array
): { mime: 'image/jpeg' | 'image/png' | 'image/webp'; ext: 'jpg' | 'png' | 'webp' } | null {
  if (bytes.length < 12) return null;
  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { mime: 'image/jpeg', ext: 'jpg' };
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mime: 'image/png', ext: 'png' };
  }
  // WebP: RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return { mime: 'image/webp', ext: 'webp' };
  }
  return null;
}
