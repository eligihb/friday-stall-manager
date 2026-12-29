import { scheduleCloudPush } from './supabaseSync';

export type DeletionLedgerType = 'bakery' | 'user' | 'expenses';

export interface LedgerDeletionLogEntry {
  id: string;
  deletedAt: string;
  ledgerType: DeletionLedgerType;
  targetLabel: string;
  amount: number;
  deletedBy: string;
  reason: string;
  entityId?: string | number | null;
  entityName?: string;
}

export interface DeletionLogEntityFilter {
  entityId?: string | number | null;
  entityName?: string | null;
}

export const LEDGER_DELETION_LOG_KEY = 'fsm_ledger_deletion_log_v1';

export function filterDeletionAuditLog(
  entries: LedgerDeletionLogEntry[],
  ledgerType?: DeletionLedgerType,
  entityFilter?: DeletionLogEntityFilter
): LedgerDeletionLogEntry[] {
  let list = ledgerType ? entries.filter((e) => e.ledgerType === ledgerType) : entries;
  if (entityFilter && entityFilter.entityId !== undefined && entityFilter.entityId !== null) {
    const targetId = String(entityFilter.entityId);
    const targetName = String(entityFilter.entityName || '').trim();
    list = list.filter((e) => {
      if (e.entityId !== undefined && e.entityId !== null && String(e.entityId).trim() !== '') {
        return String(e.entityId) === targetId;
      }
      // תאימות לאחור לרשומות ישנות ללא entityId: התאמה מדויקת לשם הישות בלבד
      return Boolean(targetName) && String(e.entityName || '').trim() === targetName;
    });
  }
  return [...list].sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));
}

export function loadDeletionAuditLog(
  ledgerType?: DeletionLedgerType,
  entityFilter?: DeletionLogEntityFilter
): LedgerDeletionLogEntry[] {
  try {
    const raw = localStorage.getItem(LEDGER_DELETION_LOG_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return filterDeletionAuditLog(parsed as LedgerDeletionLogEntry[], ledgerType, entityFilter);
  } catch {
    return [];
  }
}

export function appendDeletionAuditLog(entry: Omit<LedgerDeletionLogEntry, 'id' | 'deletedAt'>): LedgerDeletionLogEntry {
  const full: LedgerDeletionLogEntry = {
    ...entry,
    id: `del_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    deletedAt: new Date().toISOString(),
  };
  try {
    const existing = loadDeletionAuditLog();
    const next = [full, ...existing].slice(0, 300);
    localStorage.setItem(LEDGER_DELETION_LOG_KEY, JSON.stringify(next));
    scheduleCloudPush();
  } catch {
    // ignore
  }
  return full;
}
