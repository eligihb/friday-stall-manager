import React, { useState, useEffect } from 'react';
import {
  Flame,
  LayoutDashboard,
  Tag,
  ShoppingBag,
  Store,
  HeartHandshake,
  Wallet,
  BarChart3,
  Settings,
  LogOut,
  Plus,
  Menu,
  Calendar,
  Repeat,
  ChevronLeft,
  Users,
  Edit3,
  UserPlus,
  Image as ImageIcon,
  Coins,
  History,
  ChefHat,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useFriday } from '../context/FridayContext';
import { useContactDrawer } from '../context/ContactDrawerContext';
import { formatShortFriday, getFridaysRange, ROLE_LABELS } from '../lib/format';
import { APP_BRAND_NAME, APP_VERSION } from '../lib/version';
import {
  getCloudSyncStatus,
  subscribeCloudSyncStatus,
  syncWithCloudOnStartupOrPoll,
  type CloudSyncStatusSnapshot,
} from '../lib/supabaseSync';
import { BottomSheet } from './BottomSheet';
import { OrderDrawer } from './OrderDrawer';

export type AdminTab =
  | 'dashboard'
  | 'customer-orders'
  | 'supplier-orders'
  | 'charity-orders'
  | 'order-planning'
  | 'archive'
  | 'users'
  | 'products'
  | 'flyer'
  | 'finance'
  | 'cash-waste'
  | 'reports'
  | 'settings';

