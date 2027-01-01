import { buildCorsHeaders, getServiceClient, jsonResponse } from '../_shared/portalCrypto.ts';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: buildCorsHeaders(req) });
  }
  if (req.method !== 'GET') {
    return jsonResponse(req, 405, { error: 'Method not allowed' });
  }

  try {
    const supabase = getServiceClient();
    const { data, error } = await supabase
      .from('public_catalog_snapshot')
      .select('products, business_public, updated_at')
      .eq('id', 'main_stall')
      .maybeSingle();

    if (error || !data) {
      return jsonResponse(req, 503, { error: 'הקטלוג הציבורי אינו זמין כרגע' });
    }

    return jsonResponse(req, 200, {
      products: data.products ?? [],
      businessPublic: data.business_public ?? {},
      updatedAt: data.updated_at,
    });
  } catch {
    return jsonResponse(req, 500, { error: 'שגיאה בטעינת הקטלוג הציבורי' });
  }
});
