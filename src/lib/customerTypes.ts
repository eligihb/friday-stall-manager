import type { CustomerType, Order, User } from '../types';

export const CUSTOMER_TYPE_LABELS: Record<CustomerType, string> = {
  bakery: 'מאפייה (ספק רכש)',
  supplier: 'ספק (סיטונאי)',
  vip_regular: 'לקוח קבוע מיוחד',
  regular: 'לקוח קבוע',
  casual: 'לקוח מזדמן',
};

export const CUSTOMER_TYPE_BADGE: Record<CustomerType, string> = {
  bakery: 'bg-orange-100 text-orange-900 border-orange-300',
  supplier: 'bg-indigo-100 text-indigo-900 border-indigo-300',
  vip_regular: 'bg-purple-100 text-purple-900 border-purple-300',
  regular: 'bg-emerald-100 text-emerald-900 border-emerald-300',
  casual: 'bg-slate-100 text-slate-700 border-slate-300',
};

export const CUSTOMER_TYPE_ORDER: CustomerType[] = ['bakery', 'supplier', 'vip_regular', 'regular', 'casual'];

const VIP_NAME_PATTERNS = [/יאיר\s*שרפי/, /שרפי\s*יאיר/];

export function isCustomerType(v: unknown): v is CustomerType {
  return typeof v === 'string' && (CUSTOMER_TYPE_ORDER as string[]).includes(v);
}

/** סוג נגזר (ללא דריסה ידנית) */
export function deriveCustomerType(
  user: Pick<User, 'name' | 'role'>,
  orderCount = 0
): CustomerType {
  const name = String(user.name || '');
  if (VIP_NAME_PATTERNS.some((re) => re.test(name))) return 'vip_regular';
  if (user.role === 'supplier') return 'supplier';
  if (orderCount >= 2) return 'regular';
  return 'casual';
}

/** סוג אפקטיבי = דריסה ידנית ?? נגזר */
export function getEffectiveCustomerType(
  user: Pick<User, 'name' | 'role' | 'customer_type'>,
  orderCount = 0
): CustomerType {
  return isCustomerType(user.customer_type) ? user.customer_type : deriveCustomerType(user, orderCount);
}

/** ספירת הזמנות פעילות (לא בוטלו/נמחקו) לכל משתמש */
export function countOrdersByUser(orders: Pick<Order, 'user_id' | 'status'>[]): Map<number, number> {
  const m = new Map<number, number>();
  for (const o of orders) {
    if (!o.user_id || o.status === 'cancelled' || o.status === 'deleted_by_vendor') continue;
    m.set(o.user_id, (m.get(o.user_id) || 0) + 1);
  }
  return m;
}
