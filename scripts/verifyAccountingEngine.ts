import assert from 'node:assert/strict';
import {
  computeBakeryLedger,
  computeFridayPnL,
  computeOrderFinancials,
  computeUserLedger,
  resolveAccountingFriday,
  resolveEffectiveUnitPrice,
} from '../src/lib/accountingEngine';
import type { AdminProduct, Order, Transaction, User } from '../src/types';

const products: AdminProduct[] = [
  {
    id: 1,
    name: 'לחוח',
    cost_price: 2.5,
    supplier_price: 3.7,
    preorder_price: 6.0,
    customer_price: 6.5,
    is_active: true,
  },
  {
    id: 2,
    name: 'סאלוף',
    cost_price: 2.5,
    supplier_price: 3.7,
    preorder_price: 6.0,
    customer_price: 6.5,
    is_active: true,
  },
  {
    id: 3,
    name: 'פרנה',
    cost_price: 4.5,
    supplier_price: 6.5,
    preorder_price: 10.0,
    customer_price: 11.0,
    is_active: true,
  },
];

const users: User[] = [
  {
    id: 10,
    name: 'לקוח פרטי א',
    phone: '0501111111',
    email: '',
    role: 'customer',
    balance: 0,
    notes: '',
    default_pricing_mode: 'regular',
  },
  {
    id: 20,
    name: 'משלם מסובסד',
    phone: '0502222222',
    email: '',
    role: 'customer',
    balance: 0,
    notes: '',
    default_pricing_mode: 'cost',
  },
  {
    id: 30,
    name: 'ספק מותאם',
    phone: '0503333333',
    email: '',
    role: 'supplier',
    balance: 0,
    notes: '',
    default_pricing_mode: 'custom',
    custom_prices: { 1: 3.4, 2: 3.5 },
  },
];

const pastNow = new Date(2026, 11, 27, 10, 0, 0); // 2026-12-27 10:00

// ============================================================================
// תרחיש 1: הזמנת לקוח רגילה + תשלום חלקי -> openBalance מדויק
// ============================================================================
{
  const ord: Order = {
    id: 101,
    user_id: 10,
    recipient_name: 'לקוח פרטי א',
    friday_date: '2026-12-18',
    order_type: 'customer',
    delivery_fee: 0,
    credit_discount: 0,
    total_amount: 120,
    paid_amount: 0,
    status: 'delivered',
    notes: '',
    created_at: '2026-12-17T10:00:00Z',
    items: [
      { id: 1, order_id: 101, product_id: 1, product_name: 'לחוח', quantity: 10, unit_price_snapshot: 6, cost_price_snapshot: 2.5 },
      { id: 2, order_id: 101, product_id: 2, product_name: 'סאלוף', quantity: 10, unit_price_snapshot: 6, cost_price_snapshot: 2.5 },
    ],
  };
  const txs: Transaction[] = [
    {
      id: 1,
      date: '2026-12-18',
      friday_date: '2026-12-18',
      type: 'income',
      category: 'תשלום מלקוח',
      payment_method: 'bit',
      amount: 50,
      user_id: 10,
      order_id: 101,
      allocation_type: 'order',
      notes: 'תשלום חלקי להזמנה #101',
    },
  ];
  const fin = computeOrderFinancials({ order: ord, products, user: users[0], transactions: txs, now: pastNow });
  assert.equal(fin.billedAmount, 120);
  assert.equal(fin.costAmount, 50);
  assert.equal(fin.paidAmount, 50);
  assert.equal(fin.openBalance, 70);
  assert.equal(fin.isCharged, true);
  console.log('✓ Test 1 passed: regular customer order + partial payment -> exact openBalance (70)');
}

