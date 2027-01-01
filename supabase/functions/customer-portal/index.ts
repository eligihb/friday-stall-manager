import {
  buildCorsHeaders,
  getServiceClient,
  jsonResponse,
  sha256Hex,
  signScopedToken,
  verifyScopedToken,
} from '../_shared/portalCrypto.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: buildCorsHeaders(req) });
  }

  const url = new URL(req.url);
  const action = url.searchParams.get('action') || (req.method === 'GET' ? 'data' : 'auth');
  const supabase = getServiceClient();

  try {
    // 1. Exchange permanent personal portal link (#/p/<raw_token>) for 24h signed portalSessionToken
    if (action === 'auth' && req.method === 'POST') {
      const body = (await req.json()) as { token?: string };
      const rawToken = String(body.token || '').trim();
      if (rawToken.length < 32) {
        return jsonResponse(req, 401, { error: 'קישור אישי אינו תקין' });
      }
      const tokenHash = await sha256Hex(rawToken);
      const { data: tokRow } = await supabase
        .from('customer_portal_tokens')
        .select('id, customer_id, status')
        .eq('token_hash', tokenHash)
        .eq('status', 'active')
        .maybeSingle();

      if (!tokRow) {
        return jsonResponse(req, 401, { error: 'הקישור האישי אינו תקין או שבוטל' });
      }

      await supabase
        .from('customer_portal_tokens')
        .update({ last_used_at: new Date().toISOString() })
        .eq('id', tokRow.id);

      const nowSec = Math.floor(Date.now() / 1000);
      const exp = nowSec + 86400; // 24 hours
      const sessionToken = await signScopedToken({
        iss: 'fsm-portal',
        aud: 'customer-portal',
        scope: ['portal:read', 'portal:upload_proof', 'portal:proof_url'],
        sub: Number(tokRow.customer_id),
        tid: String(tokRow.id),
        jti: crypto.randomUUID(),
        iat: nowSec,
        exp,
      });

      return jsonResponse(req, 200, { sessionToken, expiresAt: new Date(exp * 1000).toISOString() });
    }

    // 2. Verify active portalSessionToken (or scoped orderReceiptToken for whatsapp-sent ONLY)
    const authHeader = req.headers.get('authorization') || '';
    if (!authHeader.startsWith('Bearer ')) {
      return jsonResponse(req, 401, { error: 'נדרש סשן פורטל תקף' });
    }
    const rawBearer = authHeader.slice(7).trim();

    // Special case: whatsapp-sent may be called with either portalSessionToken OR orderReceiptToken (scoped to THAT orderId!)
    if (action === 'whatsapp-sent' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as { orderId?: number };
      const orderId = Number(body.orderId || 0);
      if (!Number.isInteger(orderId) || orderId <= 0) {
        return jsonResponse(req, 400, { error: 'מזהה הזמנה לא תקין' });
      }

      let customerId: number | null = null;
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
        if (!rev && tok) customerId = portalClaims.sub;
      } else {
        const receiptClaims = await verifyScopedToken(rawBearer, 'order-receipt');
        if (receiptClaims?.oid && receiptClaims.oid === orderId) {
          customerId = receiptClaims.sub;
        }
      }

      if (!customerId) {
        return jsonResponse(req, 401, { error: 'הסשן אינו תקף או שאין הרשאה להזמנה זו' });
      }

      const { data: rpcRes, error: rpcErr } = await supabase.rpc('rpc_customer_portal_action', {
        p_action: 'whatsapp_sent',
        p_customer_id: customerId,
        p_payload: { orderId },
      });
      if (rpcErr || !rpcRes) {
        return jsonResponse(req, 500, { error: 'שגיאה בעדכון סטטוס השליחה בוואטסאפ' });
      }
      const resObj = rpcRes as { ok?: boolean; status?: number; error?: string };
      return jsonResponse(req, Number(resObj.status || (resObj.ok ? 200 : 400)), resObj);
    }

    const claims = await verifyScopedToken(rawBearer, 'customer-portal');
    if (!claims || !claims.tid) {
      return jsonResponse(req, 401, { error: 'הסשן פג תוקף או אינו תקין' });
    }

    // Explicit logout: revoke jti immediately
    if (action === 'logout' && req.method === 'POST') {
      await supabase.from('revoked_portal_sessions').upsert({
        jti: claims.jti,
        expires_at: new Date(claims.exp * 1000).toISOString(),
      });
      return jsonResponse(req, 200, { ok: true });
    }

    // Check jti not logged out AND permanent token still active (0-second revocation!)
    const [{ data: revokedRow }, { data: activeToken }] = await Promise.all([
      supabase.from('revoked_portal_sessions').select('jti').eq('jti', claims.jti).maybeSingle(),
      supabase
        .from('customer_portal_tokens')
        .select('id')
        .eq('id', claims.tid)
        .eq('customer_id', claims.sub)
        .eq('status', 'active')
        .maybeSingle(),
    ]);

    if (revokedRow || !activeToken) {
      return jsonResponse(req, 401, { error: 'הגישה לפורטל בוטלה או התנתקה' });
    }

    // 3. Return ONLY session.sub's orders, transactions, and proof metadata (zero other customers!)
    if (action === 'data' && req.method === 'GET') {
      const { data: syncRow } = await supabase
        .from('stall_sync')
        .select('data')
        .eq('id', 'main_stall')
        .maybeSingle();

      const rawDbStr = (syncRow?.data as { rawStorage?: Record<string, string> } | null)?.rawStorage
        ?.ht_static_db_v1;
      const db = rawDbStr ? (JSON.parse(rawDbStr) as Record<string, unknown>) : {};
      const allUsers = Array.isArray(db.users) ? (db.users as Array<Record<string, unknown>>) : [];
      const allOrders = Array.isArray(db.orders) ? (db.orders as Array<Record<string, unknown>>) : [];
      const allItems = Array.isArray(db.order_items)
        ? (db.order_items as Array<Record<string, unknown>>)
        : [];
      const allTxs = Array.isArray(db.transactions)
        ? (db.transactions as Array<Record<string, unknown>>)
        : [];

      const customer = allUsers.find((u) => Number(u.id) === claims.sub);
      if (!customer) {
        return jsonResponse(req, 404, { error: 'כרטיס הלקוח לא נמצא' });
      }

      const customerOrders = allOrders
        .filter((o) => Number(o.user_id) === claims.sub && o.visibility !== 'hidden_system_deleted')
        .map((o) => ({
          id: o.id,
          friday_date: o.friday_date,
          recipient_name: o.recipient_name,
          status: o.status,
          total_amount: o.total_amount,
          paid_amount: o.paid_amount,
          payment_status: o.payment_status,
          selectedPaymentMethod: o.selectedPaymentMethod,
          payment_proof_status: o.payment_proof_status,
          whatsapp_sent_at: o.whatsapp_sent_at,
          allow_late_override: o.allow_late_override,
          cancelKind: o.cancelKind,
          cancelReason: o.cancelReason,
          notes: o.notes,
          created_at: o.created_at,
          items: allItems
            .filter((it) => Number(it.order_id) === Number(o.id))
            .map((it) => ({
              id: it.id,
              product_id: it.product_id,
              product_name: it.product_name,
              quantity: it.quantity,
              unit_price_snapshot: it.unit_price_snapshot,
            })),
        }));

      const customerTxs = allTxs
        .filter((t) => Number(t.user_id) === claims.sub)
        .map((t) => ({
          id: t.id,
          order_id: t.order_id,
          type: t.type,
          amount: t.amount,
          payment_method: t.payment_method,
          notes: t.notes,
          created_at: t.created_at,
        }));

      const { data: proofs } = await supabase
        .from('payment_proof_assets')
        .select('id, order_id, status, uploaded_at')
        .eq('customer_id', claims.sub)
        .order('uploaded_at', { ascending: false });

      return jsonResponse(req, 200, {
        customer: {
          id: customer.id,
          customerNumber: customer.customerNumber ?? customer.id,
          name: customer.name,
          phone: customer.phone,
          notes: customer.notes ?? '',
          balance: customer.balance ?? 0,
        },
        orders: customerOrders,
        transactions: customerTxs,
        proofs: proofs ?? [],
      });
    }

    // 4. Private name collision check for authenticated customer (returns boolean ONLY — zero PII leak!)
    if (action === 'check-name' && (req.method === 'GET' || req.method === 'POST')) {
      let nameInput = '';
      let phoneInput = '';
      if (req.method === 'POST') {
        const body = (await req.json().catch(() => ({}))) as { name?: string; phone?: string };
        nameInput = String(body.name || '');
        phoneInput = String(body.phone || '');
      } else {
        nameInput = String(url.searchParams.get('name') || '');
        phoneInput = String(url.searchParams.get('phone') || '');
      }
      const normName = nameInput.trim().replace(/\s+/g, ' ').toLowerCase();
      if (!normName) return jsonResponse(req, 200, { conflict: false });

      const { data: syncRow } = await supabase
        .from('stall_sync')
        .select('data')
        .eq('id', 'main_stall')
        .maybeSingle();
      const rawDbStr = (syncRow?.data as { rawStorage?: Record<string, string> } | null)?.rawStorage
        ?.ht_static_db_v1;
      const db = rawDbStr ? (JSON.parse(rawDbStr) as Record<string, unknown>) : {};
      const allUsers = Array.isArray(db.users) ? (db.users as Array<Record<string, unknown>>) : [];

      const sameName = allUsers.filter(
        (u) =>
          String(u.role || 'customer') !== 'admin' &&
          Number(u.id) !== claims.sub &&
          String(u.name || '').trim().replace(/\s+/g, ' ').toLowerCase() === normName
      );
      let conflict = false;
      if (sameName.length > 0) {
        const digits = phoneInput.replace(/\D/g, '');
        if (digits.length < 9) {
          conflict = true;
        } else {
          const tail = digits.slice(-9);
          conflict = sameName.some((u) => {
            const uDigits = String(u.phone || '').replace(/\D/g, '');
            return uDigits.length >= 9 && uDigits.slice(-9) === tail;
          });
        }
      }
      return jsonResponse(req, 200, { conflict });
    }

    // 5. Update authenticated customer's OWN profile ONLY (atomic FOR UPDATE RPC)
    if (action === 'update-profile' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as {
        name?: string;
        phone?: string;
        notes?: string;
      };
      const name = String(body.name || '').trim();
      if (!name) {
        return jsonResponse(req, 400, { error: 'יש להזין שם מלא' });
      }
      const { data: rpcRes, error: rpcErr } = await supabase.rpc('rpc_customer_portal_action', {
        p_action: 'update_profile',
        p_customer_id: claims.sub,
        p_payload: {
          name,
          phone: String(body.phone || '').trim(),
          ...(body.notes !== undefined ? { notes: String(body.notes || '').trim() } : {}),
        },
      });
      if (rpcErr || !rpcRes) {
        return jsonResponse(req, 500, { error: 'שגיאה בעדכון פרטי הלקוח' });
      }
      const resObj = rpcRes as { ok?: boolean; status?: number; error?: string };
      return jsonResponse(req, Number(resObj.status || (resObj.ok ? 200 : 400)), resObj);
    }

    // 6. Documented customer cancel request (cancel_pending + auditLog — NEVER system delete!)
    if (action === 'request-cancel' && req.method === 'POST') {
      const body = (await req.json().catch(() => ({}))) as { orderId?: number; reason?: string };
      const orderId = Number(body.orderId || 0);
      if (!Number.isInteger(orderId) || orderId <= 0) {
        return jsonResponse(req, 400, { error: 'מזהה הזמנה לא תקין' });
      }

      // Server-side cutoff check (Israel Asia/Jerusalem — Thursday 23:59 before friday_date, unless allow_late_override)
      const { data: syncRow } = await supabase
        .from('stall_sync')
        .select('data')
        .eq('id', 'main_stall')
        .maybeSingle();
      const rawDbStr = (syncRow?.data as { rawStorage?: Record<string, string> } | null)?.rawStorage
        ?.ht_static_db_v1;
      const db = rawDbStr ? (JSON.parse(rawDbStr) as Record<string, unknown>) : {};
      const allOrders = Array.isArray(db.orders) ? (db.orders as Array<Record<string, unknown>>) : [];
      const targetOrder = allOrders.find((o) => Number(o.id) === orderId);
      if (!targetOrder) {
        return jsonResponse(req, 404, { error: 'ההזמנה לא נמצאה' });
      }
      if (Number(targetOrder.user_id) !== claims.sub) {
        return jsonResponse(req, 403, { error: 'אין הרשאה להזמנה זו' });
      }
      const fridayDate = String(targetOrder.friday_date || '').slice(0, 10);
      const allowOverride = Boolean(targetOrder.allow_late_override);
      if (!allowOverride && /^\d{4}-\d{2}-\d{2}$/.test(fridayDate)) {
        const israelToday = new Intl.DateTimeFormat('en-CA', {
          timeZone: 'Asia/Jerusalem',
          year: 'numeric',
          month: '2-digit',
          day: '2-digit',
        }).format(new Date());
        if (israelToday >= fridayDate) {
          return jsonResponse(req, 400, {
            error: 'חלף מועד הביטול העצמי (חמישי 23:59). לביטול יש ליצור קשר ישיר עם המוכר.',
          });
        }
      }

      const { data: rpcRes, error: rpcErr } = await supabase.rpc('rpc_customer_portal_action', {
        p_action: 'request_cancel',
        p_customer_id: claims.sub,
        p_payload: {
          orderId,
          reason: String(body.reason || 'בוטלה על ידי הלקוח').trim(),
        },
      });
      if (rpcErr || !rpcRes) {
        return jsonResponse(req, 500, { error: 'שגיאה בשליחת בקשת הביטול' });
      }
      const resObj = rpcRes as { ok?: boolean; status?: number; error?: string };
      return jsonResponse(req, Number(resObj.status || (resObj.ok ? 200 : 400)), resObj);
    }

    return jsonResponse(req, 400, { error: 'פעולה לא נתמכת' });
  } catch {
    return jsonResponse(req, 500, { error: 'שגיאה בטעינת פורטל הלקוח' });
  }
});
