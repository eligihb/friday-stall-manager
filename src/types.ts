export type UserRole = 'admin' | 'staff' | 'supplier' | 'customer';

export interface UserPermissions {
  viewOrders: boolean;
  createEditOrders: boolean;
  deleteOrders: boolean;
  accessSubsidized: boolean;
  bakeryPlanning: boolean;
  cashAndWaste: boolean;
  viewProfitLoss: boolean;
  editBusinessSettings: boolean;
  manageUsers: boolean;
}

export interface UserAuditRef {
  id: number;
  name: string;
  role: string;
}

export interface User {
  id: number;
  /** מס' לקוח מספרי קבוע ורציף (1001+) — תואם אחורה, אינו תלוי באינדקס תצוגה */
  customerNumber?: number;
  /** מזהה UUID ייחודי קבוע (usr_<uuid>) — עמיד בפני התנגשויות ושינויי שם */
  uid?: string;
  name: string;
  phone: string;
  email: string;
  role: UserRole;
  roleLabel?: string;
  permissions?: UserPermissions;
  balance: number;
  notes: string;
  is_active?: boolean;
  mustChangePassword?: boolean;
  discount_percent?: number;
  fixed_discount?: number;
  discount_note?: string;
  custom_prices?: Record<number, number>;
  /** סוג לקוח ידני (אופציונלי). אם לא מוגדר — נגזר בזמן קריאה (ראו lib/customerTypes) */
  customer_type?: CustomerType | null;
  /** ברירת מחדל לתמחור בהזמנות של משלם/לקוח זה */
  default_pricing_mode?: DefaultPricingMode;
  created_at?: string;
}

export type DefaultPricingMode = 'regular' | 'cost' | 'custom';

export type CustomerType = 'bakery' | 'supplier' | 'vip_regular' | 'regular' | 'casual';

export type WasteType = 'none' | 'full' | 'partial';
export type SaleFormat = 'unit' | 'pack' | 'tray';

export interface Product {
  id: number;
  sku?: string;
  name: string;
  sale_format?: SaleFormat;
  base_product_id?: number | null;
  units_per_pack?: number;
  cost_price?: number;
  supplier_price?: number;
  preorder_price?: number;
  subsidized_price?: number;
  customer_price?: number;
  image_url?: string | null;
  sort_order?: number;
  waste_type?: WasteType;
  waste_percentage?: number;
  is_active: boolean;
}

export interface AdminProduct {
  id: number;
  sku?: string;
  name: string;
  sale_format?: SaleFormat;
  base_product_id?: number | null;
  units_per_pack?: number;
  cost_price: number;
  supplier_price: number;
  preorder_price: number;
  subsidized_price?: number;
  customer_price: number;
  image_url?: string | null;
  sort_order?: number;
  waste_type?: WasteType;
  waste_percentage?: number;
  is_active: boolean;
  flavors?: string[];
}

export interface ProductPriceHistoryEntry {
  id: number;
  product_id: number;
  effective_date: string;
  cost_price: number;
  supplier_price: number;
  preorder_price: number;
  subsidized_price?: number;
  customer_price: number;
  created_at: string;
}

export interface OrderItem {
  id: number;
  order_id: number;
  product_id: number;
  product_name: string;
  quantity: number;
  unit_price_snapshot: number;
  list_price_snapshot?: number;
  cost_price_snapshot?: number;
  /** גובה הסבסוד ליח' — רלוונטי להזמנות מסובסדות בלבד */
  subsidy_amount_per_unit?: number;
}

export type OrderType = 'customer' | 'supplier' | 'charity' | 'special';
export type OrderPriceTier = 'preorder_price' | 'customer_price' | 'supplier_price' | 'charity';
export type OrderSource = 'manual' | 'auto';
export type OrderStatus =
  | 'awaiting_approval'
  | 'pending'
  | 'received'
  | 'ready'
  | 'delivered'
  | 'cancel_pending'
  | 'cancel_requested'
  | 'cancelled'
  | 'deleted_by_vendor';

export interface SpecialSaleHistorySuggestion {
  order_id: number;
  friday_date: string;
  recipient_name: string;
  event_label: string;
  product_id: number;
  product_name: string;
  quantity: number;
  unit_price: number;
  total_line_price: number;
  order_discount_percent?: number;
  order_fixed_discount?: number;
  similarity_score: number;
}

export type OrderVisibility = 'visible_to_customer' | 'hidden_system_deleted';
export type CancellationKind = 'customer_request' | 'system_delete' | 'permanent_delete';
export type CustomerPaymentChoice = 'bit' | 'cash' | 'bank_transfer' | 'pay_at_stall';

