import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { apiFetch } from '../lib/api';
import type { User, UserRole } from '../types';

const IMPERSONATE_USER_KEY = 'fsm_impersonated_user';
const IMPERSONATE_UID_KEY = 'fsm_impersonated_uid';

interface AuthContextValue {
  /** המשתמש הפעיל (effectiveUser = impersonatedUser || realUser) */
  user: User | null;
  /** המשתמש המחובר בפועל (לעולם לא מתנתק בזמן צפייה כמשתמש) */
  realUser: User | null;
  /** המשתמש שכרגע צופים כמותו (זמני ב-sessionStorage בלבד) */
  impersonatedUser: User | null;
  /** האם המשתמש המחובר בפועל הוא מנהל ראשי */
  isRealAdmin: boolean;
  loading: boolean;
  startImpersonation: (targetUser: User) => void;
  stopImpersonation: () => void;
  refreshUser: () => Promise<void>;
  updateUserName: (newName: string) => Promise<void>;
  login: (email: string, password: string) => Promise<void>;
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

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [realUser, setRealUser] = useState<User | null>(null);
  const [impersonatedUser, setImpersonatedUser] = useState<User | null>(() =>
    loadImpersonatedFromSession()
  );
  const [loading, setLoading] = useState(true);

  const isRealAdmin = realUser?.role === 'admin';
  const effectiveUser = isRealAdmin && impersonatedUser ? impersonatedUser : realUser;

  const startImpersonation = useCallback(
    (targetUser: User) => {
      if (!realUser || realUser.role !== 'admin') return;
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
    [realUser]
  );

  const stopImpersonation = useCallback(() => {
    setImpersonatedUser(null);
    try {
      window.sessionStorage.removeItem(IMPERSONATE_USER_KEY);
      window.sessionStorage.removeItem(IMPERSONATE_UID_KEY);
    } catch {
      // ignore
    }
  }, []);

  const refreshUser = useCallback(async () => {
    try {
      const data = await apiFetch<{ user: User }>('/api/auth/me');
      let u = data.user;
      if (u && u.role === 'admin') {
        try {
          const customName = localStorage.getItem('fsm_admin_display_name');
          if (customName && customName.trim()) {
            u = { ...u, name: customName.trim() };
          } else if (u.name === 'יגאל מנהל') {
            u = { ...u, name: 'אליאב מנהל' };
          }
        } catch {
          // ignore
        }
      }
      setRealUser(u);
      if (!u || u.role !== 'admin') {
        setImpersonatedUser(null);
        try {
          window.sessionStorage.removeItem(IMPERSONATE_USER_KEY);
          window.sessionStorage.removeItem(IMPERSONATE_UID_KEY);
        } catch {
          // ignore
        }
      }
    } catch {
      setRealUser(null);
      setImpersonatedUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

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

  useEffect(() => {
    refreshUser();
  }, [refreshUser]);

  const login = async (email: string, password: string) => {
    stopImpersonation();
    const data = await apiFetch<{ user: User }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
    setRealUser(data.user);
  };

  const signup = async (payload: {
    name: string;
    phone: string;
    email: string;
    password: string;
    role: Exclude<UserRole, 'admin'>;
  }) => {
    stopImpersonation();
    const data = await apiFetch<{ user: User }>('/api/auth/signup', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    setRealUser(data.user);
  };

  const logout = async () => {
    stopImpersonation();
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ממשיכים לניקוי מלא גם במקרה של שגיאת רשת/שרת
    } finally {
      try {
        window.localStorage.removeItem('fsm_session_uid');
        window.localStorage.removeItem('fsm_session_role');
        window.localStorage.removeItem('fsm_guest_session_v1');
        window.localStorage.removeItem('fsm_order_draft_v1');
        window.localStorage.removeItem('fsm_admin_display_name');
        window.sessionStorage.removeItem(IMPERSONATE_USER_KEY);
        window.sessionStorage.removeItem(IMPERSONATE_UID_KEY);
      } catch {
        // ignore
      }
      setRealUser(null);
      setImpersonatedUser(null);
      try {
        const cleanHash = window.location.hash.replace(/^#\/?/, '').split('?')[0];
        if (cleanHash !== 'menu' && cleanHash !== 'order') {
          window.location.hash = '';
        }
      } catch {
        // ignore
      }
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user: effectiveUser,
        realUser,
        impersonatedUser: isRealAdmin ? impersonatedUser : null,
        isRealAdmin,
        loading,
        startImpersonation,
        stopImpersonation,
        refreshUser,
        updateUserName,
        login,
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
