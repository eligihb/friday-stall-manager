import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  UserPlus,
  Send,
  ShieldCheck,
  ChevronDown,
  ChevronUp,
  History,
  Trash2,
  KeyRound,
  Save,
  Lock,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatHebrewDate, ROLE_LABELS } from '../lib/format';
import { buildWhatsAppShareUrl, getAppBaseUrl } from '../lib/whatsappFormat';
import {
  formatAuditTimestamp,
  getEffectivePermissions,
  getUserActivityLog,
  PERMISSION_ITEMS,
  PERMISSION_PRESET_LABELS,
  ROLE_DEFAULT_PERMISSIONS,
  type PermissionPresetKey,
} from '../lib/activityLog';
import { useAuth } from '../context/AuthContext';
import { BottomSheet } from './BottomSheet';
import type { User, UserPermissions, UserRole } from '../types';

export function PermanentUsersView() {
  const { user: currentUser } = useAuth();
  const isOwner = currentUser?.role === 'admin';

  const [accounts, setAccounts] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  // הוספת משתמש קבוע חדש
  const [newName, setNewName] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newPreset, setNewPreset] = useState<PermissionPresetKey>('staff');
  const [creating, setCreating] = useState(false);

  // חלונית פרטי משתמש (UserDetailsModal)
  const [selectedUser, setSelectedUser] = useState<User | null>(null);
  const [permOpen, setPermOpen] = useState(true);
  const [activityOpen, setActivityOpen] = useState(false);
  const [draftPreset, setDraftPreset] = useState<PermissionPresetKey>('staff');
  const [draftPerms, setDraftPerms] = useState<UserPermissions>(ROLE_DEFAULT_PERMISSIONS.staff);
  const [savingPerms, setSavingPerms] = useState(false);
  const [confirmDeleteTarget, setConfirmDeleteTarget] = useState<User | null>(null);
  const [deleting, setDeleting] = useState(false);

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 3200);
  };

  const loadAccounts = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiFetch<{ users: User[] }>('/api/users');
      const permanent = (res.users || []).filter((u) => u.role !== 'customer');
      setAccounts(permanent);
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת משתמשים קבועים');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  const openUserDetails = (u: User) => {
    setSelectedUser(u);
    const preset: PermissionPresetKey =
      u.role === 'admin'
        ? 'admin'
        : u.roleLabel === 'מנהל'
        ? 'manager'
        : u.roleLabel === 'יצרן - מאפייה'
        ? 'bakery'
        : u.role === 'supplier'
        ? 'supplier'
        : 'staff';
    setDraftPreset(preset);
    setDraftPerms(getEffectivePermissions(u.role, u.roleLabel, u.permissions));
    setPermOpen(true);
    setActivityOpen(false);
  };

  const handlePresetChange = (preset: PermissionPresetKey) => {
    setDraftPreset(preset);
    setDraftPerms({ ...ROLE_DEFAULT_PERMISSIONS[preset] });
  };

  const handleCreatePermanentUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isOwner) return;
    const cleanName = newName.trim();
    const cleanPhone = newPhone.trim();
    if (!cleanName || !cleanPhone) {
      setError('יש להזין שם מלא ומספר טלפון');
      return;
    }
    setCreating(true);
    setError('');
    try {
      const mappedRole: UserRole =
        newPreset === 'supplier' || newPreset === 'bakery' ? 'supplier' : 'staff';
      const slug = cleanName.toLowerCase().replace(/[^a-z0-9]/g, '') || `u${Date.now()}`;
      await apiFetch('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          name: cleanName,
          phone: cleanPhone,
          email: `${slug}@staff.local`,
          password: '20272027',
          role: mappedRole,
          roleLabel: PERMISSION_PRESET_LABELS[newPreset],
          permissions: ROLE_DEFAULT_PERMISSIONS[newPreset],
          notes: `משתמש קבוע (${PERMISSION_PRESET_LABELS[newPreset]})`,
        }),
      });
      setNewName('');
      setNewPhone('');
      await loadAccounts();
      notify(`✓ "${cleanName}" נוצר (סיסמה ראשונית: 20272027) וסונכרן לענן`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה ביצירת המשתמש');
    } finally {
      setCreating(false);
    }
  };

  const handleSavePermissions = async () => {
    if (!isOwner || !selectedUser) return;
    setSavingPerms(true);
    setError('');
    try {
      const mappedRole: UserRole =
        selectedUser.role === 'admin'
          ? 'admin'
          : draftPreset === 'supplier' || draftPreset === 'bakery'
          ? 'supplier'
          : 'staff';
      await apiFetch(`/api/users/${selectedUser.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          role: mappedRole,
          roleLabel:
            selectedUser.role === 'admin'
              ? 'מנהל ראשי'
              : PERMISSION_PRESET_LABELS[draftPreset],
          permissions: draftPerms,
        }),
      });
      await loadAccounts();
      setSelectedUser((prev) =>
        prev
          ? {
              ...prev,
              role: mappedRole,
              roleLabel:
                prev.role === 'admin' ? 'מנהל ראשי' : PERMISSION_PRESET_LABELS[draftPreset],
              permissions: draftPerms,
            }
          : null
      );
      notify('✓ ההרשאות נשמרו בענן');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת ההרשאות');
    } finally {
      setSavingPerms(false);
    }
  };

  const handleResetTo2027 = async (u: User) => {
    if (!isOwner) return;
    setError('');
    try {
      await apiFetch(`/api/users/${u.id}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ password: '20272027', mustChangePassword: true }),
      });
      await loadAccounts();
      setSelectedUser((prev) => (prev ? { ...prev, mustChangePassword: true } : null));
      notify('✓ הסיסמה אופסה ל-20272027 (יחויב להחליף בכניסה הבאה)');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה באיפוס הסיסמה');
    }
  };

  const handleSendWhatsAppLogin = (u: User) => {
    const baseUrl = getAppBaseUrl();
    const appUrl = u.role === 'supplier' ? `${baseUrl}#/vendor` : baseUrl;
    const loginIdentifier = u.phone || u.name;
    const pwLine = u.mustChangePassword
      ? 'סיסמה ראשונית: *20272027*\n(בכניסה הראשונה תתבקש לבחור סיסמה אישית חדשה)'
      : 'סיסמה: הסיסמה האישית שבחרת (או בקש איפוס מהמנהל)';
    const msg = [
      `שלום ${u.name},`,
      `פרטי הכניסה שלך למערכת דוכן שישי תימני:`,
      `קישור: ${appUrl}`,
      `משתמש (טלפון): ${loginIdentifier}`,
      pwLine,
    ].join('\n');
    const url = buildWhatsAppShareUrl(msg, u.phone || undefined);
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const handleDeleteUser = async () => {
    if (!isOwner || !confirmDeleteTarget) return;
    setDeleting(true);
    setError('');
    try {
      await apiFetch(`/api/users/${confirmDeleteTarget.id}`, { method: 'DELETE' });
      const nm = confirmDeleteTarget.name;
      setConfirmDeleteTarget(null);
      setSelectedUser(null);
      await loadAccounts();
      notify(`✓ "${nm}" נמחק מהמערכת`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה במחיקת המשתמש');
    } finally {
      setDeleting(false);
    }
  };

  const userLogs = useMemo(
    () => (isOwner && selectedUser ? getUserActivityLog(selectedUser.id) : []),
    [isOwner, selectedUser]
  );

  return (
    <div className="space-y-3">
      {!isOwner && (
        <div className="px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-bold flex items-center gap-2">
          <Lock className="w-4 h-4 shrink-0 text-amber-700" />
          <span>ניהול משתמשים קבועים והרשאות מותר למנהל ראשי בלבד.</span>
        </div>
      )}

      {toast && (
        <div className="px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-extrabold">
          {toast}
        </div>
      )}
      {error && (
        <div className="px-3.5 py-2 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
          {error}
        </div>
      )}

      {/* רשימה קומפקטית של משתמשים קבועים */}
      {loading ? (
        <div className="py-8 text-center text-xs text-slate-500">טוען משתמשים קבועים...</div>
      ) : (
        <div className="bg-white rounded-2xl border border-[#E8D5BE] divide-y divide-[#F1E6D8] overflow-hidden">
          {accounts.map((u) => {
            const displayRole = u.roleLabel || ROLE_LABELS[u.role];
            return (
              <button
                key={u.id}
                type="button"
                onClick={() => openUserDetails(u)}
                className="w-full px-3.5 py-3 flex items-center justify-between gap-2 hover:bg-[#FFFBF5] text-right transition-colors"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-bold text-sm text-slate-900">{u.name}</span>
                    <span
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${
                        u.role === 'admin'
                          ? 'bg-[#1E242B] text-amber-300'
                          : u.role === 'supplier'
                          ? 'bg-orange-100 text-[#8A330B]'
                          : 'bg-sky-50 border border-sky-200 text-sky-800'
                      }`}
                    >
                      {displayRole}
                    </span>
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-2 flex-wrap tabular-nums">
                    {u.phone && <span dir="ltr">{u.phone}</span>}
                    {u.created_at && <span>נוצר: {formatHebrewDate(u.created_at)}</span>}
                  </div>
                </div>
                <span className="text-[11px] font-bold text-[#C85A17] shrink-0">פרטים והרשאות</span>
              </button>
            );
          })}
        </div>
      )}

      {/* יצירת משתמש קבוע חדש — למנהל ראשי בלבד */}
      {isOwner && (
        <form
          onSubmit={handleCreatePermanentUser}
          className="bg-white rounded-2xl border border-[#E8D5BE] p-3.5 space-y-2.5"
        >
          <div className="text-xs font-extrabold text-slate-800 inline-flex items-center gap-1.5">
            <UserPlus className="w-3.5 h-3.5 text-[#C85A17]" />
            <span>הוסף משתמש קבוע (סיסמה ראשונית 20272027 — חובת החלפה בכניסה)</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="שם מלא *"
              className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-semibold"
            />
            <input
              type="tel"
              inputMode="tel"
              dir="ltr"
              value={newPhone}
              onChange={(e) => setNewPhone(e.target.value)}
              placeholder="טלפון להתחברות *"
              className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-xs tabular-nums"
            />
            <select
              value={newPreset}
              onChange={(e) => setNewPreset(e.target.value as PermissionPresetKey)}
              className="px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold"
            >
              <option value="staff">משתמש / עובד</option>
              <option value="manager">מנהל</option>
              <option value="supplier">ספק</option>
              <option value="bakery">יצרן - מאפייה</option>
            </select>
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={creating}
              className="px-4 py-2 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-60 text-white text-xs font-extrabold"
            >
              {creating ? 'יוצר...' : '+ צור משתמש קבוע'}
            </button>
          </div>
        </form>
      )}

      {/* חלונית פרטי משתמש קבוע (UserDetailsModal) */}
      <BottomSheet
        open={Boolean(selectedUser)}
        onClose={() => setSelectedUser(null)}
        title={selectedUser ? selectedUser.name : ''}
        subtitle={
          selectedUser
            ? `${selectedUser.roleLabel || ROLE_LABELS[selectedUser.role]}${
                selectedUser.phone ? ` · ${selectedUser.phone}` : ''
              }${selectedUser.created_at ? ` · נוצר ${formatHebrewDate(selectedUser.created_at)}` : ''}`
            : undefined
        }
        maxWidthClass="md:max-w-lg"
      >
        {selectedUser && (
          <div className="space-y-3">
            {/* כפתורי פעולה מהירים: וואטסאפ + איפוס ל-20272027 + מחיקה */}
            <div className="flex flex-wrap items-center gap-2">
              {selectedUser.phone && (
                <button
                  type="button"
                  onClick={() => handleSendWhatsAppLogin(selectedUser)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#25D366] hover:bg-[#1EB958] text-white text-xs font-extrabold"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>שלח פרטי כניסה בוואטסאפ</span>
                </button>
              )}
              {isOwner && selectedUser.role !== 'admin' && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleResetTo2027(selectedUser)}
                    className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-xs font-bold"
                  >
                    <KeyRound className="w-3.5 h-3.5" />
                    <span>אפס ל-20272027</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteTarget(selectedUser)}
                    className="inline-flex items-center gap-1 px-3 py-2 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>מחק</span>
                  </button>
                </>
              )}
            </div>

            {/* אקורדיון 1: הרשאות (מה הוא יכול / לא יכול לעשות) */}
            <div className="border border-[#E8D5BE] rounded-xl overflow-hidden">
              <button
                type="button"
                onClick={() => setPermOpen((v) => !v)}
                className="w-full px-3.5 py-2.5 bg-[#FAF6F0] flex items-center justify-between text-xs font-extrabold text-slate-800"
              >
                <span className="inline-flex items-center gap-1.5">
                  <ShieldCheck className="w-4 h-4 text-[#C85A17]" />
                  <span>הרשאות — מה הוא יכול / לא יכול לעשות</span>
                </span>
                {permOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
              </button>

              {permOpen && (
                <div className="p-3 space-y-2.5 bg-white">
                  {selectedUser.role !== 'admin' && (
                    <div>
                      <label className="block text-[11px] font-bold text-slate-600 mb-1">
                        תבנית תפקיד (טוען סט הרשאות ברירת מחדל)
                      </label>
                      <select
                        disabled={!isOwner}
                        value={draftPreset}
                        onChange={(e) => handlePresetChange(e.target.value as PermissionPresetKey)}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold"
                      >
                        <option value="staff">משתמש / עובד</option>
                        <option value="manager">מנהל</option>
                        <option value="supplier">ספק</option>
                        <option value="bakery">יצרן - מאפייה</option>
                      </select>
                    </div>
                  )}

                  <div className="divide-y divide-[#F1E6D8] border border-[#F1E6D8] rounded-xl">
                    {PERMISSION_ITEMS.map((item) => {
                      const checked = selectedUser.role === 'admin' ? true : Boolean(draftPerms[item.key]);
                      return (
                        <label
                          key={item.key}
                          className="px-3 py-2 flex items-center justify-between gap-2 text-xs cursor-pointer"
                        >
                          <span className="font-semibold text-slate-800">{item.label}</span>
                          <input
                            type="checkbox"
                            disabled={!isOwner || selectedUser.role === 'admin'}
                            checked={checked}
                            onChange={(e) =>
                              setDraftPerms((prev) => ({ ...prev, [item.key]: e.target.checked }))
                            }
                            className="w-4 h-4 accent-[#C85A17]"
                          />
                        </label>
                      );
                    })}
                  </div>

                  {isOwner && selectedUser.role !== 'admin' && (
                    <div className="flex justify-end pt-1">
                      <button
                        type="button"
                        disabled={savingPerms}
                        onClick={handleSavePermissions}
                        className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-60 text-white text-xs font-extrabold"
                      >
                        <Save className="w-3.5 h-3.5" />
                        <span>{savingPerms ? 'שומר...' : 'שמור הרשאות בענן'}</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* אקורדיון 2: היסטוריית פעילות (למנהל ראשי בלבד!) */}
            {isOwner && (
              <div className="border border-[#E8D5BE] rounded-xl overflow-hidden">
                <button
                  type="button"
                  onClick={() => setActivityOpen((v) => !v)}
                  className="w-full px-3.5 py-2.5 bg-[#FAF6F0] flex items-center justify-between text-xs font-extrabold text-slate-800"
                >
                  <span className="inline-flex items-center gap-1.5">
                    <History className="w-4 h-4 text-[#C85A17]" />
                    <span>היסטוריית פעילות ({userLogs.length})</span>
                  </span>
                  {activityOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                </button>
                {activityOpen && (
                  <div className="max-h-52 overflow-y-auto divide-y divide-[#F1E6D8] bg-white">
                    {userLogs.length === 0 ? (
                      <div className="p-3 text-center text-xs text-slate-400">
                        טרם נרשמו פעולות למשתמש זה.
                      </div>
                    ) : (
                      userLogs.slice(0, 30).map((log) => (
                        <div key={log.id} className="px-3 py-2 text-xs flex items-center justify-between gap-2">
                          <div className="min-w-0">
                            <span className="font-bold text-slate-900">{log.action}</span>
                            <span className="text-slate-500 mx-1">·</span>
                            <span className="text-slate-700 truncate">{log.targetLabel}</span>
                          </div>
                          <span className="text-[10px] text-slate-400 tabular-nums shrink-0">
                            {formatAuditTimestamp(log.timestamp)}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </BottomSheet>

      {/* מודאל אישור מחיקה */}
      {confirmDeleteTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => !deleting && setConfirmDeleteTarget(null)}
        >
          <div
            className="max-w-xs w-full bg-white rounded-2xl border border-red-200 shadow-card p-5 space-y-3 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-extrabold text-slate-900">
              למחוק את {confirmDeleteTarget.name}?
            </h3>
            <p className="text-xs text-slate-600">המשתמש לא יוכל להתחבר יותר למערכת.</p>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setConfirmDeleteTarget(null)}
                className="py-2 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-slate-700 font-bold text-xs"
              >
                ביטול
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleDeleteUser}
                className="py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white font-extrabold text-xs"
              >
                {deleting ? 'מוחק...' : 'מחק'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
