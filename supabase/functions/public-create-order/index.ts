import {
  buildCorsHeaders,
  getServiceClient,
  jsonResponse,
  sha256Hex,
  signScopedToken,
} from '../_shared/portalCrypto.ts';

interface IncomingItem {
  productId: number;
  qty: number;
  flavor?: string;
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: buildCorsHeaders(req) });
  }
  if (req.method !== 'POST') {
    return jsonResponse(req, 405, { error: 'Method not allowed' });
  }

  try {
    const idempotencyKey = (req.headers.get('idempotency-key') || '').trim();
    if (!idempotencyKey || idempotencyKey.length < 16) {
      return jsonResponse(req, 400, { error: 'חסר Idempotency-Key תקין' });
    }

    const body = (await req.json()) as {
      fridayDate?: string;
      customer?: { name?: string; phone?: string };
      items?: IncomingItem[];
      paymentPreference?: string;
      notes?: string;
    };

    const name = String(body.customer?.name || '').trim();
    // טלפון לקוח אופציונלי לחלוטין לפי ההחלטה העסקית
    const phone = String(body.customer?.phone || '').trim();
    const fridayDate = String(body.fridayDate || '').trim();
    const rawItems = Array.isArray(body.items) ? body.items : [];

    if (!name || !/^\d{4}-\d{2}-\d{2}$/.test(fridayDate) || rawItems.length === 0) {
      return jsonResponse(req, 400, { error: 'פרטי הזמנה חסרים או לא תקינים' });
    }

    const fingerprint = await sha256Hex(
      JSON.stringify({
        fridayDate,
        phone: phone.replace(/\D/g, ''),
        items: rawItems.map((i) => ({ id: Number(i.productId), q: Number(i.qty), f: i.flavor || '' })),
      })
    );

    const supabase = getServiceClient();

    // 1. Idempotency check (never returns stored secrets/tokens!)
    const { data: existingIdem } = await supabase
      .from('order_idempotency_keys')
      .select('request_fingerprint, response_json')
      .eq('idempotency_key', idempotencyKey)
      .maybeSingle();

    if (existingIdem) {
      if (existingIdem.request_fingerprint !== fingerprint) {
        return jsonResponse(req, 409, { error: 'Idempotency-Key שויך לבקשה אחרת' });
      }
      return jsonResponse(req, 200, existingIdem.response_json);
    }

    // 2. Resolve prices strictly server-side from public_catalog_snapshot (ignore client totals!)
    const { data: snap } = await supabase
      .from('public_catalog_snapshot')
      .select('products, business_public')
      .eq('id', 'main_stall')
      .maybeSingle();

    const catalog = (snap?.products as Array<{
      id: number;
      name: string;
      preorder_price: number;
      customer_price: number;
      is_active: boolean;
    }>) || [];

    const priceMode = String((snap?.business_public as Record<string, unknown> | undefined)?.customerPriceMode || 'auto');
    const usePreorder = priceMode !== 'stall';

    let serverTotal = 0;
    const resolvedItems: Array<{
      product_id: number;
      product_name: string;
      quantity: number;
      unit_price_snapshot: number;
    }> = [];

    for (const item of rawItems) {
      const qty = Math.floor(Number(item.qty || 0));
      if (qty <= 0 || qty > 500) {
        return jsonResponse(req, 400, { error: 'כמות לא תקינה באחד הפריטים' });
      }
      const prod = catalog.find((p) => Number(p.id) === Number(item.productId) && p.is_active);
      if (!prod) {
        return jsonResponse(req, 400, { error: 'אחד המוצרים שנבחרו אינו זמין בקטלוג' });
      }
      const unitPrice = Number(usePreorder ? prod.preorder_price || prod.customer_price : prod.customer_price);
      serverTotal += unitPrice * qty;
      resolvedItems.push({
        product_id: prod.id,
        product_name: item.flavor ? `${prod.name} (${String(item.flavor).trim()})` : prod.name,
        quantity: qty,
        unit_price_snapshot: unitPrice,
      });
    }
    serverTotal = Math.round(serverTotal * 100) / 100;

    // 3. Append atomically inside locked FOR UPDATE RPC
    const { data: rpcRes, error: rpcErr } = await supabase.rpc('rpc_append_public_order', {
      p_customer_name: name,
      p_customer_phone: phone,
      p_friday_date: fridayDate,
      p_payment_preference: body.paymentPreference === 'pay_at_stall' ? 'pay_at_stall' : 'bit',
      p_notes: String(body.notes || ''),
      p_items: resolvedItems,
      p_server_total: serverTotal,
    });

    if (rpcErr || !rpcRes) {
      return jsonResponse(req, 500, { error: 'שגיאה בשמירת ההזמנה בשרת' });
    }

    const orderId = Number((rpcRes as { orderId: number }).orderId);
    const customerId = Number((rpcRes as { customerId: number }).customerId);
    const createdAt = String((rpcRes as { createdAt: string }).createdAt);

    // 4. Sanitized idempotency record (ZERO tokens/secrets stored!)
    const sanitizedResponse = {
      orderId,
      fridayDate,
      serverCalculatedTotal: serverTotal,
      status: 'pending',
      createdAt,
    };

    await supabase.from('order_idempotency_keys').insert({
      idempotency_key: idempotencyKey,
      request_fingerprint: fingerprint,
      customer_id: customerId,
      order_id: orderId,
      response_json: sanitizedResponse,
    });

    // 5. Read payment details (Bit/PayBox) ONLY AFTER order is saved (never exposed in open public-catalog!)
    let paymentDetails: { paymentPhone?: string; bitLink?: string; payboxLink?: string } = {};
    try {
      const { data: syncRow } = await supabase
        .from('stall_sync')
        .select('data')
        .eq('id', 'main_stall')
        .maybeSingle();
      const rawStorage = (syncRow?.data as { rawStorage?: Record<string, string> } | null)?.rawStorage;
      const sfRaw = rawStorage?.fsm_storefront_config_v1;
      const sf = sfRaw ? (JSON.parse(sfRaw) as Record<string, unknown>) : {};
      paymentDetails = {
        paymentPhone: String(sf.paymentPhone || '').trim() || undefined,
        bitLink: String(sf.bitLink || '').trim() || undefined,
        payboxLink: String(sf.payboxLink || '').trim() || undefined,
      };
    } catch {
      paymentDetails = {};
    }

    // 6. Mint short-lived orderReceiptToken ONLY (60 min, scoped to THIS orderId — NO history access!)
    const nowSec = Math.floor(Date.now() / 1000);
    const orderReceiptToken = await signScopedToken({
      iss: 'fsm-portal',
      aud: 'order-receipt',
      scope: ['order:upload_proof'],
      sub: customerId,
      oid: orderId,
      jti: crypto.randomUUID(),
      iat: nowSec,
      exp: nowSec + 3600,
    });

    return jsonResponse(req, 201, {
      ...sanitizedResponse,
      orderReceiptToken,
      paymentDetails,
    });
  } catch {
    return jsonResponse(req, 500, { error: 'שגיאה ביצירת ההזמנה' });
  }
});