// ============================================================================
// תרחיש 2: הזמנה מסובסדת (10 מארזים במחיר עלות) -> billedAmount === costAmount ולא 0
// ============================================================================
{
  const subOrder: Order = {
    id: 201,
    user_id: 20,
    payer_id: 20,
    recipient_name: 'כולל (10 מארזים)',
    friday_date: '2026-12-18',
    order_type: 'charity',
    delivery_fee: 0,
    credit_discount: 0,
    total_amount: 0, // שדה היסטורי 0 בהזמנות charity
    paid_amount: 0,
    status: 'delivered',
    notes: '',
    created_at: '2026-12-17T10:00:00Z',
    items: [
      { id: 10, order_id: 201, product_id: 1, product_name: 'לחוח', quantity: 30, unit_price_snapshot: 0, cost_price_snapshot: 2.5 },
      { id: 11, order_id: 201, product_id: 2, product_name: 'סאלוף', quantity: 30, unit_price_snapshot: 0, cost_price_snapshot: 2.5 },
      { id: 12, order_id: 201, product_id: 3, product_name: 'פרנה', quantity: 20, unit_price_snapshot: 0, cost_price_snapshot: 4.5 },
    ],
  };
  const fin = computeOrderFinancials({ order: subOrder, products, user: users[1], now: pastNow });
  // 30*2.5 + 30*2.5 + 20*4.5 = 75 + 75 + 90 = 240
  assert.equal(fin.costAmount, 240);
  assert.equal(fin.billedAmount, 240);
  assert.notEqual(fin.billedAmount, 0);
  assert.equal(fin.openBalance, 240);
  console.log('✓ Test 2 passed: subsidized order (10 packages at cost) -> billedAmount === costAmount (240)');
}

// ============================================================================
// תרחיש 3: ספק עם custom_prices + דריסה ידנית overridePrice -> סדר עדיפות נעול
// ============================================================================
{
  const supplier = users[2];
  // 1) overridePrice מנצח הכל
  const pOverride = resolveEffectiveUnitPrice({
    product: products[0],
    user: supplier,
    pricingMode: 'cost',
    overridePrice: 5.25,
    fridayDate: '2026-12-18',
  });
  assert.equal(pOverride, 5.25);

  // 2) pricingMode === 'cost' מנצח custom_prices
  const pCost = resolveEffectiveUnitPrice({
    product: products[0],
    user: supplier,
    pricingMode: 'cost',
    fridayDate: '2026-12-18',
  });
  assert.equal(pCost, 2.5);

  // 3) custom_prices של הספק מנצח מחיר ברירת מחדל
  const pCustom = resolveEffectiveUnitPrice({
    product: products[0],
    user: supplier,
    pricingMode: 'custom',
    fridayDate: '2026-12-18',
  });
  assert.equal(pCustom, 3.4);

  // 4) מוצר ללא custom_prices נופל למחיר ברירת מחדל של ספק
  const pDefaultSup = resolveEffectiveUnitPrice({
    product: products[2],
    user: supplier,
    pricingMode: 'regular',
    fridayDate: '2026-12-18',
  });
  assert.equal(pDefaultSup, 6.5);
  console.log('✓ Test 3 passed: unit price priority (override > cost > custom_prices > default)');
}

// ============================================================================
// תרחיש 4: תשלום general בכרטסת על פני 2 ימי שישי -> הקצאת FIFO סוגרת את הישן קודם ללא כפילות
// ============================================================================
{
  const orders: Order[] = [
    {
      id: 301,
      user_id: 30,
      recipient_name: 'ספק מותאם',
      friday_date: '2026-12-18',
      order_type: 'supplier',
      delivery_fee: 0,
      credit_discount: 0,
      total_amount: 1000,
      paid_amount: 0,
      status: 'delivered',
      notes: '',
      created_at: '2026-12-17T10:00:00Z',
      items: [],
    },
    {
      id: 302,
      user_id: 30,
      recipient_name: 'ספק מותאם',
      friday_date: '2026-12-25',
      order_type: 'supplier',
      delivery_fee: 0,
      credit_discount: 0,
      total_amount: 1200,
      paid_amount: 0,
      status: 'delivered',
      notes: '',
      created_at: '2026-12-24T10:00:00Z',
      items: [],
    },
  ];
  const txs: Transaction[] = [
    {
      id: 10,
      date: '2026-12-26',
      friday_date: null,
      type: 'income',
      category: 'סגירת חוב ספק',
      payment_method: 'transfer',
      amount: 1400,
      user_id: 30,
      allocation_type: 'general',
      notes: 'העברה כללית',
    },
  ];
  const ledger = computeUserLedger({
    userId: 30,
    users,
    orders,
    products,
    transactions: txs,
    now: pastNow,
  });
  assert.equal(ledger.totalDebit, 2200);
  assert.equal(ledger.totalCredit, 1400);
  assert.equal(ledger.balance, -800);
  // FIFO: 18/12 (#301) נסגרת במלואה (1000), ו-400 מוקצים ל-25/12 (#302 -> פתוח 800)
  assert.equal(ledger.paidByOrderId[301], 1000);
  assert.equal(ledger.openByOrderId[301], 0);
  assert.equal(ledger.paidByOrderId[302], 400);
  assert.equal(ledger.openByOrderId[302], 800);
  console.log('✓ Test 4 passed: general payment FIFO closes oldest Friday first without double counting');
}

