import {
  buildCorsHeaders,
  generateRandomToken256,
  getServiceClient,
  jsonResponse,
  sha256Hex,
  verifyAdminRequest,
} from '../_shared/portalCrypto.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: buildCorsHeaders(req) });
  }
  if (req.method !== 'POST') {
    return jsonResponse(req, 405, { error: 'Method not allowed' });
  }

  try {
    const supabase = getServiceClient();
    const admin = await verifyAdminRequest(req, supabase);
    if (!admin) {
      return jsonResponse(req, 403, { error: 'נדרשת הרשאת מנהל מאומתת' });
    }

    const body = (await req.json()) as {
      action?: 'issue' | 'reissue' | 'revoke';
      customerId?: number;
      customerUid?: string;
    };

    const action = body.action;
    const customerId = Number(body.customerId || 0);
    if (!['issue', 'reissue', 'revoke'].includes(String(action)) || !Number.isInteger(customerId) || customerId <= 0) {
      return jsonResponse(req, 400, { error: 'פרמטרים לא תקינים' });
    }

    const nowIso = new Date().toISOString();

    // Always revoke any existing active token for this customer first
    await supabase
      .from('customer_portal_tokens')
      .update({ status: 'revoked', revoked_at: nowIso, revoked_by: admin.authUid })
      .eq('customer_id', customerId)
      .eq('status', 'active');

    if (action === 'revoke') {
      return jsonResponse(req, 200, { ok: true, action: 'revoke', customerId, revokedAt: nowIso });
    }

    // Mint new 256-bit random permanent link (store ONLY SHA-256 hash; return plaintext ONCE to admin)
    const rawToken = generateRandomToken256();
    const tokenHash = await sha256Hex(rawToken);
    const tokenPrefix = rawToken.slice(0, 6);

    const { error: insErr } = await supabase.from('customer_portal_tokens').insert({
      customer_id: customerId,
      customer_uid: body.customerUid || null,
      token_hash: tokenHash,
      token_prefix: tokenPrefix,
      status: 'active',
      created_by: admin.authUid,
    });

    if (insErr) {
      return jsonResponse(req, 500, { error: 'שגיאה בהנפקת הקישור האישי' });
    }

    return jsonResponse(req, 200, {
      ok: true,
      action,
      customerId,
      tokenPrefix,
      portalHashPath: `#/p/${rawToken}`,
    });
  } catch {
    return jsonResponse(req, 500, { error: 'שגיאה בניהול קישור הלקוח' });
  }
});
