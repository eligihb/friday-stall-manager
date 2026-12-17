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
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { APP_VERSION } from '../lib/version';
import { useAuth } from '../context/AuthContext';
import {
  DEFAULT_ADMIN_NAME,
  DEFAULT_ADMIN_WHATSAPP,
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
import { UsersDirectoryView } from '../components/UsersDirectoryView';
import type { BusinessSettings, User } from '../types';

type SettingsMenuKey = 'home' | 'profile' | 'business' | 'users' | 'more';

export function SettingsPage() {
  const { user: currentUser, updateUserName } = useAuth();
  const [menu, setMenu] = useState<SettingsMenuKey>('home');

  const [adminDisplayName, setAdminDisplayName] = useState(() => currentUser?.name || DEFAULT_ADMIN_NAME);
  const [newPassword, setNewPassword] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);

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
      setUsersCount((usrRes.users || []).filter((u) => u.role !== 'admin').length);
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

  const handleSaveBusiness = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingBusiness(true);
    setError('');
    try {
      const res = await apiFetch<{ settings: BusinessSettings }>('/api/settings', {
        method: 'PUT',
        body: JSON.stringify(settings),
      });
      saveStorefrontConfig(storefrontCfg);
      try {
        localStorage.setItem(
          'fsm_business_settings_extra',
          JSON.stringify({
            business_address: settings.business_address || '',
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
        order_phone: settings.order_phone || res.settings.order_phone || '',
        free_delivery_threshold: settings.free_delivery_threshold ?? res.settings.free_delivery_threshold ?? 0,
      });
      await pushLocalStateToCloud({ mergeWithRemoteFirst: false, force: true }).catch(() => false);
      notify('✓ הגדרות העסק נשמרו');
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
      saveCloudConfig(cloudCfg);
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
  }> = [
    {
      key: 'profile',
      title: 'ניהול פרופיל מנהל',
      subtitle: 'שם מנהל, טלפון וואטסאפ להזמנות וסיסמת כניסה',
      icon: UserCog,
    },
    {
      key: 'business',
      title: 'הגדרות עסק',
      subtitle: 'דמי משלוח, סף משלוח חינם, מחירון ופרטי Bit / PayBox',
      icon: Building2,
    },
    {
      key: 'users',
      title: 'משתמשים',
      subtitle: 'ניהול לקוחות וספקים, עריכה ומחיקה',
      icon: Users,
      badge: String(usersCount),
    },
    {
      key: 'more',
      title: 'הגדרות נוספות',
      subtitle: 'סנכרון ענן ידני, ניקוי נתונים וגיבוי/שחזור',
      icon: SlidersHorizontal,
    },
  ];

  const sectionTitles: Record<Exclude<SettingsMenuKey, 'home'>, string> = {
    profile: 'ניהול פרופיל מנהל',
    business: 'הגדרות עסק',
    users: 'משתמשים',
    more: 'הגדרות נוספות',
  };

  return (
    <div className="max-w-2xl mx-auto space-y-3">
      {/* כותרת עליונה + כפתור חזרה בתתי-מסכים */}
      <div className="flex items-center justify-between gap-2">
        {menu === 'home' ? (
          <div>
            <h1 className="text-lg font-extrabold text-slate-900">הגדרות</h1>
            <p className="text-xs text-slate-500">ניהול פרופיל, עסק, משתמשים וגיבויים · {APP_VERSION}</p>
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

      {/* תפריט ראשי — 4 שורות ניווט נקיות ללא גלילה אינסופית */}
      {menu === 'home' && (
        <div className="bg-white rounded-2xl border border-[#E8D5BE] divide-y divide-[#F1E6D8] overflow-hidden">
          {menuItems.map((item) => {
            const Icon = item.icon;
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
                    <div className="font-extrabold text-sm text-slate-900 flex items-center gap-2">
                      <span>{item.title}</span>
                      {item.badge !== undefined && (
                        <span className="px-2 py-0.5 rounded-full bg-[#FAF6F0] border border-[#E8D5BE] text-[11px] font-bold text-slate-600 tabular-nums">
                          {item.badge}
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

      {/* תת-מסך 1: ניהול פרופיל מנהל */}
      {menu === 'profile' && (
        <form
          onSubmit={handleSaveProfile}
          className="bg-white rounded-2xl border border-[#E8D5BE] p-4 space-y-3"
        >
          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">שם המנהל</label>
            <input
              type="text"
              value={adminDisplayName}
              onChange={(e) => setAdminDisplayName(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-semibold"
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
              value={settings.admin_whatsapp_phone}
              onChange={(e) => setSettings({ ...settings, admin_whatsapp_phone: e.target.value })}
              placeholder="0542452100"
              className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm tabular-nums"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">
              סיסמת כניסה חדשה (השאר ריק אם אין שינוי)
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
        </form>
      )}

      {/* תת-מסך 2: הגדרות עסק */}
      {menu === 'business' && (
        <form
          onSubmit={handleSaveBusiness}
          className="bg-white rounded-2xl border border-[#E8D5BE] p-4 space-y-3"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">שם העסק</label>
              <input
                type="text"
                value={settings.business_name}
                onChange={(e) => setSettings({ ...settings, business_name: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-semibold"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">כתובת איסוף</label>
              <input
                type="text"
                value={settings.business_address || ''}
                onChange={(e) => setSettings({ ...settings, business_address: e.target.value })}
                placeholder="כתובת הדוכן"
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">דמי משלוח (₪)</label>
              <input
                type="number"
                min="0"
                step="any"
                dir="ltr"
                value={settings.default_delivery_fee}
                onChange={(e) =>
                  setSettings({ ...settings, default_delivery_fee: Math.max(0, Number(e.target.value) || 0) })
                }
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-bold text-slate-600 mb-1">סף משלוח חינם (₪)</label>
              <input
                type="number"
                min="0"
                step="any"
                dir="ltr"
                value={settings.free_delivery_threshold || 0}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    free_delivery_threshold: Math.max(0, Number(e.target.value) || 0),
                  })
                }
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm tabular-nums"
              />
            </div>
            <div className="col-span-2 sm:col-span-1">
              <label className="block text-xs font-bold text-slate-600 mb-1">מחירון ברירת מחדל</label>
              <select
                value={storefrontCfg.customerPriceMode}
                onChange={(e) =>
                  setStorefrontCfg({
                    ...storefrontCfg,
                    customerPriceMode: e.target.value as CustomerPriceMode,
                  })
                }
                className="w-full px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm"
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
                  value={storefrontCfg.paymentPhone}
                  onChange={(e) => setStorefrontCfg({ ...storefrontCfg, paymentPhone: e.target.value })}
                  placeholder="054-2452100"
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">קישור Bit</label>
                <input
                  type="url"
                  dir="ltr"
                  value={storefrontCfg.bitLink}
                  onChange={(e) => setStorefrontCfg({ ...storefrontCfg, bitLink: e.target.value })}
                  placeholder="https://..."
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">קישור PayBox</label>
                <input
                  type="url"
                  dir="ltr"
                  value={storefrontCfg.payboxLink}
                  onChange={(e) => setStorefrontCfg({ ...storefrontCfg, payboxLink: e.target.value })}
                  placeholder="https://payboxapp.page.link/..."
                  className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-left text-sm"
                />
              </div>
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-600 mb-1">חתימת הודעות וואטסאפ</label>
            <input
              type="text"
              value={settings.whatsapp_footer}
              onChange={(e) => setSettings({ ...settings, whatsapp_footer: e.target.value })}
              className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm"
            />
          </div>

          <div className="flex justify-end pt-1">
            <button
              type="submit"
              disabled={savingBusiness}
              className="inline-flex items-center gap-1.5 px-5 py-2 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-60 text-white text-xs font-extrabold"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingBusiness ? 'שומר...' : 'שמור הגדרות עסק'}</span>
            </button>
          </div>
        </form>
      )}

      {/* תת-מסך 3: משתמשים (רשימת שורות קומפקטית + חיפוש + חלונית פרטים) */}
      {menu === 'users' && <UsersDirectoryView />}

      {/* תת-מסך 4: הגדרות נוספות — סנכרון ענן, ניקוי נתונים וגיבוי/שחזור */}
      {menu === 'more' && (
        <div className="space-y-3">
          {/* סנכרון ענן Supabase */}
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
                <button
                  type="button"
                  onClick={() => setShowCloudCreds((v) => !v)}
                  className="px-3 py-1.5 rounded-xl border border-[#E8D5BE] text-xs font-bold text-slate-700 hover:bg-[#FAF6F0]"
                >
                  {showCloudCreds ? 'הסתר פרטים' : 'ערוך חיבור'}
                </button>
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

            {showCloudCreds && (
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
        </div>
      )}

      {/* מודאל אישור ניקוי */}
      {confirmCleanupOpen && (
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