export interface PaymentSubmission {
  id: string;
  orderId: number;
  customerId: string;
  method: CustomerPaymentChoice;
  declaredAmount: number;
  approvedAmount?: number;
  receiptUrlOrData?: string;
  status: 'pending_approval' | 'approved' | 'deleted' | 'cleared_unpaid';
  createdAt: string;
  reviewedAt?: string;
  reviewedBy?: string;
  note?: string;
}

export interface OrderAuditEntry {
  id: string;
  orderId: number;
  at: string;
  actor: 'customer' | 'admin';
  actorName?: string;
  addedItems: Array<{ label: string; qty: number }>;
  removedItems: Array<{ label: string; qty: number }>;
  priceBefore: number;
  priceAfter: number;
  summary: string;
}

export interface Order {
  id: number;
  /** מזהה UUID ייחודי קבוע (ord_<uuid>) */
  uid?: string;
  /** קוד תצוגה קצר ורץ (#92, #A01) — לתצוגה בלבד; המערכת עובדת לפי id/uid */
  display_code?: string;
  user_id: number | null;
  /** מזהה UUID של הלקוח המשויך (usr_<uuid>) */
  customer_uid?: string | null;
  user_name?: string | null;
  user_phone?: string | null;
  /** משלם מרוכז (אופציונלי — למשל יאיר שרפי עבור הזמנות מסובסדות/כולל) */
  payer_id?: number | null;
  payer_name?: string | null;
  subsidized_entity_id?: number | null;
  recipient_name: string;
  friday_date: string;
  /** תאריך אספקה בפועל להזמנת אמצע שבוע (אופציונלי — משויך אוטומטית לשישי הקרוב ב-friday_date) */
  delivery_date?: string | null;
  order_type: OrderType;
  price_tier?: OrderPriceTier;
  special_event_label?: string | null;
  source?: OrderSource;
  recurring_template_id?: string | null;
  /** אגד הזמנות (הזמנה מפוצלת): מזהה ושם משותף לכל תתי-ההזמנות באגד */
  bundle_id?: string | null;
  bundle_name?: string | null;
  /** אישור חריג מהמנהל לפתוח עריכה/ביטול ללקוח גם לאחר חמישי בחצות */
  allow_late_override?: boolean;
  /** חותמת זמן שליחה בוואטסאפ (ISO) — מקור אמת יחיד לסטטוס "נשלח בוואטסאפ ✓" */
  whatsapp_sent_at?: string | null;
  /** ערוץ שליחת ההזמנה: וואטסאפ או שליחה ישירה מהאתר ללא וואטסאפ */
  sentChannel?: 'whatsapp' | 'direct';
  delivery_fee: number;
  credit_discount: number;
  fixed_discount?: number;
  discount_percent?: number;
  manager_discount_note?: string;
  /** סה"כ גובה הסבסוד לכל ההזמנה — רלוונטי להזמנות מסובסדות בלבד */
  total_subsidy_amount?: number;
  include_vat?: boolean;
  vat_amount?: number;
  total_amount: number;
  paid_amount: number;
  status: OrderStatus;
  notes: string;
  created_at: string;
  items: OrderItem[];
  /** שדות אופציונליים לתאימות לאחור — חוזה אחיד (orderState.ts) */
  bitClickedAt?: string | null;
  selectedPaymentMethod?: CustomerPaymentChoice | null;
  /** החרגת הזמנה ספציפית מכיסוי FIFO אוטומטי מיתרת זכות לאחר סימון מפורש "לא שולם" ע"י מנהל (אינו משנה את יתרת הלקוח הכללית) */
  excludeFromAutoCreditCoverage?: boolean;
  /** מועד סימון מפורש "לא שולם" ע"י מנהל (ISO) — מונע מדיווח Bit ישן להחזיר ל-pending_approval */
  manuallyMarkedUnpaidAt?: string | null;
  /** שם המנהל שסימן "לא שולם" */
  manuallyMarkedUnpaidBy?: string | null;
  whatsappMarkedSentAt?: string | null;
  visibility?: OrderVisibility;
  deletedAt?: string | null;
  cancelKind?: CancellationKind | null;
  cancelReason?: string | null;
  stockDeducted?: boolean;
  paymentSubmissions?: PaymentSubmission[];
  auditLog?: OrderAuditEntry[];
  priceOverrides?: Record<number, number>;
  estimated_cost?: number;
  /** מי ביטל את ההזמנה (המוכר או הלקוח) */
  cancelled_by?: 'vendor' | 'customer' | null;
  cancelled_at?: string | null;
  /** סיבת ביטול ההזמנה (שדה היסטורי תואם לאחור) */
  cancellation_reason?: string | null;
  /** קוד סיבת ביטול מובנה (תואם לאחור) */
  cancellationReason?:
    | 'customer_request'
    | 'customer_changed_mind'
    | 'wrong_order'
    | 'test_order'
    | 'duplicate_order'
    | 'admin_delete'
    | string
    | null;
  /** נראות הביטול ללקוח: 'customer' = גלוי ללקוח | 'hidden' = מחיקת מנהל מוסתרת מהלקוח */
  cancellationVisibility?: 'customer' | 'hidden' | null;
  /** הסטטוס שלפני בקשת הביטול (לשחזור במקרה של דחיית בקשת ביטול) */
  cancellationPreviousStatus?: OrderStatus | null;
  cancellationRequestedAt?: string | null;
  cancellationResolvedAt?: string | null;
  cancellationResolvedBy?: string | null;
  cancellationNote?: string | null;
  /** היסטוריית עריכות הזמנה (סכום קודם -> סכום חדש) */
  editHistory?: Array<{
    editedAt: string;
    editedBy: string;
    editedByRole: 'customer' | 'admin' | string;
    previousTotal: number;
    newTotal: number;
    note?: string;
  }>;
  /** תמצית העריכה האחרונה להצגה בכרטיס ובמודאל תשלום */
  lastEditSummary?: string | null;
  /** אופן הטיפול בתשלום בעת ביטול ההזמנה */
  cancellation_payment_resolution?: 'credit_kept' | 'refund_manual' | 'pending_rejected' | 'unpaid' | null;
  /** ערכים לפני הביטול — לצורך שחזור הזמנה שבוטלה בטעות */
  pre_cancel_total?: number | null;
  pre_cancel_paid?: number | null;
  pre_cancel_status?: OrderStatus | null;
  /** מעקב עריכה ע"י הלקוח */
  last_edited_by_customer_at?: string | null;
  previous_items?: OrderItemSnapshot[] | null;
  previous_total?: number | null;
  /** מעקב יצירה/עדכון (גלוי למנהל ראשי בלבד) */
  created_by?: UserAuditRef | null;
  updated_by?: UserAuditRef | null;
  updated_at?: string | null;
  /** הזמנת בדיקה (דמה) ממצב "צפה כמשתמש" — מוחרגת לחלוטין ממאפייה, כרטסות ו-P&L */
  is_test_order?: boolean;
  /** צילום מסך אסמכתא (דחוס, data URL) לתשלום דיגיטלי */
  payment_proof_image?: string | null;
  /** מספר אסמכתא אופציונלי */
  payment_reference?: string | null;
  /** האם התשלום של ההזמנה כבר נספר בתוך סגירת הדוכן (מניעת כפל תקבולים) */
  included_in_stall_closing?: boolean;
  /** תאריך סגירת הדוכן שבו הכסף נספר (YYYY-MM-DD) */
  stall_closing_date?: string | null;
}