// ============================================================================
// תרחיש 5: computeFridayPnL עם מלאי מוזן (ללא כפל ספירה) וללא מלאי מוזן (נפילה ל-weekOrders)
// ============================================================================
{
  const weekOrders: Order[] = [
    {
      id: 401,
      user_id: 10,
      recipient_name: 'לקוח פרטי א',
      friday_date: '2026-12-18',
      order_type: 'customer',
      delivery_fee: 0,
      credit_discount: 0,
      total_amount: 120,
      paid_amount: 0,
      status: 'delivered',
      notes: '',
      created_at: '2026-12-17T10:00:00Z',
      items: [
        { id: 1, order_id: 401, product_id: 1, product_name: 'לחוח', quantity: 20, unit_price_snapshot: 6, cost_price_snapshot: 2.5 },
      ],
    },
    {
      id: 402,
      user_id: 20,
      payer_id: 20,
      recipient_name: 'כולל',
      friday_date: '2026-12-18',
      order_type: 'charity',
      delivery_fee: 0,
      credit_discount: 0,
      total_amount: 0,
      paid_amount: 0,
      status: 'delivered',
      notes: '',
      created_at: '2026-12-17T10:00:00Z',
      items: [
        { id: 2, order_id: 402, product_id: 2, product_name: 'סאלוף', quantity: 40, unit_price_snapshot: 0, cost_price_snapshot: 2.5 },
      ],
    },
  ];

  // א. עם מלאי פיזי מוזן: נכנסו 100 לחוח (2.5), נשאר 10, פחת 10 -> נמכרו 80 = 200 ₪ (לא מוסיף מעל weekOrders!)
  const pnlWithInv = computeFridayPnL({
    fridayDate: '2026-12-18',
    orders: weekOrders,
    products,
    users,
    transactions: [],
    registerNetCash: 1000,
    walkInDigital: 500,
    inventoryEnteredByProduct: { 1: 100 },
    leftoverByProduct: { 1: 10 },
    wasteByProduct: { 1: 10 },
    fixedExpenses: 100,
    oneTimeExpenses: 50,
    now: pastNow,
  });
  assert.equal(pnlWithInv.cogsSource, 'inventory');
  assert.equal(pnlWithInv.soldCogs, 200);
  assert.equal(pnlWithInv.wasteCogs, 25);
  // preOrdersRevenue = 120 (פרטי) + 100 (מסובסד עלות) = 220 -> totalRevenue = 1000 + 500 + 220 = 1720
  assert.equal(pnlWithInv.preOrdersRevenue, 220);
  assert.equal(pnlWithInv.totalRevenue, 1720);
  assert.equal(pnlWithInv.netProfit, 1720 - 200 - 25 - 100 - 50);
  // יתרות פתוחות: 120 (פרטי) + 100 (מסובסד עלות) = 220
  assert.equal(pnlWithInv.openReceivables, 220);

  // ב. ללא מלאי פיזי מוזן (כמו 18/12): נפילה אוטומטית ל-weekOrders -> soldCogs = 50 + 100 = 150 > 0
  const pnlNoInv = computeFridayPnL({
    fridayDate: '2026-12-18',
    orders: weekOrders,
    products,
    users,
    transactions: [],
    registerNetCash: 1000,
    walkInDigital: 500,
    inventoryEnteredByProduct: {},
    leftoverByProduct: {},
    wasteByProduct: {},
    fixedExpenses: 100,
    oneTimeExpenses: 50,
    now: pastNow,
  });
  assert.equal(pnlNoInv.cogsSource, 'orders_fallback');
  assert.equal(pnlNoInv.soldCogs, 150);
  assert.ok(pnlNoInv.soldCogs > 0);
  assert.equal(pnlNoInv.openReceivables, 220);
  assert.ok(pnlNoInv.openReceivables > 0);
  console.log('✓ Test 5 passed: computeFridayPnL with inventory (no double count) & without inventory (orders fallback > 0)');
}

