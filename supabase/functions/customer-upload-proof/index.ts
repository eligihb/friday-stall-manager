import {
  buildCorsHeaders,
  detectImageMimeFromMagicBytes,
  getServiceClient,
  jsonResponse,
  sha256Hex,
  verifyScopedToken,
} from '../_shared/portalCrypto.ts';

const MAX_BYTES = 5 * 1024 * 1024; // 5MB

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: buildCorsHeaders(req) });
  }
  if (req.method !== 'POST') {
    return jsonResponse(req, 405, { error: 'Method not allowed' });
  }

  try {
    const authHeader = req.headers.get('authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return jsonResponse(req, 401, { error: 'נדרש טוקן מאומת להעלאת אסמכתא' });
    }
    const rawBearer = authHeader.slice(7).trim();
    const supabase = getServiceClient();

    // Accept either customer-portal session OR short-lived order-receipt token
    let customerId: number | null = null;
    let allowedOrderId: number | null = null;

    const portalClaims = await verifyScopedToken(rawBearer, 'customer-portal');
    if (portalClaims?.tid) {
      const [{ data: rev }, { data: tok }] = await Promise.all([
        supabase.from('revoked_portal_sessions').select('jti').eq('jti', portalClaims.jti).maybeSingle(),
        supabase
          .from('customer_portal_tokens')
          .select('id')
          .eq('id', portalClaims.tid)
          .eq('customer_id', portalClaims.sub)
          .eq('status', 'active')
          .maybeSingle(),
      ]);
      if (!rev && tok) {
        customerId = portalClaims.sub;
      }
    } else {
      const receiptClaims = await verifyScopedToken(rawBearer, 'order-receipt');
      if (receiptClaims?.oid) {
        customerId = receiptClaims.sub;
        allowedOrderId = receiptClaims.oid;
      }
    }

    if (!customerId) {
      return jsonResponse(req, 401, { error: 'הסשן אינו תקף או שבוטל' });
    }

    const form = await req.formData();
    const orderId = Number(form.get('orderId') || 0);
    const file = form.get('file');

    if (!Number.isInteger(orderId) || orderId <= 0 || !(file instanceof File)) {
      return jsonResponse(req, 400, { error: 'יש לצרף מספר הזמנה וקובץ תמונה תקין' });
    }

    if (allowedOrderId !== null && allowedOrderId !== orderId) {
      return jsonResponse(req, 403, { error: 'אין הרשאה להעלות אסמכתא להזמנה זו' });
    }

    if (file.size <= 0 || file.size > MAX_BYTES) {
      return jsonResponse(req, 413, { error: 'גודל הקובץ חורג מהמותר (מקסימום 5MB)' });
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    const detected = detectImageMimeFromMagicBytes(bytes);
    if (!detected) {
      return jsonResponse(req, 415, { error: 'סוג קובץ אסור — מותר רק JPEG, PNG או WebP תקין' });
    }

    // Verify order ownership & status (block uploading to already paid/cancelled orders!)
    const { data: syncRow } = await supabase
      .from('stall_sync')
      .select('data')
      .eq('id', 'main_stall')
      .maybeSingle();
    const rawDbStr = (syncRow?.data as { rawStorage?: Record<string, string> } | null)?.rawStorage
      ?.ht_static_db_v1;
    const db = rawDbStr ? (JSON.parse(rawDbStr) as { orders?: Array<Record<string, unknown>> }) : {};
    const order = (db.orders || []).find((o) => Number(o.id) === orderId);

    if (!order || Number(order.user_id) !== customerId) {
      return jsonResponse(req, 403, { error: 'ההזמנה אינה שייכת למשתמש המאומת' });
    }

    const ordStatus = String(order.status || '');
    const payStatus = String(order.payment_status || '');
    if (
      ordStatus === 'cancelled' ||
      ordStatus === 'deleted_by_vendor' ||
      payStatus === 'paid' ||
      payStatus === 'paid_full'
    ) {
      return jsonResponse(req, 409, { error: 'לא ניתן להעלות אסמכתא להזמנה שכבר שולמה במלואה או בוטלה' });
    }

    // Server-generated random path + upsert:false (prevents path traversal & overwrite!)
    const proofUuid = crypto.randomUUID();
    const storagePath = `${customerId}/${orderId}/${proofUuid}.${detected.ext}`;

    const { error: uploadErr } = await supabase.storage
      .from('payment-proofs')
      .upload(storagePath, bytes, {
        contentType: detected.mime,
        upsert: false,
      });

    if (uploadErr) {
      return jsonResponse(req, 500, { error: 'שגיאה בשמירת האסמכתא באחסון הפרטי' });
    }

    const fileHash = await sha256Hex(bytes);
    const { data: asset, error: metaErr } = await supabase
      .from('payment_proof_assets')
      .insert({
        order_id: orderId,
        customer_id: customerId,
        storage_path: storagePath,
        mime_type: detected.mime,
        size_bytes: bytes.byteLength,
        sha256: fileHash,
        status: 'pending_approval',
      })
      .select('id, order_id, status, uploaded_at')
      .single();

    if (metaErr || !asset) {
      await supabase.storage.from('payment-proofs').remove([storagePath]).catch(() => {});
      return jsonResponse(req, 500, { error: 'שגיאה ברישום האסמכתא' });
    }

    // NOTE: Never modifies approvedPaid or ledger transactions! Strictly pending_approval only.
    return jsonResponse(req, 201, {
      proofId: asset.id,
      orderId: asset.order_id,
      status: 'pending_approval',
      uploadedAt: asset.uploaded_at,
    });
  } catch {
    return jsonResponse(req, 500, { error: 'שגיאה בהעלאת האסמכתא' });
  }
});
