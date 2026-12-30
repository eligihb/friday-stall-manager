export interface GuestSession {
  customerId: number;
  updatedAt: string;
}

const GUEST_SESSION_STORAGE_KEY = 'fsm_guest_session_v1';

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
  } catch {
    // ignore
  }
}
