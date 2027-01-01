import { deduplicateTransactionsDefensive } from './dedupTransactions';
import type {
  AdminProduct,
  DefaultPricingMode,
  ExpenseScope,
  Order,
  OrderItem,
  OrderPriceTier,
  PaymentMethod,
  ProductPriceHistoryEntry,
  Transaction,
  User,
} from '../types';

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function finiteNonNeg(v: unknown): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : undefined;
}

function getFridayBillingCutoff(fridayDate: string): Date | null {
  if (!fridayDate || !/^\d{4}-\d{2}-\d{2}$/.test(fridayDate)) return null;
  const [y, m, d] = fridayDate.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1, 6, 0, 0, 0);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

/**
 * ממיר כל תאריך (YYYY-MM-DD) ליום השישי החשבונאי הקרוב:
 * - יום שישי -> אותו יום שישי
 * - ימים א׳–ה׳ -> יום השישי של אותו שבוע
 * - יום שבת -> יום השישי של השבוע הבא
 */
export function resolveAccountingFriday(dateStr: string): string {
  if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
  if (Number.isNaN(dt.getTime())) return dateStr;
  const dow = dt.getDay(); // 0=Sun..4=Thu, 5=Fri, 6=Sat
  const deltaDays = dow === 5 ? 0 : dow === 6 ? 6 : 5 - dow;
  dt.setDate(dt.getDate() + deltaDays);
  const yy = dt.getFullYear();
  const mm = String(dt.getMonth() + 1).padStart(2, '0');
  const dd = String(dt.getDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

/** מחזיר תגית אספקה קומפקטית להזמנת אמצע שבוע, למשל: "אספקה: יום ג׳ 22/12" */
export function formatDeliveryDayBadge(deliveryDate: string): string {
  if (!deliveryDate || !/^\d{4}-\d{2}-\d{2}$/.test(deliveryDate)) return '';
  const [y, m, d] = deliveryDate.split('-').map(Number);
  const dt = new Date(y, (m || 1) - 1, d || 1, 12, 0, 0, 0);
  if (Number.isNaN(dt.getTime())) return '';
  const dayNames = ['א׳', 'ב׳', 'ג׳', 'ד׳', 'ה׳', 'ו׳', 'שבת'];
  const dd = String(d).padStart(2, '0');
  const mm = String(m).padStart(2, '0');
  return `אספקה: יום ${dayNames[dt.getDay()]} ${dd}/${mm}`;
}

function getEffectiveProductSnapshot(
  product: Pick<
    AdminProduct,
    'id' | 'cost_price' | 'supplier_price' | 'preorder_price' | 'customer_price'
  >,
  fridayDate?: string,
  priceHistory?: ProductPriceHistoryEntry[]
): Pick<AdminProduct, 'cost_price' | 'supplier_price' | 'preorder_price' | 'customer_price'> {
  if (!fridayDate || !priceHistory || priceHistory.length === 0) {
    return product;
  }
  const matched = priceHistory
    .filter((h) => Number(h.product_id) === Number(product.id) && h.effective_date <= fridayDate)
    .sort((a, b) => b.effective_date.localeCompare(a.effective_date) || b.id - a.id)[0];
  return matched || product;
}

/**
 * 1. מקור אמת יחיד למחיר יחידה אפקטיבי (מחליף את הכפילות בין pricing.ts ל-payerRecurring.ts).
 * סדר עדיפות נעול:
 *  1) overridePrice (דריסה ידנית על פריט בהזמנה)
 *  2) pricingMode === 'cost' -> מחיר עלות לתאריך השישי
 *  3) מחירון אישי של המשתמש (user.custom_prices[product.id])
 *  4) מחיר ברירת מחדל של המוצר לתאריך השישי
 */
export function resolveEffectiveUnitPrice(params: {
  product: Pick<
    AdminProduct,
    'id' | 'cost_price' | 'supplier_price' | 'preorder_price' | 'customer_price'
  >;
  user?: Pick<User, 'role' | 'custom_prices' | 'default_pricing_mode'> | null;
  pricingMode?: DefaultPricingMode;
  overridePrice?: number | null;
  fridayDate?: string;
  priceHistory?: ProductPriceHistoryEntry[];
  priceTier?: OrderPriceTier;
}): number {
  const { product, user, pricingMode, overridePrice, fridayDate, priceHistory, priceTier } = params;
  const eff = getEffectiveProductSnapshot(product, fridayDate, priceHistory);

  // 1. דריסה ידנית לפריט
  const ov = finiteNonNeg(overridePrice);
  if (ov !== undefined) return round2(ov);

  // 2. מצב עלות (מסובסד — מחיר עלות)
  const effectiveMode = pricingMode ?? user?.default_pricing_mode ?? 'regular';
  if (effectiveMode === 'cost') {
    return round2(Number(eff.cost_price) || 0);
  }

  // 3. מחירון אישי של המשתמש
  const customVal = finiteNonNeg(user?.custom_prices?.[product.id]);
  if (customVal !== undefined) return round2(customVal);

  // 4. מחיר ברירת מחדל לפי תאריך השישי ודרגת המחיר
  if (priceTier === 'supplier_price' || (!priceTier && user?.role === 'supplier')) {
    return round2(Number(eff.supplier_price) || Number(eff.preorder_price) || 0);
  }
  if (priceTier === 'customer_price') {
    return round2(Number(eff.customer_price) || Number(eff.preorder_price) || 0);
  }
  return round2(Number(eff.preorder_price) || Number(eff.customer_price) || 0);
}

export type OrderItemLike = Pick<
  OrderItem,
  'product_id' | 'quantity' | 'unit_price_snapshot' | 'cost_price_snapshot'
> & {
  order_id?: number;
  product_name?: string;
};

export interface OrderFinancialsResult {
  billedAmount: number;
  costAmount: number;
  paidAmount: number;
  openBalance: number;
  /** עודף תשלום מעבר לסכום ההזמנה (עובר ב-FIFO להזמנה הבאה או ליתרת זכות בכרטסת) */
  creditSurplus: number;
  isCharged: boolean;
}

/**
 * 2. חישוב פיננסי אחיד להזמנה בודדת.
 */
export function computeOrderFinancials(params: {
  order: Pick<
    Order,
    | 'id'
    | 'friday_date'
    | 'status'
    | 'order_type'
    | 'total_amount'
    | 'paid_amount'
    | 'total_subsidy_amount'
    | 'is_test_order'
    | 'items'
  >;
  items?: OrderItemLike[];
  products: Array<
    Pick<AdminProduct, 'id' | 'cost_price' | 'supplier_price' | 'preorder_price' | 'customer_price'>
  >;
  user?: Pick<User, 'role' | 'custom_prices' | 'default_pricing_mode'> | null;
  transactions?: Transaction[];
  priceHistory?: ProductPriceHistoryEntry[];
  /** אם מגיע מ-computeUserLedger (כולל הקצאת FIFO) */
  paidOverride?: number;
  now?: Date;
}): OrderFinancialsResult {
  const { order, products, transactions, priceHistory, paidOverride, now = new Date() } = params;
  const orderItems = params.items ?? order.items ?? [];
  const prodMap = new Map(products.map((p) => [Number(p.id), p]));

  let costAmount = 0;
  for (const it of orderItems) {
    const qty = Number(it.quantity) || 0;
    if (qty <= 0) continue;
    const prod = prodMap.get(Number(it.product_id));
    const eff = prod ? getEffectiveProductSnapshot(prod, order.friday_date, priceHistory) : null;
    const unitCost =
      finiteNonNeg(it.cost_price_snapshot) !== undefined && Number(it.cost_price_snapshot) > 0
        ? Number(it.cost_price_snapshot)
        : Number(eff?.cost_price) || 0;
    costAmount += qty * unitCost;
  }
  costAmount = round2(costAmount);

  const st = String(order.status || '');
  const isTest = Boolean(order.is_test_order);
  const isInactive =
    isTest ||
    st === 'cancelled' ||
    st === 'deleted_by_vendor' ||
    st === 'awaiting_approval' ||
    st === 'future';

  let isCharged = false;
  if (!isInactive) {
    if (st === 'delivered') {
      isCharged = true;
    } else {
      const cutoff = getFridayBillingCutoff(order.friday_date);
      isCharged = cutoff ? now.getTime() >= cutoff.getTime() : true;
    }
  }

  let billedAmount = 0;
  if (!isTest && st !== 'cancelled' && st !== 'deleted_by_vendor') {
    if (order.order_type === 'charity') {
      if (Number(order.total_amount) > 0) {
        billedAmount = round2(Number(order.total_amount));
      } else if (Number(order.total_subsidy_amount) > 0) {
        billedAmount = round2(Number(order.total_subsidy_amount));
      } else {
        billedAmount = costAmount;
      }
    } else {
      billedAmount = round2(Math.max(0, Number(order.total_amount) || 0));
    }
  }

  let rawPaidAmount = 0;
  if (paidOverride !== undefined) {
    rawPaidAmount = round2(Math.max(0, paidOverride));
  } else if (transactions && transactions.length > 0) {
    const reversed = getReversedTransactionRefs(transactions);
    const linked = transactions.filter(
      (t) =>
        t.type === 'income' &&
        t.status !== 'pending' &&
        t.status !== 'refunded' &&
        !isTransactionReversed(t, reversed) &&
        (Number(t.order_id) === Number(order.id) || String(t.notes || '').includes(`#${order.id}`))
    );
    if (linked.length > 0) {
      rawPaidAmount = round2(linked.reduce((s, t) => s + (Number(t.amount) || 0), 0));
    } else {
      rawPaidAmount = order.order_type === 'charity' ? 0 : round2(Math.max(0, Number(order.paid_amount) || 0));
    }
  } else {
    rawPaidAmount = order.order_type === 'charity' ? 0 : round2(Math.max(0, Number(order.paid_amount) || 0));
  }

  // הקצאת תשלום להזמנה בודדת לעולם לא תעלה על billedAmount; העודף עובר ליתרת זכות / FIFO
  const paidAmount = round2(Math.min(billedAmount, rawPaidAmount));
  const creditSurplus = round2(Math.max(0, rawPaidAmount - billedAmount));
  const openBalance = isCharged ? round2(Math.max(0, billedAmount - paidAmount)) : 0;

  return {
    billedAmount,
    costAmount,
    paidAmount,
    openBalance,
    creditSurplus,
    isCharged,
  };
}

export interface UserLedgerResult {
  totalDebit: number;
  totalCredit: number;
  balance: number;
  /** יתרת זכות עודפת בכרטסת (כשסה״כ תשלומים גדול מסה״כ החיובים) */
  creditSurplus: number;
  paidByOrderId: Record<number, number>;
  openByOrderId: Record<number, number>;
  billedByOrderId: Record<number, number>;
}

/**
 * 3. מקור האמת היחיד לכרטסת משתמש/משלם (חובה / זכות / יתרה + הקצאת תשלומים FIFO ללא כפילות).
 */
export function computeUserLedger(params: {
  userId: number;
  users?: User[];
  orders: Order[];
  orderItems?: OrderItemLike[];
  products: Array<
    Pick<AdminProduct, 'id' | 'cost_price' | 'supplier_price' | 'preorder_price' | 'customer_price'>
  >;
  transactions: Transaction[];
  priceHistory?: ProductPriceHistoryEntry[];
  now?: Date;
}): UserLedgerResult {
  const { userId, users, orders, orderItems, products, transactions, priceHistory, now = new Date() } = params;
  const uid = Number(userId);
  const targetUser = users?.find((u) => Number(u.id) === uid) || null;

  // אינדוקס פריטים לפי order_id אם הועברו בנפרד (כמו ב-localApi)
  const itemsByOrder = new Map<number, OrderItemLike[]>();
  if (orderItems) {
    for (const oi of orderItems) {
      const oid = Number(oi.order_id);
      const list = itemsByOrder.get(oid) || [];
      list.push(oi);
      itemsByOrder.set(oid, list);
    }
  }

  // התאמת הזמנות לפי user_id / payer_id בלבד (ללא שמות קשיחים)
  const userOrders = orders.filter((o) => {
    const ownerId = o.payer_id != null ? Number(o.payer_id) : o.user_id != null ? Number(o.user_id) : null;
    return ownerId === uid || Number(o.user_id) === uid;
  });

  // הזמנות מחויבות ממוינות כרונולוגית לטובת FIFO
  const chargedEntries = userOrders
    .map((o) => {
      const items = itemsByOrder.get(o.id) ?? o.items ?? [];
      const fin = computeOrderFinancials({
        order: o,
        items,
        products,
        user: targetUser,
        priceHistory,
        paidOverride: 0,
        now,
      });
      return { order: o, fin };
    })
    .filter((x) => x.fin.isCharged && x.fin.billedAmount > 0)
    .sort(
      (a, b) =>
        (a.order.friday_date || '').localeCompare(b.order.friday_date || '') ||
        a.order.id - b.order.id
    );

  // דה-דופליקציה הגנתית כדי שכפילויות טרם-ניקוי לא ינפחו זכות לקוח בכרטסת
  const safeTransactions = deduplicateTransactionsDefensive(transactions);
  const reversed = getReversedTransactionRefs(safeTransactions);

  const userIncomeTx = safeTransactions
    .filter(
      (t) =>
        Number(t.user_id) === uid &&
        t.type === 'income' &&
        t.status !== 'pending' &&
        t.status !== 'refunded' &&
        !isTransactionReversed(t, reversed) &&
        Number(t.amount) > 0
    )
    .sort((a, b) => (a.date || '').localeCompare(b.date || '') || a.id - b.id);

  const paidByOrderId: Record<number, number> = {};
  const billedByOrderId: Record<number, number> = {};
  const remainingByOrderId = new Map<number, number>();

  for (const { order, fin } of chargedEntries) {
    billedByOrderId[order.id] = fin.billedAmount;
    paidByOrderId[order.id] = 0;
    remainingByOrderId.set(order.id, fin.billedAmount);
  }

  const allocateToOrder = (oid: number, amt: number): number => {
    if (amt <= 0) return 0;
    const rem = remainingByOrderId.get(oid) ?? 0;
    if (rem <= 0) return 0;
    const applied = round2(Math.min(rem, amt));
    paidByOrderId[oid] = round2((paidByOrderId[oid] || 0) + applied);
    remainingByOrderId.set(oid, round2(Math.max(0, rem - applied)));
    return applied;
  };

  // זיהוי תנועות מקושרות להזמנה ספציפית (למניעת ספירה כפולה עם order.paid_amount היסטורי)
  const linkedOrderIds = new Set<number>();
  const txRemaining = new Map<number, number>();
  for (const t of userIncomeTx) {
    txRemaining.set(t.id, round2(Number(t.amount) || 0));
  }

  // שלב 1: שיוך תשלומים עם order_id ספציפי (או #id בהערה)
  for (const t of userIncomeTx) {
    let rem = txRemaining.get(t.id) || 0;
    if (rem <= 0) continue;
    let targetOid: number | null = t.order_id ? Number(t.order_id) : null;
    if (!targetOid) {
      const m = String(t.notes || '').match(/#(\d+)/);
      if (m) {
        const parsedId = Number(m[1]);
        if (remainingByOrderId.has(parsedId)) targetOid = parsedId;
      }
    }
    if (targetOid && remainingByOrderId.has(targetOid)) {
      linkedOrderIds.add(targetOid);
      const applied = allocateToOrder(targetOid, rem);
      rem = round2(Math.max(0, rem - applied));
      txRemaining.set(t.id, rem);
    }
  }

  // זיהוי תנועות היסטוריות של "תשלום הזמנת"/"מכירה מיוחדת" לפי friday_date + amount (מניעת כפל ספירה)
  for (const { order } of chargedEntries) {
    if (linkedOrderIds.has(order.id) || order.order_type === 'charity') continue;
    const ordPaid = Number(order.paid_amount) || 0;
    if (ordPaid <= 0) continue;
    const hasLegacyTx = userIncomeTx.some((t) => {
      const cat = String(t.category || '');
      return (
        (cat.includes('תשלום הזמנת') || cat.includes('מכירה מיוחדת')) &&
        t.friday_date === order.friday_date &&
        Math.abs((Number(t.amount) || 0) - ordPaid) < 0.01
      );
    });
    if (hasLegacyTx) linkedOrderIds.add(order.id);
  }

  // שלב 2: שיוך תשלומים עם friday_date להזמנות של אותו שישי
  for (const t of userIncomeTx) {
    let rem = txRemaining.get(t.id) || 0;
    if (rem <= 0) continue;
    if (t.friday_date && (t.allocation_type === 'friday' || !t.allocation_type)) {
      for (const { order } of chargedEntries) {
        if (rem <= 0) break;
        if (order.friday_date !== t.friday_date) continue;
        const applied = allocateToOrder(order.id, rem);
        rem = round2(Math.max(0, rem - applied));
      }
      txRemaining.set(t.id, rem);
    }
  }

  // שלב 3: הקצאת FIFO לתשלומים כלליים (ויתרות תשלום שנותרו)
  for (const t of userIncomeTx) {
    let rem = txRemaining.get(t.id) || 0;
    if (rem <= 0) continue;
    for (const { order } of chargedEntries) {
      if (rem <= 0) break;
      const applied = allocateToOrder(order.id, rem);
      rem = round2(Math.max(0, rem - applied));
    }
    txRemaining.set(t.id, rem);
  }

  // שלב 4: order.paid_amount היסטורי רק אם אין תנועת transaction מקושרת לאותה הזמנה
  // מקור אמת יחיד (1א): זכויות הלקוח נסכמות אך ורק מתוך db.transactions (ללא יצירת שורות זכות סינתטיות מ-order.paid_amount)
  const totalDebit = round2(
    chargedEntries.reduce((s, x) => s + x.fin.billedAmount, 0)
  );
  const txTotalCredit = round2(
    userIncomeTx.reduce((s, t) => s + (Number(t.amount) || 0), 0)
  );
  const totalCredit = txTotalCredit;
  const balance = round2(totalCredit - totalDebit);

  const openByOrderId: Record<number, number> = {};
  for (const { order } of chargedEntries) {
    openByOrderId[order.id] = round2(remainingByOrderId.get(order.id) ?? 0);
  }

  // אם קיימת יתרת זכות בכרטסת (creditSurplus > 0), היא מכסה אוטומטית גם הזמנות עתידיות/פעילות של אותו לקוח/ספק
  let surplusForUpcoming = round2(Math.max(0, balance));
  if (surplusForUpcoming > 0) {
    const chargedSet = new Set(chargedEntries.map((x) => x.order.id));
    const upcomingOrders = userOrders
      .filter(
        (o) =>
          !chargedSet.has(o.id) &&
          !o.is_test_order &&
          o.status !== 'cancelled' &&
          o.status !== 'deleted_by_vendor' &&
          o.status !== 'awaiting_approval'
      )
      .sort((a, b) => (a.friday_date || '').localeCompare(b.friday_date || '') || a.id - b.id);
    for (const o of upcomingOrders) {
      if (surplusForUpcoming <= 0) break;
      const fin = computeOrderFinancials({
        order: o,
        items: o.items,
        products,
        user: targetUser,
        transactions,
        priceHistory,
      });
      if (fin.billedAmount <= 0) continue;
      const take = round2(Math.min(surplusForUpcoming, fin.billedAmount));
      paidByOrderId[o.id] = take;
      billedByOrderId[o.id] = fin.billedAmount;
      openByOrderId[o.id] = round2(Math.max(0, fin.billedAmount - take));
      surplusForUpcoming = round2(Math.max(0, surplusForUpcoming - take));
    }
  }

  return {
    totalDebit,
    totalCredit,
    balance,
    creditSurplus: round2(Math.max(0, balance)),
    paidByOrderId,
    openByOrderId,
    billedByOrderId,
  };
}

export type OrderLedgerCoverageKind =
  | 'in_ledger_payer'
  | 'covered_by_ledger'
  | 'paid'
  | 'partial'
  | 'unpaid'
  | 'future_unpaid'
  | 'future_partial';

export interface OrderLedgerCoverageResult {
  kind: OrderLedgerCoverageKind;
  label: string;
  /** האם להציג בהזמנות "לא שולמו" / כרטיס "לגבייה" */
  isCollectibleUnpaid: boolean;
  /** סכום פתוח אמיתי לגבייה עבור ההזמנה */
  openCollectibleAmount: number;
  /** סכום משולם/מכוסה אפקטיבי */
  effectivePaidAmount: number;
  /** יתרה עתידית לתשלום בדוכן (עבור הזמנות עתידיות שטרם חויבו ב-totalDebit) */
  futureDueAmount?: number;
  payerLabel?: string;
}

/**
 * זיהוי האם הזמנה שייכת לחשבון כרטסת שוטפת (משלם מרוכז כגון יאיר שרפי — משפחות וכולל),
 * שההתחשבנות מולו מתבצעת אך ורק בכרטסת ולא בסטטוס תשלום פרטני על כל הזמנה.
 */
export function isCentralizedPayerOrder(
  order: Pick<Order, 'order_type' | 'payer_id' | 'payer_name' | 'recurring_template_id' | 'bundle_id'>,
  ownerUser?: Pick<User, 'name' | 'customer_type' | 'default_pricing_mode'> | null
): boolean {
  if (order.order_type === 'charity') return true;
  if (order.payer_id != null || Boolean(String(order.payer_name || '').trim())) return true;
  if (ownerUser?.customer_type === 'vip_regular') return true;
  if (ownerUser?.default_pricing_mode === 'cost') return true;
  const nm = String(ownerUser?.name || '').trim();
  if (/יאיר\s*שרפי|שרפי\s*יאיר/.test(nm)) return true;
  return false;
}

/**
 * מקור אמת יחיד לסטטוס הכיסוי והגבייה של הזמנה אל מול הכרטסת של הלקוח/ספק/משלם.
 */
/**
 * אוסף את כל מזהי התנועות המקוריות שכבר קיימת עבורן תנועת היפוך (Append-Only) בכרטסת.
 * מאפשר לשמר את תנועת המקור ללא שינוי (immutable) ולנטרל אותה חשבונאית באופן עקבי בכל הדוחות והיתרות.
 */
export function getReversedTransactionRefs(transactions: Transaction[] = []): {
  ids: Set<number>;
  uids: Set<string>;
} {
  const ids = new Set<number>();
  const uids = new Set<string>();
  for (const t of transactions || []) {
    if (!t) continue;
    if (t.is_reversal || t.reversal_of_tx_id != null || t.reversal_of_tx_uid) {
      if (t.reversal_of_tx_id != null && Number.isFinite(Number(t.reversal_of_tx_id))) {
        ids.add(Number(t.reversal_of_tx_id));
      }
      if (t.reversal_of_tx_uid) {
        uids.add(String(t.reversal_of_tx_uid));
      }
    }
  }
  return { ids, uids };
}

export function isTransactionReversed(
  t: Transaction | null | undefined,
  reversed: { ids: Set<number>; uids: Set<string> }
): boolean {
  if (!t) return false;
  if (t.is_reversal) return true;
  if (t.id != null && reversed.ids.has(Number(t.id))) return true;
  if (t.uid && reversed.uids.has(String(t.uid))) return true;
  return false;
}

export function resolveOrderLedgerCoverage(params: {
  order: Pick<
    Order,
    | 'id'
    | 'order_type'
    | 'status'
    | 'total_amount'
    | 'paid_amount'
    | 'payer_id'
    | 'payer_name'
    | 'recurring_template_id'
    | 'bundle_id'
    | 'is_test_order'
    | 'excludeFromAutoCreditCoverage'
  > & { friday_date?: string };
  ownerUser?: Pick<User, 'name' | 'role' | 'customer_type' | 'default_pricing_mode'> | null;
  userLedger?: UserLedgerResult | null;
  effectiveTotal: number;
  now?: Date;
}): OrderLedgerCoverageResult {
  const { order, ownerUser, userLedger, effectiveTotal, now = new Date() } = params;
  const total = round2(Math.max(0, effectiveTotal));
  const isInactive =
    Boolean(order.is_test_order) ||
    order.status === 'cancelled' ||
    order.status === 'deleted_by_vendor' ||
    order.status === 'awaiting_approval';

  // 1. משלם כרטסת שוטפת (יאיר שרפי — משפחות / כולל / משלם מרוכז)
  if (isCentralizedPayerOrder(order, ownerUser)) {
    const payerName = String(order.payer_name || ownerUser?.name || 'משלם מרוכז').trim();
    const fifoAllocated = userLedger?.paidByOrderId?.[order.id];
    const effectivePaid = isInactive
      ? 0
      : userLedger && userLedger.balance >= -0.01
      ? total
      : round2(Math.min(total, Math.max(0, Number(fifoAllocated ?? order.paid_amount ?? 0) || 0)));
    return {
      kind: 'in_ledger_payer',
      label: `בכרטסת (${payerName})`,
      isCollectibleUnpaid: false,
      openCollectibleAmount: 0,
      effectivePaidAmount: effectivePaid,
      futureDueAmount: 0,
      payerLabel: payerName,
    };
  }

  if (isInactive || total <= 0) {
    return {
      kind: 'paid',
      label: isInactive ? 'מבוטל' : 'שולם',
      isCollectibleUnpaid: false,
      openCollectibleAmount: 0,
      effectivePaidAmount: isInactive ? 0 : total,
      futureDueAmount: 0,
    };
  }

  // בדיקה האם ההזמנה כבר חויבה בכרטסת (נמסרה או עברה את שישי 06:00)
  const isCharged = (() => {
    if (order.status === 'delivered') return true;
    const cutoff = order.friday_date ? getFridayBillingCutoff(order.friday_date) : null;
    return cutoff ? now.getTime() >= cutoff.getTime() : true;
  })();

  const ledgerPaid = order.excludeFromAutoCreditCoverage
    ? undefined
    : userLedger?.paidByOrderId?.[order.id];
  const rawPaid = round2(Math.max(0, Number(order.paid_amount) || 0));

  // החלטת מנהל מפורשת "סמן לא שולם" גוברת על כיסוי FIFO אוטומטי מיתרת זכות עבור ההזמנה המסוימת בלבד
  // (גם ב-0 וגם בתשלום חלקי! יתרת הלקוח הכללית ב-computeUserLedger אינה מושפעת כלל)
  if (order.excludeFromAutoCreditCoverage && rawPaid <= 0.005) {
    return {
      kind: 'unpaid',
      label: 'לא שולם',
      isCollectibleUnpaid: true,
      openCollectibleAmount: total,
      effectivePaidAmount: 0,
      futureDueAmount: 0,
    };
  }

  const effectivePaid = round2(
    Math.min(total, ledgerPaid !== undefined ? Math.max(ledgerPaid, rawPaid) : rawPaid)
  );

  // 2. הזמנה עתידית שטרם חויבה ב-totalDebit: לעולם לא להשתמש ב-balance >= -0.01 (balance === 0 אינו תשלום!)
  if (!isCharged) {
    if (effectivePaid >= total - 0.01) {
      const coveredViaSurplus = ledgerPaid !== undefined && ledgerPaid > rawPaid + 0.01;
      return {
        kind: coveredViaSurplus ? 'covered_by_ledger' : 'paid',
        label: coveredViaSurplus ? 'מכוסה מיתרת זכות ✓' : 'שולם',
        isCollectibleUnpaid: false,
        openCollectibleAmount: 0,
        effectivePaidAmount: total,
        futureDueAmount: 0,
      };
    }
    if (effectivePaid >= 0.01) {
      const due = round2(Math.max(0, total - effectivePaid));
      return {
        kind: 'future_partial',
        label: `שולם ₪${effectivePaid.toFixed(0)} · ₪${due.toFixed(0)} בדוכן`,
        isCollectibleUnpaid: false,
        openCollectibleAmount: 0,
        effectivePaidAmount: effectivePaid,
        futureDueAmount: due,
      };
    }
    return {
      kind: 'future_unpaid',
      label: 'לתשלום בדוכן',
      isCollectibleUnpaid: false,
      openCollectibleAmount: 0,
      effectivePaidAmount: 0,
      futureDueAmount: total,
    };
  }

  // 3. הזמנה מחויבת ב-totalDebit: משקפת אך ורק את התשלום בפועל (או כיסוי FIFO מפורש מהכרטסת)
  // הוסר קיצור-הדרך של balance >= -0.01 שמחק יתרות חלקיות כשהיו תנועות כפולות/עודף לא משויך
  if (effectivePaid >= total - 0.01) {
    const coveredViaGeneralTx = ledgerPaid !== undefined && ledgerPaid > rawPaid + 0.01;
    return {
      kind: coveredViaGeneralTx ? 'covered_by_ledger' : 'paid',
      label: coveredViaGeneralTx ? 'מכוסה בכרטסת ✓' : 'שולם',
      isCollectibleUnpaid: false,
      openCollectibleAmount: 0,
      effectivePaidAmount: total,
      futureDueAmount: 0,
    };
  }

  const openAmt = round2(Math.max(0, total - effectivePaid));
  if (effectivePaid > 0.01) {
    return {
      kind: 'partial',
      label: 'שולם חלקית',
      isCollectibleUnpaid: true,
      openCollectibleAmount: openAmt,
      effectivePaidAmount: effectivePaid,
      futureDueAmount: 0,
    };
  }

  return {
    kind: 'unpaid',
    label: 'לא שולם',
    isCollectibleUnpaid: true,
    openCollectibleAmount: openAmt,
    effectivePaidAmount: 0,
    futureDueAmount: 0,
  };
}

export type OrderPaymentSummaryStatus = 'not_charged' | 'unpaid' | 'partial' | 'paid';

export interface OrderLatestPaymentInfo {
  id: number;
  amount: number;
  method: PaymentMethod;
  ref: string;
  paidAt: string;
  note: string;
}

export interface OrderPaymentSummary {
  orderTotal: number;
  paidAmount: number;
  remainingAmount: number;
  overpaidCredit: number;
  status: OrderPaymentSummaryStatus;
  percent: number;
  hasRecordedPayment: boolean;
  latestPayment: OrderLatestPaymentInfo | null;
}

/**
 * מקור אמת יחיד לסטטוס ולסכומי התשלום של הזמנה — נגזר אך ורק מיומן התשלומים / הכרטסת.
 * מבצע דה-דופליקציה הגנתית על תנועות זהות (למניעת ספירה כפולה כגון #92) ואינו משנה נתונים.
 */
export function getOrderPaymentSummary(
  order: Pick<
    Order,
    'id' | 'user_id' | 'order_type' | 'status' | 'total_amount' | 'paid_amount' | 'is_test_order'
  > & { friday_date?: string },
  transactions: Transaction[] = [],
  options?: { effectiveTotalOverride?: number }
): OrderPaymentSummary {
  const isNotCharged =
    Boolean(order.is_test_order) ||
    order.order_type === 'charity' ||
    order.status === 'cancelled' ||
    order.status === 'deleted_by_vendor';

  const rawTotal =
    options?.effectiveTotalOverride !== undefined
      ? options.effectiveTotalOverride
      : Number(order.total_amount) || 0;
  const orderTotal = isNotCharged ? 0 : round2(Math.max(0, rawTotal));

  if (isNotCharged || orderTotal <= 0) {
    return {
      orderTotal: 0,
      paidAmount: 0,
      remainingAmount: 0,
      overpaidCredit: 0,
      status: 'not_charged',
      percent: 0,
      hasRecordedPayment: false,
      latestPayment: null,
    };
  }

  const oid = Number(order.id);
  const seenUids = new Set<string>();
  const seenSigs = new Set<string>();
  const linkedTxs: Transaction[] = [];

  const reversed = getReversedTransactionRefs(transactions);

  for (const t of transactions || []) {
    if (!t || t.type !== 'income') continue;
    const st = String(t.status || '').toLowerCase();
    if (st === 'pending' || st === 'refunded' || st === 'rejected' || st === 'cancelled') continue;
    if (isTransactionReversed(t, reversed)) continue;
    const amt = round2(Number(t.amount) || 0);
    if (amt <= 0) continue;

    const explicitOid = t.order_id != null ? Number(t.order_id) : null;
    const noteMatch = explicitOid == null ? String(t.notes || '').match(/#(\d+)/) : null;
    const inferredOid = noteMatch ? Number(noteMatch[1]) : null;
    const isLinkedToOrder =
      explicitOid === oid ||
      (explicitOid == null &&
        inferredOid === oid &&
        (order.user_id == null || t.user_id == null || Number(t.user_id) === Number(order.user_id)));

    if (!isLinkedToOrder) continue;

    if (t.uid && seenUids.has(t.uid)) continue;
    if (t.uid) seenUids.add(t.uid);

    // דה-דופליקציה הגנתית על רשומות זהות לחלוטין ללא idempotency_key נפרד
    const sig = [
      oid,
      t.user_id ?? '',
      String(t.date || '').slice(0, 10),
      t.payment_method || '',
      amt.toFixed(2),
      t.idempotency_key || '',
    ].join('|');
    if (seenSigs.has(sig)) continue;
    seenSigs.add(sig);

    linkedTxs.push(t);
  }

  linkedTxs.sort((a, b) => {
    const dc = String(b.date || '').localeCompare(String(a.date || ''));
    return dc !== 0 ? dc : Number(b.id) - Number(a.id);
  });

  const ledgerSum = round2(linkedTxs.reduce((s, t) => s + (Number(t.amount) || 0), 0));
  const legacyOrderPaid = round2(Math.max(0, Number(order.paid_amount) || 0));
  const paidAmount = linkedTxs.length > 0 ? ledgerSum : legacyOrderPaid;
  const remainingAmount = Math.max(0, round2(orderTotal - paidAmount));
  const overpaidCredit = Math.max(0, round2(paidAmount - orderTotal));

  const status: OrderPaymentSummaryStatus =
    paidAmount <= 0.005
      ? 'unpaid'
      : paidAmount >= orderTotal - 0.005
      ? 'paid'
      : 'partial';

  const percent =
    orderTotal > 0 ? Math.max(0, Math.min(100, Math.round((paidAmount / orderTotal) * 100))) : 0;

  const topTx = linkedTxs[0] || null;
  const latestPayment: OrderLatestPaymentInfo | null = topTx
    ? {
        id: Number(topTx.id) || 0,
        amount: round2(Number(topTx.amount) || 0),
        method: topTx.payment_method || 'cash',
        ref: String(topTx.payment_reference || topTx.reference || '').trim(),
        paidAt: String(topTx.date || '').trim(),
        note: String(topTx.notes || '').trim(),
      }
    : null;

  return {
    orderTotal,
    paidAmount,
    remainingAmount,
    overpaidCredit,
    status,
    percent,
    hasRecordedPayment: paidAmount > 0.005 || linkedTxs.length > 0,
    latestPayment,
  };
}

export interface FridayPnLResult {
  totalRevenue: number;
  preOrdersRevenue: number;
  /** הזמנות לקוחות פרטיים שסופקו באותו שישי (אחרי הנחות/סבסוד) */
  privateOrdersRevenue: number;
  privateOrdersPaid: number;
  privateOrdersOpen: number;
  /** קונים מזדמנים (דוכן חופשי): קופה גולמית, קיזוז כלול בסגירה, ונטו */
  walkInGrossRevenue: number;
  includedInClosingOffset: number;
  walkInNetRevenue: number;
  /** סיטונאים ומשלמים מרוכזים — שווי ההזמנות שסופקו בשישי זה בלבד */
  wholesaleOrdersRevenue: number;
  wholesaleOrdersPaid: number;
  wholesaleOrdersOpen: number;
  ledgerNonCashPaymentsForFriday: number;
  soldCogs: number;
  wasteCogs: number;
  /** עלות משיכת מאפייה כוללת לשישי זה (soldCogs + wasteCogs) */
  bakeryPickupCost: number;
  fixedExpenses: number;
  oneTimeExpenses: number;
  /** הוצאות תפעול ישירות שתועדו ביומן התנועות לשישי זה (ללא תשלומים למאפייה) */
  directOperatingTxExpenses: number;
  /** מתוך הוצאות התפעול הישירות: שולם בפועל */
  directOperatingPaid: number;
  /** מתוך הוצאות התפעול הישירות: חובה פתוחה (טרם שולם) */
  directOperatingUnpaid: number;
  /** סך כל ההוצאות האמיתיות של אותו שישי */
  totalExpenses: number;
  netProfit: number;
  openReceivables: number;
  cogsSource: 'inventory' | 'orders_fallback';
}

/** מסווג הוצאה לשכבה: ישירה לשישי (friday_direct) מול כללית/תקופתית/גדולה (period_overhead) */
export function resolveExpenseScope(t: Pick<Transaction, 'expense_scope' | 'friday_date' | 'category' | 'notes'>): ExpenseScope {
  if (t.expense_scope === 'friday_direct' || t.expense_scope === 'period_overhead') {
    return t.expense_scope;
  }
  const text = `${t.category || ''} ${t.notes || ''}`;
  if (t.friday_date && !/חודשי|שכירות|ציוד|פרסום|אריזות חודש/.test(text)) {
    return 'friday_direct';
  }
  if (!t.friday_date || /חודשי|שכירות|ציוד|פרסום|קנייה מרוכזת/.test(text)) {
    return 'period_overhead';
  }
  return 'friday_direct';
}

export function isBakeryPaymentTransaction(t: Pick<Transaction, 'type' | 'category' | 'notes'>): boolean {
  if (t.type !== 'expense') return false;
  const cat = String(t.category || '');
  const notes = String(t.notes || '');
  return cat.includes('מאפייה') || cat.includes('מאפיה') || notes.includes('[מאפייה]');
}

export interface MonthOverheadInsight {
  monthPrefix: string;
  fridaysInMonth: number;
  transactions: Transaction[];
  monthTotal: number;
  perFridayShare: number;
  estimatedFridayNetAfterOverhead: number;
  spread3Months: number;
  spread6Months: number;
  hasLargeExpense: boolean;
}

/**
 * חישוב תובנת הוצאות כלליות/תקופתיות (period_overhead) לחודש של יום שישי נתון:
 * אינו שובר את רווח השישי, אלא מספק שורה נפתחת אינפורמטיבית + פריסה ל-3/6 חודשים.
 */
export function computeMonthOverheadInsight(params: {
  fridayDate: string;
  transactions: Transaction[];
  fridayOperatingProfit: number;
}): MonthOverheadInsight {
  const { fridayDate, transactions, fridayOperatingProfit } = params;
  const monthPrefix = String(fridayDate || '').slice(0, 7); // YYYY-MM
  let fridaysInMonth = 4;
  if (/^\d{4}-\d{2}$/.test(monthPrefix)) {
    const [y, m] = monthPrefix.split('-').map(Number);
    const daysInMonth = new Date(y, m, 0).getDate();
    let count = 0;
    for (let d = 1; d <= daysInMonth; d++) {
      if (new Date(y, m - 1, d).getDay() === 5) count++;
    }
    fridaysInMonth = Math.max(1, count);
  }

  const overheadTxs = transactions
    .filter((t) => {
      if (t.type !== 'expense' || isBakeryPaymentTransaction(t)) return false;
      if (resolveExpenseScope(t) !== 'period_overhead') return false;
      const eff = String(t.date || t.friday_date || '').slice(0, 7);
      return eff === monthPrefix;
    })
    .sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.id - a.id);

  const monthTotal = round2(overheadTxs.reduce((s, t) => s + (Number(t.amount) || 0), 0));
  const perFridayShare = round2(monthTotal / fridaysInMonth);
  const estimatedFridayNetAfterOverhead = round2(fridayOperatingProfit - perFridayShare);
  const spread3Months = round2(monthTotal / 3);
  const spread6Months = round2(monthTotal / 6);
  const hasLargeExpense = overheadTxs.some((t) => (Number(t.amount) || 0) >= 300) || monthTotal >= 500;

  return {
    monthPrefix,
    fridaysInMonth,
    transactions: overheadTxs,
    monthTotal,
    perFridayShare,
    estimatedFridayNetAfterOverhead,
    spread3Months,
    spread6Months,
    hasLargeExpense,
  };
}

export interface UnlinkedOrderPaymentItem {
  order: Order;
  customerName: string;
  orderPaidAmount: number;
  activeLinkedTxSum: number;
  gapAmount: number;
  hasDeletedTxHistory: boolean;
  recommendedAction: 'reset_paid' | 'convert_to_tx';
}

/**
 * מאתר כל הזמנה ב-db.orders עם paid_amount > 0 שאין לה תנועת income פעילה תואמת ב-db.transactions.
 * משמש לתצוגה המקדימה + גיבוי JSON (לעולם אינו משנה נתונים אוטומטית).
 */
export function findUnlinkedOrderPayments(params: {
  orders: Order[];
  transactions: Transaction[];
  users?: User[];
  deletedTransactionIds?: number[];
  deletedUids?: string[];
}): UnlinkedOrderPaymentItem[] {
  const { orders, transactions, users = [], deletedTransactionIds = [], deletedUids = [] } = params;
  const safeTxs = deduplicateTransactionsDefensive(transactions);
  const userById = new Map(users.map((u) => [Number(u.id), u]));
  const hasAnyDeletedHistory = deletedTransactionIds.length > 0 || deletedUids.length > 0;

  const extractOid = (t: Transaction): number | null => {
    if (t.order_id != null && Number(t.order_id) > 0) return Number(t.order_id);
    const m = String(t.notes || '').match(/#(\d+)/);
    return m ? Number(m[1]) : null;
  };

  const reversedSafe = getReversedTransactionRefs(safeTxs);
  const results: UnlinkedOrderPaymentItem[] = [];
  for (const o of orders) {
    if (o.is_test_order || o.status === 'cancelled' || o.status === 'deleted_by_vendor' || o.order_type === 'charity') {
      continue;
    }
    const ordPaid = round2(Number(o.paid_amount) || 0);
    if (ordPaid <= 0.005) continue;

    const activeLinkedTxSum = round2(
      safeTxs
        .filter((t) => {
          if (t.type !== 'income' || t.status === 'pending' || t.status === 'refunded' || isTransactionReversed(t, reversedSafe) || (Number(t.amount) || 0) <= 0) return false;
          if (extractOid(t) === Number(o.id)) return true;
          const cat = String(t.category || '');
          if (
            (cat.includes('תשלום הזמנת') || cat.includes('מכירה מיוחדת')) &&
            t.friday_date === o.friday_date &&
            (o.user_id == null || t.user_id == null || Number(t.user_id) === Number(o.user_id)) &&
            Math.abs((Number(t.amount) || 0) - ordPaid) < 0.01
          ) {
            return true;
          }
          return false;
        })
        .reduce((s, t) => s + (Number(t.amount) || 0), 0)
    );

    const gap = round2(ordPaid - activeLinkedTxSum);
    if (gap <= 0.005) continue;

    const ownerId = o.payer_id != null ? Number(o.payer_id) : o.user_id != null ? Number(o.user_id) : null;
    const customerName =
      (ownerId ? userById.get(ownerId)?.name : null) || o.payer_name || o.recipient_name || `הזמנה #${o.id}`;

    // אם קיימות תנועות שנמחקו בהיסטוריה וללקוח/הזמנה יש תנועות אחרות או תאריך חדש, מסמנים להמלצת איפוס; אחרת המרה לתנועה
    const recommendedAction: 'reset_paid' | 'convert_to_tx' = hasAnyDeletedHistory
      ? 'reset_paid'
      : 'convert_to_tx';

    results.push({
      order: o,
      customerName,
      orderPaidAmount: ordPaid,
      activeLinkedTxSum,
      gapAmount: gap,
      hasDeletedTxHistory: hasAnyDeletedHistory,
      recommendedAction,
    });
  }
  return results.sort((a, b) => (b.order.friday_date || '').localeCompare(a.order.friday_date || '') || b.order.id - a.order.id);
}

export interface CustomerCreditEntry {
  user: User;
  balance: number;
}

/**
 * מקור אמת יחיד (2א) לחישוב "יתרות זכות לקוחות" עבור כספים -> כרטסת תנועות וגם התחשבנות.
 * מחשב אך ורק דרך computeUserLedger (balance > 0) ללא נוסחה מקבילית.
 */
export function computeAllCustomersCreditBalances(params: {
  users: User[];
  orders: Order[];
  products: Array<
    Pick<AdminProduct, 'id' | 'cost_price' | 'supplier_price' | 'preorder_price' | 'customer_price'>
  >;
  transactions: Transaction[];
}): { total: number; customers: CustomerCreditEntry[] } {
  const { users, orders, products, transactions } = params;
  const customers: CustomerCreditEntry[] = [];
  let total = 0;

  for (const u of users) {
    if (u.role === 'admin' || u.role === 'staff') continue;
    const ledger = computeUserLedger({
      userId: u.id,
      users,
      orders,
      products,
      transactions,
    });
    if (ledger.balance > 0.005) {
      customers.push({ user: u, balance: ledger.balance });
      total += ledger.balance;
    }
  }
  customers.sort((a, b) => b.balance - a.balance);
  return { total: round2(total), customers };
}

/**
 * 4. מנוע רווח והפסד (P&L) יחיד ליום שישי — עבור "5 סיכום" ו-"כספים".
 */
export function computeFridayPnL(params: {
  fridayDate: string;
  orders: Order[];
  orderItems?: OrderItemLike[];
  products: Array<
    Pick<AdminProduct, 'id' | 'cost_price' | 'supplier_price' | 'preorder_price' | 'customer_price'>
  >;
  users: User[];
  transactions: Transaction[];
  priceHistory?: ProductPriceHistoryEntry[];
  registerNetCash: number;
  walkInDigital: number;
  inventoryEnteredByProduct?: Record<number, number>;
  leftoverByProduct?: Record<number, number>;
  wasteByProduct?: Record<number, number>;
  fixedExpenses: number;
  oneTimeExpenses: number;
  now?: Date;
}): FridayPnLResult {
  const {
    fridayDate,
    orders,
    orderItems,
    products,
    users,
    transactions,
    priceHistory,
    registerNetCash,
    walkInDigital,
    inventoryEnteredByProduct = {},
    leftoverByProduct = {},
    wasteByProduct = {},
    fixedExpenses,
    oneTimeExpenses,
    now = new Date(),
  } = params;

  const itemsByOrder = new Map<number, OrderItemLike[]>();
  if (orderItems) {
    for (const oi of orderItems) {
      const oid = Number(oi.order_id);
      const list = itemsByOrder.get(oid) || [];
      list.push(oi);
      itemsByOrder.set(oid, list);
    }
  }

  const weekOrders = orders.filter((o) => {
    const effectiveFri =
      o.friday_date || (o.delivery_date ? resolveAccountingFriday(o.delivery_date) : '');
    return (
      effectiveFri === fridayDate &&
      !o.is_test_order &&
      o.status !== 'cancelled' &&
      o.status !== 'deleted_by_vendor' &&
      o.status !== 'awaiting_approval'
    );
  });

  // חישוב הקצאות תשלום FIFO לכל המשלמים הרלוונטיים
  const relevantUserIds = new Set<number>();
  for (const o of weekOrders) {
    const owner = o.payer_id != null ? Number(o.payer_id) : o.user_id != null ? Number(o.user_id) : null;
    if (owner) relevantUserIds.add(owner);
  }
  const paidByOrderGlobal: Record<number, number> = {};
  for (const uid of relevantUserIds) {
    const ledger = computeUserLedger({
      userId: uid,
      users,
      orders,
      orderItems,
      products,
      transactions,
      priceHistory,
      now,
    });
    for (const [oid, amt] of Object.entries(ledger.paidByOrderId)) {
      paidByOrderGlobal[Number(oid)] = amt;
    }
  }

  // חישוב עלות סחורה שנמכרה (soldCogs): מלאי פיזי אם הוזן, אחרת נפילה אוטומטית ל-weekOrders
  const totalEnteredQty = Object.values(inventoryEnteredByProduct).reduce(
    (s, q) => s + Math.max(0, Number(q) || 0),
    0
  );

  let soldCogs = 0;
  let cogsSource: 'inventory' | 'orders_fallback' = 'orders_fallback';

  if (totalEnteredQty > 0) {
    cogsSource = 'inventory';
    for (const p of products) {
      const entered = Math.max(0, Number(inventoryEnteredByProduct[p.id]) || 0);
      if (entered <= 0) continue;
      const leftover = Math.max(0, Number(leftoverByProduct[p.id]) || 0);
      const waste = Math.max(0, Number(wasteByProduct[p.id]) || 0);
      const soldUnits = Math.max(0, entered - leftover - waste);
      const eff = getEffectiveProductSnapshot(p, fridayDate, priceHistory);
      soldCogs += soldUnits * (Number(eff.cost_price) || 0);
    }
    soldCogs = round2(soldCogs);
  } else {
    cogsSource = 'orders_fallback';
    for (const o of weekOrders) {
      const fin = computeOrderFinancials({
        order: o,
        items: itemsByOrder.get(o.id) ?? o.items ?? [],
        products,
        priceHistory,
        now,
      });
      soldCogs += fin.costAmount;
    }
    soldCogs = round2(soldCogs);
  }

  // עלות פחת
  let wasteCogs = 0;
  for (const p of products) {
    const wasteQty = Math.max(0, Number(wasteByProduct[p.id]) || 0);
    if (wasteQty <= 0) continue;
    const eff = getEffectiveProductSnapshot(p, fridayDate, priceHistory);
    wasteCogs += wasteQty * (Number(eff.cost_price) || 0);
  }
  wasteCogs = round2(wasteCogs);

  // תשלומים בכרטסת שאינם מזומן (ביט / פייבוקס / העברה / צ'ק) המשויכים לשישי/הזמנות אלו (מידע בלבד — לא מתווסף כפול מעל preOrdersRevenue)
  const weekOrderIds = new Set(weekOrders.map((o) => Number(o.id)));
  const reversedForFri = getReversedTransactionRefs(transactions);
  const ledgerNonCashPaymentsForFriday = round2(
    transactions
      .filter((t) => {
        if (t.type !== 'income' || t.status === 'pending' || t.status === 'refunded' || isTransactionReversed(t, reversedForFri) || t.is_opening_balance || t.payment_method === 'cash') return false;
        if (t.order_id && weekOrderIds.has(Number(t.order_id))) return true;
        if (t.friday_date === fridayDate) return true;
        return false;
      })
      .reduce((s, t) => s + (Number(t.amount) || 0), 0)
  );

  // הכנסות מהזמנות מראש (כלל ההזמנות הפעילות של אותו friday_date — מפוצל לפרטי מול סיטונאים/משלמים מרוכזים)
  // החרגה מחייבת: גביית חובות משבועות קודמים ומקדמות/יתרות זכות בכרטסת אינן נכנסות להכנסות השישי
  const userById = new Map(users.map((u) => [Number(u.id), u]));
  const isWholesaleOrder = (o: Order): boolean => {
    if (o.order_type === 'supplier') return true;
    if (o.payer_id != null) return true;
    const u = o.user_id != null ? userById.get(Number(o.user_id)) : undefined;
    if (!u) return false;
    return u.role === 'supplier' || u.customer_type === 'supplier' || u.default_pricing_mode === 'cost';
  };

  let privateOrdersRevenue = 0;
  let privateOrdersPaid = 0;
  let privateOrdersOpen = 0;
  let wholesaleOrdersRevenue = 0;
  let wholesaleOrdersPaid = 0;
  let wholesaleOrdersOpen = 0;
  let openReceivables = 0;
  for (const o of weekOrders) {
    const paidOverride =
      paidByOrderGlobal[o.id] !== undefined ? paidByOrderGlobal[o.id] : undefined;
    const fin = computeOrderFinancials({
      order: o,
      items: itemsByOrder.get(o.id) ?? o.items ?? [],
      products,
      transactions,
      priceHistory,
      paidOverride,
      now,
    });
    const paidForOrder = round2(Math.min(fin.billedAmount, fin.paidAmount));
    const openForOrder = round2(Math.max(0, fin.billedAmount - paidForOrder));
    if (isWholesaleOrder(o)) {
      wholesaleOrdersRevenue += fin.billedAmount;
      wholesaleOrdersPaid += paidForOrder;
      wholesaleOrdersOpen += openForOrder;
    } else {
      privateOrdersRevenue += fin.billedAmount;
      privateOrdersPaid += paidForOrder;
      privateOrdersOpen += openForOrder;
    }
    if (fin.isCharged) {
      openReceivables += fin.openBalance;
    }
  }
  privateOrdersRevenue = round2(privateOrdersRevenue);
  privateOrdersPaid = round2(privateOrdersPaid);
  privateOrdersOpen = round2(privateOrdersOpen);
  wholesaleOrdersRevenue = round2(wholesaleOrdersRevenue);
  wholesaleOrdersPaid = round2(wholesaleOrdersPaid);
  wholesaleOrdersOpen = round2(wholesaleOrdersOpen);
  const preOrdersRevenue = round2(privateOrdersRevenue + wholesaleOrdersRevenue);
  openReceivables = round2(openReceivables);

  // דה-דופליקציה הגנתית על תנועות כדי למנוע קיזוז כפול של מזדמנים או ספירה כפולה של הוצאות
  const safeTransactions = deduplicateTransactionsDefensive(transactions);

  // קיזוז תשלומי הזמנות המסומנים "כלול בסגירת דוכן" מתוך תקבולי הדוכן החופשי של אותו שישי (מונע כפל תקבולים ב-P&L)
  const walkInGrossRevenue = round2((Number(registerNetCash) || 0) + (Number(walkInDigital) || 0));
  const includedInClosingOffset = round2(
    safeTransactions
      .filter(
        (t) =>
          t.type === 'income' &&
          t.status !== 'pending' &&
          t.status !== 'refunded' &&
          Boolean(t.included_in_stall_closing) &&
          (t.stall_closing_date || t.friday_date) === fridayDate
      )
      .reduce((s, t) => s + (Number(t.amount) || 0), 0)
  );
  const walkInNetRevenue = round2(Math.max(0, walkInGrossRevenue - includedInClosingOffset));

  const totalRevenue = round2(privateOrdersRevenue + walkInNetRevenue + wholesaleOrdersRevenue);

  // הוצאות תפעול ישירות לשישי זה בלבד מהכרטסת (friday_direct — כולל גם חובה פתוחה וגם שולם בפועל)
  const fridayDirectExpenseRows = safeTransactions.filter((t) => {
    if (t.type !== 'expense' || isBakeryPaymentTransaction(t)) return false;
    if (resolveExpenseScope(t) !== 'friday_direct') return false;
    const effDate = t.friday_date || t.date;
    return effDate === fridayDate;
  });
  let directOperatingPaid = 0;
  let directOperatingUnpaid = 0;
  for (const t of fridayDirectExpenseRows) {
    const amt = Number(t.amount) || 0;
    if (t.status === 'unpaid' || t.is_paid === false) {
      directOperatingUnpaid += amt;
    } else {
      directOperatingPaid += amt;
    }
  }
  directOperatingPaid = round2(directOperatingPaid);
  directOperatingUnpaid = round2(directOperatingUnpaid);
  const directOperatingTxExpenses = round2(directOperatingPaid + directOperatingUnpaid);

  const safeFixed = round2(Math.max(0, Number(fixedExpenses) || 0));
  const safeOneTime = round2(Math.max(0, Number(oneTimeExpenses) || 0));
  const bakeryPickupCost = round2(soldCogs + wasteCogs);
  const totalExpenses = round2(bakeryPickupCost + safeFixed + safeOneTime + directOperatingTxExpenses);
  const netProfit = round2(totalRevenue - totalExpenses);

  return {
    totalRevenue,
    preOrdersRevenue,
    privateOrdersRevenue,
    privateOrdersPaid,
    privateOrdersOpen,
    walkInGrossRevenue,
    includedInClosingOffset,
    walkInNetRevenue,
    wholesaleOrdersRevenue,
    wholesaleOrdersPaid,
    wholesaleOrdersOpen,
    ledgerNonCashPaymentsForFriday,
    soldCogs,
    wasteCogs,
    bakeryPickupCost,
    fixedExpenses: safeFixed,
    oneTimeExpenses: safeOneTime,
    directOperatingTxExpenses,
    directOperatingPaid,
    directOperatingUnpaid,
    totalExpenses,
    netProfit,
    openReceivables,
    cogsSource,
  };
}

/** מנקה טלפון ישראלי לפורמט תקין עבור wa.me (למשל 054-1234567 -> 972541234567) */
export function formatIsraeliWhatsAppPhone(phone?: string | null): string {
  const digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.startsWith('972')) return digits;
  if (digits.startsWith('0')) return `972${digits.slice(1)}`;
  return digits;
}

export interface BakeryOpsInput {
  uid?: string;
  fridayDate: string;
  bakeryOrderStatus?: 'draft' | 'sent' | 'picked_up';
  bakeryPickedUpAt?: string | null;
  bakeryInvoiceNumber?: string;
  supplierOrderedQty: Record<number, number>;
  manualBakeryItems?: Array<{ id: string; name: string; qty: number; costPrice: number }>;
}

export interface BakeryLedgerItemBreakdown {
  productId: number;
  productName: string;
  quantity: number;
  unitCost: number;
  lineTotal: number;
}

export interface BakeryLedgerEntry {
  id: string;
  /** מזהה UUID ייחודי קבוע להזמנת המאפייה (bak_<uuid>) */
  bakeryOrderUid?: string;
  date: string;
  fridayDate: string | null;
  kind: 'charge' | 'payment';
  label: string;
  sublabel?: string;
  invoiceNumber?: string;
  amount: number;
  /** יתרה מצטברת: חיובי = אנחנו חייבים למאפייה, שלילי = זכות מול המאפייה */
  runningBalance: number;
  items?: BakeryLedgerItemBreakdown[];
  tx?: Transaction;
  linkedPayments?: Transaction[];
  linkedPaidAmount?: number;
}

export interface BakeryLedgerResult {
  totalCharges: number;
  totalPaid: number;
  /** יתרה פתוחה לתשלום למאפייה (חיובי = חוב למאפייה, שלילי = זכות מול המאפייה) */
  openBalance: number;
  entries: BakeryLedgerEntry[];
}

/**
 * 5. מנוע כרטסת מאפייה יחיד (Single Source of Truth):
 * - חיובים (חובה): כל הזמנת מאפייה שסומנה `picked_up` לפי (כמות × מחיר עלות לאותו שישי)
 * - תשלומים/זיכויים (זכות): כל תנועת תשלום/זיכוי למאפייה מתוך transactions ללא כפילות
 */
export function computeBakeryLedger(params: {
  opsByFriday: Record<string, BakeryOpsInput>;
  products: Array<
    Pick<AdminProduct, 'id' | 'name' | 'cost_price' | 'supplier_price' | 'preorder_price' | 'customer_price'>
  >;
  transactions: Transaction[];
  orders?: Order[];
  priceHistory?: ProductPriceHistoryEntry[];
}): BakeryLedgerResult {
  const { opsByFriday, products, transactions, orders, priceHistory } = params;
  const prodMap = new Map(products.map((p) => [Number(p.id), p]));

  type RawEntry = Omit<BakeryLedgerEntry, 'runningBalance'> & { sortKey: string };
  const rawEntries: RawEntry[] = [];
  const coveredFridays = new Set<string>();

  // 1. חיובים: כל הזמנות/משיכות המאפייה (פעילות והיסטוריות — גם לפני שדה bakeryOrderStatus='picked_up')
  for (const [friKey, ops] of Object.entries(opsByFriday || {})) {
    if (!ops) continue;
    const fri = ops.fridayDate || friKey;
    const items: BakeryLedgerItemBreakdown[] = [];
    let chargeSum = 0;

    for (const [pidStr, rawQty] of Object.entries(ops.supplierOrderedQty || {})) {
      const qty = Math.max(0, Number(rawQty) || 0);
      if (qty <= 0) continue;
      const pid = Number(pidStr);
      const prod = prodMap.get(pid);
      if (!prod) continue;
      const eff = getEffectiveProductSnapshot(prod, fri, priceHistory);
      const unitCost = round2(Number(eff.cost_price) || 0);
      const lineTotal = round2(qty * unitCost);
      chargeSum += lineTotal;
      items.push({
        productId: pid,
        productName: prod.name,
        quantity: qty,
        unitCost,
        lineTotal,
      });
    }

    for (const mItem of ops.manualBakeryItems || []) {
      const qty = Math.max(0, Number(mItem.qty) || 0);
      if (qty <= 0) continue;
      const unitCost = round2(Math.max(0, Number(mItem.costPrice) || 0));
      const lineTotal = round2(qty * unitCost);
      chargeSum += lineTotal;
      items.push({
        productId: -1,
        productName: mItem.name,
        quantity: qty,
        unitCost,
        lineTotal,
      });
    }

    chargeSum = round2(chargeSum);
    if (chargeSum <= 0 && items.length === 0) continue;
    coveredFridays.add(fri);
    const totalUnits = items.reduce((s, it) => s + it.quantity, 0);

    rawEntries.push({
      id: `bakery-order-${fri}`,
      bakeryOrderUid: ops.uid || `bak_${fri}`,
      date: fri,
      fridayDate: fri,
      sortKey: `${fri}|1|00000000`,
      kind: 'charge',
      label: `הזמנת מאפייה — שישי ${fri}`,
      sublabel: `${totalUnits} יח׳ (${items.length} מוצרים)`,
      invoiceNumber: ops.bakeryInvoiceNumber || '',
      amount: chargeSum,
      items,
    });
  }

  // 1ב. השלמה אוטומטית לשישיים היסטוריים שבהם היו הזמנות פעילות/נמסרו אך אין רשומת opsByFriday
  if (Array.isArray(orders) && orders.length > 0) {
    const _now = new Date();
    const todayIso = `${_now.getFullYear()}-${String(_now.getMonth() + 1).padStart(2, '0')}-${String(_now.getDate()).padStart(2, '0')}`;
    const byFri = new Map<string, Order[]>();
    for (const o of orders) {
      if (
        o.is_test_order ||
        o.status === 'cancelled' ||
        o.status === 'deleted_by_vendor' ||
        o.status === 'awaiting_approval'
      ) {
        continue;
      }
      const fri = o.friday_date || (o.delivery_date ? resolveAccountingFriday(o.delivery_date) : '');
      if (!fri || fri > todayIso || coveredFridays.has(fri)) continue;
      const list = byFri.get(fri) || [];
      list.push(o);
      byFri.set(fri, list);
    }

    for (const [fri, friOrders] of byFri.entries()) {
      const qtyByProd = new Map<number, { name: string; qty: number; unitCost: number }>();
      for (const o of friOrders) {
        for (const it of o.items || []) {
          const qty = Math.max(0, Number(it.quantity) || 0);
          if (qty <= 0) continue;
          const pid = Number(it.product_id);
          const prod = prodMap.get(pid);
          const eff = prod ? getEffectiveProductSnapshot(prod, fri, priceHistory) : null;
          const unitCost =
            it.cost_price_snapshot != null && Number(it.cost_price_snapshot) > 0
              ? round2(Number(it.cost_price_snapshot))
              : round2(Number(eff?.cost_price) || 0);
          const prev = qtyByProd.get(pid);
          qtyByProd.set(pid, {
            name: prod?.name || it.product_name || `מוצר #${pid}`,
            qty: (prev?.qty || 0) + qty,
            unitCost: prev?.unitCost || unitCost,
          });
        }
      }
      const items: BakeryLedgerItemBreakdown[] = [];
      let chargeSum = 0;
      for (const [pid, info] of qtyByProd.entries()) {
        const lineTotal = round2(info.qty * info.unitCost);
        chargeSum += lineTotal;
        items.push({
          productId: pid,
          productName: info.name,
          quantity: info.qty,
          unitCost: info.unitCost,
          lineTotal,
        });
      }
      chargeSum = round2(chargeSum);
      if (chargeSum <= 0 && items.length === 0) continue;
      const totalUnits = items.reduce((s, it) => s + it.quantity, 0);
      rawEntries.push({
        id: `bakery-order-${fri}`,
        date: fri,
        fridayDate: fri,
        sortKey: `${fri}|1|00000000`,
        kind: 'charge',
        label: `הזמנת מאפייה (היסטורי) — שישי ${fri}`,
        sublabel: `${totalUnits} יח׳ (${items.length} מוצרים)`,
        invoiceNumber: opsByFriday?.[fri]?.bakeryInvoiceNumber || '',
        amount: chargeSum,
        items,
      });
    }
  }

  // 2. תשלומים / זיכויים / התאמות חיוב למאפייה מתוך transactions
  const isBakeryChargeAdjTx = (t: Transaction): boolean => {
    const cat = String(t.category || '').trim();
    const notes = String(t.notes || '').trim();
    return (
      notes.includes('[מאפייה][חיוב]') ||
      (cat.includes('התאמת חיוב') &&
        (cat.includes('מאפייה') || cat.includes('מאפיה') || notes.includes('[מאפייה]')))
    );
  };

  const isBakeryPaymentTx = (t: Transaction): boolean => {
    if (isBakeryChargeAdjTx(t)) return false;
    const cat = String(t.category || '').trim();
    const notes = String(t.notes || '').trim();
    if (t.type === 'expense') {
      return (
        cat.includes('מאפייה') ||
        cat.includes('מאפיה') ||
        notes.includes('[מאפייה]')
      );
    }
    return false;
  };

  for (const t of transactions || []) {
    const amt = round2(Number(t.amount) || 0);
    if (amt <= 0) continue;
    const dt = t.date || t.friday_date || '';
    if (isBakeryChargeAdjTx(t)) {
      rawEntries.push({
        id: `bakery-tx-${t.id}`,
        date: dt,
        fridayDate: t.friday_date || null,
        sortKey: `${dt}|1|${String(t.id).padStart(8, '0')}`,
        kind: 'charge',
        label: t.notes || t.category || 'התאמת חיוב למאפייה',
        sublabel: t.category,
        amount: amt,
        tx: t,
      });
      continue;
    }
    if (!isBakeryPaymentTx(t)) continue;
    rawEntries.push({
      id: `bakery-tx-${t.id}`,
      date: dt,
      fridayDate: t.friday_date || null,
      sortKey: `${dt}|2|${String(t.id).padStart(8, '0')}`,
      kind: 'payment',
      label: t.notes || t.category || 'תשלום למאפייה',
      sublabel: t.category,
      amount: amt,
      tx: t,
    });
  }

  rawEntries.sort((a, b) => a.sortKey.localeCompare(b.sortKey));

  // חישוב תשלומים משויכים לכל הזמנת מאפייה (קודם לפי bakery_order_id ייחודי, ואח״כ תאימות לאחור לפי friday_date / חשבונית)
  const paymentEntries = rawEntries.filter((e) => e.kind === 'payment' && e.tx);
  for (const e of rawEntries) {
    if (e.kind !== 'charge' || !e.fridayDate) continue;
    const inv = String(e.invoiceNumber || '').trim();
    const matched = paymentEntries
      .map((pe) => pe.tx!)
      .filter((tx) => {
        if (e.bakeryOrderUid && tx.bakery_order_id && tx.bakery_order_id === e.bakeryOrderUid) return true;
        if (tx.friday_date && tx.friday_date === e.fridayDate) return true;
        if (inv && tx.reference && tx.reference.trim() === inv) return true;
        return false;
      });
    e.linkedPayments = matched;
    e.linkedPaidAmount = round2(matched.reduce((s, t) => s + (Number(t.amount) || 0), 0));
  }

  let running = 0;
  let totalCharges = 0;
  let totalPaid = 0;
  const entries: BakeryLedgerEntry[] = rawEntries.map(({ sortKey: _s, ...r }) => {
    if (r.kind === 'charge') {
      totalCharges = round2(totalCharges + r.amount);
      running = round2(running + r.amount);
    } else {
      totalPaid = round2(totalPaid + r.amount);
      running = round2(running - r.amount);
    }
    return { ...r, runningBalance: running };
  });

  return {
    totalCharges,
    totalPaid,
    openBalance: round2(totalCharges - totalPaid),
    entries: entries.reverse(), // חדש למעלה עם יתרה מצטברת כרונולוגית
  };
}
