import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ChefHat,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  CreditCard,
  Edit3,
  ExternalLink,
  History,
  MessageCircle,
  Phone,
  Settings,
  Trash2,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatFridayLabel, formatILS, PAYMENT_METHOD_LABELS } from '../lib/format';
import {
  computeBakeryLedger,
  formatIsraeliWhatsAppPhone,
  type BakeryLedgerEntry,
} from '../lib/accountingEngine';
import {
  loadBakeryInvoices,
  loadStallOpsState,
  saveBakeryInvoiceNumber,
} from '../lib/stallOpsStore';
import { pushLocalStateToCloud } from '../lib/supabaseSync';
import { appendDeletionAuditLog } from '../lib/deletionAuditLog';
import { useAuth } from '../context/AuthContext';
import { useFriday } from '../context/FridayContext';
import { BottomSheet } from './BottomSheet';
import { ReportExportBar } from './ReportExportBar';
import { IconTooltipButton } from './ui/IconTooltipButton';
import { SaveButton } from './ui/SaveButton';
import { PaymentProofUpload, PaymentProofViewerButton, isDigitalPaymentMethod } from './PaymentProofUpload';
import { DeletionAuditLogModal, LedgerDeleteConfirmModal } from './LedgerDeleteConfirmModal';
import type {
  AdminProduct,
  BakeryProfile,
  BusinessSettings,
  Order,
  PaymentMethod,
  Transaction,
} from '../types';

interface BakeryLedgerModalProps {
  open: boolean;
  onClose: () => void;
  /** כש-true, הכרטסת מוצגת ישירות בתוך המסך (למשל בטאב "מאפייה") ללא BottomSheet עוטף */
  inline?: boolean;
  onJumpToBakeryStep1?: (fridayDate: string) => void;
  onDataChanged?: () => void;
}

const DEFAULT_PROFILE: BakeryProfile = {
  bakeryName: 'מאפייה ראשית',
  contactName: '',
  phone: '',
  address: '',
  paymentTerms: '',
};

