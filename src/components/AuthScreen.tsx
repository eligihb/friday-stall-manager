import React, { useState } from 'react';
import { ArrowLeft, Eye, EyeOff, Flame, KeyRound, Lock, ShieldCheck, User as UserIcon } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { APP_BRAND_NAME, APP_VERSION } from '../lib/version';

export function AuthScreen() {
  const {
    login,
    isPasswordRecoveryMode,
    requestPasswordReset,
    completePasswordRecovery,
    cancelPasswordRecovery,
  } = useAuth();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [resetSending, setResetSending] = useState(false);

  // מצב הגדרת סיסמה חדשה מקישור הזמנה/איפוס של Supabase Auth
  const [newRecoveryPassword, setNewRecoveryPassword] = useState('');
  const [confirmRecoveryPassword, setConfirmRecoveryPassword] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setInfo('');
    setSubmitting(true);
    try {
      await login(identifier, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'אירעה שגיאה בהתחברות');
    } finally {
      setSubmitting(false);
    }
  };

  const handlePasswordResetRequest = async () => {
    const cleanEmail = identifier.trim();
    if (!cleanEmail || !cleanEmail.includes('@')) {
      setError('יש להזין כתובת אימייל בשדה "זיהוי משתמש" לפני שליחת קישור איפוס');
      return;
    }
    setError('');
    setInfo('');
    setResetSending(true);
    try {
      await requestPasswordReset(cleanEmail);
      setInfo('אם הכתובת רשומה ב-Supabase Auth, נשלח אליה קישור מאובטח להגדרת סיסמה חדשה.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשליחת קישור לאיפוס סיסמה');
    } finally {
      setResetSending(false);
    }
  };

  const handleRecoverySubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setInfo('');
    const cleanNew = newRecoveryPassword.trim();
    if (cleanNew.length < 10) {
      setError('יש לבחור סיסמה חזקה בת 10 תווים לפחות');
      return;
    }
    if (cleanNew !== confirmRecoveryPassword.trim()) {
      setError('הסיסמאות שהוזנו אינן תואמות');
      return;
    }
    setSubmitting(true);
    try {
      await completePasswordRecovery(cleanNew);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בעדכון הסיסמה החדשה');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div dir="rtl" className="min-h-[100dvh] bg-[#FAF6F0] flex flex-col lg:flex-row">
      {/* צד מיתוג נקי עם ריפוד עליון תקין */}
      <div
        className="lg:w-[40%] bg-[#172554] text-white px-6 pb-8 pt-8 lg:p-14 flex flex-col justify-between"
        style={{ paddingTop: 'max(2rem, env(safe-area-inset-top))' }}
      >
        <div className="space-y-4">
          <div className="inline-flex items-center gap-2 bg-white/10 border border-white/15 px-3.5 py-1.5 rounded-full">
            <Flame className="w-4 h-4 text-amber-400 shrink-0" />
            <span className="text-xs font-bold text-blue-100">{APP_BRAND_NAME}</span>
            <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-white/10 text-blue-200 tabular-nums">
              {APP_VERSION}
            </span>
          </div>

          <h1 className="font-serif text-3xl sm:text-4xl font-bold tracking-tight text-white">
            {APP_BRAND_NAME}
          </h1>
          <p className="text-blue-100/85 text-sm leading-relaxed max-w-sm">
            כניסה לחשבון אישי להזמנות, מעקב וניהול המערכת.
          </p>
        </div>
      </div>

      {/* צד טופס כניסה נקי */}
      <div className="flex-1 flex items-center justify-center p-5 sm:p-8 lg:p-12">
        <div className="w-full max-w-md">
          <div className="bg-white rounded-3xl shadow-card border border-[#E8D5BE]/70 p-6 sm:p-8">
            {isPasswordRecoveryMode ? (
              <>
                <div className="flex items-center gap-2.5 mb-2">
                  <ShieldCheck className="w-6 h-6 text-[#C85A17]" />
                  <h2 className="text-xl font-black text-slate-900">הגדרת סיסמה חדשה למנהל</h2>
                </div>
                <p className="text-xs text-slate-600 mb-5">
                  בחר סיסמה חדשה וחזקה (לפחות 10 תווים) שאינה זהה לסיסמאות קודמות.
                </p>

                {error && (
                  <div className="mb-4 p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm font-bold">
                    {error}
                  </div>
                )}

                <form onSubmit={handleRecoverySubmit} className="space-y-4">
                  <div>
                    <label
                      htmlFor="recovery-password"
                      className="block text-sm font-bold text-slate-700 mb-1.5"
                    >
                      סיסמה חדשה (לפחות 10 תווים)
                    </label>
                    <input
                      id="recovery-password"
                      type="password"
                      required
                      minLength={10}
                      autoComplete="new-password"
                      dir="ltr"
                      value={newRecoveryPassword}
                      onChange={(e) => setNewRecoveryPassword(e.target.value)}
                      placeholder="••••••••••"
                      className="w-full px-4 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8] text-sm font-semibold text-left"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="recovery-password-confirm"
                      className="block text-sm font-bold text-slate-700 mb-1.5"
                    >
                      אימות סיסמה חדשה
                    </label>
                    <input
                      id="recovery-password-confirm"
                      type="password"
                      required
                      minLength={10}
                      autoComplete="new-password"
                      dir="ltr"
                      value={confirmRecoveryPassword}
                      onChange={(e) => setConfirmRecoveryPassword(e.target.value)}
                      placeholder="••••••••••"
                      className="w-full px-4 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8] text-sm font-semibold text-left"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-3 px-4 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-60 text-white font-black text-base shadow-sm transition-colors"
                  >
                    {submitting ? 'שומר סיסמה...' : 'שמור סיסמה והתחבר'}
                  </button>
                  <button
                    type="button"
                    onClick={() => void cancelPasswordRecovery()}
                    className="w-full py-2 text-xs font-bold text-slate-500 hover:text-slate-800"
                  >
                    ביטול וחזרה למסך הכניסה
                  </button>
                </form>
              </>
            ) : (
              <>
                <h2 className="text-xl font-black text-slate-900 mb-6 text-right">
                  כניסה למערכת
                </h2>

                {error && (
                  <div className="mb-5 p-3.5 rounded-xl bg-red-50 border border-red-200 text-red-700 text-sm font-bold">
                    {error}
                  </div>
                )}

                {info && (
                  <div className="mb-5 p-3.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-sm font-bold">
                    {info}
                  </div>
                )}

                <form onSubmit={handleSubmit} className="space-y-4">
                  <div>
                    <label
                      htmlFor="auth-identifier"
                      className="block text-sm font-bold text-slate-700 mb-1.5"
                    >
                      זיהוי משתמש
                    </label>
                    <div className="relative">
                      <UserIcon className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="auth-identifier"
                        type="text"
                        required
                        autoComplete="username"
                        value={identifier}
                        onChange={(e) => setIdentifier(e.target.value)}
                        placeholder="אימייל מנהל, טלפון או שם משתמש"
                        className="w-full pr-10 pl-4 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8] text-sm font-semibold text-right"
                      />
                    </div>
                  </div>

                  <div>
                    <label
                      htmlFor="auth-password"
                      className="block text-sm font-bold text-slate-700 mb-1.5"
                    >
                      סיסמה
                    </label>
                    <div className="relative">
                      <Lock className="w-4 h-4 text-slate-400 absolute right-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="auth-password"
                        type={showPassword ? 'text' : 'password'}
                        required
                        autoComplete="current-password"
                        minLength={6}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                        placeholder="••••••"
                        className="w-full pr-10 pl-11 py-2.5 rounded-xl border border-[#E8D5BE] bg-[#FDFBF7] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8] text-sm font-semibold"
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword((v) => !v)}
                        aria-label={showPassword ? 'הסתר סיסמה' : 'הצג סיסמה'}
                        className="absolute left-2.5 top-1/2 -translate-y-1/2 w-8 h-8 rounded-lg text-slate-500 hover:text-slate-800 hover:bg-slate-100 inline-flex items-center justify-center transition-colors"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>

                  <button
                    type="submit"
                    disabled={submitting}
                    className="w-full py-3 px-4 rounded-xl bg-[#C85A17] hover:bg-[#A9440F] disabled:opacity-60 text-white font-black text-base shadow-sm transition-colors flex items-center justify-center gap-2"
                  >
                    <span>{submitting ? 'מתחבר...' : 'כניסה'}</span>
                    <ArrowLeft className="w-4 h-4" />
                  </button>

                  {identifier.includes('@') && (
                    <div className="pt-1 text-center">
                      <button
                        type="button"
                        disabled={resetSending}
                        onClick={() => void handlePasswordResetRequest()}
                        className="inline-flex items-center gap-1.5 text-xs font-bold text-slate-500 hover:text-[#1D4ED8] disabled:opacity-50"
                      >
                        <KeyRound className="w-3.5 h-3.5" />
                        <span>
                          {resetSending
                            ? 'שולח קישור איפוס...'
                            : 'שכחתי סיסמה / הגדר סיסמה חדשה (מנהל)'}
                        </span>
                      </button>
                    </div>
                  )}
                </form>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
