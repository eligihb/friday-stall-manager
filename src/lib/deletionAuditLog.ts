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
  entityName?: string;
}

export const LEDGER_DELETION_LOG_KEY = 'fsm_ledger_deletion_log_v1';

export function loadDeletionAuditLog(ledgerType?: DeletionLedgerType): LedgerDeletionLogEntry[] {
  try {
    const raw = localStorage.getItem(LEDGER_DELETION_LOG_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const list = parsed as LedgerDeletionLogEntry[];
    const filtered = ledgerType ? list.filter((e) => e.ledgerType === ledgerType) : list;
    return filtered.sort((a, b) => String(b.deletedAt).localeCompare(String(a.deletedAt)));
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