// ============================================================================
// תרחיש 6: הזמנת יום שלישי שנמסרה ביום שלישי -> משויכת לשישי הקרוב ונכללת ב-computeFridayPnL
// ============================================================================
{
  const tuesdayDate = '2026-12-22'; // יום שלישי
  const expectedFriday = resolveAccountingFriday(tuesdayDate);
  assert.equal(expectedFriday, '2026-12-25'); // יום שישי של אותו שבוע
  assert.equal(resolveAccountingFriday('2026-12-25'), '2026-12-25'); // שישי -> אותו שישי
  assert.equal(resolveAccountingFriday('2026-12-26'), '2027-01-01'); // שבת -> שישי הבא

  const tuesdayNow = new Date(2026, 11, 22, 14, 0, 0); // שלישי ב-14:00 (לפני יום שישי!)
  const midweekOrder: Order = {
    id: 501,
    user_id: 10,
    recipient_name: 'לקוח אמצע שבוע',
    delivery_date: tuesdayDate,
    friday_date: expectedFriday,
    order_type: 'customer',
    delivery_fee: 0,
    credit_discount: 0,
    total_amount: 90,
    paid_amount: 0,
    status: 'delivered',
    notes: '',
    created_at: '2026-12-21T10:00:00Z',
    items: [
      { id: 1, order_id: 501, product_id: 1, product_name: 'לחוח', quantity: 15, unit_price_snapshot: 6, cost_price_snapshot: 2.5 },
    ],
  };

  const fin = computeOrderFinancials({ order: midweekOrder, products, user: users[0], now: tuesdayNow });
  assert.equal(fin.isCharged, true);
  assert.equal(fin.billedAmount, 90);
  assert.equal(fin.costAmount, 37.5);
  assert.equal(fin.openBalance, 90);

  const pnl = computeFridayPnL({
    fridayDate: expectedFriday,
    orders: [midweekOrder],
    products,
    users,
    transactions: [],
    registerNetCash: 0,
    walkInDigital: 0,
    fixedExpenses: 0,
    oneTimeExpenses: 0,
    now: tuesdayNow,
  });
  assert.equal(pnl.soldCogs, 37.5);
  assert.equal(pnl.openReceivables, 90);
  console.log('✓ Test 6 passed: Tuesday mid-week delivered order resolves to upcoming Friday (2026-12-25) and is included in PnL');
}

// ============================================================================
// תרחיש 7: שינוי כמות בהזמנת מאפייה שנמשכה מעדכן מיד את soldCogs ואת netProfit
// ============================================================================
{
  const basePnL = computeFridayPnL({
    fridayDate: '2026-12-25',
    orders: [],
    products,
    users,
    transactions: [],
    registerNetCash: 1000,
    walkInDigital: 0,
    inventoryEnteredByProduct: { 1: 100 }, // 100 לחוח * 2.5 = 250
    leftoverByProduct: { 1: 0 },
    wasteByProduct: {},
    fixedExpenses: 100,
    oneTimeExpenses: 0,
    now: pastNow,
  });
  assert.equal(basePnL.soldCogs, 250);
  assert.equal(basePnL.netProfit, 650);

  // הוספת 20 יחידות להזמנת מאפייה שנמשכה (100 -> 120)
  const updatedPnL = computeFridayPnL({
    fridayDate: '2026-12-25',
    orders: [],
    products,
    users,
    transactions: [],
    registerNetCash: 1000,
    walkInDigital: 0,
    inventoryEnteredByProduct: { 1: 120 }, // 120 לחוח * 2.5 = 300
    leftoverByProduct: { 1: 0 },
    wasteByProduct: {},
    fixedExpenses: 100,
    oneTimeExpenses: 0,
    now: pastNow,
  });
  assert.equal(updatedPnL.soldCogs, 300);
  assert.equal(updatedPnL.netProfit, 600);
  console.log('✓ Test 7 passed: adjusting picked-up bakery quantity immediately updates soldCogs (250->300) and netProfit (650->600)');
}