interface NavItem {
  id: AdminTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const ADMIN_NAV: NavItem[] = [
  { id: 'dashboard', label: 'מסך ראשי ותפעול שישי', icon: LayoutDashboard },
  { id: 'customer-orders', label: 'הזמנות לקוחות', icon: ShoppingBag },
  { id: 'supplier-orders', label: 'הזמנות ספקים', icon: Store },
  { id: 'charity-orders', label: 'הזמנות מסובסדות', icon: HeartHandshake },
  { id: 'order-planning', label: 'תכנון הזמנה (מאפייה)', icon: ChefHat },
  { id: 'archive', label: 'הזמנות קודמות', icon: History },
  { id: 'users', label: 'לקוחות וספקים', icon: Users },
  { id: 'products', label: 'מחירון מוצרים', icon: Tag },
  { id: 'flyer', label: 'פלייר מחירון', icon: ImageIcon },
  { id: 'finance', label: 'כספים', icon: Wallet },
  { id: 'cash-waste', label: 'פתיחת וסגירת דוכן', icon: Coins },
  { id: 'reports', label: 'דוחות וניתוח נתונים', icon: BarChart3 },
  { id: 'settings', label: 'הגדרות ומשתמשים', icon: Settings },
];

const TAB_TITLES: Record<AdminTab, string> = {
  dashboard: 'מסך ראשי',
  'customer-orders': 'הזמנות לקוחות',
  'supplier-orders': 'הזמנות ספקים',
  'charity-orders': 'הזמנות מסובסדות',
  'order-planning': 'תכנון הזמנה',
  archive: 'הזמנות קודמות',
  users: 'לקוחות וספקים',
  products: 'מחירון מוצרים',
  flyer: 'פלייר מחירון',
  finance: 'כספים',
  'cash-waste': 'ניהול דוכן (שישי)',
  reports: 'דוחות ורווח והפסד',
  settings: 'הגדרות ומשתמשים',
};

interface LayoutProps {
  activeTab: AdminTab;
  onSelectTab: (tab: AdminTab) => void;
  children: React.ReactNode;
}

export function Layout({ activeTab, onSelectTab, children }: LayoutProps) {
  const { user, logout, updateUserName } = useAuth();
  const { fridayDate, setFridayDate, activeWeekRange } = useFriday();
  const { openCreateContact } = useContactDrawer();
  const [moreOpen, setMoreOpen] = useState(false);
  const [quickOpen, setQuickOpen] = useState(false);
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [profileNameDraft, setProfileNameDraft] = useState('');
  const [savingProfile, setSavingProfile] = useState(false);
  const [cloudStatus, setCloudStatus] = useState<CloudSyncStatusSnapshot>(() =>
    getCloudSyncStatus()
  );

  useEffect(() => {
    return subscribeCloudSyncStatus(setCloudStatus);
  }, []);

  const cloudBadge =
    cloudStatus.state === 'synced'
      ? {
          text: '☁️ מסונכרן לענן',
          cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-400/40',
        }
      : cloudStatus.state === 'syncing'
      ? {
          text: '🔄 מסנכרן...',
          cls: 'bg-sky-500/20 text-sky-200 border-sky-400/40',
        }
      : {
          text: '⚠️ מצב מקומי בלבד',
          cls: 'bg-amber-500/20 text-amber-300 border-amber-400/40',
        };

  const openEditProfile = () => {
    if (!user) return;
    setProfileNameDraft(user.name);
    setEditProfileOpen(true);
  };

  const handleSaveProfileName = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profileNameDraft.trim()) return;
    setSavingProfile(true);
    try {
      await updateUserName(profileNameDraft.trim());
      setEditProfileOpen(false);
    } finally {
      setSavingProfile(false);
    }
  };

  if (!user) return null;

  const isAdmin = user.role === 'admin' || user.role === 'staff';
  const isSuperAdmin = user.role === 'admin';
  const fridays = getFridaysRange(3, 6);
  const fridayOptions = fridays.includes(fridayDate) ? fridays : [fridayDate, ...fridays];

  const isOrdersGroup =
    activeTab === 'customer-orders' || activeTab === 'supplier-orders';
  const isFinanceGroup = activeTab === 'finance' || activeTab === 'reports';
  const isMoreGroup =
    activeTab === 'products' || activeTab === 'charity-orders' || activeTab === 'settings';

  const navigateAndCloseMore = (tab: AdminTab) => {
    onSelectTab(tab);
    setMoreOpen(false);
  };

  return (
    <div className="min-h-screen flex bg-[#FAF6F0] text-[#1E242B] overflow-x-hidden max-w-full">
      {/* סרגל צד לדסקטופ וטאבלט (>= 768px) */}
      <aside className="hidden md:flex md:flex-col md:w-64 md:fixed md:inset-y-0 md:right-0 bg-[#1E242B] text-cream-100 border-l border-white/10 z-30">
        <div className="p-5 border-b border-white/10">
          <div
            className="flex items-center gap-3 cursor-pointer"
            onClick={() => onSelectTab('dashboard')}
          >
            <div className="w-10 h-10 rounded-xl bg-[#C85A17] flex items-center justify-center shrink-0">
              <Flame className="w-5 h-5 text-white" />
            </div>
            <div className="min-w-0">
              <h1 className="font-serif text-xl font-bold text-white leading-tight truncate">
                {APP_BRAND_NAME}
              </h1>
              <p className="text-xs text-amber-300/90 mt-0.5 truncate">
                {user.role === 'admin'
                  ? 'ניהול דוכן שישי ושיווק'
                  : user.role === 'staff'
                  ? `תפעול דוכן שישי · ${user.name}`
                  : user.role === 'supplier'
                  ? 'פורטל ספק סיטונאי'
                  : 'פורטל הזמנות לקוח'}
              </p>
            </div>
          </div>

          {isAdmin && (
            <div className="mt-4 space-y-2">
              <button
                type="button"
                onClick={() => setQuickOpen(true)}
                className="w-full py-2.5 px-3.5 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white font-bold text-xs flex items-center justify-center gap-2 transition-colors"
              >
                <Plus className="w-4 h-4" />
                <span>הוסף הזמנה</span>
              </button>
              <button
                type="button"
                onClick={() => openCreateContact('customer')}
                className="w-full py-2 px-3 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-amber-200 font-bold text-xs flex items-center justify-center gap-1.5 transition-colors"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>+ הוסף לקוח / ספק</span>
              </button>
            </div>
          )}
        </div>

        <nav className="flex-1 p-3.5 space-y-1 overflow-y-auto">
          {isAdmin ? (
            ADMIN_NAV.map((item) => {
              const Icon = item.icon;
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelectTab(item.id)}
                  className={`w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-semibold transition-all ${
                    active
                      ? 'bg-[#C85A17] text-white shadow-md'
                      : 'text-slate-300 hover:bg-white/8 hover:text-white'
                  }`}
                >
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </button>
              );
            })
          ) : (
            <div className="px-4 py-3 rounded-xl bg-[#C85A17] text-white flex items-center gap-3 text-sm font-semibold">
              {user.role === 'supplier' ? (
                <Store className="w-5 h-5" />
              ) : (
                <ShoppingBag className="w-5 h-5" />
              )}
              <span>{user.role === 'supplier' ? 'פורטל ספק' : 'פורטל לקוח'}</span>
            </div>
          )}
        </nav>

        <div className="p-4 border-t border-white/10 space-y-2.5">
          <div className="bg-white/5 rounded-2xl p-3">
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => isSuperAdmin && openEditProfile()}
                className={`flex items-center gap-1.5 font-bold text-sm text-white truncate text-right ${
                  isSuperAdmin ? 'hover:text-amber-300 cursor-pointer' : 'cursor-default'
                }`}
                title={isSuperAdmin ? 'ערוך שם מנהל' : undefined}
              >
                <span className="truncate">{user.name}</span>
                {isSuperAdmin && <Edit3 className="w-3.5 h-3.5 text-amber-300/80 shrink-0" />}
              </button>
              <span
                className={`text-[11px] font-bold px-2 py-0.5 rounded-full shrink-0 ${
                  isSuperAdmin
                    ? 'bg-amber-500/20 text-amber-300'
                    : 'bg-sky-500/25 text-sky-200'
                }`}
              >
                {ROLE_LABELS[user.role]}
              </span>
            </div>
            <p className="text-xs text-slate-400 truncate mt-1" dir="ltr">
              {user.email}
            </p>
          </div>

          <button
            type="button"
            onClick={() => logout()}
            className="w-full flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl bg-white/8 hover:bg-red-500/20 text-slate-200 hover:text-red-200 text-sm font-semibold transition-colors"
          >
            <LogOut className="w-4 h-4" />
            <span>התנתקות</span>
          </button>

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <button
              type="button"
              onClick={() => void syncWithCloudOnStartupOrPoll(true)}
              className={`px-2.5 py-1 rounded-full border text-[11px] font-extrabold transition-opacity hover:opacity-90 ${cloudBadge.cls}`}
              title="לחץ לסנכרון מיידי מול הענן"
            >
              {cloudBadge.text}
            </button>
            <div className="text-[11px] font-semibold text-slate-400 tabular-nums">
              גרסה {APP_VERSION}
            </div>
          </div>
        </div>
      </aside>

      {/* תוכן ראשי */}
      <div className="flex-1 flex flex-col md:pr-64 min-w-0 max-w-full">
        {/* סרגל עליון לדסקטופ: חיווי השבוע הפעיל + כפתור גישה מהיר להזמנות קודמות */}
        {isAdmin && (
          <div className="hidden md:flex items-center justify-between gap-3 px-6 lg:px-8 py-2.5 bg-white/80 backdrop-blur-sm border-b border-[#E8D5BE]/80">
            <div className="flex items-center gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-amber-50 border border-amber-200 text-[#8A330B] font-extrabold">
                <Calendar className="w-3.5 h-3.5 text-[#C85A17]" />
                <span>שבוע פעיל: {formatShortFriday(activeWeekRange.fridayDate)} (מוצ״ש 21:00 – שישי 16:00)</span>
              </span>
              {fridayDate !== activeWeekRange.fridayDate && (
                <button
                  type="button"
                  onClick={() => setFridayDate(activeWeekRange.fridayDate)}
                  className="px-2.5 py-1 rounded-full bg-[#C85A17] text-white font-bold text-[11px] hover:bg-[#A9440F]"
                >
                  חזור לשבוע הפעיל
                </button>
              )}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => onSelectTab(activeTab === 'archive' ? 'customer-orders' : 'archive')}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-extrabold border transition-colors ${
                  activeTab === 'archive'
                    ? 'bg-[#2B1B12] text-amber-50 border-[#2B1B12] shadow-sm'
                    : 'bg-[#FAF6F0] hover:bg-[#FFF7ED] text-[#8A330B] border-[#E8D5BE]'
                }`}
              >
                <History className="w-3.5 h-3.5" />
                <span>{activeTab === 'archive' ? 'חזרה להזמנות הפעילות' : 'הזמנות קודמות'}</span>
              </button>

              <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] text-xs">
                <span className="font-bold text-slate-800">{user.name}</span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[10px] font-extrabold ${
                    isSuperAdmin
                      ? 'bg-[#1E242B] text-amber-300'
                      : 'bg-sky-100 text-sky-800 border border-sky-200'
                  }`}
                >
                  {ROLE_LABELS[user.role]}
                </span>
              </div>

              <button
                type="button"
                onClick={() => logout()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-[#E8D5BE] bg-white hover:bg-red-50 hover:text-red-700 hover:border-red-200 text-xs font-bold text-slate-600 transition-colors"
                title="התנתקות והחלפת משתמש"
              >
                <LogOut className="w-3.5 h-3.5" />
                <span>התנתק</span>
              </button>
            </div>
          </div>
        )}

        {/* כותרת עליונה דביקה למובייל (< 768px) */}
        <header className="md:hidden sticky top-0 z-30 bg-[#1E242B] text-white px-3 pt-[max(0.85rem,env(safe-area-inset-top))] pb-2.5 shadow-md border-b border-white/10">
          <div className="flex items-center justify-between gap-2 min-h-[44px]">
            <div
              className="flex items-center gap-2 min-w-0 cursor-pointer"
              onClick={() => onSelectTab('dashboard')}
            >
              <div className="w-8 h-8 rounded-xl bg-[#C85A17] flex items-center justify-center shrink-0">
                <Flame className="w-4 h-4 text-white" />
              </div>
              <div className="min-w-0 py-0.5">
                <div className="flex items-center gap-1.5 flex-nowrap">
                  <span className="font-serif font-bold text-sm sm:text-base leading-snug truncate">
                    {isAdmin ? TAB_TITLES[activeTab] : APP_BRAND_NAME}
                  </span>
                  <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-white/15 text-amber-300 tabular-nums shrink-0 leading-none">
                    {APP_VERSION}
                  </span>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void syncWithCloudOnStartupOrPoll(true);
                    }}
                    className={`text-[10px] font-extrabold px-1.5 py-0.5 rounded-md border shrink-0 leading-none ${cloudBadge.cls}`}
                    title="לחץ לסנכרון ענן"
                  >
                    {cloudBadge.text}
                  </button>
                </div>
                <div className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 leading-tight mt-0.5">
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (isSuperAdmin) openEditProfile();
                    }}
                    className={`inline-flex items-center gap-1 truncate ${
                      isSuperAdmin ? 'hover:text-amber-300' : 'cursor-default'
                    }`}
                  >
                    <span className="truncate">{user.name}</span>
                    {isSuperAdmin && <Edit3 className="w-3 h-3 text-amber-300/80 shrink-0" />}
                  </button>
                  <span
                    className={`px-1.5 py-0.5 rounded-full text-[9px] font-extrabold shrink-0 ${
                      isSuperAdmin
                        ? 'bg-amber-500/20 text-amber-300'
                        : 'bg-sky-500/25 text-sky-200'
                    }`}
                  >
                    {ROLE_LABELS[user.role]}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => onSelectTab(activeTab === 'archive' ? 'customer-orders' : 'archive')}
                  className={`px-2 py-1.5 rounded-xl border text-[11px] font-extrabold flex items-center gap-1 shrink-0 transition-colors ${
                    activeTab === 'archive'
                      ? 'bg-[#C85A17] border-[#C85A17] text-white'
                      : 'bg-white/10 hover:bg-white/20 border-white/15 text-amber-200'
                  }`}
                  title="הזמנות קודמות (ארכיון)"
                >
                  <History className="w-3.5 h-3.5 shrink-0" />
                  <span className="hidden sm:inline">הזמנות קודמות</span>
                </button>
              )}
              {isAdmin && (
                <button
                  type="button"
                  onClick={() => openCreateContact('customer')}
                  className="w-9 h-9 rounded-xl bg-white/10 hover:bg-white/20 border border-white/15 text-amber-300 flex items-center justify-center shrink-0"
                  title="הוסף לקוח / ספק"
                  aria-label="הוסף לקוח / ספק"
                >
                  <UserPlus className="w-4 h-4" />
                </button>
              )}
              {isAdmin && (() => {
                const parts = fridayDate.slice(0, 10).split('-');
                const ddMm = parts.length === 3 ? `${parts[2]}/${parts[1]}` : fridayDate;
                return (
                  <label className="relative inline-flex items-center gap-1.5 bg-white/10 border border-white/15 rounded-xl px-2.5 py-1.5 min-h-[38px] font-bold text-amber-100 whitespace-nowrap shrink-0">
                    <Calendar className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                    <span className="text-xs font-extrabold whitespace-nowrap">
                      יום שישי{' '}
                      <span dir="ltr" className="inline-block tabular-nums">
                        {ddMm}
                      </span>
                    </span>
                    <select
                      value={fridayDate}
                      onChange={(e) => setFridayDate(e.target.value)}
                      aria-label="בחירת יום שישי"
                      className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                    >
                      {fridayOptions.map((f) => (
                        <option key={f} value={f} className="text-slate-900">
                          {formatShortFriday(f)}
                        </option>
                      ))}
                    </select>
                  </label>
                );
              })()}

              {!isAdmin && (
                <button
                  type="button"
                  onClick={() => logout()}
                  className="min-w-[48px] min-h-[48px] rounded-xl bg-white/10 hover:bg-white/20 text-slate-200 flex items-center justify-center"
                  title="התנתקות"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {/* סרגל תת-לשוניות מהיר במובייל עבור קבוצת הזמנות או כספים */}
          {isAdmin && isOrdersGroup && (
            <div className="mt-2.5 grid grid-cols-3 gap-1.5 bg-white/8 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => onSelectTab('customer-orders')}
                className={`py-1.5 rounded-lg text-xs font-bold transition-colors ${
                  activeTab === 'customer-orders' ? 'bg-[#C85A17] text-white' : 'text-slate-300'
                }`}
              >
                לקוחות
              </button>
              <button
                type="button"
                onClick={() => onSelectTab('supplier-orders')}
                className={`py-1.5 rounded-lg text-xs font-bold transition-colors ${
                  activeTab === 'supplier-orders' ? 'bg-[#C85A17] text-white' : 'text-slate-300'
                }`}
              >
                ספקים
              </button>
              <button
                type="button"
                onClick={() => onSelectTab('charity-orders')}
                className="py-1.5 rounded-lg text-xs font-bold text-slate-300"
              >
                מסובסדות
              </button>
            </div>
          )}

          {isAdmin && isFinanceGroup && (
            <div className="mt-2.5 grid grid-cols-2 gap-1.5 bg-white/8 p-1 rounded-xl">
              <button
                type="button"
                onClick={() => onSelectTab('finance')}
                className={`py-1.5 rounded-lg text-xs font-bold transition-colors ${
                  activeTab === 'finance' ? 'bg-[#C85A17] text-white' : 'text-slate-300'
                }`}
              >
                יומן וקופה
              </button>
              <button
                type="button"
                onClick={() => onSelectTab('reports')}
                className={`py-1.5 rounded-lg text-xs font-bold transition-colors ${
                  activeTab === 'reports' ? 'bg-[#C85A17] text-white' : 'text-slate-300'
                }`}
              >
                דוחות P&L
              </button>
            </div>
          )}
        </header>

        {/* גוף העמוד עם מעבר חלק */}
        <main
          key={activeTab}
          className={`flex-1 p-3.5 sm:p-6 md:p-8 max-w-7xl w-full mx-auto animate-fade-in ${
            isAdmin ? 'pb-28 md:pb-10' : 'pb-10'
          }`}
        >
          {children}
        </main>

        {/* סרגל ניווט תחתון קבוע למובייל (< 768px) — 5 עמודות עם כפתור + מרכזי בולט */}
        {isAdmin && (
          <nav
            aria-label="ניווט ראשי במובייל"
            className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-md border-t border-[#E8D5BE] shadow-[0_-6px_24px_rgba(30,36,43,0.1)] pb-[env(safe-area-inset-bottom)]"
          >
            <div className="grid grid-cols-5 items-end px-1.5 pt-1 pb-1.5">
              {/* 1. ראשי */}
              <button
                type="button"
                onClick={() => onSelectTab('dashboard')}
                className={`min-h-[56px] flex flex-col items-center justify-center gap-1 rounded-2xl transition-colors ${
                  activeTab === 'dashboard' ? 'text-[#C85A17] bg-[#FFF7ED]' : 'text-slate-500'
                }`}
              >
                <LayoutDashboard className="w-5 h-5" />
                <span className="text-[11px] font-bold leading-none">ראשי</span>
              </button>

              {/* 2. הזמנות */}
              <button
                type="button"
                onClick={() =>
                  onSelectTab(activeTab === 'supplier-orders' ? 'supplier-orders' : 'customer-orders')
                }
                className={`min-h-[56px] flex flex-col items-center justify-center gap-1 rounded-2xl transition-colors ${
                  isOrdersGroup ? 'text-[#C85A17] bg-[#FFF7ED]' : 'text-slate-500'
                }`}
              >
                <ShoppingBag className="w-5 h-5" />
                <span className="text-[11px] font-bold leading-none">הזמנות</span>
              </button>

              {/* 3. הזמנה חדשה — FAB מרכזי מוגבה */}
              <div className="flex flex-col items-center justify-end -mt-6">
                <button
                  type="button"
                  onClick={() => setQuickOpen(true)}
                  className="w-14 h-14 rounded-full bg-[#C85A17] hover:bg-[#A9440F] text-white shadow-md border-4 border-[#FAF6F0] flex items-center justify-center active:scale-95 transition-transform"
                  aria-label="הזמנה חדשה"
                >
                  <Plus className="w-7 h-7 stroke-[2.6]" />
                </button>
                <span className="text-[10px] font-extrabold text-[#8A330B] mt-0.5 leading-none">
                  הזמנה חדשה
                </span>
              </div>

              {/* 4. כספים */}
              <button
                type="button"
                onClick={() => onSelectTab(activeTab === 'reports' ? 'reports' : 'finance')}
                className={`min-h-[56px] flex flex-col items-center justify-center gap-1 rounded-2xl transition-colors ${
                  isFinanceGroup ? 'text-[#C85A17] bg-[#FFF7ED]' : 'text-slate-500'
                }`}
              >
                <Wallet className="w-5 h-5" />
                <span className="text-[11px] font-bold leading-none">כספים</span>
              </button>

              {/* 5. תפריט / עוד */}
              <button
                type="button"
                onClick={() => setMoreOpen(true)}
                className={`min-h-[56px] flex flex-col items-center justify-center gap-1 rounded-2xl transition-colors ${
                  isMoreGroup || moreOpen ? 'text-[#C85A17] bg-[#FFF7ED]' : 'text-slate-500'
                }`}
              >
                <Menu className="w-5 h-5" />
                <span className="text-[11px] font-bold leading-none">עוד</span>
              </button>
            </div>
          </nav>
        )}
      </div>

      {/* חלונית "עוד / תפריט" נפתחת מלמטה */}
      <BottomSheet
        open={moreOpen}
        onClose={() => setMoreOpen(false)}
        title="תפריט ניהול"
        subtitle={`${user.name} · ${ROLE_LABELS[user.role]} · גרסה ${APP_VERSION}`}
        maxWidthClass="md:max-w-md"
      >
        <div className="space-y-2.5">
          {[
            {
              tab: 'products' as AdminTab,
              title: 'מחירון מוצרים',
              desc: 'עריכת 4 מדרגות מחיר, מרווחי רווח והפעלה',
              icon: Tag,
              color: 'bg-amber-50 text-amber-800',
            },
            {
              tab: 'charity-orders' as AdminTab,
              title: 'הזמנות מסובסדות',
              desc: 'הכולל ומשפחות, תשלומים חודשיים ופער סבסוד',
              icon: HeartHandshake,
              color: 'bg-purple-50 text-purple-800',
            },
            {
              tab: 'supplier-orders' as AdminTab,
              title: 'כרטסת ספקים וחובות',
              desc: 'הזמנות סיטונאיות, זכויות וחוב מצטבר',
              icon: Store,
              color: 'bg-orange-50 text-[#8A330B]',
            },
            {
              tab: 'flyer' as AdminTab,
              title: 'פלייר מחירון לשיתוף',
              desc: 'פוסטר מחירון מעוצב למסך נייד ושיתוף ישיר לוואטסאפ',
              icon: ImageIcon,
              color: 'bg-amber-50 text-amber-800',
            },
            {
              tab: 'cash-waste' as AdminTab,
              title: 'קופה ופחת',
              desc: 'סופר שטרות ומטבעות לפתיחה וסגירת קופה + ניהול פחת גמיש',
              icon: Coins,
              color: 'bg-amber-100 text-[#8A330B]',
            },
            {
              tab: 'finance' as AdminTab,
              title: 'כספים (מכירות, השוואות והוצאות)',
              desc: 'סיכום רווח נקי, השוואת תקופות, גרף מכירות והזנת הוצאות',
              icon: Repeat,
              color: 'bg-emerald-50 text-emerald-800',
            },
            {
              tab: 'reports' as AdminTab,
              title: 'דוחות רווח והפסד (P&L)',
              desc: 'התאמת קופה, חייבים וזכאים וייצוא CSV',
              icon: BarChart3,
              color: 'bg-sky-50 text-sky-800',
            },
            {
              tab: 'settings' as AdminTab,
              title: 'הגדרות וניהול משתמשים',
              desc: 'פרטי העסק, חתימת וואטסאפ ואיפוס סיסמאות',
              icon: Settings,
              color: 'bg-slate-100 text-slate-800',
            },
          ].map((item) => {
            const Icon = item.icon;
            return (
              <button
                key={item.tab}
                type="button"
                onClick={() => navigateAndCloseMore(item.tab)}
                className="w-full min-h-[60px] p-3.5 rounded-2xl border border-[#E8D5BE] bg-[#FDFBF7] hover:bg-[#FFF7ED] flex items-center justify-between gap-3 text-right active:scale-[0.99] transition-transform"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${item.color}`}>
                    <Icon className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="font-bold text-sm text-slate-900">{item.title}</div>
                    <div className="text-xs text-slate-500 truncate">{item.desc}</div>
                  </div>
                </div>
                <ChevronLeft className="w-4 h-4 text-slate-400 shrink-0" />
              </button>
            );
          })}

          <div className="pt-3 border-t border-[#F3E9DC] flex items-center justify-between gap-3">
            <span className="text-xs font-bold text-slate-400 tabular-nums">
              {APP_BRAND_NAME} · גרסה {APP_VERSION}
            </span>
            <button
              type="button"
              onClick={() => {
                setMoreOpen(false);
                logout();
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl bg-red-50 hover:bg-red-100 text-red-700 font-bold text-xs"
            >
              <LogOut className="w-4 h-4" />
              <span>התנתקות</span>
            </button>
          </div>
        </div>
      </BottomSheet>

      {/* מגש הזמנה קומפקטי (+ הוסף הזמנה) */}
      {isAdmin && <OrderDrawer open={quickOpen} onClose={() => setQuickOpen(false)} />}

      {/* חלונית עריכת שם מנהל / משתמש */}
      <BottomSheet
        open={editProfileOpen}
        onClose={() => setEditProfileOpen(false)}
        title="עריכת שם מוצג"
        subtitle="השם יוצג בראש המסך ובסרגל הצד"
        maxWidthClass="md:max-w-sm"
      >
        <form onSubmit={handleSaveProfileName} className="space-y-3.5">
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">שם מלא / כינוי</label>
            <input
              type="text"
              required
              value={profileNameDraft}
              onChange={(e) => setProfileNameDraft(e.target.value)}
              placeholder="לדוגמה: אליאב מנהל"
              className="w-full px-3.5 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] text-sm font-bold"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditProfileOpen(false)}
              className="px-4 py-2 rounded-xl border border-[#E8D5BE] text-xs font-bold text-slate-600"
            >
              ביטול
            </button>
            <button
              type="submit"
              disabled={savingProfile}
              className="px-5 py-2 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] text-white text-xs font-extrabold"
            >
              {savingProfile ? 'שומר...' : 'עדכן'}
            </button>
          </div>
        </form>
      </BottomSheet>
    </div>
  );
}
