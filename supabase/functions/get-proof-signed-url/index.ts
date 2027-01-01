import {
  buildCorsHeaders,
  getServiceClient,
  jsonResponse,
  verifyAdminRequest,
  verifyScopedToken,
} from '../_shared/portalCrypto.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: buildCorsHeaders(req) });
  }
  if (req.method !== 'POST') {
    return jsonResponse(req, 405, { error: 'Method not allowed' });
  }

  try {
    const body = (await req.json()) as { proofId?: string };
    const proofId = String(body.proofId || '').trim();
    if (!proofId) {
      return jsonResponse(req, 400, { error: 'חסר מזהה אסמכתא' });
    }

    const supabase = getServiceClient();
    const { data: proof } = await supabase
      .from('payment_proof_assets')
      .select('id, customer_id, storage_path, status')
      .eq('id', proofId)
      .maybeSingle();

    if (!proof || proof.status === 'deleted') {
      return jsonResponse(req, 404, { error: 'האסמכתא לא נמצאה' });
    }

    let authorized = false;

    // 1. Check Admin JWT (super_admin / business_admin)
    const admin = await verifyAdminRequest(req, supabase);
    if (admin) {
      authorized = true;
    } else {
      // 2. Check Customer Portal Session (must own proof.customer_id + active token)
      const authHeader = req.headers.get('authorization') || '';
      if (authHeader.startsWith('Bearer ')) {
        const claims = await verifyScopedToken(authHeader.slice(7).trim(), 'customer-portal');
        if (claims?.tid && Number(proof.customer_id) === claims.sub) {
          const [{ data: rev }, { data: tok }] = await Promise.all([
            supabase.from('revoked_portal_sessions').select('jti').eq('jti', claims.jti).maybeSingle(),
            supabase
              .from('customer_portal_tokens')
              .select('id')
              .eq('id', claims.tid)
              .eq('customer_id', claims.sub)
              .eq('status', 'active')
              .maybeSingle(),
          ]);
          if (!rev && tok) authorized = true;
        }
      }
    }

    if (!authorized) {
      return jsonResponse(req, 403, { error: 'אין הרשאה לצפות באסמכתא זו' });
    }

    const { data: signed, error: signErr } = await supabase.storage
      .from('payment-proofs')
      .createSignedUrl(proof.storage_path, 90);

    if (signErr || !signed?.signedUrl) {
      return jsonResponse(req, 500, { error: 'שגיאה בהפקת קישור צפייה מאובטח' });
    }

    return jsonResponse(req, 200, {
      signedUrl: signed.signedUrl,
      expiresIn: 90,
    });
  } catch {
    return jsonResponse(req, 500, { error: 'שגיאה בשליפת האסמכתא' });
  }
});
