import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { apiFetch } from '../lib/api';
import { activateVerifiedAdminSession } from '../lib/localApi';
import { resetCloudSyncSessionState } from '../lib/supabaseSync';
import {
  type SupabaseAdminRole,
  completeAdminPasswordRecovery,
  disconnectAllRealtimeChannels,
  getActiveSupabaseAdminSession,
  getSupabaseAuthClient,
  getSupabaseSessionRole,
  onSupabaseAuthStateChange,
  registerAuthSessionInvalidHandler,
  requestAdminPasswordReset,
  signInAdminWithSupabase,
  signOutSupabaseAuth,
  syncRealtimeAuthToken,
} from '../lib/supabaseAuth';
import type { User, UserRole } from '../types';

const IMPERSONATE_USER_KEY = 'fsm_impersonated_user';
const IMPERSONATE_UID_KEY = 'fsm_impersonated_uid';

export type AuthProviderKind = 'supabase' | null;

interface AuthContextValue {
  /** המשתמש הפעיל (effectiveUser = impersonatedUser || realUser) */
  user: User | null;
  /** המשתמש המחובר בפועל (לעולם לא מתנתק בזמן צפייה כמשתמש) */
  realUser: User | null;
  /** המשתמש שכרגע צופים כמותו (זמני ב-sessionStorage בלבד) */
  impersonatedUser: User | null;
  /** האם המשתמש המחובר בפועל הוא מנהל (super_admin או business_admin) */
  isRealAdmin: boolean;
  /** האם הסשן הפעיל מאומת ב-Supabase Auth עם הרשאת צד שרת תקפה */
  isSupabaseAdminAuthenticated: boolean;
  /** תפקיד המנהל המאומת בצד השרת (super_admin / business_admin) */
  appRole: SupabaseAdminRole | null;
  /** מקור האימות הנוכחי (Supabase Auth בלבד) */
  authProvider: AuthProviderKind;
  /** האם המשתמש הגיע מקישור הזמנה/איפוס סיסמה של Supabase Auth */
  isPasswordRecoveryMode: boolean;
  loading: boolean;
  startImpersonation: (targetUser: User) => void;
  stopImpersonation: () => void;
  refreshUser: () => Promise<void>;
  updateUserName: (newName: string) => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
  requestPasswordReset: (email: string) => Promise<void>;
  completePasswordRecovery: (newPassword: string) => Promise<void>;
  cancelPasswordRecovery: () => Promise<void>;
  signup: (payload: {
    name: string;
    phone: string;
    email: string;
    password: string;
    role: Exclude<UserRole, 'admin'>;
  }) => Promise<void>;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function loadImpersonatedFromSession(): User | null {
  try {
    const raw = window.sessionStorage.getItem(IMPERSONATE_USER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as User;
    return parsed && typeof parsed.id === 'number' ? parsed : null;
  } catch {
    return null;
  }
}

function applyAdminDisplayNameOverride(u: User): User {
  if (u.role !== 'admin') return u;
  try {
    const customName = localStorage.getItem('fsm_admin_display_name');
    if (customName && customName.trim()) {
      return { ...u, name: customName.trim() };
    }
    if (u.name === 'יגאל מנהל') {
      return { ...u, name: 'אליאב מנהל' };
    }
  } catch {
    // ignore
  }
  return u;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [realUser, setRealUser] = useState<User | null>(null);
  const [impersonatedUser, setImpersonatedUser] = useState<User | null>(() =>
    loadImpersonatedFromSession()
  );
  const [isSupabaseAdminAuthenticated, setIsSupabaseAdminAuthenticated] = useState(false);
  const [appRole, setAppRole] = useState<SupabaseAdminRole | null>(null);
  const [authProvider, setAuthProvider] = useState<AuthProviderKind>(null);
  const [isPasswordRecoveryMode, setIsPasswordRecoveryMode] = useState(false);
  const [loading, setLoading] = useState(true);

  const isRealAdmin = isSupabaseAdminAuthenticated && realUser?.role === 'admin';
  const effectiveUser = isRealAdmin && impersonatedUser ? impersonatedUser : realUser;

  const clearImpersonationStorage = useCallback(() => {
    setImpersonatedUser(null);
    try {
      window.sessionStorage.removeItem(IMPERSONATE_USER_KEY);
      window.sessionStorage.removeItem(IMPERSONATE_UID_KEY);
    } catch {
      // ignore
    }
  }, []);

  const clearAllLocalAuthState = useCallback(() => {
    clearImpersonationStorage();
    resetCloudSyncSessionState();
    try {
      window.localStorage.removeItem('ht_static_session_uid');
      window.localStorage.removeItem('ht_static_session_role');
      window.localStorage.removeItem('fsm_session_uid');
      window.localStorage.removeItem('fsm_session_role');
      window.localStorage.removeItem('fsm_guest_session_v1');
      window.localStorage.removeItem('fsm_order_draft_v1');
      window.localStorage.removeItem('fsm_admin_display_name');
    } catch {
      // ignore
    }
    setRealUser(null);
    setIsSupabaseAdminAuthenticated(false);
    setAppRole(null);
    setAuthProvider(null);
  }, [clearImpersonationStorage]);

  const startImpersonation = useCallback(
    (targetUser: User) => {
      if (!isRealAdmin || !realUser) return;
      if (targetUser.id === realUser.id) return;
      const safeTarget: User = { ...targetUser, mustChangePassword: false };
      setImpersonatedUser(safeTarget);
      try {
        window.sessionStorage.setItem(IMPERSONATE_USER_KEY, JSON.stringify(safeTarget));
        window.sessionStorage.setItem(IMPERSONATE_UID_KEY, String(safeTarget.id));
      } catch {
        // ignore
      }
    },
    [isRealAdmin, realUser]
  );

  const stopImpersonation = useCallback(() => {
    clearImpersonationStorage();
  }, [clearImpersonationStorage]);

  const hydrateFromSupabaseAdminSession = useCallback(
    (verifiedEmail: string | null | undefined, verifiedRole: SupabaseAdminRole): boolean => {
      const adminUser = activateVerifiedAdminSession(verifiedEmail, verifiedRole);
      if (!adminUser) return false;
      setRealUser(applyAdminDisplayNameOverride(adminUser));
      setIsSupabaseAdminAuthenticated(true);
      setAppRole(verifiedRole);
      setAuthProvider('supabase');
      return true;
    },
    []
  );

  /**
   * שחזור סשן אך ורק מ-Supabase Auth מאומת (super_admin / business_admin).
   * הוסר לחלוטין ה-fallback ל-/api/auth/me ולסשן מקומי ישן (ht_static_session_uid).
   */
  const refreshUser = useCallback(async () => {
    try {
      const active = await getActiveSupabaseAdminSession();
      if (active && hydrateFromSupabaseAdminSession(active.session.user.email, active.role)) {
        return;
      }
      clearAllLocalAuthState();
    } catch {
      clearAllLocalAuthState();
    } finally {
      setLoading(false);
    }
  }, [clearAllLocalAuthState, hydrateFromSupabaseAdminSession]);

  const updateUserName = async (newName: string) => {
    const clean = newName.trim();
    if (!clean || !realUser) return;
    try {
      await apiFetch(`/api/users/${realUser.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: clean,
          phone: realUser.phone,
          role: realUser.role,
          balance: realUser.balance,
          notes: realUser.notes,
        }),
      });
    } catch {
      // fallback to local override
    }
    if (realUser.role === 'admin') {
      try {
        localStorage.setItem('fsm_admin_display_name', clean);
      } catch {
        // ignore
      }
    }
    setRealUser((prev) => (prev ? { ...prev, name: clean } : prev));
  };

  const logout = useCallback(async () => {
    setIsPasswordRecoveryMode(false);
    await disconnectAllRealtimeChannels();
    try {
      await signOutSupabaseAuth();
    } catch {
      // ignore
    }
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ממשיכים לניקוי מלא גם במקרה של שגיאת רשת/שרת
    } finally {
      clearAllLocalAuthState();
      try {
        const cleanHash = window.location.hash.replace(/^#\/?/, '').split('?')[0];
        if (cleanHash !== 'menu' && cleanHash !== 'order') {
          window.location.hash = '';
        }
      } catch {
        // ignore
      }
    }
  }, [clearAllLocalAuthState]);

  useEffect(() => {
    void refreshUser();

    // תגובה מיידית ל-401 עקבי או 403 מ-stall_sync (פקיעת סשן או ביטול הרשאה)
    registerAuthSessionInvalidHandler(() => {
      void logout();
    });

    // האזנה לשינויי סשן ב-Supabase Auth (רענון JWT, התנתקות, איפוס סיסמה)
    const unsubscribe = onSupabaseAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        setIsPasswordRecoveryMode(true);
        setLoading(false);
        return;
      }

      if (event === 'SIGNED_OUT') {
        setIsPasswordRecoveryMode(false);
        void disconnectAllRealtimeChannels();
        clearAllLocalAuthState();
        return;
      }

      if (event === 'SIGNED_IN' || event === 'TOKEN_REFRESHED') {
        const role = getSupabaseSessionRole(session);
        if (session && role) {
          syncRealtimeAuthToken(session.access_token);
          hydrateFromSupabaseAdminSession(session.user.email, role);
          setLoading(false);
        } else if (session) {
          // חשבון ללא הרשאת מנהל בצד השרת — מנותק מיד
          void logout();
        }
      }
    });

    return () => {
      registerAuthSessionInvalidHandler(null);
      unsubscribe();
    };
  }, [clearAllLocalAuthState, hydrateFromSupabaseAdminSession, logout, refreshUser]);

  // האזנה לביטול/השעיית הרשאה חי ב-app_user_roles (מנתק Realtime וסשן מיד כש-is_active הופך ל-false)
  useEffect(() => {
    if (!isSupabaseAdminAuthenticated) return;
    let disposed = false;
    let roleChannel: ReturnType<ReturnType<typeof getSupabaseAuthClient>['channel']> | null = null;

    void (async () => {
      try {
        const active = await getActiveSupabaseAdminSession();
        if (!active || disposed) return;
        const client = getSupabaseAuthClient();
        roleChannel = client
          .channel(`fsm-role-watch-${active.session.user.id}`)
          .on(
            'postgres_changes',
            {
              event: '*',
              schema: 'public',
              table: 'app_user_roles',
              filter: `auth_uid=eq.${active.session.user.id}`,
            },
            (payload) => {
              if (disposed) return;
              const next = payload.new as { is_active?: boolean; app_role?: string } | null;
              if (
                payload.eventType === 'DELETE' ||
                next?.is_active === false ||
                (next?.app_role &&
                  next.app_role !== 'super_admin' &&
                  next.app_role !== 'business_admin')
              ) {
                void logout();
              }
            }
          )
          .subscribe();
      } catch {
        // אם טבלת app_user_roles עדיין לא הורצה ב-Supabase — לא חוסם עבודה
      }
    })();

    return () => {
      disposed = true;
      if (roleChannel) {
        try {
          void getSupabaseAuthClient().removeChannel(roleChannel);
        } catch {
          // ignore
        }
      }
    };
  }, [isSupabaseAdminAuthenticated, logout]);

  /**
   * התחברות מנהל באמצעות Supabase Auth בלבד (signInWithPassword + אימות app_metadata.role בצד השרת).
   * הוסר לחלוטין ה-fallback לסיסמה מקומית (StoredUser.password / /api/auth/login).
   */
  const login = async (email: string, password: string) => {
    stopImpersonation();
    resetCloudSyncSessionState();
    const { session, role } = await signInAdminWithSupabase(email, password);
    const ok = hydrateFromSupabaseAdminSession(session.user.email, role);
    if (!ok) {
      await signOutSupabaseAuth();
      clearAllLocalAuthState();
      throw new Error('לא נמצא פרופיל מנהל תואם במערכת המקומית');
    }
    setIsPasswordRecoveryMode(false);
  };

  const requestPasswordReset = async (email: string) => {
    await requestAdminPasswordReset(email);
  };

  const completePasswordRecovery = async (newPassword: string) => {
    const { session, role } = await completeAdminPasswordRecovery(newPassword);
    resetCloudSyncSessionState();
    const ok = hydrateFromSupabaseAdminSession(session.user.email, role);
    if (!ok) {
      await signOutSupabaseAuth();
      clearAllLocalAuthState();
      throw new Error('הסיסמה עודכנה, אך לא נמצא פרופיל מנהל תואם במערכת');
    }
    setIsPasswordRecoveryMode(false);
  };

  const cancelPasswordRecovery = async () => {
    setIsPasswordRecoveryMode(false);
    await signOutSupabaseAuth();
    clearAllLocalAuthState();
  };

  const signup = async () => {
    throw new Error('הרשמה עצמית סגורה — פנה למנהל הראשי לפתיחת חשבון');
  };

  return (
    <AuthContext.Provider
      value={{
        user: effectiveUser,
        realUser,
        impersonatedUser: isRealAdmin ? impersonatedUser : null,
        isRealAdmin,
        isSupabaseAdminAuthenticated,
        appRole,
        authProvider,
        isPasswordRecoveryMode,
        loading,
        startImpersonation,
        stopImpersonation,
        refreshUser,
        updateUserName,
        login,
        requestPasswordReset,
        completePasswordRecovery,
        cancelPasswordRecovery,
        signup,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
