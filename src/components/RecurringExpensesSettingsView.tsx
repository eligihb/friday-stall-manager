import React, { useEffect, useMemo, useState } from 'react';
import {
  Plus,
  Edit3,
  Trash2,
  RotateCcw,
  Lock,
  CheckCircle2,
  Save,
} from 'lucide-react';
import { formatFridayLabel, formatILS, getActiveWeekRange } from '../lib/format';
import {
  getEffectiveFridayRecurringExpenses,
  loadFridayOps,
  loadRecurringWeeklyExpenses,
  saveFridayOps,
  saveRecurringWeeklyExpenses,
  type RecurringWeeklyExpense,
} from '../lib/stallOpsStore';
import { pushLocalStateToCloud } from '../lib/supabaseSync';
import { useAuth } from '../context/AuthContext';
import { useFriday } from '../context/FridayContext';
import { FridaySelector } from './FridaySelector';

export function RecurringExpensesSettingsView() {
  const { user: currentUser } = useAuth();
  const isSuperAdmin = currentUser?.role === 'admin';
  const { fridayDate: globalFriday, triggerRefresh } = useFriday();

  const [selectedFriday, setSelectedFriday] = useState(
    () => globalFriday || getActiveWeekRange().fridayDate
  );
  const [expenses, setExpenses] = useState<RecurringWeeklyExpense[]>(() =>
    loadRecurringWeeklyExpenses()
  );
  const [overrideVersion, setOverrideVersion] = useState(0);

  // הוספת הוצאה קבועה חדשה
  const [newTitle, setNewTitle] = useState('');
  const [newAmount, setNewAmount] = useState('');

  // עריכת ברירת מחדל שבועית
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editAmount, setEditAmount] = useState('');

  // עריכת סכום נקודתית ליום שישי הנבחר
  const [overrideDrafts, setOverrideDrafts] = useState<Record<string, string>>({});

  const [deleteTarget, setDeleteTarget] = useState<RecurringWeeklyExpense | null>(null);
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (globalFriday) setSelectedFriday(globalFriday);
  }, [globalFriday]);

  const effectiveForFriday = useMemo(() => {
    void overrideVersion;
    void expenses;
    return getEffectiveFridayRecurringExpenses(selectedFriday);
  }, [selectedFriday, expenses, overrideVersion]);

  useEffect(() => {
    const drafts: Record<string, string> = {};
    for (const it of effectiveForFriday.items) {
      drafts[it.id] = String(it.effectiveAmount);
    }
    setOverrideDrafts(drafts);
  }, [effectiveForFriday]);

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 3000);
  };

  const persistExpensesToCloud = async (next: RecurringWeeklyExpense[], msg: string) => {
    if (!isSuperAdmin) return false;
    setSaving(true);
    setError('');
    const prev = expenses;
    setExpenses(next);
    saveRecurringWeeklyExpenses(next, false);
    try {
      const ok = await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(
        () => false
      );
      if (!ok) {
        setExpenses(prev);
        saveRecurringWeeklyExpenses(prev, false);
        setError('שגיאה בשמירה לענן Supabase — המצב הקודם שוחזר');
        return false;
      }
      triggerRefresh();
      notify(msg);
      return true;
    } finally {
      setSaving(false);
    }
  };

  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin) return;
    const title = newTitle.trim();
    const amount = Math.round((Number(newAmount) || 0) * 100) / 100;
    if (!title || amount <= 0) {
      setError('יש להזין שם הוצאה וסכום חיובי');
      return;
    }
    const next: RecurringWeeklyExpense[] = [
      ...expenses,
      {
        id: `rec-${Date.now()}`,
        title,
        amount,
        isRecurring: true,
        isActive: true,
      },
    ];
    const ok = await persistExpensesToCloud(next, `✓ נוספה הוצאה קבועה "${title}"`);
    if (ok) {
      setNewTitle('');
      setNewAmount('');
    }
  };

  const handleToggleActive = async (exp: RecurringWeeklyExpense) => {
    if (!isSuperAdmin) return;
    const next = expenses.map((x) => (x.id === exp.id ? { ...x, isActive: !x.isActive } : x));
    await persistExpensesToCloud(
      next,
      `✓ "${exp.title}" ${!exp.isActive ? 'הופעלה' : 'הושבתה'}`
    );
  };

  const startEditDefault = (exp: RecurringWeeklyExpense) => {
    setEditingId(exp.id);
    setEditTitle(exp.title);
    setEditAmount(String(exp.amount));
  };

  const handleSaveEditDefault = async (expId: string) => {
    if (!isSuperAdmin) return;
    const title = editTitle.trim();
    const amount = Math.round((Number(editAmount) || 0) * 100) / 100;
    if (!title || amount < 0) {
      setError('יש להזין שם וסכום תקינים');
      return;
    }
    const next = expenses.map((x) => (x.id === expId ? { ...x, title, amount } : x));
    const ok = await persistExpensesToCloud(next, `✓ עודכנה ברירת המחדל עבור "${title}"`);
    if (ok) setEditingId(null);
  };

  const handleConfirmDelete = async () => {
    if (!isSuperAdmin || !deleteTarget) return;
    const removedTitle = deleteTarget.title;
    const next = expenses.filter((x) => x.id !== deleteTarget.id);
    const ok = await persistExpensesToCloud(next, `✓ ההוצאה "${removedTitle}" נמחקה`);
    if (ok) setDeleteTarget(null);
  };

  const handleSaveFridayOverride = async (exp: RecurringWeeklyExpense, resetToDefault = false) => {
    if (!isSuperAdmin) return;
    setSaving(true);
    setError('');
    try {
      const ops = loadFridayOps(selectedFriday);
      const nextOverrides = { ...(ops.recurringExpenseOverrides || {}) };
      if (resetToDefault) {
        delete nextOverrides[exp.id];
      } else {
        const val = Math.max(0, Math.round((Number(overrideDrafts[exp.id]) || 0) * 100) / 100);
        if (val === exp.amount) {
          delete nextOverrides[exp.id];
        } else {
          nextOverrides[exp.id] = val;
        }
      }
      saveFridayOps(
        {
          ...ops,
          recurringExpenseOverrides: nextOverrides,
        },
        false
      );
      const ok = await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(
        () => false
      );
      if (!ok) {
        throw new Error('שגיאה בשמירת הסכום הנקודתי בענן Supabase');
      }
      setOverrideVersion((v) => v + 1);
      triggerRefresh();
      notify(
        resetToDefault
          ? `✓ "${exp.title}" הוחזרה לברירת המחדל עבור ${selectedFriday}`
          : `✓ עודכן סכום נקודתי עבור "${exp.title}" לשישי ${selectedFriday}`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת עדכון נקודתי');
    } finally {
      setSaving(false);
    }
  };

  const defaultWeeklyTotal = useMemo(
    () =>
      Math.round(
        expenses
          .filter((e) => e.isActive)
          .reduce((s, e) => s + (Number(e.amount) || 0), 0) * 100
      ) / 100,
    [expenses]
  );

  return (
    <div className="space-y-3">
      {!isSuperAdmin && (
        <div className="px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-bold flex items-center gap-2">
          <Lock className="w-4 h-4 shrink-0 text-amber-700" />
          <span>ניהול הוצאות קבועות מותר למנהל ראשי בלבד (צפייה בלבד).</span>
        </div>
      )}

      {toast && (
        <div className="px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-extrabold flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{toast}</span>
          </span>
          <button type="button" onClick={() => setToast('')} className="opacity-80 hover:opacity-100">
            ✕
          </button>
        </div>
      )}

      {error && (
        <div className="px-3.5 py-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
          {error}
        </div>
      )}

      {/* סיכום ברירת מחדל שבועית מול יום שישי נבחר */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-sm font-extrabold text-slate-900">הוצאות שבועיות מתחדשות</div>
            <div className="text-xs text-slate-500">
              מתווספות אוטומטית לדוח הכספי ולסיכום רווח והפסד של כל יום שישי
            </div>
          </div>
          <div className="text-left tabular-nums">
            <div className="text-[11px] font-bold text-slate-500">ברירת מחדל שבועית</div>
            <div className="text-lg font-extrabold text-slate-900">{formatILS(defaultWeeklyTotal)}</div>
          </div>
        </div>

        {/* הוספת הוצאה קבועה חדשה */}
        {isSuperAdmin && (
          <form onSubmit={handleAddExpense} className="pt-2 border-t border-[#F1E6D8] flex flex-wrap items-center gap-2">
            <input
              type="text"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="שם הוצאה קבועה חדשה (לדוגמה: אריזות / שכירות)"
              className="flex-1 min-w-[180px] px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-semibold"
            />
            <input
              type="number"
              min="0"
              step="any"
              dir="ltr"
              value={newAmount}
              onChange={(e) => setNewAmount(e.target.value)}
              placeholder="סכום (₪)"
              className="w-28 px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-xs font-extrabold tabular-nums"
            />
            <button
              type="submit"
              disabled={saving}
              className="inline-flex items-center gap-1 px-3.5 py-2 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-60 text-white text-xs font-extrabold"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>הוסף הוצאה קבועה</span>
            </button>
          </form>
        )}
      </div>

      {/* רשימת ברירות המחדל השבועיות */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] overflow-hidden">
        <div className="px-4 py-2.5 bg-[#FAF6F0] border-b border-[#E8D5BE] text-xs font-extrabold text-slate-800">
          רשימת הוצאות קבועות (ברירת מחדל לכל שבוע)
        </div>
        <div className="divide-y divide-[#F1E6D8]">
          {expenses.map((exp) => (
            <div
              key={exp.id}
              className={`px-4 py-3 space-y-2 ${exp.isActive ? '' : 'bg-slate-50 opacity-70'}`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-bold text-sm text-slate-900">{exp.title}</div>
                  <div className="text-xs text-slate-500 tabular-nums">
                    ברירת מחדל שבועית: <strong>{formatILS(exp.amount)}</strong>
                  </div>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    disabled={!isSuperAdmin || saving}
                    onClick={() => void handleToggleActive(exp)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-bold border ${
                      exp.isActive
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                        : 'bg-slate-100 border-slate-300 text-slate-500'
                    }`}
                  >
                    {exp.isActive ? 'פעיל' : 'מושבת'}
                  </button>
                  {isSuperAdmin && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          editingId === exp.id ? setEditingId(null) : startEditDefault(exp)
                        }
                        className="p-1.5 rounded-lg text-slate-500 hover:bg-[#FAF6F0] hover:text-slate-900"
                        title="ערוך שם או סכום קבוע"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(exp)}
                        className="p-1.5 rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600"
                        title="מחק הוצאה קבועה"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </>
                  )}
                </div>
              </div>

              {editingId === exp.id && isSuperAdmin && (
                <div className="pt-2 border-t border-[#F1E6D8] flex flex-wrap items-center gap-2">
                  <input
                    type="text"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    className="flex-1 min-w-[150px] px-2.5 py-1.5 rounded-lg border border-[#E8D5BE] text-xs font-semibold"
                  />
                  <input
                    type="number"
                    min="0"
                    step="any"
                    dir="ltr"
                    value={editAmount}
                    onChange={(e) => setEditAmount(e.target.value)}
                    className="w-24 px-2.5 py-1.5 rounded-lg border border-[#E8D5BE] text-left text-xs font-extrabold tabular-nums"
                  />
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSaveEditDefault(exp.id)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-[#1E242B] text-white text-xs font-bold"
                  >
                    <Save className="w-3 h-3" />
                    <span>שמור</span>
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* עדכון נקודתי ליום שישי ספציפי (ללא שינוי ברירת המחדל השבועית) */}
      <div className="bg-white rounded-2xl border border-[#E8D5BE] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-extrabold text-slate-900">
              עדכון נקודתי ליום שישי ספציפי
            </div>
            <div className="text-[11px] text-slate-500">
              משנה את הסכום ל-{formatFridayLabel(selectedFriday)} בלבד מבלי לשנות את ברירת המחדל השבועית
            </div>
          </div>
          <FridaySelector value={selectedFriday} onChange={setSelectedFriday} />
        </div>

        <div className="divide-y divide-[#F1E6D8] border border-[#EFE4D6] rounded-xl">
          {effectiveForFriday.items
            .filter((it) => it.isActive)
            .map((it) => (
              <div
                key={it.id}
                className="px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="flex items-center gap-1.5">
                  <span className="font-bold text-slate-900">{it.title}</span>
                  <span className="text-slate-400 tabular-nums">(רגיל: {formatILS(it.amount)})</span>
                  {it.isOverridden && (
                    <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-bold">
                      מותאם לשישי זה
                    </span>
                  )}
                </div>

                <div className="flex items-center gap-1.5">
                  <input
                    type="number"
                    min="0"
                    step="any"
                    dir="ltr"
                    disabled={!isSuperAdmin || saving}
                    value={overrideDrafts[it.id] ?? String(it.effectiveAmount)}
                    onChange={(e) =>
                      setOverrideDrafts((prev) => ({ ...prev, [it.id]: e.target.value }))
                    }
                    className="w-24 px-2.5 py-1 rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] text-left font-extrabold tabular-nums"
                  />
                  {isSuperAdmin && (
                    <>
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => void handleSaveFridayOverride(it, false)}
                        className="px-2.5 py-1 rounded-lg bg-[#1E242B] text-white font-bold"
                      >
                        שמור לשישי
                      </button>
                      {it.isOverridden && (
                        <button
                          type="button"
                          disabled={saving}
                          onClick={() => void handleSaveFridayOverride(it, true)}
                          className="p-1 rounded-lg text-slate-500 hover:bg-[#FAF6F0]"
                          title="אפס לברירת המחדל השבועית"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            ))}
        </div>

        <div className="flex items-center justify-between text-xs font-extrabold text-slate-800 pt-1 tabular-nums">
          <span>סה״כ הוצאות קבועות ליום שישי זה:</span>
          <span className="text-sm text-[#C85A17]">{formatILS(effectiveForFriday.activeTotal)}</span>
        </div>
      </div>

      {/* מודאל אישור מחיקה */}
      {deleteTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => !saving && setDeleteTarget(null)}
        >
          <div
            className="max-w-xs w-full bg-white rounded-2xl border border-red-200 p-5 space-y-3 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-extrabold text-slate-900">
              למחוק את ההוצאה &quot;{deleteTarget.title}&quot;?
            </h3>
            <p className="text-xs text-slate-600">
              ההוצאה הקבועה תוסר מהרשימה השבועית ותסונכרן לענן.
            </p>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                disabled={saving}
                onClick={() => setDeleteTarget(null)}
                className="py-2 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-xs font-bold text-slate-700"
              >
                ביטול
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleConfirmDelete()}
                className="py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white text-xs font-extrabold"
              >
                {saving ? 'מוחק...' : 'מחק'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
