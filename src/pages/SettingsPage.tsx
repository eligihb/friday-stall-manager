import React, { useEffect, useState } from 'react';
import {
  UserCog,
  Building2,
  Users,
  SlidersHorizontal,
  ChevronLeft,
  ArrowRight,
  Save,
  Cloud,
  RefreshCw,
  KeyRound,
  Trash2,
  Lock,
  UserPlus,
  ShieldCheck,
  HeartHandshake,
  Repeat,
  Eye,
  ChefHat,
} from 'lucide-react';
import { SaveButton } from '../components/ui/SaveButton';
import { apiFetch } from '../lib/api';
import { APP_VERSION } from '../lib/version';
import { useAuth } from '../context/AuthContext';
import {
  DEFAULT_ADMIN_NAME,
  DEFAULT_ADMIN_WHATSAPP,
  DEFAULT_ELIYAH_HANDOFF_TEMPLATE,
  loadStorefrontConfig,
  saveStorefrontConfig,
  type CustomerPriceMode,
  type StorefrontConfig,
} from '../lib/storefrontConfig';
import {
  DEFAULT_SUPABASE_ANON_KEY,
  DEFAULT_SUPABASE_URL,
  getSavedCloudConfig,
  saveCloudConfig,
  type CloudConfig,
} from '../lib/cloudConfig';
import {
  getCloudSyncStatus,
  pushLocalStateToCloud,
  subscribeCloudSyncStatus,
  syncWithCloudOnStartupOrPoll,
  type CloudSyncStatusSnapshot,
} from '../lib/supabaseSync';
import { BackupRestoreCard } from '../components/BackupRestoreCard';
import { loadStallOpsState, saveStallOpsState } from '../lib/stallOpsStore';
import { UsersDirectoryView } from '../components/UsersDirectoryView';
import { PermanentUsersView } from '../components/PermanentUsersView';
import { RecurringSubsidizedSettingsView } from '../components/RecurringSubsidizedSettingsView';
import { RecurringExpensesSettingsView } from '../components/RecurringExpensesSettingsView';
import {
  DEFAULT_ENABLED_PAYMENT_METHODS,
  getBusinessConfig,
} from '../lib/businessConfig';
import { ALL_PAYMENT_METHOD_LABELS } from '../lib/paymentMethods';
import type { BusinessSettings, PaymentMethod, User } from '../types';

type SettingsMenuKey =
  | 'home'
  | 'profile'
  | 'permanent-users'
  | 'bakery'
  | 'recurring-expenses'
  | 'business'
  | 'users'
  | 'more';