// ============================================================================
// תרחיש 8: computeBakeryLedger — הזמנת מאפייה שנמשכה + שינוי כמות + תשלום חלקי -> openBalance מדויק
// ============================================================================
{
  const bakeryTxs: Transaction[] = [
    {
      id: 901,
      date: '2026-12-26',
      friday_date: '2026-12-25',
      type: 'expense',
      category: 'תשלום למאפייה',
      payment_method: 'transfer',
      amount: 150,
      user_id: null,
      notes: 'העברה חלקית למאפייה',
    },
  ];

  // א. 100 לחוח * 2.5 = 250 ש"ח חובה, שולם 150 -> יתרה פתוחה 100
  const l1 = computeBakeryLedger({
    opsByFriday: {
      '2026-12-25': {
        fridayDate: '2026-12-25',
        bakeryOrderStatus: 'picked_up',
        supplierOrderedQty: { 1: 100 },
      },
      '2027-01-01': {
        fridayDate: '2027-01-01',
        bakeryOrderStatus: 'draft', // טיוטה לא נספרת בחיוב!
        supplierOrderedQty: { 1: 50 },
      },
    },
    products,
    transactions: bakeryTxs,
  });
  assert.equal(l1.totalCharges, 250);
  assert.equal(l1.totalPaid, 150);
  assert.equal(l1.openBalance, 100);
  assert.equal(l1.entries.length, 2);

  // ב. שינוי כמות בהזמנה שנמשכה (100 -> 120 לחוח = 300 ש"ח) -> openBalance מתעדכן מיד ל-150
  const l2 = computeBakeryLedger({
    opsByFriday: {
      '2026-12-25': {
        fridayDate: '2026-12-25',
        bakeryOrderStatus: 'picked_up',
        supplierOrderedQty: { 1: 120 },
      },
    },
    products,
    transactions: bakeryTxs,
  });
  assert.equal(l2.totalCharges, 300);
  assert.equal(l2.totalPaid, 150);
  assert.equal(l2.openBalance, 150);
  console.log('✓ Test 8 passed: computeBakeryLedger (picked_up + qty adjustment + partial payment -> exact openBalance)');
}

// ============================================================================
// תרחיש 9: תשלום יתר (1,400 ₪ על הזמנה של 1,243 ₪) -> paidAmount מוגבל ל-1,243 והעודף 157 עובר להזמנה הבאה / ליתרת זכות
// ============================================================================
{
  const ord1: Order = {
    id: 601,
    user_id: 30,
    recipient_name: 'ספק מותאם',
    friday_date: '2026-12-18',
    order_type: 'supplier',
    delivery_fee: 0,
    credit_discount: 0,
    total_amount: 1243,
    paid_amount: 0,
    status: 'delivered',
    notes: '',
    created_at: '2026-12-17T10:00:00Z',
    items: [],
  };
  const ord2: Order = {
    id: 602,
    user_id: 30,
    recipient_name: 'ספק מותאם',
    friday_date: '2026-12-25',
    order_type: 'supplier',
    delivery_fee: 0,
    credit_discount: 0,
    total_amount: 500,
    paid_amount: 0,
    status: 'delivered',
    notes: '',
    created_at: '2026-12-24T10:00:00Z',
    items: [],
  };
  const overpayTx: Transaction[] = [
    {
      id: 6001,
      date: '2026-12-18',
      friday_date: '2026-12-18',
      type: 'income',
      category: 'סגירת חוב ספק',
      payment_method: 'transfer',
      amount: 1400,
      user_id: 30,
      order_id: 601,
      allocation_type: 'order',
      notes: 'תשלום להזמנה #601',
    },
  ];

  // א. ברמת הזמנה בודדת: paidAmount מוגבל ל-1243, creditSurplus = 157
  const fin1 = computeOrderFinancials({ order: ord1, products, user: users[2], transactions: overpayTx, now: pastNow });
  assert.equal(fin1.billedAmount, 1243);
  assert.equal(fin1.paidAmount, 1243);
  assert.equal(fin1.openBalance, 0);
  assert.equal(fin1.creditSurplus, 157);

  // ב. בכרטסת עם הזמנה פתוחה נוספת (#602): העודף 157 עובר אוטומטית ב-FIFO ל-#602
  const ledTwo = computeUserLedger({
    userId: 30,
    users,
    orders: [ord1, ord2],
    products,
    transactions: overpayTx,
    now: pastNow,
  });
  assert.equal(ledTwo.paidByOrderId[601], 1243);
  assert.equal(ledTwo.openByOrderId[601], 0);
  assert.equal(ledTwo.paidByOrderId[602], 157);
  assert.equal(ledTwo.openByOrderId[602], 343);

  // ג. בכרטסת ללא הזמנות נוספות: העודף 157 נשמר כיתרת זכות (creditSurplus = 157)
  const ledOne = computeUserLedger({
    userId: 30,
    users,
    orders: [ord1],
    products,
    transactions: overpayTx,
    now: pastNow,
  });
  assert.equal(ledOne.paidByOrderId[601], 1243);
  assert.equal(ledOne.balance, 157);
  assert.equal(ledOne.creditSurplus, 157);
  console.log('✓ Test 9 passed: overpayment (1400 on 1243) caps paidAmount at 1243 & spills 157 surplus to FIFO/creditSurplus');
}

