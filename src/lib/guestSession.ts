export interface GuestSession {
  customerId: number;
  updatedAt: string;
}

export interface OrderDraft {
  customerId: number;
  step: 1 | 2 | 3 | 4;
  fridayDate: string;
  quantities: Record<number, number>;
  selectedFlavors: Record<number, string>;
  payAtStall: boolean;
  prepayMethod: 'bit' | 'paybox' | 'transfer' | 'other';
  paymentReference: string;
  notes: string;
  updatedAt: string;
}

const GUEST_SESSION_STORAGE_KEY = 'fsm_guest_session_v1';
const ORDER_DRAFT_STORAGE_KEY = 'fsm_order_draft_v1';

export function loadGuestSession(): GuestSession | null {
  try {
    const raw = window.localStorage.getItem(GUEST_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GuestSession> | null;
    if (!parsed || !Number.isInteger(Number(parsed.customerId)) || Number(parsed.customerId) <= 0) {
      return null;
    }
    return {
      customerId: Number(parsed.customerId),
      updatedAt: String(parsed.updatedAt || new Date().toISOString()),
    };
  } catch {
    return null;
  }
}

/**
 * שומר ב-localStorage אך ורק מצביע סשן (`customerId`) אל האלפון (`customers`) — ללא העתק מקביל של שם או טלפון.
 */
export function saveGuestSession(input: {
  customerId: number;
  name?: string;
  phone?: string;
  orderId?: number;
  orderIds?: number[];
}): GuestSession | null {
  const cid = Number(input.customerId || 0);
  if (!Number.isInteger(cid) || cid <= 0) return null;
  const next: GuestSession = {
    customerId: cid,
    updatedAt: new Date().toISOString(),
  };
  try {
    window.localStorage.setItem(GUEST_SESSION_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage errors
  }
  return next;
}

export function clearGuestSession(): void {
  try {
    window.localStorage.removeItem(GUEST_SESSION_STORAGE_KEY);
    window.localStorage.removeItem(ORDER_DRAFT_STORAGE_KEY);
  } catch {
    // ignore
  }
}

export function loadOrderDraft(customerId?: number | null): OrderDraft | null {
  try {
    const raw = window.localStorage.getItem(ORDER_DRAFT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<OrderDraft> | null;
    if (!parsed || typeof parsed !== 'object') return null;
    const draftCid = Number(parsed.customerId || 0);
    if (customerId && Number(customerId) > 0 && draftCid !== Number(customerId)) {
      return null;
    }
    const quantities = parsed.quantities && typeof parsed.quantities === 'object' ? parsed.quantities : {};
    const hasItems = Object.values(quantities).some((q) => Number(q) > 0);
    if (!hasItems) return null;
    const rawStep = Number(parsed.step || 2);
    const safeStep: 1 | 2 | 3 | 4 =
      rawStep === 1 || rawStep === 2 || rawStep === 3 || rawStep === 4 ? rawStep : 2;
    return {
      customerId: draftCid,
      step: safeStep,
      fridayDate: String(parsed.fridayDate || ''),
      quantities,
      selectedFlavors:
        parsed.selectedFlavors && typeof parsed.selectedFlavors === 'object'
          ? parsed.selectedFlavors
          : {},
      payAtStall: Boolean(parsed.payAtStall),
      prepayMethod:
        parsed.prepayMethod === 'bit' ||
        parsed.prepayMethod === 'paybox' ||
        parsed.prepayMethod === 'transfer' ||
        parsed.prepayMethod === 'other'
          ? parsed.prepayMethod
          : 'bit',
      paymentReference: String(parsed.paymentReference || ''),
      notes: String(parsed.notes || ''),
      updatedAt: String(parsed.updatedAt || new Date().toISOString()),
    };
  } catch {
    return null;
  }
}

export function saveOrderDraft(draft: Omit<OrderDraft, 'updatedAt'>): void {
  try {
    const payload: OrderDraft = {
      ...draft,
      updatedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(ORDER_DRAFT_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore
  }
}

export function clearOrderDraft(customerId?: number | null): void {
  try {
    if (customerId && Number(customerId) > 0) {
      const existing = loadOrderDraft();
      if (existing && existing.customerId !== Number(customerId)) return;
    }
    window.localStorage.removeItem(ORDER_DRAFT_STORAGE_KEY);
  } catch {
    // ignore
  }
}
