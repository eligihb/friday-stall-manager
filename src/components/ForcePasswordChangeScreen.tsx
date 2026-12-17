import React, { useState } from 'react';
import { Lock, ShieldCheck, LogOut } from 'lucide-react';
import { apiFetch } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { APP_BRAND_NAME } from '../lib/version';
import { ROLE_LABELS } from '../lib/format';

export function ForcePasswordChangeScreen() {
  const { user, refreshUser, logout } = useAuth();
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  if (!user) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanNew = newPassword.trim();
    const cleanConfirm = confirmPassword.trim();

    if (cleanNew.length < 4) {
      setError('הסיסמה החדשה חייבת להכיל לפחות 4 תווים או ספרות');
      return;
    }
    if (cleanNew === '20272027') {
      setError('אסור לבחור שוב את סיסמת ברירת המחדל (20272027)');
      return;
    }
    if (cleanNew !== cleanConfirm) {
      setError('הסיסמאות שהוזנו אינן תואמות');
      return;
    }

    setSubmitting(true);
    setError('');
    try {
      await apiFetch('/api/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({
          newPassword: cleanNew,
          confirmPassword: cleanConfirm,
        }),
      });
      await refreshUser();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת הסיסמה החדשה');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#FAF6F0] flex items-center justify-center p-4">
      <div className="w-full max-w-sm bg-white rounded-2xl border border-[#E8D5BE] shadow-card p-6 space-y-4">
        <div className="text-center space-y-1.5">
          <div className="w-11 h-11 rounded-xl bg-[#C85A17]/10 border border-[#C85A17]/30 text-[#C85A17] flex items-center justify-center mx-auto">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <h1 className="text-lg font-extrabold text-slate-900">בחר סיסמה חדשה</h1>
          <p className="text-xs text-slate-600">
            שלום <strong>{user.name}</strong> ({ROLE_LABELS[user.role]}). בכניסה ראשונה או לאחר איפוס חובה להחליף את סיסמת ברירת המחדל לפני המשך עבודה ב-{APP_BRAND_NAME}.
          </p>
        </div>

        <form onSubmit={handleSubmit} noValidate className="space-y-3">
          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              סיסמה חדשה (לפחות 4 תווים/ספרות)
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="password"
                autoFocus
                dir="ltr"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="הזן סיסמה חדשה"
                className="w-full pr-9 pl-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] focus:bg-white focus:border-[#C85A17] focus:outline-none text-left text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 mb-1">
              אימות סיסמה חדשה
            </label>
            <div className="relative">
              <Lock className="w-4 h-4 text-slate-400 absolute right-3 top-1/2 -translate-y-1/2" />
              <input
                type="password"
                dir="ltr"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="הזן שוב את הסיסמה החדשה"
                className="w-full pr-9 pl-3 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] focus:bg-white focus:border-[#C85A17] focus:outline-none text-left text-sm"
              />
            </div>
          </div>

          {error && (
            <div className="p-2.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
              {error}
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-60 text-white text-sm font-extrabold"
          >
            {submitting ? 'שומר סיסמה בענן...' : 'שמור סיסמה והיכנס למערכת'}
          </button>
        </form>

        <div className="pt-2 border-t border-[#F1E6D8] text-center">
          <button
            type="button"
            onClick={() => void logout()}
            className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-500 hover:text-red-600"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>התנתק והחלף משתמש</span>
          </button>
        </div>
      </div>
    </div>
  );
}