export function SettingsPage() {
  const { user: currentUser, isRealAdmin, startImpersonation, updateUserName } = useAuth();
  const isSuperAdmin = currentUser?.role === 'admin';
  const [menu, setMenu] = useState<SettingsMenuKey>('home');

  const [adminDisplayName, setAdminDisplayName] = useState(() => currentUser?.name || DEFAULT_ADMIN_NAME);
  const [newPassword, setNewPassword] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

  // ניהול כל חשבונות המשתמשים עם גישת כניסה (מנהלים, עובדים, לקוחות גדולים/ספקים)
  const [staffAccounts, setStaffAccounts] = useState<User[]>([]);
  const [staffName, setStaffName] = useState('');
  const [staffPhone, setStaffPhone] = useState('');
  const [staffRole, setStaffRole] = useState<'admin' | 'staff' | 'supplier'>('staff');
  const [staffPassword, setStaffPassword] = useState('20272027');
  const [savingStaff, setSavingStaff] = useState(false);
  const [editAccountId, setEditAccountId] = useState<number | null>(null);
  const [editAccName, setEditAccName] = useState('');
  const [editAccPhone, setEditAccPhone] = useState('');
  const [editAccEmail, setEditAccEmail] = useState('');
  const [editAccRole, setEditAccRole] = useState<'admin' | 'staff' | 'supplier'>('staff');
  const [savingAccountEdit, setSavingAccountEdit] = useState(false);
  const [resetStaffId, setResetStaffId] = useState<number | null>(null);
  const [resetStaffPw, setResetStaffPw] = useState('');
  const [deleteStaffTarget, setDeleteStaffTarget] = useState<User | null>(null);
  const [deletingStaff, setDeletingStaff] = useState(false);

  const [storefrontCfg, setStorefrontCfg] = useState<StorefrontConfig>(() => loadStorefrontConfig());
  const [settings, setSettings] = useState<BusinessSettings>({
    business_name: 'דוכן שישי תימני',
    business_address: '',
    order_phone: DEFAULT_ADMIN_WHATSAPP,
    admin_whatsapp_phone: DEFAULT_ADMIN_WHATSAPP,
    default_delivery_fee: 0,
    free_delivery_threshold: 0,
    whatsapp_footer: 'שבת שלום ומבורכת! 🕯️',
  });
  const [savingBusiness, setSavingBusiness] = useState(false);

  // הגדרות מאפייה (שם מאפייה, איש קשר, טלפון להזמנות בוואטסאפ)
  const [bakeryName, setBakeryName] = useState(() => loadStallOpsState().suppliers.bakery?.name || 'מאפיית תימן');
  const [bakeryContact, setBakeryContact] = useState(() => loadStallOpsState().suppliers.bakery?.notes || '');
  const [bakeryPhone, setBakeryPhone] = useState(() => loadStallOpsState().suppliers.bakery?.phone || '');
  const [savingBakery, setSavingBakery] = useState(false);
  const [bakerySaved, setBakerySaved] = useState(false);
  const [businessSaved, setBusinessSaved] = useState(false);

  const handleSaveBakerySettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin) return;
    setSavingBakery(true);
    try {
      const st = loadStallOpsState();
      st.suppliers.bakery = {
        key: 'bakery',
        name: bakeryName.trim() || 'מאפיית תימן',
        phone: bakeryPhone.trim(),
        notes: bakeryContact.trim(),
      };
      saveStallOpsState(st, true);
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      setBakerySaved(true);
      notify('✓ הגדרות המאפייה נשמרו וסונכרנו לענן (כפתור הוואטסאפ ישאב מספר זה אוטומטית)');
    } finally {
      setSavingBakery(false);
    }
  };

  // סנכרון ונתונים (הגדרות נוספות)
  const [cloudCfg, setCloudCfg] = useState<CloudConfig>(() => getSavedCloudConfig());
  const [showCloudCreds, setShowCloudCreds] = useState(false);
  const [syncingNow, setSyncingNow] = useState(false);
  const [cleaningStuck, setCleaningStuck] = useState(false);
  const [confirmCleanupOpen, setConfirmCleanupOpen] = useState(false);
  const [cloudSyncStatus, setCloudSyncStatus] = useState<CloudSyncStatusSnapshot>(() =>
    getCloudSyncStatus()
  );

  const [usersCount, setUsersCount] = useState(0);
  const [error, setError] = useState('');
  const [toast, setToast] = useState('');

  useEffect(() => {
    return subscribeCloudSyncStatus(setCloudSyncStatus);
  }, []);

  const notify = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 3000);
  };

  const loadBase = async () => {
    try {
      const [setRes, usrRes] = await Promise.all([
        apiFetch<{ settings: BusinessSettings }>('/api/settings'),
        apiFetch<{ users: User[] }>('/api/users').catch(() => ({ users: [] as User[] })),
      ]);
      let extra: Partial<BusinessSettings> = {};
      try {
        const raw = localStorage.getItem('fsm_business_settings_extra');
        if (raw) extra = JSON.parse(raw);
      } catch {
        // ignore
      }
      setSettings({ ...extra, ...setRes.settings });
      const allUsers = usrRes.users || [];
      setUsersCount(allUsers.filter((u) => u.role !== 'admin' && u.role !== 'staff').length);
      const roleRank = (u: User) =>
        u.id === 1 ? 0 : u.role === 'admin' ? 1 : u.role === 'staff' ? 2 : 3;
      setStaffAccounts(
        allUsers
          .filter((u) => u.role === 'admin' || u.role === 'staff' || u.role === 'supplier')
          .sort((a, b) => roleRank(a) - roleRank(b) || a.id - b.id)
      );
      setError('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת ההגדרות');
    }
  };

  useEffect(() => {
    void loadBase();
  }, []);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin) {
      setError('אין לך הרשאה לערוך פרטי מנהל — פעולה זו מותרת למנהל ראשי בלבד');
      return;
    }
    setSavingProfile(true);
    setError('');
    try {
      if (adminDisplayName.trim() && adminDisplayName.trim() !== currentUser?.name) {
        await updateUserName(adminDisplayName.trim());
      }
      await apiFetch('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(settings),
      });
      if (newPassword.trim()) {
        if (newPassword.trim().length < 6) {
          throw new Error('הסיסמה החדשה חייבת להכיל לפחות 6 תווים');
        }
        if (currentUser?.id) {
          await apiFetch(`/api/users/${currentUser.id}/reset-password`, {
            method: 'POST',
            body: JSON.stringify({ password: newPassword.trim() }),
          });
          setNewPassword('');
        }
      }
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      notify('✓ פרופיל המנהל עודכן');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת הפרופיל');
    } finally {
      setSavingProfile(false);
    }
  };

  const handleCreateStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin) {
      setError('יצירת חשבון משתמש מותרת למנהל ראשי בלבד');
      return;
    }
    const cleanName = staffName.trim();
    const cleanPhone = staffPhone.trim();
    const cleanPw = (staffPassword.trim() || '20272027');
    if (!cleanName) {
      setError('יש להזין שם משתמש');
      return;
    }
    if (!cleanPhone) {
      setError('יש להזין מספר טלפון להתחברות המשתמש');
      return;
    }
    if (cleanPw.length < 4) {
      setError('סיסמת המשתמש חייבת להכיל לפחות 4 תווים');
      return;
    }
    setSavingStaff(true);
    setError('');
    try {
      const slug = cleanName.toLowerCase().replace(/[^a-z0-9]/g, '') || `user${Date.now()}`;
      const domain = staffRole === 'supplier' ? 'supplier.local' : 'staff.local';
      await apiFetch('/api/users', {
        method: 'POST',
        body: JSON.stringify({
          name: cleanName,
          phone: cleanPhone,
          email: `${slug}@${domain}`,
          password: cleanPw,
          role: staffRole,
          notes:
            staffRole === 'admin'
              ? 'מנהל דוכן — הרשאות מלאות'
              : staffRole === 'supplier'
              ? 'לקוח גדול / ספק'
              : 'חשבון משתמש תפעול',
        }),
      });
      setStaffName('');
      setStaffPhone('');
      setStaffRole('staff');
      setStaffPassword('20272027');
      await loadBase();
      notify(`✓ החשבון "${cleanName}" נוצר (סיסמה ראשונית: ${cleanPw}) וסונכרן לענן`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה ביצירת חשבון המשתמש');
    } finally {
      setSavingStaff(false);
    }
  };

  const startEditAccount = (st: User) => {
    setEditAccountId(st.id);
    setEditAccName(st.name || '');
    setEditAccPhone(st.phone || '');
    setEditAccEmail(st.email || '');
    setEditAccRole(st.role === 'admin' || st.role === 'supplier' ? st.role : 'staff');
    setResetStaffId(null);
  };

  const handleSaveAccountEdit = async (st: User) => {
    if (!isSuperAdmin) return;
    if (!editAccName.trim()) {
      setError('יש להזין שם');
      return;
    }
    setSavingAccountEdit(true);
    setError('');
    try {
      await apiFetch(`/api/users/${st.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: editAccName.trim(),
          phone: editAccPhone.trim(),
          ...(editAccEmail.trim() ? { email: editAccEmail.trim() } : {}),
          role: st.id === 1 ? 'admin' : editAccRole,
        }),
      });
      setEditAccountId(null);
      await loadBase();
      notify(`✓ פרטי המשתמש "${editAccName.trim()}" עודכנו וסונכרנו לענן`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בעדכון פרטי המשתמש');
    } finally {
      setSavingAccountEdit(false);
    }
  };

  const handleResetStaffPassword = async (staffId: number, overridePassword?: string) => {
    if (!isSuperAdmin) return;
    const targetPw = (overridePassword ?? resetStaffPw).trim();
    if (targetPw.length < 4) {
      setError('הסיסמה החדשה חייבת להכיל לפחות 4 תווים');
      return;
    }
    setError('');
    try {
      await apiFetch(`/api/users/${staffId}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({
          password: targetPw,
          mustChangePassword: targetPw === '20272027',
        }),
      });
      setResetStaffId(null);
      setResetStaffPw('');
      await loadBase();
      notify(
        targetPw === '20272027'
          ? '✓ הסיסמה אופסה ל-20272027 (יחויב להחליף בכניסה הבאה)'
          : '✓ סיסמת המשתמש עודכנה'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בעדכון הסיסמה');
    }
  };

  const handleDeleteStaff = async () => {
    if (!isSuperAdmin || !deleteStaffTarget) return;
    setDeletingStaff(true);
    setError('');
    try {
      await apiFetch(`/api/users/${deleteStaffTarget.id}`, { method: 'DELETE' });
      const removedName = deleteStaffTarget.name;
      setDeleteStaffTarget(null);
      await loadBase();
      notify(`✓ חשבון המשתמש "${removedName}" נמחק`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה במחיקת חשבון המשתמש');
    } finally {
      setDeletingStaff(false);
    }
  };

  const handleSaveBusiness = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isSuperAdmin) {
      setError('עריכת הגדרות עסק מותרת למנהל ראשי בלבד');
      return;
    }
    setSavingBusiness(true);
    setError('');
    try {
      const res = await apiFetch<{ settings: BusinessSettings }>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          ...settings,
          seller_whatsapp_phone: settings.seller_whatsapp_phone ?? settings.admin_whatsapp_phone,
          admin_whatsapp_phone: settings.seller_whatsapp_phone ?? settings.admin_whatsapp_phone,
        }),
      });
      saveStorefrontConfig(storefrontCfg);
      try {
        localStorage.setItem(
          'fsm_business_settings_extra',
          JSON.stringify({
            business_address: settings.business_address || '',
            pickup_hours: settings.pickup_hours || '',
            order_phone: settings.order_phone || '',
            free_delivery_threshold: settings.free_delivery_threshold || 0,
          })
        );
      } catch {
        // ignore
      }
      setSettings({
        ...res.settings,
        business_address: settings.business_address || res.settings.business_address || '',
        pickup_hours: settings.pickup_hours || res.settings.pickup_hours || '',
        order_phone: settings.order_phone || res.settings.order_phone || '',
        free_delivery_threshold: settings.free_delivery_threshold ?? res.settings.free_delivery_threshold ?? 0,
      });
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      setBusinessSaved(true);
      notify('✓ נשמר וסונכרן (מקומי + Supabase)');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת הגדרות העסק');
    } finally {
      setSavingBusiness(false);
    }
  };

  const handleManualCloudSync = async () => {
    setSyncingNow(true);
    setError('');
    try {
      if (isSuperAdmin) {
        saveCloudConfig(cloudCfg);
      }
      const ok = await syncWithCloudOnStartupOrPoll(true);
      await loadBase();
      if (ok) {
        notify('✓ הסנכרון מול Supabase הושלם');
      } else {
        const latestErr = getCloudSyncStatus().lastError;
        setError(latestErr ? `שגיאה מ-Supabase: ${latestErr}` : 'לא ניתן להתחבר לענן כרגע');
      }
    } finally {
      setSyncingNow(false);
    }
  };

  const handleCleanupStuck = async () => {
    if (!isSuperAdmin) {
      setError('פעולת ניקוי נתונים מותרת למנהל ראשי בלבד');
      return;
    }
    setCleaningStuck(true);
    setError('');
    try {
      const res = await apiFetch<{ ok: boolean; removedCount: number }>('/api/orders/cleanup-stuck', {
        method: 'POST',
      });
      setConfirmCleanupOpen(false);
      notify(
        res.removedCount > 0
          ? `✓ נוקו ${res.removedCount} הזמנות תקועות/ריקות`
          : '✓ לא נמצאו הזמנות תקועות או ריקות'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בניקוי הנתונים');
    } finally {
      setCleaningStuck(false);
    }
  };

  const menuItems: Array<{
    key: Exclude<SettingsMenuKey, 'home'>;
    title: string;
    subtitle: string;
    icon: React.ComponentType<{ className?: string }>;
    badge?: string;
    lockedForStaff?: boolean;
  }> = [
    {
      key: 'profile',
      title: 'ניהול פרופיל מנהל',
      subtitle: 'שם מנהל, טלפון וואטסאפ להזמנות וסיסמת כניסה',
      icon: UserCog,
      lockedForStaff: true,
    },
    {
      key: 'permanent-users',
      title: 'משתמשים קבועים',
      subtitle: 'הרשאות, תפקידים, שליחת כניסה בוואטסאפ והיסטוריית פעילות',
      icon: ShieldCheck,
      badge: String(staffAccounts.length + 1),
      lockedForStaff: true,
    },
    {
      key: 'bakery',
      title: 'הגדרות מאפייה',
      subtitle: 'שם המאפייה, איש קשר ומספר וואטסאפ להזמנת הרכש',
      icon: ChefHat,
      lockedForStaff: true,
    },
    {
      key: 'recurring-expenses',
      title: 'הוצאות קבועות',
      subtitle: 'עובד (₪150), דלק וכביש 6 (₪120) ועדכון נקודתי ליום שישי',
      icon: Repeat,
      lockedForStaff: true,
    },
    {
      key: 'business',
      title: 'הגדרות עסק',
      subtitle: 'דמי משלוח, סף משלוח חינם, מחירון ופרטי Bit / PayBox',
      icon: Building2,
      lockedForStaff: true,
    },
    {
      key: 'users',
      title: 'לקוחות וספקים',
      subtitle: 'ניהול רשימת לקוחות וספקים',
      icon: Users,
      badge: String(usersCount),
    },
    {
      key: 'more',
      title: 'הגדרות נוספות',
      subtitle: isSuperAdmin
        ? 'סנכרון ענן ידני, ניקוי נתונים וגיבוי/שחזור'
        : 'סנכרון ענן ידני (איפוס וגיבוי נעולים למשתמש)',
      icon: SlidersHorizontal,
      lockedForStaff: true,
    },
  ];

  const sectionTitles: Record<Exclude<SettingsMenuKey, 'home'>, string> = {
    profile: 'ניהול פרופיל מנהל',
    'permanent-users': 'משתמשים קבועים והרשאות',
    bakery: 'הגדרות מאפייה',
    'recurring-expenses': 'הוצאות קבועות',
    business: 'הגדרות עסק',
    users: 'לקוחות וספקים',
    more: 'הגדרות נוספות',
  };

  return (
    <div className="max-w-2xl mx-auto space-y-3">
      {/* כותרת עליונה + כפתור חזרה בתתי-מסכים */}
      <div className="flex items-center justify-between gap-2">
        {menu === 'home' ? (
          <div>
            <h1 className="text-lg font-extrabold text-slate-900">הגדרות</h1>
            <p className="text-xs text-slate-500">
              {isSuperAdmin
                ? `מנהל ראשי (${currentUser?.name || ''}) — גישה מלאה`
                : `משתמש (${currentUser?.name || ''}) — גישה תפעולית`} · {APP_VERSION}
            </p>
          </div>
        ) : (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setMenu('home');
                setError('');
                void loadBase();
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white border border-[#E8D5BE] hover:bg-[#FAF6F0] text-xs font-bold text-slate-700"
            >
              <ArrowRight className="w-3.5 h-3.5" />
              <span>חזרה</span>
            </button>
            <h1 className="text-lg font-extrabold text-slate-900">{sectionTitles[menu]}</h1>
          </div>
        )}
      </div>

      {toast && (
        <div className="px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-extrabold flex items-center justify-between">
          <span>{toast}</span>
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

      {/* תפריט ראשי — 4 שורות ניווט נקיות */}
      {menu === 'home' && (
        <div className="bg-white rounded-2xl border border-[#E8D5BE] divide-y divide-[#F1E6D8] overflow-hidden">
          {menuItems.map((item) => {
            const Icon = item.icon;
            const isLocked = !isSuperAdmin && item.lockedForStaff;
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => {
                  setError('');
                  setMenu(item.key);
                }}
                className="w-full px-4 py-3.5 flex items-center justify-between gap-3 hover:bg-[#FFFBF5] text-right transition-colors"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-[#C85A17] flex items-center justify-center shrink-0">
                    <Icon className="w-4 h-4" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-extrabold text-sm text-slate-900 flex items-center gap-2 flex-wrap">
                      <span>{item.title}</span>
                      {item.badge !== undefined && (
                        <span className="px-2 py-0.5 rounded-full bg-[#FAF6F0] border border-[#E8D5BE] text-[11px] font-bold text-slate-600 tabular-nums">
                          {item.badge}
                        </span>
                      )}
                      {isLocked && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-slate-100 border border-slate-200 text-[10px] font-bold text-slate-600">
                          <Lock className="w-2.5 h-2.5" />
                          <span>לקריאה בלבד</span>
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-500 truncate">{item.subtitle}</div>
                  </div>
                </div>
                <ChevronLeft className="w-4 h-4 text-slate-400 shrink-0" />
              </button>
            );
          })}
        </div>
      )}

      {/* תת-מסך 1: ניהול פרופיל מנהל ועובדים */}
      {menu === 'profile' && (
        <div className="space-y-3">
          {!isSuperAdmin && (
            <div className="px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-bold flex items-center gap-2">
              <Lock className="w-4 h-4 shrink-0 text-amber-700" />
              <span>אזור זה נעול — שינוי פרטי מנהל, טלפון קבלת הזמנות וחשבונות משתמשים מותר למנהל ראשי בלבד.</span>
            </div>
          )}

          <form
            onSubmit={handleSaveProfile}
            className="bg-white rounded-2xl border border-[#E8D5BE] p-4 space-y-3"
          >
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">שם המנהל</label>
              <input
                type="text"
                disabled={!isSuperAdmin}
                value={adminDisplayName}
                onChange={(e) => setAdminDisplayName(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:bg-slate-100 disabled:text-slate-500 text-sm font-semibold"
              />
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">
                טלפון וואטסאפ לקבלת הזמנות
              </label>
              <input
                type="tel"
                inputMode="tel"
                dir="ltr"
                disabled={!isSuperAdmin}
                value={settings.admin_whatsapp_phone}
                onChange={(e) => setSettings({ ...settings, admin_whatsapp_phone: e.target.value })}
                placeholder="0543362775"
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:bg-slate-100 disabled:text-slate-500 text-left text-sm tabular-nums"
              />
            </div>

            {isSuperAdmin && (
              <>
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">
                    סיסמת כניסה חדשה למנהל (השאר ריק אם אין שינוי)
                  </label>
                  <div className="relative">
                    <KeyRound className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="password"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      placeholder="לפחות 6 תווים"
                      className="w-full pr-9 pl-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm"
                    />
                  </div>
                </div>

                <div className="flex justify-end pt-1">
                  <button
                    type="submit"
                    disabled={savingProfile}
                    className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-60 text-white text-xs font-extrabold"
                  >
                    <Save className="w-3.5 h-3.5" />
                    <span>{savingProfile ? 'שומר...' : 'שמור פרופיל'}</span>
                  </button>
                </div>
              </>
            )}
          </form>

          {/* ניהול כל חשבונות המשתמשים עם כניסה למערכת (מנהלים, עובדים, לקוחות גדולים/ספקים) */}
          {isSuperAdmin && (
            <div className="bg-white rounded-2xl border border-[#E8D5BE] p-4 space-y-3">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#C85A17]" />
                <div>
                  <div className="text-sm font-extrabold text-slate-900">
                    ניהול חשבונות משתמשים וכניסה למערכת
                  </div>
                  <div className="text-xs text-slate-500">
                    הוספה, עריכת שם/טלפון/תפקיד ואיפוס סיסמה לכל המנהלים, העובדים והלקוחות הגדולים (ספקים).
                  </div>
                </div>
              </div>

              {staffAccounts.length > 0 && (
                <div className="border border-[#EFE4D6] rounded-xl divide-y divide-[#F1E6D8]">
                  {staffAccounts.map((st) => (
                    <div key={st.id} className="px-3 py-2.5 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-bold text-sm text-slate-900 flex items-center gap-1.5 flex-wrap">
                            <span>{st.name}</span>
                            {st.id === 1 ? (
                              <span className="px-1.5 py-0.5 rounded bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-extrabold">
                                מנהל ראשי (מוגן)
                              </span>
                            ) : st.role === 'admin' ? (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-extrabold">
                                מנהל
                              </span>
                            ) : st.role === 'supplier' ? (
                              <span className="px-1.5 py-0.5 rounded bg-purple-50 border border-purple-200 text-purple-800 text-[10px] font-extrabold">
                                לקוח גדול / ספק
                              </span>
                            ) : (
                              <span className="px-1.5 py-0.5 rounded bg-sky-50 border border-sky-200 text-sky-800 text-[10px] font-bold">
                                משתמש תפעול
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-1.5" dir="ltr">
                            <span>{st.phone ? `טלפון: ${st.phone}` : 'ללא טלפון'}</span>
                            {st.email && <span>· {st.email}</span>}
                            <span>· {st.mustChangePassword ? 'חובת החלפת סיסמה בכניסה' : 'סיסמה אישית פעילה'}</span>
                          </div>
                        </div>
                        {!(st.id === 1 && currentUser?.id !== 1) && (
                        <div className="flex items-center gap-1 flex-wrap shrink-0">
                          {isRealAdmin && st.id !== 1 && st.id !== currentUser?.id && (
                            <button
                              type="button"
                              onClick={() => startImpersonation(st)}
                              className="p-1.5 rounded-lg border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 text-indigo-800 inline-flex items-center gap-1 text-[11px] font-extrabold"
                              title="צפה כמשתמש"
                            >
                              <Eye className="w-3.5 h-3.5" />
                              <span className="hidden sm:inline">צפה כמשתמש</span>
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              editAccountId === st.id ? setEditAccountId(null) : startEditAccount(st)
                            }
                            className="px-2.5 py-1 rounded-lg border border-sky-300 bg-sky-50 hover:bg-sky-100 text-[11px] font-extrabold text-sky-900"
                          >
                            {editAccountId === st.id ? 'סגור עריכה' : 'ערוך פרטים'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleResetStaffPassword(st.id, '20272027')}
                            className="px-2 py-1 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-[11px] font-bold text-amber-900"
                            title="איפוס לסיסמת ברירת מחדל 20272027 וחובת החלפה"
                          >
                            אפס ל-20272027
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setResetStaffId(resetStaffId === st.id ? null : st.id);
                              setEditAccountId(null);
                              setResetStaffPw('');
                            }}
                            className="px-2 py-1 rounded-lg border border-[#E8D5BE] bg-[#FAF6F0] text-[11px] font-bold text-slate-700"
                          >
                            שנה סיסמה
                          </button>
                          {st.id !== 1 && st.id !== currentUser?.id && (
                            <button
                              type="button"
                              onClick={() => setDeleteStaffTarget(st)}
                              className="p-1.5 rounded-lg text-slate-400 hover:bg-red-50 hover:text-red-600"
                              title="מחק משתמש"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          )}
                        </div>
                        )}
                      </div>

                      {editAccountId === st.id && (
                        <div className="p-3 rounded-xl bg-[#FDFBF7] border border-[#E8D5BE] space-y-2">
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            <div>
                              <label className="block text-[10px] font-bold text-slate-600 mb-0.5">שם מלא</label>
                              <input
                                type="text"
                                value={editAccName}
                                onChange={(e) => setEditAccName(e.target.value)}
                                className="w-full px-2.5 py-1.5 rounded-lg border border-[#E8D5BE] bg-white text-xs font-bold"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-slate-600 mb-0.5">טלפון להתחברות</label>
                              <input
                                type="tel"
                                dir="ltr"
                                value={editAccPhone}
                                onChange={(e) => setEditAccPhone(e.target.value)}
                                placeholder="05X-XXX-XXXX"
                                className="w-full px-2.5 py-1.5 rounded-lg border border-[#E8D5BE] bg-white text-left text-xs font-bold tabular-nums"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-slate-600 mb-0.5">אימייל / מזהה חלופי</label>
                              <input
                                type="text"
                                dir="ltr"
                                value={editAccEmail}
                                onChange={(e) => setEditAccEmail(e.target.value)}
                                className="w-full px-2.5 py-1.5 rounded-lg border border-[#E8D5BE] bg-white text-left text-xs"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] font-bold text-slate-600 mb-0.5">תפקיד והרשאה</label>
                              <select
                                disabled={st.id === 1}
                                value={editAccRole}
                                onChange={(e) =>
                                  setEditAccRole(e.target.value as 'admin' | 'staff' | 'supplier')
                                }
                                className="w-full px-2.5 py-1.5 rounded-lg border border-[#E8D5BE] bg-white disabled:bg-slate-100 text-xs font-bold"
                              >
                                <option value="admin">מנהל (הרשאות מלאות)</option>
                                <option value="staff">משתמש תפעול</option>
                                <option value="supplier">לקוח גדול / ספק</option>
                              </select>
                            </div>
                          </div>
                          <div className="flex justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => setEditAccountId(null)}
                              className="px-3 py-1.5 rounded-lg border border-[#E8D5BE] bg-white text-xs font-bold text-slate-600"
                            >
                              ביטול
                            </button>
                            <button
                              type="button"
                              disabled={savingAccountEdit}
                              onClick={() => void handleSaveAccountEdit(st)}
                              className="px-4 py-1.5 rounded-lg bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-60 text-white text-xs font-extrabold"
                            >
                              {savingAccountEdit ? 'שומר...' : 'שמור שינויים'}
                            </button>
                          </div>
                        </div>
                      )}

                      {resetStaffId === st.id && (
                        <div className="flex items-center gap-2 pt-1">
                          <input
                            type="password"
                            value={resetStaffPw}
                            onChange={(e) => setResetStaffPw(e.target.value)}
                            placeholder="סיסמה חדשה (4+ תווים)"
                            className="flex-1 px-2.5 py-1.5 rounded-lg border border-[#E8D5BE] text-xs"
                          />
                          <button
                            type="button"
                            onClick={() => void handleResetStaffPassword(st.id)}
                            className="px-3 py-1.5 rounded-lg bg-[#1E242B] text-white text-xs font-bold"
                          >
                            עדכן
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}

              <form onSubmit={handleCreateStaff} className="pt-2 border-t border-[#F1E6D8] space-y-2.5">
                <div className="text-xs font-extrabold text-slate-700 inline-flex items-center gap-1.5">
                  <UserPlus className="w-3.5 h-3.5 text-[#C85A17]" />
                  <span>הוסף משתמש חדש (ברירת מחדל: 20272027 — יחויב להחליף בכניסה הראשונה)</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                  <input
                    type="text"
                    value={staffName}
                    onChange={(e) => setStaffName(e.target.value)}
                    placeholder="שם מלא (לדוגמה: דני)"
                    className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-semibold"
                  />
                  <input
                    type="tel"
                    inputMode="tel"
                    dir="ltr"
                    value={staffPhone}
                    onChange={(e) => setStaffPhone(e.target.value)}
                    placeholder="טלפון להתחברות *"
                    className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-xs tabular-nums"
                  />
                  <select
                    value={staffRole}
                    onChange={(e) => setStaffRole(e.target.value as 'admin' | 'staff' | 'supplier')}
                    className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-xs font-bold text-slate-800"
                  >
                    <option value="staff">משתמש תפעול</option>
                    <option value="admin">מנהל (הרשאות מלאות)</option>
                    <option value="supplier">לקוח גדול / ספק</option>
                  </select>
                  <input
                    type="text"
                    dir="ltr"
                    value={staffPassword}
                    onChange={(e) => setStaffPassword(e.target.value)}
                    placeholder="20272027"
                    className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-xs tabular-nums"
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    type="submit"
                    disabled={savingStaff}
                    className="px-4 py-2 rounded-xl bg-[#1E242B] hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-extrabold"
                  >
                    {savingStaff ? 'יוצר...' : '+ צור חשבון משתמש'}
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      )}

      {/* תת-מסך: משתמשים קבועים והרשאות */}
      {menu === 'permanent-users' && <PermanentUsersView />}

      {/* תת-מסך: הגדרות מאפייה (קטגוריה ייעודית ללא גלילה וללא כפילות כפתורי שמירה) */}
      {menu === 'bakery' && (
        <div className="space-y-3">
          {!isSuperAdmin && (
            <div className="px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-bold flex items-center gap-2">
              <Lock className="w-4 h-4 shrink-0 text-amber-700" />
              <span>הגדרות המאפייה נעולות לעריכה עבור משתמש (צפייה בלבד).</span>
            </div>
          )}
          <form
            onSubmit={handleSaveBakerySettings}
            onChange={() => setBakerySaved(false)}
            className="bg-white rounded-2xl border border-[#E8D5BE] p-4 space-y-3"
          >
            <div>
              <div className="text-sm font-extrabold text-slate-900">הגדרות מאפייה</div>
              <div className="text-[11px] text-slate-500">
                כפתור הוואטסאפ במסך הזמנת הרכש למאפייה שואב אוטומטית את המספר שמוגדר כאן
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">שם המאפייה</label>
                <input
                  type="text"
                  disabled={!isSuperAdmin}
                  value={bakeryName}
                  onChange={(e) => {
                    setBakeryName(e.target.value);
                    setBakerySaved(false);
                  }}
                  placeholder="לדוגמה: מאפיית תימן"
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:bg-slate-100 text-xs font-bold"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">שם איש קשר</label>
                <input
                  type="text"
                  disabled={!isSuperAdmin}
                  value={bakeryContact}
                  onChange={(e) => {
                    setBakeryContact(e.target.value);
                    setBakerySaved(false);
                  }}
                  placeholder="לדוגמה: יוסי / מאפייה"
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:bg-slate-100 text-xs font-semibold"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold text-slate-600 mb-1">מספר טלפון (לוואטסאפ)</label>
                <input
                  type="tel"
                  inputMode="tel"
                  dir="ltr"
                  disabled={!isSuperAdmin}
                  value={bakeryPhone}
                  onChange={(e) => {
                    setBakeryPhone(e.target.value);
                    setBakerySaved(false);
                  }}
                  placeholder="050-0000000"
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:bg-slate-100 text-left text-xs font-bold tabular-nums"
                />
              </div>
            </div>
            {isSuperAdmin && (
              <div className="flex justify-end pt-1">
                <SaveButton saving={savingBakery} saved={bakerySaved} label="שמור" />
              </div>
            )}
          </form>
        </div>
      )}

      {/* תת-מסך: הוצאות קבועות */}
      {menu === 'recurring-expenses' && <RecurringExpensesSettingsView />}

      {/* תת-מסך 2: הגדרות עסק */}
      {menu === 'business' && (
        <div className="space-y-3">
          {!isSuperAdmin && (
            <div className="px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-300 text-amber-950 text-xs font-bold flex items-center gap-2">
              <Lock className="w-4 h-4 shrink-0 text-amber-700" />
              <span>הגדרות העסק נעולות לעריכה עבור משתמש (צפייה בלבד).</span>
            </div>
          )}

          <form
            onSubmit={handleSaveBusiness}
            onChange={() => setBusinessSaved(false)}
            className="space-y-3"
          >
            {(() => {
              const bizCfg = getBusinessConfig(settings);
              const enabledMethods = settings.enabled_payment_methods?.length
                ? settings.enabled_payment_methods
                : DEFAULT_ENABLED_PAYMENT_METHODS;
              const togglePayMethod = (pm: PaymentMethod) => {
                const exists = enabledMethods.includes(pm);
                const next = exists
                  ? enabledMethods.filter((m) => m !== pm)
                  : [...enabledMethods, pm];
                setSettings({ ...settings, enabled_payment_methods: next.length ? next : ['cash'] });
              };
              return (
                <>
                  {/* כרטיס 5 (קריאה בלבד): תקינות מקור ההגדרות */}
                  <div
                    className={`rounded-2xl border p-3.5 text-xs space-y-1.5 ${
                      bizCfg.health.hasValidSellerWhatsapp
                        ? 'bg-emerald-50 border-emerald-300 text-emerald-950'
                        : 'bg-red-50 border-red-400 text-red-950'
                    }`}
                  >
                    <div className="font-black flex items-center justify-between gap-2">
                      <span>תקינות מקור ההגדרות (קריאה בלבד)</span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[11px] font-black ${
                          bizCfg.health.isAllCriticalValid
                            ? 'bg-emerald-600 text-white'
                            : 'bg-red-600 text-white'
                        }`}
                      >
                        {bizCfg.health.isAllCriticalValid ? 'תקין ✓' : 'חסר מספר מוכר !'}
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-2 text-[11px] font-bold">
                      <span>{bizCfg.health.hasValidSellerWhatsapp ? '🟢' : '🔴'} וואטסאפ מוכר</span>
                      <span>{bizCfg.health.hasBusinessName ? '🟢' : '🔴'} שם העסק</span>
                      <span>{bizCfg.health.hasPickupAddress ? '🟢' : '🟡'} כתובת איסוף</span>
                      <span>{bizCfg.health.hasPickupHours ? '🟢' : '🟡'} שעות איסוף</span>
                    </div>
                  </div>

                  {/* כרטיס 1: וואטסאפ המוכר לקבלת הזמנות לקוחות (אליה) */}
                  <div className="bg-white rounded-2xl border-2 border-[#25D366]/60 p-4 space-y-2">
                    <div className="text-sm font-black text-slate-900">
                      וואטסאפ המוכר לקבלת הזמנות לקוחות (אליה)
                    </div>
                    <p className="text-[11px] font-bold text-slate-600">
                      זהו המקור היחיד לכל הזמנות הלקוחות. אינו תלוי בטלפון המנהל.
                    </p>
                    <input
                      type="tel"
                      inputMode="tel"
                      dir="ltr"
                      disabled={!isSuperAdmin}
                      value={settings.seller_whatsapp_phone ?? settings.admin_whatsapp_phone ?? ''}
                      onChange={(e) =>
                        setSettings({
                          ...settings,
                          seller_whatsapp_phone: e.target.value,
                          admin_whatsapp_phone: e.target.value,
                        })
                      }
                      placeholder="054-336-2775"
                      className="w-full px-3 py-2.5 rounded-xl border-2 border-[#E8D5BE] bg-[#FDFBF7] disabled:bg-slate-100 text-left text-sm font-black tabular-nums"
                    />
                    {bizCfg.sellerWhatsappDisplay ? (
                      <div className="text-xs font-extrabold text-emerald-800" dir="ltr">
                        יישלח אל: {bizCfg.sellerWhatsappDisplay}
                      </div>
                    ) : (
                      <div className="text-xs font-extrabold text-red-700">
                        ⚠️ מספר לא תקין — הזמנות לקוחות לוואטסאפ ייחסמו עד להזנת מספר ישראלי תקין.
                      </div>
                    )}
                  </div>

                  {/* כרטיס 2: פרטי עסק ואיסוף */}
                  <div className="bg-white rounded-2xl border border-[#E8D5BE] p-4 space-y-3">
                    <div className="text-sm font-black text-slate-900">פרטי עסק ואיסוף</div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div>
                        <label className="block text-xs font-bold text-slate-600 mb-1">שם העסק</label>
                        <input
                          type="text"
                          disabled={!isSuperAdmin}
                          value={settings.business_name}
                          onChange={(e) => setSettings({ ...settings, business_name: e.target.value })}
                          className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:bg-slate-100 text-sm font-semibold"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-600 mb-1">כתובת הדוכן</label>
                        <input
                          type="text"
                          disabled={!isSuperAdmin}
                          value={settings.business_address || ''}
                          onChange={(e) => setSettings({ ...settings, business_address: e.target.value })}
                          placeholder="כתובת הדוכן"
                          className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:bg-slate-100 text-sm"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-bold text-slate-600 mb-1">שעות איסוף (יום שישי)</label>
                        <input
                          type="text"
                          disabled={!isSuperAdmin}
                          value={settings.pickup_hours || ''}
                          onChange={(e) => setSettings({ ...settings, pickup_hours: e.target.value })}
                          placeholder="למשל: 07:30–14:00"
                          className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:bg-slate-100 text-sm"
                        />
                      </div>
                    </div>
                  </div>

                  {/* כרטיס 3: מועדי חיתוך ומכירה מוקדמת */}
                  <div className="bg-white rounded-2xl border border-[#E8D5BE] p-4 space-y-2">
                    <div className="text-sm font-black text-slate-900">מועדי חיתוך ומכירה מוקדמת</div>
                    <div className="px-3 py-2 rounded-xl bg-amber-50 border border-amber-200 text-xs font-extrabold text-amber-950">
                      חיתוך מכירה מוקדמת וביטול עצמי: {bizCfg.earlyBirdCutoffLabel}
                    </div>
                  </div>

                  {/* כרטיס 4: אמצעי תשלום פעילים */}
                  <div className="bg-white rounded-2xl border border-[#E8D5BE] p-4 space-y-2.5">
                    <div className="text-sm font-black text-slate-900">אמצעי תשלום פעילים</div>
                    <div className="flex flex-wrap gap-2">
                      {DEFAULT_ENABLED_PAYMENT_METHODS.map((pm) => {
                        const checked = enabledMethods.includes(pm);
                        return (
                          <label
                            key={pm}
                            className={`px-3 py-1.5 rounded-xl border text-xs font-extrabold inline-flex items-center gap-1.5 cursor-pointer ${
                              checked
                                ? 'bg-[#FFF7ED] border-[#C85A17] text-[#9A3412]'
                                : 'bg-[#FAF6F0] border-[#E8D5BE] text-slate-600'
                            }`}
                          >
                            <input
                              type="checkbox"
                              disabled={!isSuperAdmin}
                              checked={checked}
                              onChange={() => togglePayMethod(pm)}
                              className="w-3.5 h-3.5 accent-[#C85A17]"
                            />
                            <span>{pm === 'cash' ? 'מזומן / תשלום בדוכן' : ALL_PAYMENT_METHOD_LABELS[pm]}</span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                </>
              );
            })()}

            <div className="bg-white rounded-2xl border border-[#E8D5BE] p-4 space-y-3">

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">דמי משלוח (₪)</label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  dir="ltr"
                  disabled={!isSuperAdmin}
                  value={settings.default_delivery_fee}
                  onChange={(e) =>
                    setSettings({ ...settings, default_delivery_fee: Math.max(0, Number(e.target.value) || 0) })
                  }
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:bg-slate-100 disabled:text-slate-500 text-left text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-bold text-slate-600 mb-1">סף משלוח חינם (₪)</label>
                <input
                  type="number"
                  min="0"
                  step="any"
                  dir="ltr"
                  disabled={!isSuperAdmin}
                  value={settings.free_delivery_threshold || 0}
                  onChange={(e) =>
                    setSettings({
                      ...settings,
                      free_delivery_threshold: Math.max(0, Number(e.target.value) || 0),
                    })
                  }
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:bg-slate-100 disabled:text-slate-500 text-left text-sm tabular-nums"
                />
              </div>
              <div className="col-span-2 sm:col-span-1">
                <label className="block text-xs font-bold text-slate-600 mb-1">מחירון ברירת מחדל</label>
                <select
                  disabled={!isSuperAdmin}
                  value={storefrontCfg.customerPriceMode}
                  onChange={(e) =>
                    setStorefrontCfg({
                      ...storefrontCfg,
                      customerPriceMode: e.target.value as CustomerPriceMode,
                    })
                  }
                  className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:bg-slate-100 disabled:text-slate-500 text-sm"
                >
                  <option value="auto">אוטומטי (מוקדמת עד חמישי 24:00)</option>
                  <option value="preorder">מחירון הזמנה מוקדמת</option>
                  <option value="stall">מחירון דוכן</option>
                </select>
              </div>
            </div>

            <div className="pt-2 border-t border-[#F1E6D8] space-y-2.5">
              <div className="text-xs font-extrabold text-slate-700">פרטי תשלום (Bit / PayBox / העברה)</div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">טלפון להעברה</label>
                  <input
                    type="tel"
                    dir="ltr"
                    disabled={!isSuperAdmin}
                    value={storefrontCfg.paymentPhone}
                    onChange={(e) => setStorefrontCfg({ ...storefrontCfg, paymentPhone: e.target.value })}
                    placeholder="050-0000000"
                    className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:bg-slate-100 disabled:text-slate-500 text-left text-sm tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">קישור Bit</label>
                  <input
                    type="url"
                    dir="ltr"
                    disabled={!isSuperAdmin}
                    value={storefrontCfg.bitLink}
                    onChange={(e) => setStorefrontCfg({ ...storefrontCfg, bitLink: e.target.value })}
                    placeholder="https://..."
                    className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:bg-slate-100 disabled:text-slate-500 text-left text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">קישור PayBox</label>
                  <input
                    type="url"
                    dir="ltr"
                    disabled={!isSuperAdmin}
                    value={storefrontCfg.payboxLink}
                    onChange={(e) => setStorefrontCfg({ ...storefrontCfg, payboxLink: e.target.value })}
                    placeholder="https://payboxapp.page.link/..."
                    className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:bg-slate-100 disabled:text-slate-500 text-left text-sm"
                  />
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">חתימת הודעות וואטסאפ</label>
              <input
                type="text"
                disabled={!isSuperAdmin}
                value={settings.whatsapp_footer}
                onChange={(e) => setSettings({ ...settings, whatsapp_footer: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:bg-slate-100 disabled:text-slate-500 text-sm"
              />
            </div>

            {/* עריכת תבנית הודעת וואטסאפ ללקוחות + תצוגה מקדימה חיה */}
            <div className="pt-2 border-t border-[#F1E6D8] space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-extrabold text-slate-700">
                  תבנית הודעת וואטסאפ לשליחה ללקוחות (קישור להזמנה)
                </label>
                {isSuperAdmin && (
                  <div className="flex items-center gap-1 text-[10px]">
                    <button
                      type="button"
                      onClick={() =>
                        setStorefrontCfg({
                          ...storefrontCfg,
                          menuShareTemplate: `${storefrontCfg.menuShareTemplate || ''}\n{שם_עסק}`,
                        })
                      }
                      className="px-2 py-0.5 rounded bg-[#FAF6F0] border border-[#E8D5BE] font-bold text-slate-700 hover:bg-[#FFF7ED]"
                    >
                      + {'{שם_עסק}'}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setStorefrontCfg({
                          ...storefrontCfg,
                          menuShareTemplate: `${storefrontCfg.menuShareTemplate || ''}\n{קישור}`,
                        })
                      }
                      className="px-2 py-0.5 rounded bg-[#FAF6F0] border border-[#E8D5BE] font-bold text-slate-700 hover:bg-[#FFF7ED]"
                    >
                      + {'{קישור}'}
                    </button>
                  </div>
                )}
              </div>
              <textarea
                rows={4}
                disabled={!isSuperAdmin}
                value={storefrontCfg.menuShareTemplate}
                onChange={(e) =>
                  setStorefrontCfg({ ...storefrontCfg, menuShareTemplate: e.target.value })
                }
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:bg-slate-100 disabled:text-slate-500 text-xs font-semibold leading-relaxed"
              />
              <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200 space-y-1">
                <div className="text-[10px] font-extrabold text-emerald-900">תצוגה מקדימה חיה בוואטסאפ:</div>
                <pre className="whitespace-pre-wrap font-sans text-xs text-slate-800 leading-relaxed">
                  {(storefrontCfg.menuShareTemplate || '')
                    .replace(/\{שם_עסק\}/g, settings.business_name || 'דוכן שישי תימני')
                    .replace(/\{קישור\}/g, `${window.location.origin}${window.location.pathname}#/menu`)}
                </pre>
              </div>
            </div>

            <div className="pt-2 border-t border-[#F0E4D4] space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="text-xs font-extrabold text-slate-700">
                  תבנית הודעת מעבר לאליה (העברת לקוחות)
                </label>
                {isSuperAdmin && (
                  <div className="flex items-center gap-1 text-[10px]">
                    <button
                      type="button"
                      onClick={() =>
                        setStorefrontCfg({
                          ...storefrontCfg,
                          eliyahHandoffTemplate: `${storefrontCfg.eliyahHandoffTemplate || ''}\n[קישור להזמנות]`,
                        })
                      }
                      className="px-2 py-0.5 rounded bg-[#FAF6F0] border border-[#E8D5BE] font-bold text-slate-700 hover:bg-[#FFF7ED]"
                    >
                      + [קישור להזמנות]
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setStorefrontCfg({
                          ...storefrontCfg,
                          eliyahHandoffTemplate: DEFAULT_ELIYAH_HANDOFF_TEMPLATE,
                        })
                      }
                      className="px-2 py-0.5 rounded bg-amber-50 border border-amber-200 font-bold text-amber-900 hover:bg-amber-100"
                    >
                      שחזר נוסח מקורי
                    </button>
                  </div>
                )}
              </div>
              <textarea
                rows={8}
                disabled={!isSuperAdmin}
                value={storefrontCfg.eliyahHandoffTemplate}
                onChange={(e) =>
                  setStorefrontCfg({ ...storefrontCfg, eliyahHandoffTemplate: e.target.value })
                }
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] disabled:bg-slate-100 disabled:text-slate-500 text-xs font-semibold leading-relaxed"
              />
              <div className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200 space-y-1">
                <div className="text-[10px] font-extrabold text-emerald-900">
                  תצוגה מקדימה חיה להודעת המעבר לאליה:
                </div>
                <pre className="whitespace-pre-wrap font-sans text-xs text-slate-800 leading-relaxed">
                  {(storefrontCfg.eliyahHandoffTemplate || '')
                    .replace(/\[קישור להזמנות\]/g, `${window.location.origin}${window.location.pathname}#/menu`)
                    .replace(/\{קישור\}/g, `${window.location.origin}${window.location.pathname}#/menu`)}
                </pre>
              </div>
            </div>

            {isSuperAdmin && (
              <div className="flex justify-end pt-1">
                <SaveButton saving={savingBusiness} saved={businessSaved} label="שמור וסנכרן" />
              </div>
            )}
            </div>
          </form>
        </div>
      )}

      {/* תת-מסך 3: משתמשים (לקוחות וספקים) */}
      {menu === 'users' && <UsersDirectoryView />}

      {/* תת-מסך 4: הגדרות נוספות */}
      {menu === 'more' && (
        <div className="space-y-3">
          {/* סנכרון ענן Supabase — זמין גם לעובד */}
          <div className="bg-white rounded-2xl border border-[#E8D5BE] p-4 space-y-3">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="flex items-center gap-2">
                <Cloud className="w-4 h-4 text-[#C85A17]" />
                <div>
                  <div className="text-sm font-extrabold text-slate-900">סנכרון ענן (Supabase)</div>
                  <div className="text-xs text-slate-500">
                    {cloudSyncStatus.state === 'synced'
                      ? 'מסונכרן לענן'
                      : cloudSyncStatus.state === 'syncing'
                      ? 'מסנכרן...'
                      : 'מצב מקומי בלבד'}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-2">
                {isSuperAdmin && (
                  <button
                    type="button"
                    onClick={() => setShowCloudCreds((v) => !v)}
                    className="px-3 py-1.5 rounded-xl border border-[#E8D5BE] text-xs font-bold text-slate-700 hover:bg-[#FAF6F0]"
                  >
                    {showCloudCreds ? 'הסתר פרטים' : 'ערוך חיבור'}
                  </button>
                )}
                <button
                  type="button"
                  disabled={syncingNow}
                  onClick={handleManualCloudSync}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-xs font-extrabold"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${syncingNow ? 'animate-spin' : ''}`} />
                  <span>{syncingNow ? 'מסנכרן...' : 'סנכרן עכשיו'}</span>
                </button>
              </div>
            </div>

            {cloudSyncStatus.lastError && (
              <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2 font-semibold">
                {cloudSyncStatus.lastError}
              </div>
            )}

            {isSuperAdmin && showCloudCreds && (
              <div className="pt-2 border-t border-[#F1E6D8] space-y-2">
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">Supabase URL</label>
                  <input
                    type="url"
                    dir="ltr"
                    value={cloudCfg.supabaseUrl}
                    onChange={(e) => setCloudCfg({ ...cloudCfg, supabaseUrl: e.target.value })}
                    placeholder={DEFAULT_SUPABASE_URL}
                    className="w-full px-3 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-bold text-slate-600 mb-1">Supabase Key</label>
                  <input
                    type="text"
                    dir="ltr"
                    value={cloudCfg.supabaseAnonKey}
                    onChange={(e) => setCloudCfg({ ...cloudCfg, supabaseAnonKey: e.target.value })}
                    placeholder={DEFAULT_SUPABASE_ANON_KEY}
                    className="w-full px-3 py-1.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-xs"
                  />
                </div>
              </div>
            )}
          </div>

          {isSuperAdmin ? (
            <>
              {/* ניקוי הזמנות תקועות/ריקות */}
              <div className="bg-white rounded-2xl border border-[#E8D5BE] p-4 flex items-center justify-between gap-3">
                <div>
                  <div className="text-sm font-extrabold text-slate-900">ניקוי הזמנות תקועות/ריקות</div>
                  <div className="text-xs text-slate-500">הסרת הזמנות פגומות ללא פריטים או תאריך תקין</div>
                </div>
                <button
                  type="button"
                  disabled={cleaningStuck}
                  onClick={() => setConfirmCleanupOpen(true)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 text-xs font-extrabold shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>נקה נתונים</span>
                </button>
              </div>

              {/* גיבוי ושחזור גרסאות */}
              <BackupRestoreCard onAfterRestore={() => void loadBase()} />
            </>
          ) : (
            <div className="px-3.5 py-3 rounded-2xl bg-slate-100 border border-slate-200 text-slate-600 text-xs font-bold flex items-center gap-2">
              <Lock className="w-4 h-4 shrink-0 text-slate-500" />
              <span>פעולות איפוס נתונים גורף ושחזור גיבויים נעולות עבור משתמש וזמינות למנהל ראשי בלבד.</span>
            </div>
          )}
        </div>
      )}

      {/* מודאל אישור מחיקת משתמש */}
      {deleteStaffTarget && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => !deletingStaff && setDeleteStaffTarget(null)}
        >
          <div
            className="max-w-xs w-full bg-white rounded-2xl border border-red-200 shadow-card p-5 space-y-3 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-extrabold text-slate-900">
              למחוק את המשתמש {deleteStaffTarget.name}?
            </h3>
            <p className="text-xs text-slate-600">
              המשתמש לא יוכל להתחבר יותר למערכת.
            </p>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                disabled={deletingStaff}
                onClick={() => setDeleteStaffTarget(null)}
                className="py-2 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-slate-700 font-bold text-xs"
              >
                ביטול
              </button>
              <button
                type="button"
                disabled={deletingStaff}
                onClick={handleDeleteStaff}
                className="py-2 rounded-xl bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white font-extrabold text-xs"
              >
                {deletingStaff ? 'מוחק...' : 'מחק משתמש'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* מודאל אישור ניקוי */}
      {confirmCleanupOpen && isSuperAdmin && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={() => !cleaningStuck && setConfirmCleanupOpen(false)}
        >
          <div
            className="max-w-xs w-full bg-white rounded-2xl border border-amber-300 shadow-card p-5 space-y-3 text-center"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-base font-extrabold text-slate-900">ניקוי הזמנות תקועות/ריקות</h3>
            <p className="text-xs text-slate-600">
              המערכת תסיר הזמנות ללא פריטים או תאריך תקין ותשמור את המצב הנקי בענן.
            </p>
            <div className="grid grid-cols-2 gap-2 pt-1">
              <button
                type="button"
                disabled={cleaningStuck}
                onClick={() => setConfirmCleanupOpen(false)}
                className="py-2 rounded-xl border border-[#E8D5BE] bg-[#FAF6F0] text-slate-700 font-bold text-xs"
              >
                ביטול
              </button>
              <button
                type="button"
                disabled={cleaningStuck}
                onClick={handleCleanupStuck}
                className="py-2 rounded-xl bg-amber-600 hover:bg-amber-700 disabled:opacity-60 text-white font-extrabold text-xs"
              >
                {cleaningStuck ? 'מנקה...' : 'נקה עכשיו'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