export interface OrderItemSnapshot {
  product_id: number;
  product_name: string;
  quantity: number;
  unit_price: number;
}

export type PaymentMethod = 'cash' | 'bit' | 'paybox' | 'transfer' | 'credit_card' | 'check' | 'other';

export interface SupplierPaymentReport {
  id: number;
  supplier_id: number;
  supplier_name: string;
  amount: number;
  payment_method: PaymentMethod;
  status: 'pending' | 'approved' | 'rejected';
  notes: string;
  created_at: string;
  approved_at?: string | null;
  approved_by?: string | null;
}

export interface TransactionEditHistoryEntry {
  edited_at: string;
  edited_by?: string;
  previous_amount: number;
  previous_method: PaymentMethod;
  previous_notes: string;
}

export type ExpenseScope = 'friday_direct' | 'period_overhead';

export interface Transaction {
  id: number;
  /** מזהה UUID ייחודי קבוע (pay_<uuid> או exp_<uuid>) */
  uid?: string;
  date: string;
  /** תאריך תשלום בפועל (YYYY-MM-DD) — מופרד לחלוטין מתאריך יום השישי של ההזמנה */
  paymentDate?: string | null;
  friday_date: string | null;
  type: 'income' | 'expense';
  category: string;
  payment_method: PaymentMethod;
  amount: number;
  user_id: number | null;
  /** מזהה UUID של הלקוח/ספק המשויך */
  customer_uid?: string | null;
  /** מזהה UUID של הזמנת המאפייה המשויכת (bak_<uuid>) */
  bakery_order_id?: string | null;
  user_name?: string | null;
  notes: string;
  /** אסמכתא / מספר צ'ק */
  reference?: string;
  /** תאריך פירעון לצ'ק (אם עתידי — מוצג כדחוי) */
  due_date?: string | null;
  /** שיוך התשלום: כללי (סגירת יתרה), לפי שישי, או להזמנה ספציפית */
  allocation_type?: 'general' | 'friday' | 'order';
  order_id?: number | null;
  split_group_id?: string | null;
  /** תיעוד היסטורי של עריכות תשלום בדיעבד */
  edit_history?: TransactionEditHistoryEntry[];
  /** צילום מסך אסמכתא/קבלה (דחוס, data URL) */
  payment_proof_image?: string | null;
  /** מספר אסמכתא (שדה ייעודי לתאימות מלאה עם הזמנות וכרטסת) */
  payment_reference?: string | null;
  /** האם התשלום כבר נספר בסגירת הקופה של הדוכן (למניעת כפל תקבולים ב-P&L) */
  included_in_stall_closing?: boolean;
  /** תאריך סגירת הדוכן שבה התשלום נספר (YYYY-MM-DD) */
  stall_closing_date?: string | null;
  /** סיווג שכבת הוצאה: ישירה לשישי (מאפייה/עובד/דלק) או כללית/תקופתית/גדולה */
  expense_scope?: ExpenseScope;
  /** מזהה תבנית הוצאה מתחדשת אם השורה נוצרה אוטומטית */
  recurring_expense_template_id?: number | null;
  /** מפתח אידמפוטנטי למניעת כפילויות: exp_rec_<templateId>_<date> */
  recurring_key?: string | null;
  /** האם ההוצאה שולמה בפועל (לכפתור מהיר ✓ סמן שולם בשורות מתחדשות) */
  is_paid?: boolean;
  /** סטטוס תשלום: unpaid = חובה פתוחה, paid = שולם/אושר בפועל, pending = ממתין לאישור מנהל, refunded = הוחזר ללקוח */
  status?: 'paid' | 'unpaid' | 'pending' | 'refunded';
  /** האם זו יתרת פתיחה בזכות (מחוץ לתזרים ההכנסות השוטף, אך נספרת בזכות הלקוח ובקיזוז FIFO) */
  is_opening_balance?: boolean;
  /** תאריך החזר התשלום (YYYY-MM-DD) כאשר status === 'refunded' */
  refunded_at?: string | null;
  /** סיבת/הערת החזר (אופציונלי) */
  /** האם זו תנועת היפוך/ביטול נפרדת (Append-Only) המקושרת לתנועת מקור שאושרה */
  is_reversal?: boolean;
  /** מזהה התנועה המקורית שאותה תנועת היפוך זו מבטלת (מונע היפוך כפול) */
  reversal_of_tx_id?: number | null;
  /** מזהה UUID של התנועה המקורית */
  reversal_of_tx_uid?: string | null;
  /** מי ביצע את תנועת ההיפוך */
  reversed_by?: string | null;
  /** מועד ביצוע ההיפוך (ISO) */
  reversed_at?: string | null;
  refund_reason?: string | null;
  /** חותמת זמן רישום ההוצאה (למשל YYYY-MM-DDT06:00:00) */
  occurred_at?: string | null;
  /** חותמת זמן תשלום בפועל */
  paid_at?: string | null;
  /** האם שעת התשלום נרשמה אוטומטית (עכשיו) או ידנית */
  paid_time_mode?: 'auto' | 'manual' | null;
  /** מפתח אידמפוטנטיות למניעת כפילויות בלחיצה כפולה/רענון */
  idempotency_key?: string | null;
}