export function BakeryLedgerModal({
  open,
  onClose,
  inline = false,
  onJumpToBakeryStep1,
  onDataChanged,
}: BakeryLedgerModalProps) {
  const { user: currentUser } = useAuth();
  const { fridayDate, setFridayDate } = useFriday();
  const [loading, setLoading] = useState(false);
  const [products, setProducts] = useState<AdminProduct[]>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [profile, setProfile] = useState<BakeryProfile>(DEFAULT_PROFILE);
  const [opsByFriday, setOpsByFriday] = useState(() => loadStallOpsState().byFriday);
  const [bakeryInvoices, setBakeryInvoices] = useState<Record<string, string>>(() => loadBakeryInvoices());
  const [toast, setToast] = useState('');
  const [error, setError] = useState('');
  const [invoiceDrafts, setInvoiceDrafts] = useState<Record<string, string>>({});
  const [savingInvoiceFri, setSavingInvoiceFri] = useState<string | null>(null);
  const [savedInvoiceFri, setSavedInvoiceFri] = useState<string | null>(null);
  const [drillModal, setDrillModal] = useState<
    | null
    | { kind: 'charges' | 'payments' | 'balance' }
    | { kind: 'row_payments'; entry: BakeryLedgerEntry }
  >(null);
  const [deleteTargetTx, setDeleteTargetTx] = useState<Transaction | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);
  const [auditLogOpen, setAuditLogOpen] = useState(false);

  // עריכת פרופיל מאפייה
  const [editProfileOpen, setEditProfileOpen] = useState(false);
  const [profileDraft, setProfileDraft] = useState<BakeryProfile>(DEFAULT_PROFILE);
  const [savingProfile, setSavingProfile] = useState(false);

  // תיעוד / עריכת תשלום למאפייה
  const localToday = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  })();
  const [payFormOpen, setPayFormOpen] = useState(false);
  const [editingTx, setEditingTx] = useState<Transaction | null>(null);
  const [payAmount, setPayAmount] = useState('');
  const [payDate, setPayDate] = useState(localToday);
  const [payMethod, setPayMethod] = useState<PaymentMethod>('transfer');
  const [payKind, setPayKind] = useState<'תשלום למאפייה' | 'זיכוי מאפייה'>('תשלום למאפייה');
  const [payAlloc, setPayAlloc] = useState<'general' | 'friday'>('general');
  const [payFriday, setPayFriday] = useState(fridayDate);
  const [payNotes, setPayNotes] = useState('');
  const [payRef, setPayRef] = useState('');
  const [payProofImage, setPayProofImage] = useState<string | null>(null);
  const [savingPay, setSavingPay] = useState(false);

  // פתיחת פירוט שורת הזמנת שישי
  const [expandedChargeId, setExpandedChargeId] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(''), 2800);
  };

  const loadLedgerData = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [prodRes, ordRes, txRes, setRes] = await Promise.all([
        apiFetch<{ products: AdminProduct[] }>('/api/products'),
        apiFetch<{ orders: Order[] }>('/api/orders').catch(() => ({ orders: [] as Order[] })),
        apiFetch<{ transactions: Transaction[] }>('/api/finance/transactions'),
        apiFetch<{ settings: BusinessSettings }>('/api/settings'),
      ]);
      setProducts(prodRes.products || []);
      setOrders(ordRes.orders || []);
      setTransactions(txRes.transactions || []);
      const bp = setRes.settings?.bakeryProfile;
      setProfile({
        bakeryName: bp?.bakeryName || 'מאפייה ראשית',
        contactName: bp?.contactName || '',
        phone: bp?.phone || '',
        address: bp?.address || '',
        paymentTerms: bp?.paymentTerms || '',
      });
      setOpsByFriday(loadStallOpsState().byFriday);
      setBakeryInvoices({
        ...loadBakeryInvoices(),
        ...(setRes.settings?.bakeryInvoices || {}),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בטעינת כרטסת המאפייה');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) {
      void loadLedgerData();
    }
  }, [open, loadLedgerData]);

  const effectiveOpsByFriday = useMemo(() => {
    const merged: Record<string, (typeof opsByFriday)[string]> = { ...opsByFriday };
    for (const [fri, inv] of Object.entries(bakeryInvoices)) {
      if (merged[fri]) {
        merged[fri] = { ...merged[fri], bakeryInvoiceNumber: inv };
      } else {
        merged[fri] = {
          fridayDate: fri,
          supplierOrderedQty: {},
          plannedPreorderQty: {},
          digitalBit: 0,
          digitalPaybox: 0,
          digitalTransfer: 0,
          digitalOther: 0,
          digitalOtherNote: '',
          leftoverQty: {},
          oneTimeExpenses: [],
          bakeryInvoiceNumber: inv,
          updatedAt: new Date().toISOString(),
        };
      }
    }
    return merged;
  }, [opsByFriday, bakeryInvoices]);

  const ledger = useMemo(
    () =>
      computeBakeryLedger({
        opsByFriday: effectiveOpsByFriday,
        products,
        transactions,
        orders,
      }),
    [effectiveOpsByFriday, products, transactions, orders]
  );

  const chargeOrders = useMemo(
    () => ledger.entries.filter((e) => e.kind === 'charge' && e.fridayDate),
    [ledger.entries]
  );

  const handleSaveInvoiceNumber = async (fri: string) => {
    const cleanFri = String(fri || '').slice(0, 10);
    const val = (invoiceDrafts[cleanFri] ?? bakeryInvoices[cleanFri] ?? opsByFriday[cleanFri]?.bakeryInvoiceNumber ?? '').trim();
    setSavingInvoiceFri(cleanFri);
    setError('');
    try {
      const localMap = saveBakeryInvoiceNumber(cleanFri, val);
      const res = await apiFetch<{ ok: boolean; bakeryInvoices?: Record<string, string> }>(
        '/api/settings/bakery-invoice',
        {
          method: 'PUT',
          body: JSON.stringify({ friday_date: cleanFri, invoice_number: val }),
        }
      );
      const mergedMap = { ...localMap, ...(res.bakeryInvoices || {}) };
      setBakeryInvoices(mergedMap);
      setOpsByFriday(loadStallOpsState().byFriday);
      setInvoiceDrafts((prev) => ({ ...prev, [cleanFri]: val }));
      setSavedInvoiceFri(cleanFri);
      showToast(`✓ מס׳ חשבונית עסקה נשמר לשישי ${cleanFri.slice(8, 10)}/${cleanFri.slice(5, 7)}`);
    } catch (err) {
      setSavedInvoiceFri(null);
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת מס׳ חשבונית עסקה');
    } finally {
      setSavingInvoiceFri(null);
    }
  };

  const waPhone972 = formatIsraeliWhatsAppPhone(profile.phone);

  const handleSaveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingProfile(true);
    setError('');
    try {
      await apiFetch('/api/settings/bakery-profile', {
        method: 'PUT',
        body: JSON.stringify(profileDraft),
      });
      setProfile(profileDraft);
      setEditProfileOpen(false);
      showToast('✓ פרטי המאפייה נשמרו וסונכרנו לענן');
      onDataChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת פרטי המאפייה');
    } finally {
      setSavingProfile(false);
    }
  };

  const openNewPayment = (presetFriday?: string, presetInvoice?: string) => {
    setEditingTx(null);
    setPayAmount('');
    setPayDate(localToday);
    setPayMethod('transfer');
    setPayKind('תשלום למאפייה');
    setPayAlloc(presetFriday ? 'friday' : 'general');
    setPayFriday(presetFriday || fridayDate);
    setPayRef(presetInvoice || '');
    setPayProofImage(null);
    setPayNotes(presetInvoice ? `תשלום עבור חשבונית ${presetInvoice}` : '');
    setPayFormOpen(true);
  };

  const openEditPayment = (tx: Transaction) => {
    setEditingTx(tx);
    setPayAmount(String(tx.amount));
    setPayDate(tx.date || localToday);
    setPayMethod(tx.payment_method);
    setPayKind(tx.category.includes('זיכוי') ? 'זיכוי מאפייה' : 'תשלום למאפייה');
    setPayAlloc(tx.friday_date ? 'friday' : 'general');
    setPayFriday(tx.friday_date || fridayDate);
    setPayRef(tx.reference || '');
    setPayProofImage(tx.payment_proof_image || null);
    setPayNotes(tx.notes || '');
    setPayFormOpen(true);
  };

  const handleSavePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    const amt = Number(payAmount);
    if (!amt || amt <= 0) {
      setError('יש להזין סכום חיובי');
      return;
    }
    setSavingPay(true);
    setError('');
    try {
      const matchedCharge = payAlloc === 'friday' ? chargeOrders.find((c) => c.fridayDate === payFriday) : null;
      const linkedBakeryOrderId = matchedCharge?.bakeryOrderUid || undefined;
      if (editingTx) {
        await apiFetch(`/api/transactions/${editingTx.id}`, {
          method: 'PUT',
          body: JSON.stringify({
            amount: amt,
            date: payDate,
            payment_method: payMethod,
            friday_date: payAlloc === 'friday' ? payFriday : null,
            bakery_order_id: linkedBakeryOrderId ?? null,
            reference: payRef.trim() || undefined,
            payment_proof_image: payProofImage || undefined,
            notes: payNotes.trim() || payKind,
          }),
        });
        showToast('✓ התשלום למאפייה עודכן');
      } else {
        await apiFetch('/api/finance/transactions', {
          method: 'POST',
          body: JSON.stringify({
            type: 'expense',
            category: payKind,
            amount: amt,
            date: payDate,
            friday_date: payAlloc === 'friday' ? payFriday : null,
            bakery_order_id: linkedBakeryOrderId,
            payment_method: payMethod,
            reference: payRef.trim() || undefined,
            payment_proof_image: payProofImage || undefined,
            notes: payNotes.trim() || `${payKind}${profile.bakeryName ? ` — ${profile.bakeryName}` : ''}`,
          }),
        });
        showToast(`✓ נרשם ${payKind} בסך ${formatILS(amt)}`);
      }
      setPayFormOpen(false);
      setEditingTx(null);
      await loadLedgerData();
      onDataChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה בשמירת התשלום');
    } finally {
      setSavingPay(false);
    }
  };

  const handleConfirmDeletePayment = async (reason: string) => {
    if (!deleteTargetTx) return;
    setDeletingBusy(true);
    try {
      await apiFetch(`/api/transactions/${deleteTargetTx.id}`, { method: 'DELETE' });
      appendDeletionAuditLog({
        ledgerType: 'bakery',
        targetLabel: deleteTargetTx.notes || deleteTargetTx.category || `תשלום #${deleteTargetTx.id}`,
        amount: deleteTargetTx.amount,
        deletedBy: currentUser?.name || 'מנהל',
        reason,
        entityName: profile.bakeryName,
      });
      setDeleteTargetTx(null);
      showToast('✓ התנועה נמחקה, היתרה עודכנה והפעולה תועדה ביומן');
      await loadLedgerData();
      onDataChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'שגיאה במחיקת התנועה');
    } finally {
      setDeletingBusy(false);
    }
  };

  const handleShareLedgerToBakeryWa = () => {
    const lines = [
      `*כרטסת התחשבנות — ${profile.bakeryName}*`,
      profile.contactName ? `איש קשר: ${profile.contactName}` : '',
      `סה״כ הזמנות שנמשכו: ${formatILS(ledger.totalCharges)}`,
      `סה״כ שולם/זוכה: ${formatILS(ledger.totalPaid)}`,
      ledger.openBalance > 0
        ? `*יתרה פתוחה לתשלום: ${formatILS(ledger.openBalance)}*`
        : ledger.openBalance < 0
        ? `*יתרת זכות: ${formatILS(Math.abs(ledger.openBalance))}*`
        : '*החשבון מאוזן (₪0.00)*',
    ].filter(Boolean);
    const base = waPhone972 ? `https://wa.me/${waPhone972}` : 'https://wa.me/';
    window.open(`${base}?text=${encodeURIComponent(lines.join('\n'))}`, '_blank', 'noopener,noreferrer');
  };

  const handleGoToStep1 = (fri: string) => {
    setFridayDate(fri);
    onClose();
    if (onJumpToBakeryStep1) {
      onJumpToBakeryStep1(fri);
    } else {
      window.location.hash = '#/cash-and-waste';
    }
  };

  const ledgerContent = (
    <>
      <div className="space-y-4">
        {inline && (
          <div className="flex items-center justify-between gap-2 flex-wrap bg-white rounded-2xl border border-[#E8D5BE] px-3.5 py-2.5">
            <div className="font-extrabold text-sm text-slate-900">🥖 כרטסת מאפייה והתחשבנות</div>
            <div className="flex items-center gap-1.5 flex-wrap">
              <button
                type="button"
                onClick={() => {
                  window.location.hash = '#/cash-waste';
                }}
                className="px-2.5 py-1.5 rounded-xl bg-[#FAF6F0] hover:bg-[#FFF7ED] border border-[#E8D5BE] text-[11px] font-extrabold text-slate-800"
              >
                📋 הזמנת מאפייה לשישי
              </button>
              <button
                type="button"
                onClick={() => {
                  window.location.hash = '#/settings';
                }}
                className="px-2.5 py-1.5 rounded-xl bg-[#FAF6F0] hover:bg-slate-100 border border-[#E8D5BE] text-[11px] font-extrabold text-slate-800"
              >
                ⚙️ הגדרות ומחירון מאפייה
              </button>
            </div>
          </div>
        )}
        {toast && (
          <div className="px-3.5 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs font-extrabold">
            {toast}
          </div>
        )}
        {error && (
          <div className="px-3.5 py-2 rounded-xl bg-red-50 border border-red-200 text-red-700 text-xs font-bold">
            {error}
          </div>
        )}

        {/* 1. כרטיס פרופיל והגדרות מאפייה */}
        <div className="rounded-2xl border border-[#E8D5BE] bg-[#FAF6F0] p-3.5 space-y-2">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 space-y-0.5">
              <div className="flex items-center gap-2">
                <ChefHat className="w-4 h-4 text-[#C85A17] shrink-0" />
                <span className="font-extrabold text-sm text-slate-900 truncate">
                  {profile.bakeryName || 'מאפייה ראשית'}
                </span>
              </div>
              <div className="text-xs text-slate-600 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                {profile.contactName && <span>איש קשר: <strong>{profile.contactName}</strong></span>}
                {profile.phone && <span dir="ltr" className="tabular-nums">{profile.phone}</span>}
                {profile.address && <span>📍 {profile.address}</span>}
              </div>
              {profile.paymentTerms && (
                <div className="text-[11px] text-slate-500">תנאי התחשבנות: {profile.paymentTerms}</div>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {profile.phone && (
                <a
                  href={`tel:${profile.phone}`}
                  className="w-8 h-8 rounded-lg bg-white border border-[#E8D5BE] hover:bg-[#FFF7ED] text-slate-700 inline-flex items-center justify-center"
                  title="חייג למאפייה"
                >
                  <Phone className="w-3.5 h-3.5" />
                </a>
              )}
              {waPhone972 && (
                <IconTooltipButton
                  icon={<MessageCircle className="w-4 h-4 text-[#16A34A]" />}
                  tooltip="וואטסאפ ישיר למאפייה"
                  variant="success"
                  onClick={handleShareLedgerToBakeryWa}
                />
              )}
              <IconTooltipButton
                icon={<Settings className="w-4 h-4" />}
                tooltip="עריכת פרטי מאפייה והגדרות"
                onClick={() => {
                  setProfileDraft(profile);
                  setEditProfileOpen((v) => !v);
                }}
              />
            </div>
          </div>

          {editProfileOpen && (
            <form onSubmit={handleSaveProfile} className="pt-2.5 border-t border-[#E8D5BE] space-y-2">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <input
                  type="text"
                  placeholder="שם המאפייה"
                  value={profileDraft.bakeryName}
                  onChange={(e) => setProfileDraft({ ...profileDraft, bakeryName: e.target.value })}
                  className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs font-bold"
                />
                <input
                  type="text"
                  placeholder="שם איש קשר"
                  value={profileDraft.contactName}
                  onChange={(e) => setProfileDraft({ ...profileDraft, contactName: e.target.value })}
                  className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs"
                />
                <input
                  type="tel"
                  dir="ltr"
                  placeholder="טלפון לוואטסאפ (למשל 054-1234567)"
                  value={profileDraft.phone}
                  onChange={(e) => setProfileDraft({ ...profileDraft, phone: e.target.value })}
                  className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-left text-xs tabular-nums"
                />
                <input
                  type="text"
                  placeholder="כתובת איסוף"
                  value={profileDraft.address}
                  onChange={(e) => setProfileDraft({ ...profileDraft, address: e.target.value })}
                  className="px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs"
                />
              </div>
              <input
                type="text"
                placeholder="תנאי תשלום / ימי התחשבנות / הערות"
                value={profileDraft.paymentTerms}
                onChange={(e) => setProfileDraft({ ...profileDraft, paymentTerms: e.target.value })}
                className="w-full px-3 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs"
              />
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditProfileOpen(false)}
                  className="px-3 py-1.5 rounded-xl border border-[#E8D5BE] bg-white text-xs font-bold"
                >
                  ביטול
                </button>
                <button
                  type="submit"
                  disabled={savingProfile}
                  className="px-4 py-1.5 rounded-xl bg-[#1E242B] text-white text-xs font-extrabold disabled:opacity-50"
                >
                  {savingProfile ? 'שומר...' : 'שמור פרטי מאפייה'}
                </button>
              </div>
            </form>
          )}
        </div>

        {/* 2. סיכום כספי לחיץ (Drill-Down מלא) + סרגל אייקונים + כפתור תיעוד תשלום */}
        <div className="grid grid-cols-3 gap-2 tabular-nums">
          <button
            type="button"
            onClick={() => setDrillModal({ kind: 'charges' })}
            className="text-right p-2.5 rounded-2xl bg-[#FAF6F0] hover:bg-[#FFF7ED] border border-[#E8D5BE] hover:border-[#C85A17] cursor-pointer transition-colors"
          >
            <div className="flex items-center justify-between text-[11px] font-bold text-slate-500">
              <span>סה״כ הזמנות (חובה)</span>
              <ChevronLeft className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            </div>
            <div className="text-sm sm:text-base font-extrabold text-slate-900 mt-0.5">
              {formatILS(ledger.totalCharges)}
            </div>
          </button>
          <button
            type="button"
            onClick={() => setDrillModal({ kind: 'payments' })}
            className="text-right p-2.5 rounded-2xl bg-emerald-50/70 hover:bg-emerald-100/70 border border-emerald-200 hover:border-emerald-400 cursor-pointer transition-colors"
          >
            <div className="flex items-center justify-between text-[11px] font-bold text-emerald-900">
              <span>סה״כ שולם (זכות)</span>
              <ChevronLeft className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            </div>
            <div className="text-sm sm:text-base font-extrabold text-emerald-700 mt-0.5">
              {formatILS(ledger.totalPaid)}
            </div>
          </button>
          <button
            type="button"
            onClick={() => setDrillModal({ kind: 'balance' })}
            className={`text-right p-2.5 rounded-2xl border cursor-pointer transition-colors ${
              ledger.openBalance > 0
                ? 'bg-red-50 hover:bg-red-100/70 border-red-300'
                : 'bg-emerald-50 hover:bg-emerald-100/70 border-emerald-300'
            }`}
          >
            <div className="flex items-center justify-between text-[11px] font-bold text-slate-600">
              <span>יתרה פתוחה</span>
              <ChevronLeft className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            </div>
            <div
              className={`text-sm sm:text-base font-extrabold mt-0.5 ${
                ledger.openBalance > 0 ? 'text-red-700' : 'text-emerald-700'
              }`}
            >
              {ledger.openBalance > 0
                ? formatILS(ledger.openBalance)
                : ledger.openBalance < 0
                ? `זכות ${formatILS(Math.abs(ledger.openBalance))}`
                : '₪0.00'}
            </div>
          </button>
        </div>

        <div className="flex items-center justify-between gap-2 flex-wrap">
          <ReportExportBar
            title={`כרטסת מאפייה — ${profile.bakeryName}`}
            periodLabel="תקופה: כלל משיכות המאפייה והתשלומים"
            filename="bakery-ledger.csv"
            headers={['תאריך', 'תיאור', 'סוג', 'סכום (₪)', 'יתרה מצטברת (₪)']}
            rows={ledger.entries.map((e) => [
              e.date,
              e.label,
              e.kind === 'charge' ? 'חיוב רכש' : 'תשלום/זיכוי',
              e.kind === 'charge' ? e.amount : -e.amount,
              e.runningBalance,
            ])}
            summaryRow={[
              'סה״כ',
              `רכש: ${ledger.totalCharges} | שולם: ${ledger.totalPaid}`,
              '',
              '',
              ledger.openBalance,
            ]}
          />
          <button
            type="button"
            onClick={() => openNewPayment()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#1E242B] hover:bg-slate-800 text-white text-xs font-extrabold"
          >
            <CreditCard className="w-3.5 h-3.5" />
            <span>+ תעד תשלום / זיכוי למאפייה</span>
          </button>
        </div>

        {/* 3. טופס תיעוד/עריכת תשלום למאפייה */}
        {payFormOpen && (
          <form
            onSubmit={handleSavePayment}
            className="p-3.5 rounded-2xl border-2 border-[#C85A17]/40 bg-[#FFFBF7] space-y-2.5"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-extrabold text-slate-900">
                {editingTx ? `עריכת תשלום #${editingTx.id}` : 'תיעוד תשלום / זיכוי למאפייה'}
              </span>
              <button
                type="button"
                onClick={() => setPayFormOpen(false)}
                className="text-xs font-bold text-slate-500"
              >
                סגור ✕
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <select
                value={payKind}
                onChange={(e) => setPayKind(e.target.value as 'תשלום למאפייה' | 'זיכוי מאפייה')}
                className="px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs font-bold"
              >
                <option value="תשלום למאפייה">תשלום למאפייה</option>
                <option value="זיכוי מאפייה">זיכוי מאפייה</option>
              </select>
              <input
                type="number"
                required
                min="0.01"
                step="any"
                dir="ltr"
                placeholder="סכום ₪"
                value={payAmount}
                onChange={(e) => setPayAmount(e.target.value)}
                className="px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-white text-left text-xs font-extrabold tabular-nums"
              />
              <input
                type="date"
                dir="ltr"
                value={payDate}
                onChange={(e) => setPayDate(e.target.value)}
                className="px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-white text-left text-xs tabular-nums"
              />
              <select
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}
                className="px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs font-bold"
              >
                {Object.entries(PAYMENT_METHOD_LABELS).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <select
                value={payAlloc === 'friday' ? payFriday : 'general'}
                onChange={(e) => {
                  const val = e.target.value;
                  if (val === 'general') {
                    setPayAlloc('general');
                  } else {
                    setPayAlloc('friday');
                    setPayFriday(val);
                    const matched = chargeOrders.find((c) => c.fridayDate === val);
                    if (matched?.invoiceNumber && !payRef) setPayRef(matched.invoiceNumber);
                  }
                }}
                className="px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs font-bold sm:col-span-2"
              >
                <option value="general">שיוך: כללי (סגירת יתרה)</option>
                {chargeOrders.map((c) => {
                  const f = c.fridayDate || '';
                  const ddmm = f.length >= 10 ? `${f.slice(8, 10)}/${f.slice(5, 7)}` : f;
                  return (
                    <option key={c.id} value={f}>
                      שישי {ddmm}
                      {c.invoiceNumber ? ` · חשבונית #${c.invoiceNumber}` : ''} ({formatILS(c.amount)})
                    </option>
                  );
                })}
              </select>
              <input
                type="text"
                placeholder="הערה"
                value={payNotes}
                onChange={(e) => setPayNotes(e.target.value)}
                className="px-2.5 py-2 rounded-xl border border-[#E8D5BE] bg-white text-xs"
              />
            </div>
            {isDigitalPaymentMethod(payMethod) && (
              <PaymentProofUpload
                compact
                proofImage={payProofImage}
                onChangeProofImage={setPayProofImage}
                reference={payRef}
                onChangeReference={setPayRef}
              />
            )}
            <button
              type="submit"
              disabled={savingPay}
              className="w-full py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-xs font-extrabold"
            >
              {savingPay ? 'שומר...' : 'שמור בכרטסת המאפייה'}
            </button>
          </form>
        )}

        {/* 4. רשימת כל התנועות וההזמנות (שורות קומפקטיות נפתחות כמו כרטסת לקוח) */}
        <div className="rounded-2xl border border-[#E8D5BE] bg-white overflow-hidden">
          <div className="px-3.5 py-2 bg-[#FAF6F0] border-b border-[#E8D5BE] text-xs font-extrabold text-slate-700 flex items-center justify-between gap-2">
            <span>תנועות והזמנות ({ledger.entries.length})</span>
            <button
              type="button"
              onClick={() => setAuditLogOpen(true)}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-[#E8D5BE] hover:bg-[#FFF7ED] text-[10px] font-extrabold text-slate-700"
            >
              <History className="w-3 h-3 text-[#C85A17]" />
              <span>יומן מחיקות</span>
            </button>
          </div>
          {loading ? (
            <div className="p-8 text-center text-xs text-slate-400">טוען כרטסת...</div>
          ) : ledger.entries.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              אין עדיין הזמנות מאפייה או תשלומים רשומים.
            </div>
          ) : (
            <div className="divide-y divide-[#F1E6D8] max-h-[50vh] overflow-y-auto text-xs tabular-nums">
              {ledger.entries.map((entry: BakeryLedgerEntry) => {
                const isExpanded = expandedChargeId === entry.id;
                const fri = entry.fridayDate || entry.date || '';
                const ddmm = fri.length >= 10 ? `${fri.slice(8, 10)}/${fri.slice(5, 7)}` : fri;
                const linkedPaid = entry.linkedPaidAmount || 0;
                const payStatusBadge =
                  entry.kind === 'charge'
                    ? linkedPaid >= entry.amount - 0.5 && entry.amount > 0
                      ? { text: `✅ שולם ${formatILS(linkedPaid)}`, cls: 'bg-emerald-50 text-emerald-800 border-emerald-200' }
                      : linkedPaid > 0
                      ? { text: `שולם חלקית ${formatILS(linkedPaid)}`, cls: 'bg-amber-50 text-amber-800 border-amber-200' }
                      : { text: 'לא שולם', cls: 'bg-red-50 text-red-700 border-red-200' }
                    : null;

                return (
                  <div key={entry.id} className="px-3.5 py-2.5 space-y-2 hover:bg-[#FDFBF7]">
                    <div
                      onClick={() =>
                        entry.kind === 'charge'
                          ? setExpandedChargeId(isExpanded ? null : entry.id)
                          : undefined
                      }
                      className={`flex items-start justify-between gap-2 ${
                        entry.kind === 'charge' ? 'cursor-pointer' : ''
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-extrabold text-slate-900 flex items-center gap-1.5 flex-wrap">
                          {entry.kind === 'charge' &&
                            (isExpanded ? (
                              <ChevronUp className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            ))}
                          <span>
                            {entry.kind === 'charge' ? `שישי ${ddmm}` : `${entry.date} · ${entry.label}`}
                          </span>
                          {entry.kind === 'charge' && entry.invoiceNumber && (
                            <span className="px-1.5 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-indigo-800 text-[10px] font-extrabold">
                              חשבונית #{entry.invoiceNumber}
                            </span>
                          )}
                          {payStatusBadge && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setDrillModal({ kind: 'row_payments', entry });
                              }}
                              title="לחץ לצפייה בפירוט התשלומים של הזמנה זו"
                              className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full border text-[10px] font-extrabold cursor-pointer hover:opacity-80 transition-opacity ${payStatusBadge.cls}`}
                            >
                              <span>{payStatusBadge.text}</span>
                              <ChevronLeft className="w-2.5 h-2.5" />
                            </button>
                          )}
                          {entry.kind === 'payment' && entry.tx && (
                            <PaymentProofViewerButton
                              proofImage={entry.tx.payment_proof_image}
                              reference={entry.tx.reference}
                            />
                          )}
                        </div>
                        {entry.sublabel && (
                          <div className="text-[11px] text-slate-500 mt-0.5">{entry.sublabel}</div>
                        )}
                      </div>
                      <div className="text-left shrink-0">
                        <div
                          className={`font-extrabold text-sm ${
                            entry.kind === 'charge' ? 'text-red-600' : 'text-emerald-700'
                          }`}
                        >
                          {entry.kind === 'charge' ? '+' : '-'}
                          {formatILS(entry.amount)}
                        </div>
                        <div className="text-[10px] font-bold text-slate-500">
                          יתרה: {formatILS(entry.runningBalance)}
                        </div>
                      </div>
                    </div>

                    {entry.kind === 'charge' && isExpanded && (
                      <div className="rounded-xl bg-[#FAF6F0] border border-[#E8D5BE] p-2.5 space-y-2">
                        {/* עריכת מס' חשבונית עסקה */}
                        {entry.fridayDate && (
                          <div className="flex items-center gap-1.5 flex-wrap pb-2 border-b border-[#E8D5BE]">
                            <span className="text-[11px] font-extrabold text-slate-700">מס׳ חשבונית עסקה:</span>
                            <input
                              type="text"
                              dir="ltr"
                              placeholder="הזן מס׳ חשבונית"
                              value={
                                invoiceDrafts[entry.fridayDate] !== undefined
                                  ? invoiceDrafts[entry.fridayDate]
                                  : entry.invoiceNumber || ''
                              }
                              onChange={(e) => {
                                setInvoiceDrafts((prev) => ({
                                  ...prev,
                                  [entry.fridayDate!]: e.target.value,
                                }));
                                if (savedInvoiceFri === entry.fridayDate) setSavedInvoiceFri(null);
                              }}
                              className="w-32 px-2 py-1 rounded-lg border border-[#E8D5BE] bg-white text-left text-xs font-bold tabular-nums"
                            />
                            <SaveButton
                              type="button"
                              saving={savingInvoiceFri === entry.fridayDate}
                              saved={savedInvoiceFri === entry.fridayDate}
                              onClick={() => void handleSaveInvoiceNumber(entry.fridayDate!)}
                              label="שמור"
                              className="!py-1 !px-2.5 !text-[11px]"
                            />
                          </div>
                        )}

                        {/* פירוט מוצרים וכמויות */}
                        {entry.items && entry.items.length > 0 && (
                          <div className="space-y-1">
                            {entry.items.map((it) => (
                              <div key={`${it.productId}-${it.productName}`} className="flex items-center justify-between text-[11px]">
                                <span className="font-bold text-slate-800">
                                  {it.productName} ({it.quantity} × {formatILS(it.unitCost)})
                                </span>
                                <span className="font-extrabold text-slate-900">{formatILS(it.lineTotal)}</span>
                              </div>
                            ))}
                          </div>
                        )}

                        {/* תשלומים משויכים להזמנה זו */}
                        {entry.linkedPayments && entry.linkedPayments.length > 0 && (
                          <div className="pt-1.5 border-t border-[#E8D5BE] space-y-1">
                            <div className="text-[10px] font-extrabold text-emerald-900">תשלומים משויכים להזמנה זו:</div>
                            {entry.linkedPayments.map((lp) => (
                              <div
                                key={lp.id}
                                className="flex items-center justify-between gap-2 text-[11px] bg-emerald-50/70 border border-emerald-200 rounded-lg px-2 py-1"
                              >
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span className="font-bold text-emerald-900 truncate">
                                    {lp.date} · {PAYMENT_METHOD_LABELS[lp.payment_method] || lp.payment_method}
                                  </span>
                                  <PaymentProofViewerButton
                                    proofImage={lp.payment_proof_image}
                                    reference={lp.reference}
                                  />
                                </div>
                                <span className="font-extrabold text-emerald-700 shrink-0">
                                  {formatILS(lp.amount)}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}

                        {entry.fridayDate && (
                          <div className="pt-1.5 border-t border-[#E8D5BE] flex items-center justify-between gap-2 flex-wrap">
                            <button
                              type="button"
                              onClick={() => openNewPayment(entry.fridayDate!, entry.invoiceNumber)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-extrabold"
                            >
                              <CreditCard className="w-3 h-3" />
                              <span>תעד תשלום להזמנה זו</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => handleGoToStep1(entry.fridayDate!)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#1E242B] text-white text-[10px] font-extrabold"
                            >
                              <ExternalLink className="w-3 h-3" />
                              <span>עבור להזמנת {formatFridayLabel(entry.fridayDate)}</span>
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {entry.kind === 'payment' && entry.tx && (
                      <div className="flex items-center justify-end gap-1.5">
                        <IconTooltipButton
                          icon={<Edit3 className="w-3.5 h-3.5" />}
                          tooltip="ערוך תשלום למאפייה"
                          onClick={() => openEditPayment(entry.tx!)}
                        />
                        <IconTooltipButton
                          icon={<Trash2 className="w-3.5 h-3.5" />}
                          tooltip="מחק תשלום למאפייה"
                          variant="danger"
                          onClick={() => setDeleteTargetTx(entry.tx!)}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      <LedgerDeleteConfirmModal
        open={Boolean(deleteTargetTx)}
        onClose={() => setDeleteTargetTx(null)}
        title="מחיקת תשלום בכרטסת מאפייה"
        targetLabel={deleteTargetTx ? deleteTargetTx.notes || deleteTargetTx.category : ''}
        amount={deleteTargetTx?.amount}
        busy={deletingBusy}
        onConfirm={handleConfirmDeletePayment}
      />

      <DeletionAuditLogModal
        open={auditLogOpen}
        onClose={() => setAuditLogOpen(false)}
        ledgerType="bakery"
        title="יומן מחיקות — כרטסת מאפייה"
      />

      {/* מודאל Drill-Down לפירוט כרטיסי הסיכום ותגיות התשלום */}
      <BottomSheet
        open={drillModal !== null}
        onClose={() => setDrillModal(null)}
        title={
          drillModal?.kind === 'charges'
            ? `פירוט הזמנות מאפייה (${formatILS(ledger.totalCharges)})`
            : drillModal?.kind === 'payments'
            ? `פירוט תשלומים וזיכויים (${formatILS(ledger.totalPaid)})`
            : drillModal?.kind === 'balance'
            ? `פירוט יתרה פתוחה (${formatILS(Math.abs(ledger.openBalance))})`
            : drillModal?.kind === 'row_payments'
            ? `תשלומים משויכים — שישי ${drillModal.entry.fridayDate?.slice(8, 10)}/${drillModal.entry.fridayDate?.slice(5, 7)}`
            : ''
        }
        maxWidthClass="md:max-w-lg"
      >
        {drillModal && (
          <div dir="rtl" className="space-y-2.5 text-xs tabular-nums">
            {drillModal.kind === 'charges' && (
              <div className="border border-[#E8D5BE] rounded-2xl divide-y divide-[#F1E6D8] overflow-hidden">
                {ledger.entries
                  .filter((e) => e.kind === 'charge')
                  .map((e) => (
                    <div key={e.id} className="p-3 bg-white flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-extrabold text-slate-900">
                          {e.date} · {e.label}
                          {e.invoiceNumber ? ` · חשבונית #${e.invoiceNumber}` : ''}
                        </div>
                        {e.sublabel && <div className="text-[11px] text-slate-500">{e.sublabel}</div>}
                      </div>
                      <span className="font-extrabold text-red-700 shrink-0">{formatILS(e.amount)}</span>
                    </div>
                  ))}
              </div>
            )}

            {drillModal.kind === 'payments' && (
              <div className="border border-[#E8D5BE] rounded-2xl divide-y divide-[#F1E6D8] overflow-hidden">
                {ledger.entries
                  .filter((e) => e.kind === 'payment')
                  .map((e) => (
                    <div key={e.id} className="p-3 bg-white flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-extrabold text-slate-900 flex items-center gap-1.5 flex-wrap">
                          <span>{e.date} · {e.label}</span>
                          {e.tx && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px]">
                              {PAYMENT_METHOD_LABELS[e.tx.payment_method] || e.tx.payment_method}
                            </span>
                          )}
                          {e.tx && (
                            <PaymentProofViewerButton
                              proofImage={e.tx.payment_proof_image}
                              reference={e.tx.reference}
                            />
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {e.tx?.reference ? `אסמכתא/חשבונית: ${e.tx.reference}` : e.sublabel}
                        </div>
                      </div>
                      <span className="font-extrabold text-emerald-700 shrink-0">{formatILS(e.amount)}</span>
                    </div>
                  ))}
              </div>
            )}

            {drillModal.kind === 'balance' && (
              <div className="space-y-2.5">
                <div className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] space-y-1.5">
                  <div className="flex justify-between">
                    <span className="text-slate-600">סה״כ הזמנות מאפייה (חובה):</span>
                    <strong className="text-red-700">{formatILS(ledger.totalCharges)}</strong>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-slate-600">סה״כ שולם וזוכה (זכות):</span>
                    <strong className="text-emerald-700">-{formatILS(ledger.totalPaid)}</strong>
                  </div>
                  <div className="flex justify-between pt-1.5 border-t border-[#E8D5BE] font-extrabold text-sm">
                    <span>יתרה נוכחית:</span>
                    <span className={ledger.openBalance > 0 ? 'text-red-700' : 'text-emerald-700'}>
                      {ledger.openBalance > 0
                        ? `חוב ${formatILS(ledger.openBalance)}`
                        : ledger.openBalance < 0
                        ? `זכות ${formatILS(Math.abs(ledger.openBalance))}`
                        : 'מאוזן (₪0.00)'}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {drillModal.kind === 'row_payments' && (
              <div className="space-y-2.5">
                <div className="p-3 rounded-2xl bg-[#FAF6F0] border border-[#E8D5BE] flex justify-between font-extrabold">
                  <span>
                    חיוב הזמנה{drillModal.entry.invoiceNumber ? ` (חשבונית #${drillModal.entry.invoiceNumber})` : ''}:
                  </span>
                  <span>{formatILS(drillModal.entry.amount)}</span>
                </div>
                {!drillModal.entry.linkedPayments || drillModal.entry.linkedPayments.length === 0 ? (
                  <div className="py-5 text-center text-slate-400">
                    אין עדיין תשלומים משויכים ישירות להזמנה זו.
                  </div>
                ) : (
                  <div className="border border-[#E8D5BE] rounded-2xl divide-y divide-[#F1E6D8] overflow-hidden">
                    {drillModal.entry.linkedPayments.map((lp) => (
                      <div key={lp.id} className="p-3 bg-white flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-extrabold text-slate-900 flex items-center gap-1.5 flex-wrap">
                            <span>{lp.date}</span>
                            <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px]">
                              {PAYMENT_METHOD_LABELS[lp.payment_method] || lp.payment_method}
                            </span>
                            <PaymentProofViewerButton
                              proofImage={lp.payment_proof_image}
                              reference={lp.reference}
                            />
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {lp.reference ? `אסמכתא/חשבונית: ${lp.reference} · ` : ''}
                            {lp.notes}
                          </div>
                        </div>
                        <span className="font-extrabold text-emerald-700 shrink-0">
                          {formatILS(lp.amount)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </BottomSheet>
    </>
  );

  if (inline) {
    return ledgerContent;
  }

  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="כרטסת מאפייה והתחשבנות"
      subtitle={`תקופה: כלל ההזמנות שנמשכו ותשלומי המאפייה`}
      maxWidthClass="md:max-w-2xl"
    >
      {ledgerContent}
    </BottomSheet>
  );
}