// ============================================================================
// תרחיש 10: computeFridayPnL כולל preOrdersRevenue בתוך totalRevenue ו-netProfit ללא ספירה כפולה של ביט משויך
// ============================================================================
{
  const preOrders: Order[] = [
    {
      id: 701,
      user_id: 30,
      recipient_name: 'נחמה גיאת',
      friday_date: '2026-12-18',
      order_type: 'supplier',
      delivery_fee: 0,
      credit_discount: 0,
      total_amount: 1243,
      paid_amount: 0,
      status: 'delivered',
      notes: '',
      created_at: '2026-12-17T08:00:00Z',
      items: [],
    },
    {
      id: 702,
      user_id: 20,
      payer_id: 20,
      recipient_name: 'יאיר שרפי כולל',
      friday_date: '2026-12-18',
      order_type: 'charity',
      delivery_fee: 0,
      credit_discount: 0,
      total_amount: 246.5,
      paid_amount: 0,
      status: 'delivered',
      notes: '',
      created_at: '2026-12-17T08:00:00Z',
      items: [],
    },
  ];
  // תשלום ביט ששויך להזמנה #701 לא ייספר פעמיים מעל preOrdersRevenue
  const linkedBitTx: Transaction[] = [
    {
      id: 90,
      date: '2026-12-18',
      friday_date: '2026-12-18',
      type: 'income',
      category: 'תשלום הזמנה',
      payment_method: 'bit',
      amount: 1243,
      user_id: 30,
      order_id: 701,
      notes: 'ביט משויך להזמנה #701',
    },
  ];
  const pnl = computeFridayPnL({
    fridayDate: '2026-12-18',
    orders: preOrders,
    products,
    users,
    transactions: linkedBitTx,
    registerNetCash: 1000,
    walkInDigital: 384.5,
    inventoryEnteredByProduct: { 1: 400 }, // 400 * 2.5 = 1000
    leftoverByProduct: {},
    wasteByProduct: {},
    fixedExpenses: 200,
    oneTimeExpenses: 50,
    now: pastNow,
  });
  assert.equal(pnl.preOrdersRevenue, 1489.5);
  assert.equal(pnl.totalRevenue, 2874); // 1000 + 384.5 + 1489.5 (ללא ספירה כפולה של 1243!)
  assert.equal(pnl.netProfit, 2874 - 1000 - 200 - 50); // 1624
  console.log('✓ Test 10 passed: computeFridayPnL includes preOrdersRevenue in totalRevenue & netProfit without double-counting linked Bit');
}

console.log('\n✅ All 10 accountingEngine verification tests passed!');