export interface FixedExpense {
  id: number;
  /** מזהה UUID ייחודי קבוע (exp_<uuid>) */
  uid?: string;
  name: string;
  amount: number;
  frequency: 'weekly' | 'monthly';
  /** כל כמה שבועות / חודשים (ברירת מחדל 1) */
  interval_count?: number;
  /** תאריך התחלה — אסור לייצר תנועות לפני תאריך זה */
  start_date?: string;
  /** שעת רישום אוטומטי בשעון ישראל (ברירת מחדל 06:00) */
  scheduled_time?: string;
  /** קטגוריה להוצאה (מאפייה / עובד / דלק / אריזות / ציוד / אחר) */
  category?: string;
  /** שכבת הוצאה: ישירה לשישי או כללית/תקופתית */
  scope?: ExpenseScope;
  payment_method: PaymentMethod;
  is_active: boolean;
  /** תאריכים שנמחקו/דולגו ידנית כדי שלא ייווצרו שוב */
  skipped_dates?: string[];
}

export interface FridayInventoryItem {
  product_id: number;
  product_name: string;
  cost_price: number;
  customer_price: number;
  supplier_qty: number;
  customer_qty: number;
  charity_qty: number;
  bakery_order_qty?: number;
  ordered_total: number;
  extra_stall_qty: number;
  total_to_bake: number;
}

