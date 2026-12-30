export interface GuestSession {
  customerId: number;
  name: string;
  phone: string;
  orderIds: number[];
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
    const orderIds = Array.isArray(parsed.orderIds)
      ? Array.from(new Set(parsed.orderIds.map((id) => Number(id)).filter((n) => n > 0)))
      : [];
    return {
      customerId: Number(parsed.customerId),
      name: String(parsed.name || '').trim(),
      phone: String(parsed.phone || '').trim(),
      orderIds,
      updatedAt: String(parsed.updatedAt || new Date().toISOString()),
    };
  } catch {
    return null;
  }
}

export function saveGuestSession(input: {
  customerId: number;
  name?: string;
  phone?: string;
  orderId?: number;
  orderIds?: number[];
}): GuestSession | null {
  const cid = Number(input.customerId || 0);
  if (!Number.isInteger(cid) || cid <= 0) return null;
  const existing = loadGuestSession();
  const mergedIds = new Set<number>(
    existing && existing.customerId === cid ? existing.orderIds : []
  );
  if (input.orderId && Number(input.orderId) > 0) mergedIds.add(Number(input.orderId));
  if (Array.isArray(input.orderIds)) {
    for (const id of input.orderIds) {
      if (Number(id) > 0) mergedIds.add(Number(id));
    }
  }
  const next: GuestSession = {
    customerId: cid,
    name:
      input.name !== undefined
        ? String(input.name).trim()
        : existing && existing.customerId === cid
        ? existing.name
        : '',
    phone:
      input.phone !== undefined
        ? String(input.phone).trim()
        : existing && existing.customerId === cid
        ? existing.phone
        : '',
    orderIds: Array.from(mergedIds),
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
