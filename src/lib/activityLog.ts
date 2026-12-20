import type { UserPermissions } from '../types';
import { scheduleCloudPush } from './supabaseSync';

export const ACTIVITY_LOG_KEY = 'fsm_activity_log_v1';
const MAX_LOG_ENTRIES = 300;

export interface ActivityLogEntry {
  id: string;
  timestamp: string;
  actorId: number;
  actorName: string;
  actorRole: string;
  action: string;
  targetLabel: string;
  details?: string;
  previousValue?: string;
  newValue?: string;
  reason?: string;
}

export type PermissionPresetKey = 'staff' | 'manager' | 'supplier' | 'bakery' | 'admin';

export const PERMISSION_PRESET_LABELS: Record<PermissionPresetKey, string> = {
  staff: 'משתמש / עובד',
  manager: 'מנהל',
  supplier: 'ספק',
  bakery: 'יצרן - מאפייה',
  admin: 'מנהל ראשי',
};

export const PERMISSION_ITEMS: Array<{ key: keyof UserPermissions; label: string }> = [
  { key: 'viewOrders', label: 'צפייה בהזמנות' },
  { key: 'createEditOrders', label: 'יצירה ועריכת הזמנות' },
  { key: 'deleteOrders', label: 'מחיקת הזמנות' },
  { key: 'accessSubsidized', label: 'גישה למסובסדות והדבקה חופשית' },
  { key: 'bakeryPlanning', label: 'תכנון והזמנה למאפייה' },
  { key: 'cashAndWaste', label: 'פתיחה וסגירת קופה ופחת' },
  { key: 'viewProfitLoss', label: 'צפייה ברווח והפסד וכספים' },
  { key: 'editBusinessSettings', label: 'עריכת הגדרות עסק ומחירון' },
  { key: 'manageUsers', label: 'ניהול משתמשים והרשאות' },
];

export const ROLE_DEFAULT_PERMISSIONS: Record<PermissionPresetKey, UserPermissions> = {
  admin: {
    viewOrders: true,
    createEditOrders: true,
    deleteOrders: true,
    accessSubsidized: true,
    bakeryPlanning: true,
    cashAndWaste: true,
    viewProfitLoss: true,
    editBusinessSettings: true,
    manageUsers: true,
  },
  manager: {
    viewOrders: true,
    createEditOrders: true,
    deleteOrders: true,
    accessSubsidized: true,
    bakeryPlanning: true,
    cashAndWaste: true,
    viewProfitLoss: true,
    editBusinessSettings: false,
    manageUsers: false,
  },
  staff: {
    viewOrders: true,
    createEditOrders: true,
    deleteOrders: false,
    accessSubsidized: true,
    bakeryPlanning: true,
    cashAndWaste: true,
    viewProfitLoss: false,
    editBusinessSettings: false,
    manageUsers: false,
  },
  supplier: {
    viewOrders: true,
    createEditOrders: false,
    deleteOrders: false,
    accessSubsidized: false,
    bakeryPlanning: false,
    cashAndWaste: false,
    viewProfitLoss: false,
    editBusinessSettings: false,
    manageUsers: false,
  },
  bakery: {
    viewOrders: true,
    createEditOrders: false,
    deleteOrders: false,
    accessSubsidized: false,
    bakeryPlanning: true,
    cashAndWaste: false,
    viewProfitLoss: false,
    editBusinessSettings: false,
    manageUsers: false,
  },
};

export function getEffectivePermissions(
  role: string,
  roleLabel?: string,
  explicit?: Partial<UserPermissions>
): UserPermissions {
  const presetKey: PermissionPresetKey =
    role === 'admin'
      ? 'admin'
      : roleLabel === 'מנהל'
      ? 'manager'
      : roleLabel === 'יצרן - מאפייה'
      ? 'bakery'
      : role === 'supplier'
      ? 'supplier'
      : 'staff';
  return {
    ...ROLE_DEFAULT_PERMISSIONS[presetKey],
    ...(explicit || {}),
  };
}

export function loadActivityLog(): ActivityLogEntry[] {
  try {
    const raw = localStorage.getItem(ACTIVITY_LOG_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function appendActivityLog(
  entry: Omit<ActivityLogEntry, 'id' | 'timestamp'>,
  syncCloud = true
): ActivityLogEntry {
  const full: ActivityLogEntry = {
    ...entry,
    id: `act-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    timestamp: new Date().toISOString(),
  };
  try {
    const existing = loadActivityLog();
    const next = [full, ...existing].slice(0, MAX_LOG_ENTRIES);
    localStorage.setItem(ACTIVITY_LOG_KEY, JSON.stringify(next));
    if (syncCloud) scheduleCloudPush();
  } catch {
    // ignore
  }
  return full;
}

export function getUserActivityLog(userId: number): ActivityLogEntry[] {
  return loadActivityLog().filter((e) => String(e.actorId) === String(userId));
}

export function formatAuditTimestamp(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  return d.toLocaleString('he-IL', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}