export interface SubsidizedEntity {
  id: number;
  name: string;
  phone: string;
  notes: string;
  is_active: boolean;
  total_orders: number;
  total_units: number;
  total_cost: number;
  total_paid: number;
  net_subsidy_gap: number;
}

export interface SubsidizedPayment {
  id: number;
  entity_id: number;
  entity_name: string;
  date: string;
  amount: number;
  payment_method: PaymentMethod;
  notes: string;
  created_at?: string;
}

export interface SubsidizedOverviewResponse {
  entities: SubsidizedEntity[];
  payments: SubsidizedPayment[];
  totals: {
    total_cost: number;
    total_paid: number;
    net_subsidy_expense: number;
    total_units: number;
  };
}

export interface WasteLogItem {
  product_id: number;
  product_name: string;
  waste_type: WasteType;
  waste_percent: number;
  cost_price: number;
  quantity: number;
  line_cost: number;
  notes: string;
}

export interface WasteLogResponse {
  friday_date: string;
  items: WasteLogItem[];
  total_waste_units: number;
  total_waste_cost: number;
}

export interface BakeryProfile {
  bakeryName: string;
  contactName: string;
  phone: string;
  address: string;
  paymentTerms: string;
}

export interface BusinessSettings {
  business_name: string;
  business_address?: string;
  pickup_hours?: string;
  order_phone?: string;
  admin_whatsapp_phone: string;
  /** alias קנוני לוואטסאפ המוכר לקבלת הזמנות לקוחות (אליה) — מסונכרן עם admin_whatsapp_phone */
  seller_whatsapp_phone?: string;
  enabled_payment_methods?: PaymentMethod[];
  default_delivery_fee: number;
  free_delivery_threshold?: number;
  whatsapp_footer: string;
  bakeryProfile?: BakeryProfile;
  bakeryInvoices?: Record<string, string>;
}

export interface PaymentBucket {
  in: number;
  out: number;
  net: number;
}

export interface PnlReportResponse {
  period: { mode: 'friday' | 'month' | 'custom'; label: string };
  pnl: {
    customer_orders_revenue: number;
    supplier_orders_revenue: number;
    walkin_stall_cash: number;
    walkin_stall_bit?: number;
    walkin_stall_paybox: number;
    walkin_stall_transfer: number;
    walkin_stall_revenue: number;
    total_revenue: number;
    orders_cogs: number;
    extra_stall_cogs: number;
    extra_stall_units: number;
    total_cogs: number;
    waste_cost: number;
    waste_units: number;
    gross_profit: number;
    gross_margin_pct: number;
    variable_expenses: number;
    bakery_cash_purchases: number;
    expense_breakdown: Array<{ category: string; amount: number }>;
    prorated_fixed_expenses: number;
    prorated_fixed_items: Array<{
      id: number;
      name: string;
      frequency: 'weekly' | 'monthly';
      base_amount: number;
      prorated_amount: number;
    }>;
    posted_fixed_expenses: number;
    net_profit: number;
    net_margin_pct: number;
  };
  subsidized: {
    period_cost: number;
    period_units: number;
    period_receipts: number;
    period_net_expense: number;
    cumulative_cost: number;
    cumulative_receipts: number;
    cumulative_net_expense: number;
    entities: Array<{
      id: number;
      name: string;
      period_cost: number;
      period_receipts: number;
      period_net_gap: number;
      cumulative_net_gap: number;
    }>;
  };
  reconciliation: {
    cash: PaymentBucket;
    bit?: PaymentBucket;
    paybox: PaymentBucket;
    transfer: PaymentBucket;
    digital_combined: PaymentBucket;
    total_in: number;
    total_out: number;
    total_net: number;
  };
  open_balances: {
    items: User[];
    total_receivables: number;
    total_credits: number;
  };
}
