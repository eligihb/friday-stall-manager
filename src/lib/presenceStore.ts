import type { UserRole } from '../types';

export const PRESENCE_STORAGE_KEY = 'fsm_presence_v1';
const ONLINE_WINDOW_MS = 3 * 60 * 1000; // פעילים ב-3 הדקות האחרונות

export interface PresenceEntry {
  userId: number;
  name: string;
  role: UserRole;
  activeTab?: string;
  lastSeen: string;
}

export function loadPresenceMap(): Record<string, PresenceEntry> {
  try {
    const raw = localStorage.getItem(PRESENCE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function sendPresenceHeartbeat(entry: Omit<PresenceEntry, 'lastSeen'>): void {
  try {
    const map = loadPresenceMap();
    map[String(entry.userId)] = {
      ...entry,
      lastSeen: new Date().toISOString(),
    };
    // ניקוי רשומות ישנות מעל 24 שעות
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const [k, v] of Object.entries(map)) {
      const ts = new Date(v?.lastSeen || 0).getTime();
      if (!Number.isFinite(ts) || ts < cutoff) {
        delete map[k];
      }
    }
    localStorage.setItem(PRESENCE_STORAGE_KEY, JSON.stringify(map));
    // Intentionally no scheduleCloudPush() here: a heartbeat every 45s must not overwrite other users' changes.
  } catch {
    // ignore
  }
}

export function getOnlineUsers(withinMs = ONLINE_WINDOW_MS): PresenceEntry[] {
  const map = loadPresenceMap();
  const now = Date.now();
  return Object.values(map)
    .filter((entry) => {
      if (!entry || !entry.lastSeen) return false;
      const ts = new Date(entry.lastSeen).getTime();
      return Number.isFinite(ts) && now - ts <= withinMs;
    })
    .sort((a, b) => (b.lastSeen || '').localeCompare(a.lastSeen || ''));
}

export function formatRelativeLastSeen(iso?: string | null): string {
  if (!iso) return '—';
  const ts = new Date(iso).getTime();
  if (!Number.isFinite(ts)) return '—';
  const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (diffSec < 15) return 'ממש עכשיו';
  if (diffSec < 60) return `לפני ${diffSec} שנ׳`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `לפני ${diffMin} דק׳`;
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}
